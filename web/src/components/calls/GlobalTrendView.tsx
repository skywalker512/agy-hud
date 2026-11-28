import { memo } from 'preact/compat';
import { useCallback, useMemo, useRef, useState } from 'preact/hooks';
import {
  buildPulseChartData,
  buildSegmentedSvgPaths,
  clampNum,
  findNearestHoverRows,
  fmtPulseAxisTick,
  fmtPulseHoverHeader,
  fmtPulseMetricVal,
  fmtPulseTimeLabel,
  type PulseRange,
} from '../../../../plugin/sidecars/hud_panel/lib/pulse-chart-core.ts';
import { useElementWidth } from '../../hooks/useElementWidth';
import type { GeminiModelGlobalPulse, GeminiPulseSnapshot, Lang } from '../../types/telemetry';
import { fmtClock } from '../../utils/format';
import {
  buildPluginPulseSummaryCells,
  GEMINI_FAMILY_COLORS,
  shortGlobalModelName,
  stableGeminiModelColor,
  type GlobalTrendMetric,
} from './trend/globalTrendData';

export { GEMINI_FAMILY_COLORS, stableGeminiModelColor };
export type { GlobalTrendMetric };

const EMPTY_MODELS: GeminiModelGlobalPulse[] = [];
const RANGE_STORAGE_KEY = 'agy_hud_pulse_range';
const VALID_RANGES: readonly PulseRange[] = ['2h', '6h', '24h', '7d'];

function readSavedRange(): PulseRange {
  try {
    const raw = localStorage.getItem(RANGE_STORAGE_KEY);
    if (raw && (VALID_RANGES as readonly string[]).includes(raw)) return raw as PulseRange;
  } catch {
    /* ignore storage restrictions */
  }
  return '6h';
}

interface GlobalTrendViewProps {
  geminiPulse?: GeminiPulseSnapshot;
  metric: GlobalTrendMetric;
  onSelectMetric: (m: GlobalTrendMetric) => void;
  lang: Lang;
}

function GlobalTrendViewImpl({
  geminiPulse,
  metric,
  onSelectMetric,
  lang,
}: GlobalTrendViewProps) {
  const isZh = lang === 'zh';
  const models = geminiPulse?.available ? geminiPulse.models : EMPTY_MODELS;
  const [svgW, setBoxWidthEl] = useElementWidth(380);
  const boxElRef = useRef<HTMLDivElement | null>(null);
  const boxRef = useCallback(
    (node: HTMLDivElement | null) => {
      boxElRef.current = node;
      setBoxWidthEl(node);
    },
    [setBoxWidthEl],
  );

  const [range, setRangeState] = useState<PulseRange>(readSavedRange);
  const [showVercel, setShowVercel] = useState<boolean>(true);
  const [splitProviders, setSplitProviders] = useState<boolean>(false);
  const [showLocalOverlay, setShowLocalOverlay] = useState<boolean>(true);
  const [matchLocalCtx, setMatchLocalCtx] = useState<boolean>(false);
  const [selectedFamilies, setSelectedFamilies] = useState<string[] | null>(null);
  const [hoverTargetMs, setHoverTargetMs] = useState<number | null>(null);

  const setRange = useCallback((next: PulseRange) => {
    setRangeState(next);
    setHoverTargetMs(null);
    try {
      localStorage.setItem(RANGE_STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  }, []);

  const defaultFamilies = useMemo(() => {
    if (!models.length) return [];
    const active = geminiPulse?.activeFamily || '';
    const out: string[] = [];
    if (active && models.some((m) => m.family === active)) out.push(active);
    for (const m of models) {
      if (out.length >= 3) break;
      if (!out.includes(m.family)) out.push(m.family);
    }
    return out;
  }, [models, geminiPulse?.activeFamily]);

  const activeFamilies = useMemo(() => {
    if (!models.length) return [];
    if (selectedFamilies !== null) {
      const valid = selectedFamilies.filter((f) => models.some((m) => m.family === f));
      if (valid.length > 0) return valid;
    }
    return defaultFamilies;
  }, [models, selectedFamilies, defaultFamilies]);

  const toggleFamily = (fam: string) => {
    setSelectedFamilies((prev) => {
      const cur = prev !== null ? prev : defaultFamilies;
      if (cur.includes(fam)) {
        return cur.length > 1 ? cur.filter((x) => x !== fam) : cur;
      }
      return [...cur, fam];
    });
  };

  const focusSingleModel = (fam: string) => setSelectedFamilies([fam]);

  const singleSelectedModel: GeminiModelGlobalPulse | null =
    activeFamilies.length === 1 ? models.find((m) => m.family === activeFamilies[0]) || null : null;

  const focusModel: GeminiModelGlobalPulse | null =
    singleSelectedModel ||
    models.find((m) => m.family === geminiPulse?.activeFamily && activeFamilies.includes(m.family)) ||
    models.find((m) => activeFamilies.includes(m.family)) ||
    models[0] ||
    null;

  const requestedRange: PulseRange = metric === 'e2e' ? '7d' : range;
  const isRequestedIntraday = requestedRange !== '7d';

  const canSplitProviders = useMemo(() => {
    if (!singleSelectedModel?.series) return false;
    if (metric === 'uptime') return false;
    if (isRequestedIntraday) {
      const provs = new Set<string>();
      for (const pt of singleSelectedModel.series.intraday30m || []) {
        for (const k of Object.keys(pt.byProvider || {})) provs.add(k);
      }
      return provs.size >= 2;
    }
    const arr =
      metric === 'ttft'
        ? singleSelectedModel.series.ttft7d
        : metric === 'e2e'
          ? singleSelectedModel.series.e2e7d || []
          : metric === 'tps'
            ? singleSelectedModel.series.tps7d
            : singleSelectedModel.series.cache7d;
    const provs = new Set<string>();
    for (const pt of arr || []) {
      for (const k of Object.keys(pt.byProvider || {})) provs.add(k);
    }
    return provs.size >= 2;
  }, [singleSelectedModel, metric, isRequestedIntraday]);

  const effectiveSplit = splitProviders && canSplitProviders && singleSelectedModel !== null;

  const hasAnyLocalCurve = useMemo(() => {
    if (metric === 'uptime' || metric === 'e2e') return false;
    if (isRequestedIntraday) {
      return models.some(
        (m) =>
          (m.local?.intraday24h?.length || 0) > 0 ||
          (m.local?.intraday5m2h?.length || 0) > 0 ||
          (m.local?.calls24h || 0) > 0,
      );
    }
    return models.some((m) => (m.local?.daily7d?.length || 0) > 0);
  }, [metric, isRequestedIntraday, models]);

  const hasMatchedLocalCtx = useMemo(() => {
    if (!hasAnyLocalCurve) return false;
    if (isRequestedIntraday) {
      return models.some(
        (m) =>
          (m.local?.intraday24hMatched?.length || 0) > 0 ||
          (m.local?.intraday5m2hMatched?.length || 0) > 0,
      );
    }
    return models.some((m) => (m.local?.daily7dMatched?.length || 0) > 0);
  }, [hasAnyLocalCurve, isRequestedIntraday, models]);

  const chartData = useMemo(
    () =>
      buildPulseChartData({
        models,
        selectedFamilies: activeFamilies,
        metric,
        range: requestedRange,
        showVercel,
        splitProviders: effectiveSplit,
        showLocal: showLocalOverlay && hasAnyLocalCurve,
        matchLocalCtx: matchLocalCtx && hasMatchedLocalCtx,
        localFocusFamily: focusModel?.family,
        colorMode: 'token',
        isZh,
      }),
    [
      models,
      activeFamilies,
      metric,
      requestedRange,
      showVercel,
      effectiveSplit,
      showLocalOverlay,
      hasAnyLocalCurve,
      matchLocalCtx,
      hasMatchedLocalCtx,
      focusModel?.family,
      isZh,
    ],
  );

  const vercelSupportedForView =
    chartData.isIntraday && (metric === 'ttft' || metric === 'tps' || metric === 'uptime') && !effectiveSplit;
  const vercelDisabledTip = !chartData.isIntraday
    ? isZh
      ? 'Vercel AI Gateway 仅提供 1h 滚动指标，切换到 2h / 6h / 24h 可叠加对比'
      : 'Vercel AI Gateway provides 1h rolling metrics only; switch to 2h / 6h / 24h'
    : metric === 'e2e' || metric === 'cache'
      ? isZh
        ? 'Vercel AI Gateway 不暴露端到端总耗时与缓存命中率，仅支持首字 / 速度 / 可用率'
        : 'Vercel AI Gateway exposes TTFT, TPS & Uptime only (no E2E or Cache)'
      : effectiveSplit
        ? isZh
          ? '单模型 OR 节点拆解模式下暂不叠加 Vercel 曲线'
          : 'Disabled while splitting OpenRouter upstream providers'
        : !chartData.hasVercelData
          ? isZh
            ? '当前窗口尚未采集到 Vercel 1h 旁证数据'
            : 'No Vercel 1h data captured in this window yet'
          : isZh
            ? '叠加/隐藏 Vercel AI Gateway 1h 独立旁证（同色虚线 + 菱形标记）'
            : 'Toggle Vercel AI Gateway 1h cross-check (same-color dashed + diamond)';

  const hasTimeSeries = chartData.series.some((s) => s.points.length >= 2) || chartData.series.some((s) => s.points.length >= 1);
  const isNarrow = svgW < 340;
  const svgH = isNarrow ? 136 : 152;
  const padTop = 15;
  const padBottom = 22;
  const padRight = 14;

  const { yMin, yMax } = chartData;
  const yTickVals = [yMax, (yMax + yMin) * 0.5, yMin];
  const yTickLabels = yTickVals.map((v) => fmtPulseAxisTick(v, metric));
  const maxYChars = yTickLabels.reduce((a, b) => Math.max(a, b.length), 2);
  const padLeft = Math.max(isNarrow ? 30 : 36, Math.ceil(maxYChars * 5.8) + 10);
  const plotW = Math.max(60, svgW - padLeft - padRight);
  const chartH = Math.max(54, svgH - padTop - padBottom);
  const yBase = padTop + chartH;

  const timeSpan = Math.max(0, chartData.maxMs - chartData.minMs);
  const toX = useCallback(
    (tsMs: number) => {
      if (timeSpan <= 0) return padLeft + plotW / 2;
      return padLeft + clampNum((tsMs - chartData.minMs) / timeSpan, 0, 1) * plotW;
    },
    [chartData.minMs, timeSpan, padLeft, plotW],
  );
  const toY = useCallback(
    (val: number) => {
      const span = Math.max(0.001, yMax - yMin);
      return padTop + chartH - clampNum((val - yMin) / span, 0, 1) * chartH;
    },
    [yMax, yMin, padTop, chartH],
  );

  const seriesPaths = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const s of chartData.series) {
      map.set(s.id, buildSegmentedSvgPaths(s.points, s.maxConnectGapMs, toX, toY, padTop, yBase));
    }
    return map;
  }, [chartData.series, toX, toY, padTop, yBase]);

  const sortedUniqueTs = useMemo(() => {
    const set = new Set<number>();
    for (const s of chartData.series) {
      for (const pt of s.points) set.add(pt.tsMs);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [chartData.series]);

  const summaryCells = useMemo(
    () =>
      buildPluginPulseSummaryCells({
        chartData,
        metric,
        effectiveRange: chartData.effectiveRange,
        focusModel,
        matchLocalCtx: matchLocalCtx && hasMatchedLocalCtx,
        isZh,
      }),
    [chartData, metric, focusModel, matchLocalCtx, hasMatchedLocalCtx, isZh],
  );

  const hoverInfo = useMemo(() => {
    if (hoverTargetMs === null || !chartData.series.length) return null;
    const res = findNearestHoverRows(chartData.series, hoverTargetMs, chartData.isIntraday, metric);
    if (!res.rows.length) return null;
    return res;
  }, [hoverTargetMs, chartData.series, chartData.isIntraday, metric]);

  const hoverX = hoverInfo ? toX(hoverInfo.anchorMs) : 0;
  const popW = isNarrow ? 196 : 224;
  const popoverLeftPx = useMemo(() => {
    if (!hoverInfo) return 8;
    const raw = hoverX > svgW * 0.52 ? hoverX - popW - 10 : hoverX + 10;
    return clampNum(Math.round(raw), 4, Math.max(4, svgW - popW - 4));
  }, [hoverInfo, hoverX, svgW, popW]);

  const xTicks = useMemo(() => {
    if (chartData.minMs <= 0 || chartData.maxMs <= 0) return [];
    if (timeSpan <= 0) {
      return [
        {
          tsMs: chartData.minMs,
          label: fmtPulseTimeLabel(chartData.minMs, chartData.isIntraday, true),
          anchor: 'middle' as const,
        },
      ];
    }
    const midMs = Math.round((chartData.minMs + chartData.maxMs) / 2);
    return [
      {
        tsMs: chartData.minMs,
        label: fmtPulseTimeLabel(chartData.minMs, chartData.isIntraday, true),
        anchor: 'start' as const,
      },
      {
        tsMs: midMs,
        label: fmtPulseTimeLabel(midMs, chartData.isIntraday, true),
        anchor: 'middle' as const,
      },
      {
        tsMs: chartData.maxMs,
        label: fmtPulseTimeLabel(chartData.maxMs, chartData.isIntraday, true),
        anchor: 'end' as const,
      },
    ];
  }, [chartData.minMs, chartData.maxMs, chartData.isIntraday, timeSpan]);

  const handlePointerMove = (e: PointerEvent) => {
    if (!boxElRef.current || chartData.minMs <= 0) return;
    const rect = boxElRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * svgW;
    const frac = clampNum((svgX - padLeft) / Math.max(1, plotW), 0, 1);
    setHoverTargetMs(chartData.minMs + frac * timeSpan);
  };

  if (!geminiPulse?.enabled) {
    return (
      <div className="l2-well px-3 py-4 text-center font-hud text-[11px] text-hud-muted">
        {isZh
          ? 'Gemini 大盘已设为离线，可在「额度 → 插件与更新」中重新开启。'
          : 'Gemini Pulse is offline. Re-enable it in Quota → Plugin & Updates.'}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 min-w-0">
      {/* Row 1: Metric tabs + unified 2h · 6h · 24h · 7d range selector */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
        <div className="metric-tabs" role="tablist" aria-label={isZh ? '全局指标' : 'Global metric'}>
          {(['ttft', 'e2e', 'tps', 'cache', 'uptime'] as const).map((gm) => (
            <button
              key={gm}
              type="button"
              role="tab"
              aria-selected={metric === gm}
              className={`metric-tab${metric === gm ? ' is-active' : ''}`}
              onClick={() => {
                onSelectMetric(gm);
                setHoverTargetMs(null);
              }}
            >
              {gm === 'ttft'
                ? isZh ? '首字' : 'TTFT'
                : gm === 'e2e'
                  ? isZh ? '总耗' : 'E2E'
                  : gm === 'tps'
                    ? isZh ? '速度' : 'TPS'
                    : gm === 'cache'
                      ? isZh ? '缓存' : 'Cache'
                      : isZh ? '可用率' : 'Uptime'}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-0.5 p-[2px] rounded-full bg-hud-fill" role="group" aria-label={isZh ? '时间范围' : 'Time range'}>
          {VALID_RANGES.map((r) => {
            const disabled = metric === 'e2e' && r !== '7d';
            const isActive = chartData.effectiveRange === r;
            return (
              <button
                key={r}
                type="button"
                disabled={disabled}
                onClick={() => setRange(r)}
                data-tip={
                  disabled
                    ? isZh
                      ? '端到端总耗仅 OpenRouter 7d 日线提供'
                      : 'E2E latency is only available on the 7d daily series'
                    : r === '2h'
                      ? isZh ? '近 2 小时（5m 采样 · 本机 5m 细桶叠加）' : 'Last 2h (5m buckets + 5m local overlay)'
                      : r === '6h'
                        ? isZh ? '近 6 小时（OpenRouter 30m + Vercel 1h + 本机 30m 叠加）' : 'Last 6h (OR 30m + Vercel 1h + local 30m)'
                        : r === '24h'
                          ? isZh ? '近 24 小时（OpenRouter 30m + Vercel 1h + 本机 30m 叠加）' : 'Last 24h (OR 30m + Vercel 1h + local 30m)'
                          : isZh ? '近 7 天日均趋势（OpenRouter 7d + 本机每日实测）' : 'Last 7d daily trend (OpenRouter 7d + local daily)'
                }
                className={`px-1.5 py-[1.5px] rounded-full font-hud-mono text-[9px] transition-colors ${
                  disabled
                    ? 'opacity-35 cursor-not-allowed text-hud-muted'
                    : isActive
                      ? 'bg-hud-card text-hud-fg font-semibold shadow-sm cursor-pointer'
                      : 'text-hud-muted hover:text-hud-fg cursor-pointer'
                }`}
              >
                {r}
              </button>
            );
          })}
        </div>
      </div>

      {/* Row 2: Model selector pills + source/local/provider overlay controls */}
      {models.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-1 min-w-0">
            {models.map((m, mi) => {
              const isSel = activeFamilies.includes(m.family);
              const color = stableGeminiModelColor(m.family, mi);
              return (
                <button
                  key={m.family}
                  type="button"
                  onClick={() => toggleFamily(m.family)}
                  onDblClick={() => focusSingleModel(m.family)}
                  className={`inline-flex items-center gap-1 px-1.5 py-[2px] rounded-full border font-hud text-[9.5px] cursor-pointer transition-colors ${
                    isSel
                      ? 'bg-hud-card text-hud-fg font-semibold'
                      : 'bg-hud-fill/60 border-transparent text-hud-muted hover:text-hud-fg'
                  }`}
                  style={isSel ? { borderColor: `color-mix(in srgb, ${color} 55%, transparent)` } : undefined}
                  data-tip={
                    isZh
                      ? `单击叠加/取消 ${m.label} 折线；双击独显该模型（可开 OR 节点拆解）`
                      : `Click to toggle ${m.label}; double-click to solo (enables OR provider split)`
                  }
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ background: color, opacity: isSel ? 1 : 0.35 }}
                  />
                  <span>{shortGlobalModelName(m.label)}</span>
                </button>
              );
            })}
            {models.length > 1 && activeFamilies.length < models.length && (
              <button
                type="button"
                className="px-1.5 py-[1.5px] rounded font-hud text-[9px] text-hud-muted hover:text-hud-fg cursor-pointer"
                onClick={() => setSelectedFamilies(models.map((m) => m.family))}
              >
                {isZh ? '全选' : 'All'}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1 shrink-0">
            <button
              type="button"
              disabled={!vercelSupportedForView || !chartData.hasVercelData}
              onClick={() => setShowVercel((v) => !v)}
              data-tip={vercelDisabledTip}
              className={`inline-flex items-center gap-1 px-1.5 py-[2px] rounded-full border font-hud-mono text-[9px] transition-colors ${
                !vercelSupportedForView || !chartData.hasVercelData
                  ? 'opacity-45 bg-hud-fill border-transparent text-hud-muted cursor-not-allowed'
                  : showVercel
                    ? 'bg-tint-accent border-tint-accent-border text-hud-accent-ink font-semibold cursor-pointer'
                    : 'bg-hud-fill border-transparent text-hud-muted hover:text-hud-fg cursor-pointer'
              }`}
            >
              <span
                className="w-1.5 h-1.5 shrink-0 rotate-45 border border-current"
                style={{ background: showVercel && vercelSupportedForView && chartData.hasVercelData ? 'currentColor' : 'transparent' }}
              />
              <span>+ VC 1h</span>
            </button>

            {hasAnyLocalCurve && (
              <button
                type="button"
                onClick={() => setShowLocalOverlay((v) => !v)}
                className={`inline-flex items-center gap-1 px-1.5 py-[2px] rounded-full border font-hud text-[9.5px] cursor-pointer transition-colors ${
                  showLocalOverlay
                    ? 'bg-hud-card border-hud-fg/45 text-hud-fg font-semibold'
                    : 'bg-hud-fill border-transparent text-hud-muted hover:text-hud-fg'
                }`}
                data-tip={
                  chartData.isIntraday
                    ? isZh
                      ? `叠加/隐藏你本机在 ${chartData.effectiveRange} 内的实测点（空心环大小代表样本量；n<3 仅标淡点不连线）`
                      : `Toggle your local ${chartData.effectiveRange} overlay (hollow ring size = calls; n<3 unlinked)`
                    : isZh
                      ? '叠加/隐藏你本机 7 天每日实测曲线（虚线空心环）'
                      : 'Toggle your local 7d daily curve (dashed hollow rings)'
                }
              >
                <span
                  className="w-1.5 h-1.5 rounded-full border border-hud-fg shrink-0"
                  style={{ background: showLocalOverlay ? 'var(--hud-card)' : 'transparent' }}
                />
                <span>{isZh ? '叠加本机' : 'Mine'}</span>
              </button>
            )}

            {showLocalOverlay && hasMatchedLocalCtx && (
              <button
                type="button"
                onClick={() => setMatchLocalCtx((v) => !v)}
                className={`px-1.5 py-[2px] rounded-full border font-hud-mono text-[9px] cursor-pointer transition-colors ${
                  matchLocalCtx
                    ? 'bg-tint-think border-seg-think/50 text-seg-think font-semibold'
                    : 'bg-hud-fill border-transparent text-hud-muted hover:text-hud-fg'
                }`}
                data-tip={
                  isZh
                    ? '仅筛选本机 <100k 上下文样本与 OpenRouter 大盘（均值 46k–80k）做同量级公平对比'
                    : 'Filter local curve to <100k prompt context for apples-to-apples comparison vs OpenRouter'
                }
              >
                {isZh ? '同量级' : '<100k'}
              </button>
            )}

            {singleSelectedModel && canSplitProviders && (
              <button
                type="button"
                onClick={() => setSplitProviders((v) => !v)}
                className={`px-1.5 py-[2px] rounded-full border font-hud text-[9.5px] cursor-pointer transition-colors ${
                  effectiveSplit
                    ? 'bg-tint-accent border-tint-accent-border text-hud-accent-ink font-semibold'
                    : 'bg-hud-fill border-transparent text-hud-muted hover:text-hud-fg'
                }`}
                data-tip={
                  isZh
                    ? '将当前单模型拆分为 OpenRouter 各上游节点（Google Vertex vs AI Studio）对比'
                    : 'Split single model into OpenRouter upstream providers (Google Vertex vs AI Studio)'
                }
              >
                {isZh ? 'OR 节点' : 'Providers'}
              </button>
            )}
          </div>
        </div>
      )}

      {chartData.fallbackReason === 'no_intraday' && (
        <div className="px-2 py-1 rounded bg-tint-warn/70 border border-hud-warn/25 font-hud text-[9.5px] text-hud-warn leading-[1.35]">
          {isZh
            ? '实时 5m 缓存暂不可用，当前已自动展示 7d 日线。'
            : 'Intraday 5m cache unavailable — automatically showing the 7d daily curve.'}
        </div>
      )}

      {summaryCells.length > 0 && (
        <div className={`grid gap-1.5 ${isNarrow ? 'grid-cols-2' : 'grid-cols-4'}`}>
          {summaryCells.map((c, idx) => (
            <div key={idx} className="trend-stat-cell flex flex-col gap-px min-w-0 px-2 py-[5px] rounded-lg tabular-nums">
              <span className="trend-stat-label font-hud font-semibold text-hud-muted truncate">{c.k}</span>
              <span className={`trend-stat-val font-hud-mono font-bold leading-tight truncate ${c.tone}`}>{c.v}</span>
              <span className="font-hud text-[8.5px] text-hud-muted truncate">{c.sub}</span>
            </div>
          ))}
        </div>
      )}

      <div ref={boxRef} className="relative w-full min-w-0 select-none">
        {!hasTimeSeries ? (
          <div className="l2-well px-3 py-5 text-center font-hud text-[10.5px] text-hud-muted leading-[1.45]">
            {geminiPulse?.loading
              ? isZh ? '正在同步 Gemini 大盘历史折线…' : 'Syncing Gemini Pulse historical curves…'
              : isZh
                ? '暂无历史折线缓存，请点击右上角刷新按钮同步最新曲线。'
                : 'No historical curves cached yet. Click Refresh above to sync latest curves.'}
          </div>
        ) : (
          <svg
            className="trend-main-svg block w-full overflow-visible focus:outline-none focus-visible:ring-1 focus-visible:ring-hud-accent rounded-sm"
            style={{ height: `${svgH}px` }}
            viewBox={`0 0 ${svgW} ${svgH}`}
            tabIndex={0}
            role="img"
            aria-label={isZh ? 'Gemini 全局大盘趋势图' : 'Gemini Global Pulse trend chart'}
            onPointerMove={handlePointerMove}
            onPointerLeave={() => setHoverTargetMs(null)}
            onKeyDown={(e) => {
              if (!sortedUniqueTs.length) return;
              const curIdx =
                hoverTargetMs === null
                  ? -1
                  : sortedUniqueTs.reduce(
                      (best, ts, i) =>
                        Math.abs(ts - hoverTargetMs) < Math.abs(sortedUniqueTs[best] - hoverTargetMs) ? i : best,
                      0,
                    );
              if (e.key === 'ArrowRight') {
                e.preventDefault();
                const nextIdx = curIdx < 0 ? 0 : Math.min(sortedUniqueTs.length - 1, curIdx + 1);
                setHoverTargetMs(sortedUniqueTs[nextIdx]);
              } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                const prevIdx = curIdx < 0 ? sortedUniqueTs.length - 1 : Math.max(0, curIdx - 1);
                setHoverTargetMs(sortedUniqueTs[prevIdx]);
              } else if (e.key === 'Escape') {
                setHoverTargetMs(null);
              }
            }}
          >
            {yTickVals.map((tv, gi) => {
              const gy = toY(tv);
              return (
                <g key={`g-grid-${gi}`}>
                  <line
                    x1={padLeft}
                    y1={gy.toFixed(1)}
                    x2={(padLeft + plotW).toFixed(1)}
                    y2={gy.toFixed(1)}
                    stroke="var(--hud-fg)"
                    stroke-width="1"
                    stroke-dasharray={gi === 2 ? undefined : '2 3'}
                    opacity={gi === 2 ? 0.14 : 0.07}
                  />
                  <text
                    x={(padLeft - 6).toFixed(1)}
                    y={(gy + 3).toFixed(1)}
                    text-anchor="end"
                    className="trend-axis-label"
                  >
                    {yTickLabels[gi]}
                  </text>
                </g>
              );
            })}

            {chartData.series.map((s) => {
              const segs = seriesPaths.get(s.id) || [];
              const isVercel = s.source === 'vercel';
              const isLocal = Boolean(s.isLocal);
              const hovRow = hoverInfo?.rows.find((r) => r.id === s.id);
              return (
                <g key={`gline-${s.id}`}>
                  {segs.map((d, si) => (
                    <path
                      key={`seg-${s.id}-${si}`}
                      d={d}
                      fill="none"
                      stroke={s.color}
                      stroke-width={isLocal ? '1.85' : isVercel ? '1.55' : '1.8'}
                      stroke-dasharray={isLocal ? '4.5 3' : s.dashed ? '4 2.5' : undefined}
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      opacity={isLocal ? '0.92' : isVercel ? '0.82' : '0.92'}
                    />
                  ))}
                  {s.points.map((pt, pi) => {
                    const isLast = pi === s.points.length - 1;
                    const isHov = hovRow?.tsMs === pt.tsMs;
                    const denseHide = !isLocal && chartData.isIntraday && s.points.length > 24 && !isLast && !isHov;
                    if (denseHide) return null;

                    const cx = toX(pt.tsMs);
                    const isClampedHigh = isLocal && pt.val > yMax;
                    const cy = isClampedHigh ? padTop + 2 : toY(pt.val);

                    if (isVercel) {
                      const half = isHov ? 3.5 : isLast ? 2.9 : 2.2;
                      return (
                        <rect
                          key={`gpt-${s.id}-${pt.tsMs}`}
                          x={(cx - half).toFixed(1)}
                          y={(cy - half).toFixed(1)}
                          width={(half * 2).toFixed(1)}
                          height={(half * 2).toFixed(1)}
                          transform={`rotate(45 ${cx.toFixed(1)} ${cy.toFixed(1)})`}
                          fill={s.color}
                          stroke="var(--hud-card)"
                          stroke-width="1"
                        />
                      );
                    }

                    if (isLocal) {
                      const calls = pt.calls || 1;
                      const baseR = pt.lowSample ? 2.1 : clampNum(2.4 + Math.log2(calls) * 0.42, 2.6, 4.2);
                      const r = isHov ? baseR + 1.1 : baseR;
                      return (
                        <g key={`gpt-${s.id}-${pt.tsMs}`} opacity={pt.lowSample && !isHov ? 0.62 : 1}>
                          <circle
                            cx={cx.toFixed(1)}
                            cy={cy.toFixed(1)}
                            r={r.toFixed(1)}
                            fill="var(--hud-card)"
                            stroke={s.color}
                            stroke-width={pt.lowSample ? '1.2' : '1.65'}
                            stroke-dasharray={pt.lowSample ? '1.8 1.4' : undefined}
                          />
                          {isClampedHigh && (
                            <text
                              x={cx.toFixed(1)}
                              y={(padTop - 3).toFixed(1)}
                              text-anchor="middle"
                              className="trend-axis-label"
                              style={{ fill: 'var(--hud-warn)', fontSize: '8.5px', fontWeight: 700 }}
                            >
                              ↑
                            </text>
                          )}
                        </g>
                      );
                    }

                    return (
                      <circle
                        key={`gpt-${s.id}-${pt.tsMs}`}
                        cx={cx.toFixed(1)}
                        cy={cy.toFixed(1)}
                        r={isHov ? 4 : isLast ? 3.2 : 1.9}
                        fill={s.color}
                        stroke="var(--hud-card)"
                        stroke-width="1.1"
                      />
                    );
                  })}
                </g>
              );
            })}

            {xTicks.map((tk, ti) => (
              <text
                key={`gxt-${ti}`}
                x={toX(tk.tsMs).toFixed(1)}
                y={(svgH - 4).toFixed(1)}
                text-anchor={tk.anchor}
                className="trend-axis-label"
              >
                {tk.label}
              </text>
            ))}

            {hoverInfo && (
              <line
                className="trend-crosshair-line"
                x1={hoverX.toFixed(1)}
                y1={padTop}
                x2={hoverX.toFixed(1)}
                y2={yBase.toFixed(1)}
              />
            )}
          </svg>
        )}

        {hasTimeSeries && hoverInfo && (
          <div
            className="trend-popover pointer-events-none absolute top-1 z-20 rounded-lg border px-2 py-1.5 flex flex-col gap-1"
            style={{ left: `${popoverLeftPx}px`, width: `${popW}px` }}
          >
            <div className="flex items-center justify-between gap-2 font-hud-mono text-[9.5px] font-semibold text-hud-muted border-b border-hud-hairline pb-0.5">
              <span>{fmtPulseTimeLabel(hoverInfo.anchorMs, chartData.isIntraday, isNarrow)}</span>
              <span>{fmtPulseHoverHeader(metric, chartData.isIntraday, isZh)}</span>
            </div>
            {hoverInfo.rows.map((row, ri) => (
              <div key={row.id} className="flex items-center justify-between gap-1.5 font-hud-mono text-[10px] tabular-nums">
                <span className="inline-flex items-center gap-1.5 min-w-0 font-hud text-hud-fg/90">
                  {row.source === 'vercel' ? (
                    <span
                      className="w-1.5 h-1.5 rotate-45 shrink-0"
                      style={{ background: row.color }}
                    />
                  ) : row.isLocal ? (
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ background: 'var(--hud-card)', border: `1.5px solid ${row.color}` }}
                    />
                  ) : (
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ background: row.color }}
                    />
                  )}
                  <span className={`truncate ${row.isLocal ? 'font-semibold text-hud-fg' : ''}`}>{row.label}</span>
                  <span className="px-1 py-[0.5px] rounded bg-hud-fill font-hud-mono text-[8px] text-hud-muted shrink-0">
                    {row.sourceTag}
                    {row.calls != null ? ` · n=${row.calls}` : ''}
                  </span>
                </span>
                <span className={`font-semibold shrink-0 ${ri === 0 && hoverInfo.rows.length > 1 ? 'text-hud-ok' : 'text-hud-fg'}`}>
                  {fmtPulseMetricVal(row.val, metric)}
                </span>
              </div>
            ))}
            {hoverInfo.rows.some((r) => r.lowSample) && (
              <div className="font-hud text-[8.5px] text-hud-muted pt-0.5 border-t border-hud-hairline">
                {isZh ? '虚框空心点为本机样本较少（n<3），仅标点不连线。' : 'Dashed hollow dot indicates low local sample (n<3), unlinked.'}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Honest stroke legend + context length disclosure */}
      <div className="flex items-center justify-between gap-2 font-hud text-[9px] text-hud-muted">
        <span className="truncate">
          {(() => {
            const gCtx = focusModel?.avgPromptTokens ? `${Math.round(focusModel.avgPromptTokens / 1000)}k` : '';
            const lCtx = focusModel?.local?.avgCtxTokens ? `${Math.round(focusModel.local.avgCtxTokens / 1000)}k` : '';
            const ctxNote =
              gCtx && lCtx
                ? isZh
                  ? ` · 均ctx: 大盘 ${gCtx} vs 本机 ${lCtx}`
                  : ` · avg ctx: glb ${gCtx} vs mine ${lCtx}`
                : gCtx
                  ? isZh
                    ? ` · 大盘均ctx ${gCtx}`
                    : ` · glb avg ${gCtx}`
                  : '';
            const base = effectiveSplit
              ? isZh
                ? `${singleSelectedModel?.label} OpenRouter 上游节点拆解`
                : `${singleSelectedModel?.label} OpenRouter provider split`
              : isZh
                ? '实线 OpenRouter · 虚线菱形 Vercel 1h · 空心环 本机实测'
                : 'Solid: OpenRouter · Dashed diamond: Vercel 1h · Hollow ring: Mine';
            return `${base}${ctxNote}`;
          })()}
        </span>
        {geminiPulse?.fetchedAtMs ? (
          <span className="font-hud-mono shrink-0">{fmtClock(geminiPulse.fetchedAtMs)}</span>
        ) : null}
      </div>
    </div>
  );
}

export const GlobalTrendView = memo(GlobalTrendViewImpl);
