import { memo } from 'preact/compat';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  buildPulseChartData,
  buildSegmentedSvgPaths,
  clampNum,
  findNearestHoverRows,
  fmtPulseAxisTick,
  fmtPulseMetricVal,
  fmtPulseTimeLabel,
  type PulseRange,
} from '../../../../plugin/sidecars/hud_panel/lib/pulse-chart-core.ts';
import { useElementWidth } from '../../hooks/useElementWidth';
import type { GeminiModelGlobalPulse, GeminiPulseSnapshot, Lang } from '../../types/telemetry';
import {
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
  focusReq?: { family: string; seq: number } | null;
  onFocusFamilyChange?: (family: string | null) => void;
  lang: Lang;
}

function GlobalTrendViewImpl({
  geminiPulse,
  metric,
  onSelectMetric,
  focusReq,
  onFocusFamilyChange,
  lang,
}: GlobalTrendViewProps) {
  const isZh = lang === 'zh';
  const models = geminiPulse?.available ? geminiPulse.models : EMPTY_MODELS;
  const [svgW, setBoxWidthEl] = useElementWidth(360);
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
  const [showLocalInMulti, setShowLocalInMulti] = useState<boolean>(false);
  const [selectedFamilies, setSelectedFamilies] = useState<string[] | null>(() =>
    focusReq?.family ? [focusReq.family] : null,
  );
  const [hoverTargetMs, setHoverTargetMs] = useState<number | null>(null);
  const lastFocusSeqRef = useRef<number>(focusReq?.seq || 0);

  // Only apply imperative row-click soloing when seq actually advances — never reset multi-select on snapshot poll
  useEffect(() => {
    if (!focusReq || focusReq.seq === lastFocusSeqRef.current) return;
    if (models.some((m) => m.family === focusReq.family)) {
      lastFocusSeqRef.current = focusReq.seq;
      setSelectedFamilies([focusReq.family]);
      setHoverTargetMs(null);
    }
  }, [focusReq, models]);

  const setRange = useCallback((next: PulseRange) => {
    setRangeState(next);
    setHoverTargetMs(null);
    try {
      localStorage.setItem(RANGE_STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  }, []);

  // Default to the single active Gemini model so the narrow sidebar plots at most 3 clean lines (OR + Vercel + Mine)
  const defaultFamilies = useMemo(() => {
    if (!models.length) return [];
    const active = geminiPulse?.activeFamily || '';
    if (active && models.some((m) => m.family === active)) return [active];
    return [models[0].family];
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
    const cur = activeFamilies;
    const next = cur.includes(fam)
      ? (cur.length > 1 ? cur.filter((x) => x !== fam) : cur)
      : [...cur, fam];
    setSelectedFamilies(next);
    if (next.length > 1) setSplitProviders(false);
    if (onFocusFamilyChange) {
      onFocusFamilyChange(next.length === 1 ? next[0] : null);
    }
  };

  const soloFamily = (fam: string) => {
    setSelectedFamilies([fam]);
    if (onFocusFamilyChange) onFocusFamilyChange(fam);
  };

  const focusModel: GeminiModelGlobalPulse | null =
    (activeFamilies.length === 1 ? models.find((m) => m.family === activeFamilies[0]) : null) ||
    models.find((m) => m.family === geminiPulse?.activeFamily && activeFamilies.includes(m.family)) ||
    models.find((m) => activeFamilies.includes(m.family)) ||
    models[0] ||
    null;

  const isRequestedIntraday = range !== '7d';

  const isSingleModel = activeFamilies.length <= 1;

  // Resolve the exact selected model whose local calls can be plotted (mirrors pulse-chart-core.ts)
  const localOverlayModel = useMemo<GeminiModelGlobalPulse | null>(() => {
    if (metric === 'uptime') return null;
    const hasLocalInRange = (m: GeminiModelGlobalPulse) =>
      isRequestedIntraday
        ? (m.local?.calls24h || 0) > 0 &&
          ((m.local?.intraday24h?.length || 0) > 0 || (m.local?.intraday5m2h?.length || 0) > 0)
        : (m.local?.daily7d?.length || 0) > 0;

    const selected = models.filter((m) => activeFamilies.includes(m.family));
    if (selected.length === 1) return hasLocalInRange(selected[0]) ? selected[0] : null;
    const preferred = focusModel && selected.some((m) => m.family === focusModel.family) ? focusModel : null;
    if (preferred && hasLocalInRange(preferred)) return preferred;
    return selected.find(hasLocalInRange) || null;
  }, [metric, isRequestedIntraday, models, activeFamilies, focusModel]);

  const effectiveShowLocal = Boolean(
    localOverlayModel && (isSingleModel ? showLocalOverlay : showLocalInMulti),
  );

  const vercelSupported = metric === 'ttft' || metric === 'uptime';

  // Single-model OpenRouter provider split (Vertex vs AI Studio): only offered when >= 2 providers exist
  const canSplitProviders = useMemo(() => {
    if (activeFamilies.length !== 1 || metric === 'uptime' || !focusModel?.series) return false;
    const provs = new Set<string>();
    if (isRequestedIntraday) {
      for (const b of focusModel.series.intraday30m || []) {
        for (const k of Object.keys(b.byProvider || {})) provs.add(k);
      }
    } else {
      const arr =
        metric === 'ttft'
          ? focusModel.series.ttft7d
          : metric === 'tps'
            ? focusModel.series.tps7d
            : focusModel.series.cache7d;
      for (const pt of arr || []) {
        for (const k of Object.keys(pt.byProvider || {})) provs.add(k);
      }
    }
    return provs.size >= 2;
  }, [activeFamilies.length, metric, focusModel, isRequestedIntraday]);

  const effectiveSplitProviders = splitProviders && canSplitProviders;

  // Always plot all local buckets by default in single-model view; default OFF in multi-model comparison to keep curves clean
  const chartData = useMemo(
    () =>
      buildPulseChartData({
        models,
        selectedFamilies: activeFamilies,
        metric,
        range,
        showVercel: showVercel && vercelSupported && !effectiveSplitProviders,
        splitProviders: effectiveSplitProviders,
        showLocal: effectiveShowLocal,
        matchLocalCtx: false,
        localFocusFamily: localOverlayModel?.family || focusModel?.family,
        colorMode: 'token',
        isZh,
      }),
    [
      models,
      activeFamilies,
      metric,
      range,
      showVercel,
      vercelSupported,
      effectiveSplitProviders,
      effectiveShowLocal,
      localOverlayModel?.family,
      focusModel?.family,
      isZh,
    ],
  );

  const vercelDisabledTip = metric === 'tps'
    ? isZh ? 'Vercel 与 OpenRouter 吐字速率口径不同，不在同轴对比 TPS' : 'Vercel TPS uses a different throughput metric; omitted on TPS'
    : metric === 'cache'
      ? isZh ? 'Vercel AI Gateway 不暴露缓存命中率' : 'Vercel AI Gateway does not expose cache hit %'
      : !chartData.hasVercelData
        ? !chartData.isIntraday
          ? isZh ? '当前模型暂无 Vercel 7d 日线数据' : 'No Vercel 7d daily data available yet'
          : isZh ? '当前窗口尚未采集到 Vercel 旁证数据' : 'No Vercel data captured in this window yet'
        : !chartData.isIntraday
          ? isZh ? '叠加/隐藏 Vercel AI Gateway 7d 日均旁证（同色虚线 + 菱形）' : 'Toggle Vercel AI Gateway 7d daily cross-check (dashed diamond)'
          : metric === 'uptime'
            ? isZh ? '叠加/隐藏 Vercel 15m 实时可用率旁证（同色虚线 + 菱形）' : 'Toggle Vercel 15m rolling uptime cross-check (dashed diamond)'
            : chartData.effectiveRange === '2h'
              ? isZh ? '叠加/隐藏 Vercel 1h 整点参考虚线（Vercel 首字按整点小时聚合）' : 'Toggle Vercel 1h hourly reference line (Vercel TTFT updates hourly)'
              : isZh ? '叠加/隐藏 Vercel 1h 整点阶梯旁证（同色阶梯虚线 + 菱形）' : 'Toggle Vercel 1h hourly step cross-check (stepped dashed diamond)';

  const hasTimeSeries = chartData.series.some((s) => s.points.length >= 1);
  const isNarrow = svgW < 340;
  const svgH = isNarrow ? 152 : 168;
  const padTop = 14;
  const padBottom = 20;
  const padRight = 10;

  const { yMin, yMax } = chartData;
  const yTickVals = [yMax, (yMax + yMin) * 0.5, yMin];
  const yTickLabels = yTickVals.map((v) => fmtPulseAxisTick(v, metric));
  const maxYChars = yTickLabels.reduce((a, b) => Math.max(a, b.length), 2);
  const padLeft = Math.max(isNarrow ? 30 : 34, Math.ceil(maxYChars * 5.8) + 8);
  const plotW = Math.max(60, svgW - padLeft - padRight);
  const chartH = Math.max(64, svgH - padTop - padBottom);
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
      map.set(
        s.id,
        buildSegmentedSvgPaths(s.points, s.maxConnectGapMs, toX, toY, padTop, yBase, s.stepped ? 'step' : 'monotone'),
      );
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

  const hoverInfo = useMemo(() => {
    if (hoverTargetMs === null || !chartData.series.length) return null;
    const res = findNearestHoverRows(chartData.series, hoverTargetMs, chartData.isIntraday, metric);
    return res.rows.length > 0 ? res : null;
  }, [hoverTargetMs, chartData.series, chartData.isIntraday, metric]);

  const hoverX = hoverInfo ? toX(hoverInfo.anchorMs) : 0;

  // Fixed readout below chart: displays hovered point or latest values without ever obscuring the SVG
  const readoutItems = useMemo(() => {
    const fmtRowLabel = (id: string, source: string, isLocal: boolean | undefined, fullLabel: string) => {
      if (id.startsWith('or-prov:')) return fullLabel;
      if (!isSingleModel) return fullLabel;
      if (source === 'vercel') return 'Vercel';
      if (isLocal) return isZh ? '本机' : 'Mine';
      return 'OpenRouter';
    };
    if (hoverInfo) {
      return {
        clock: fmtPulseTimeLabel(hoverInfo.anchorMs, chartData.isIntraday, true),
        rows: hoverInfo.rows.map((r) => ({
          id: r.id,
          label: fmtRowLabel(r.id, r.source, r.isLocal, r.label),
          val: fmtPulseMetricVal(r.val, metric),
          sub: r.calls != null ? `n=${r.calls}` : r.sourceTag,
          color: r.color,
          source: r.source,
          isLocal: r.isLocal,
        })),
      };
    }
    return {
      clock: chartData.maxMs > 0 ? fmtPulseTimeLabel(chartData.maxMs, chartData.isIntraday, true) : '',
      rows: chartData.series.map((s) => ({
        id: s.id,
        label: fmtRowLabel(s.id, s.source, s.isLocal, s.label),
        val: fmtPulseMetricVal(s.latestVal, metric),
        sub: s.sourceTag,
        color: s.color,
        source: s.source,
        isLocal: s.isLocal,
      })),
    };
  }, [hoverInfo, chartData.series, chartData.maxMs, chartData.isIntraday, metric, isZh, isSingleModel]);

  const xTicks = useMemo(() => {
    if (chartData.minMs <= 0 || chartData.maxMs <= 0) return [];
    if (timeSpan <= 0) {
      return [{ tsMs: chartData.minMs, label: fmtPulseTimeLabel(chartData.minMs, chartData.isIntraday, true), anchor: 'middle' as const }];
    }
    const midMs = Math.round((chartData.minMs + chartData.maxMs) / 2);
    return [
      { tsMs: chartData.minMs, label: fmtPulseTimeLabel(chartData.minMs, chartData.isIntraday, true), anchor: 'start' as const },
      { tsMs: midMs, label: fmtPulseTimeLabel(midMs, chartData.isIntraday, true), anchor: 'middle' as const },
      { tsMs: chartData.maxMs, label: fmtPulseTimeLabel(chartData.maxMs, chartData.isIntraday, true), anchor: 'end' as const },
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

  return (
    <div className="flex flex-col gap-2 min-w-0">
      {/* Row 1: Compact Metric tabs + unified 2h/6h/24h/7d range */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
        <div className="metric-tabs" role="tablist" aria-label={isZh ? '全局指标' : 'Global metric'}>
          {(['ttft', 'tps', 'cache', 'uptime'] as const).map((gm) => (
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
                : gm === 'tps'
                  ? isZh ? '速度' : 'TPS'
                  : gm === 'cache'
                    ? isZh ? '缓存' : 'Cache'
                    : isZh ? '可用率' : 'Up'}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-0.5 p-[2px] rounded-full bg-hud-fill" role="group" aria-label={isZh ? '时间范围' : 'Time range'}>
          {VALID_RANGES.map((r) => {
            const isActive = chartData.effectiveRange === r;
            return (
              <button
                key={r}
                type="button"
                onClick={() => setRange(r)}
                className={`px-1.5 py-[1.5px] rounded-full font-hud-mono text-[9px] cursor-pointer transition-colors ${
                  isActive
                    ? 'bg-hud-card text-hud-fg font-semibold shadow-sm'
                    : 'text-hud-muted hover:text-hud-fg'
                }`}
              >
                {r}
              </button>
            );
          })}
        </div>
      </div>

      {/* Row 2: Model pills + minimal source/local overlay toggles */}
      {models.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-1 min-w-0">
          <div className="flex flex-wrap items-center gap-1 min-w-0">
            {models.map((m, mi) => {
              const isSel = activeFamilies.includes(m.family);
              const color = stableGeminiModelColor(m.family, mi);
              return (
                <button
                  key={m.family}
                  type="button"
                  onClick={() => toggleFamily(m.family)}
                  onDblClick={() => soloFamily(m.family)}
                  className={`inline-flex items-center gap-1 px-1.5 py-[1.5px] rounded-full border font-hud text-[9.5px] cursor-pointer transition-colors ${
                    isSel
                      ? 'bg-hud-card text-hud-fg font-semibold'
                      : 'bg-hud-fill/60 border-transparent text-hud-muted hover:text-hud-fg'
                  }`}
                  style={isSel ? { borderColor: `color-mix(in srgb, ${color} 55%, transparent)` } : undefined}
                  data-tip={isZh ? `单击叠加 ${m.label}；双击独显` : `Click to toggle ${m.label}; double-click to solo`}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ background: color, opacity: isSel ? 1 : 0.35 }}
                  />
                  <span>{shortGlobalModelName(m.label)}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {canSplitProviders && (
              <button
                type="button"
                onClick={() =>
                  setSplitProviders((v) => {
                    const next = !v;
                    if (next) setShowVercel(false);
                    return next;
                  })
                }
                data-tip={
                  isZh
                    ? '拆开 OpenRouter 上游线路对比（如 Google Vertex vs AI Studio），开启时隐藏 Vercel 虚线'
                    : 'Split OpenRouter by upstream provider (Vertex vs AI Studio); hides Vercel dashed line'
                }
                className={`inline-flex items-center gap-1 px-1.5 py-[1.5px] rounded-full border font-hud text-[9.5px] cursor-pointer transition-colors ${
                  effectiveSplitProviders
                    ? 'bg-tint-accent border-tint-accent-border text-hud-accent-ink font-semibold'
                    : 'bg-hud-fill border-transparent text-hud-muted hover:text-hud-fg'
                }`}
              >
                <span>{isZh ? '分线路' : 'Providers'}</span>
              </button>
            )}

            <button
              type="button"
              disabled={!vercelSupported || !chartData.hasVercelData}
              onClick={() =>
                setShowVercel((v) => {
                  const next = !v;
                  if (next) setSplitProviders(false);
                  return next;
                })
              }
              data-tip={vercelDisabledTip}
              className={`inline-flex items-center gap-1 px-1.5 py-[1.5px] rounded-full border font-hud-mono text-[9px] transition-colors ${
                !vercelSupported || !chartData.hasVercelData
                  ? 'opacity-40 bg-hud-fill border-transparent text-hud-muted cursor-not-allowed'
                  : showVercel && !effectiveSplitProviders
                    ? 'bg-tint-accent border-tint-accent-border text-hud-accent-ink font-semibold cursor-pointer'
                    : 'bg-hud-fill border-transparent text-hud-muted hover:text-hud-fg cursor-pointer'
              }`}
            >
              <span
                className="w-1.5 h-1.5 shrink-0 rotate-45 border border-current"
                style={{ background: showVercel && !effectiveSplitProviders && vercelSupported && chartData.hasVercelData ? 'currentColor' : 'transparent' }}
              />
              <span>Vercel</span>
            </button>

            {localOverlayModel && (
              <button
                type="button"
                onClick={() =>
                  isSingleModel
                    ? setShowLocalOverlay((v) => !v)
                    : setShowLocalInMulti((v) => !v)
                }
                className={`inline-flex items-center gap-1 px-1.5 py-[1.5px] rounded-full border font-hud text-[9.5px] cursor-pointer transition-colors ${
                  effectiveShowLocal
                    ? 'bg-hud-card border-hud-fg/45 text-hud-fg font-semibold'
                    : 'bg-hud-fill border-transparent text-hud-muted hover:text-hud-fg'
                }`}
                data-tip={
                  isSingleModel
                    ? isZh
                      ? `叠加/隐藏你这台电脑上的「${localOverlayModel.label}」本地实测曲线`
                      : `Toggle your local ${localOverlayModel.label} calls on this machine`
                    : isZh
                      ? `叠加/隐藏你本机的「${localOverlayModel.label}」实测曲线（多模型横向对比默认关闭，点击可手动叠加）`
                      : `Toggle your local ${localOverlayModel.label} curve (off by default when comparing multiple models)`
                }
              >
                <span
                  className="w-1.5 h-1.5 rounded-full border border-hud-fg shrink-0"
                  style={{ background: effectiveShowLocal ? 'var(--hud-card)' : 'transparent' }}
                />
                <span>
                  {isSingleModel
                    ? isZh ? '本机' : 'Mine'
                    : isZh
                      ? `本机·${shortGlobalModelName(localOverlayModel.label)}`
                      : `Mine·${shortGlobalModelName(localOverlayModel.label)}`}
                </span>
              </button>
            )}
          </div>
        </div>
      )}

      {chartData.fallbackReason === 'no_intraday' && (
        <div className="px-2 py-1 rounded bg-tint-warn/70 border border-hud-warn/25 font-hud text-[9.5px] text-hud-warn leading-[1.35]">
          {isZh ? '暂无 5m 盘中缓存，已自动显示 7d 日线。' : 'No 5m intraday cache yet — showing 7d daily.'}
        </div>
      )}

      {/* Clean unobstructed SVG canvas */}
      <div ref={boxRef} className="relative w-full min-w-0 select-none">
        {!hasTimeSeries ? (
          <div className="l2-well px-3 py-6 text-center font-hud text-[10.5px] text-hud-muted leading-[1.45]">
            {geminiPulse?.loading
              ? isZh ? '正在同步 Gemini 大盘折线…' : 'Syncing Gemini Pulse curves…'
              : isZh ? '暂无历史折线，点击右上角刷新同步。' : 'No curves cached yet. Click Refresh above.'}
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
                setHoverTargetMs(sortedUniqueTs[curIdx < 0 ? 0 : Math.min(sortedUniqueTs.length - 1, curIdx + 1)]);
              } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                setHoverTargetMs(sortedUniqueTs[curIdx < 0 ? sortedUniqueTs.length - 1 : Math.max(0, curIdx - 1)]);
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
              const isRef = Boolean(s.isReference);
              const hovRow = hoverInfo?.rows.find((r) => r.id === s.id);
              return (
                <g key={`gline-${s.id}`}>
                  {segs.map((d, si) => (
                    <path
                      key={`seg-${s.id}-${si}`}
                      d={d}
                      fill="none"
                      stroke={s.color}
                      stroke-width={isLocal ? '1.6' : isRef ? '1.3' : isVercel ? '1.5' : '1.9'}
                      stroke-dasharray={isLocal ? '1.5 2.8' : isRef ? '3 3.5' : isVercel ? '5 3' : undefined}
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      opacity={isLocal ? '0.9' : isRef ? '0.68' : isVercel ? '0.84' : '0.94'}
                    />
                  ))}
                  {s.points.map((pt, pi) => {
                    const isLast = pi === s.points.length - 1;
                    const isHov = hovRow?.tsMs === pt.tsMs;
                    const isStepTransition = Boolean(s.stepped && pi > 0 && pt.val !== s.points[pi - 1].val);
                    const denseHide = s.stepped
                      ? !isLast && !isHov && !isStepTransition
                      : !isLocal && chartData.isIntraday && s.points.length > 24 && !isLast && !isHov;
                    if (denseHide) return null;

                    const cx = toX(pt.tsMs);
                    const isClampedHigh = (isLocal || isVercel) && pt.val > yMax;
                    const cy = isClampedHigh ? padTop + 2 : toY(pt.val);

                    if (isVercel) {
                      const half = isHov ? 3.5 : isLast ? 2.9 : 2.1;
                      return (
                        <g key={`gpt-${s.id}-${pt.tsMs}`}>
                          <rect
                            x={(cx - half).toFixed(1)}
                            y={(cy - half).toFixed(1)}
                            width={(half * 2).toFixed(1)}
                            height={(half * 2).toFixed(1)}
                            transform={`rotate(45 ${cx.toFixed(1)} ${cy.toFixed(1)})`}
                            fill={s.color}
                            stroke="var(--hud-card)"
                            stroke-width="1"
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

                    if (isLocal) {
                      const calls = pt.calls || 1;
                      const baseR = pt.lowSample ? 2.2 : clampNum(2.7 + Math.log2(calls) * 0.42, 2.8, 4.4);
                      const r = isHov ? baseR + 1.1 : baseR;
                      return (
                        <g key={`gpt-${s.id}-${pt.tsMs}`} opacity={pt.lowSample && !isHov ? 0.62 : 1}>
                          <circle
                            cx={cx.toFixed(1)}
                            cy={cy.toFixed(1)}
                            r={r.toFixed(1)}
                            fill="var(--hud-card)"
                            stroke={s.color}
                            stroke-width={pt.lowSample ? '1.2' : '1.75'}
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
      </div>

      {/* Fixed bottom readout strip (replaces floating popover + redundant text legend to preserve vertical budget) */}
      {hasTimeSeries && readoutItems.rows.length > 0 && (
        <div
          className="l2-well px-2 py-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-hud-mono text-[10px] tabular-nums"
          data-tip={
            isZh
              ? '实线圆点 OpenRouter · 虚线菱形 Vercel（首字 1h桶阶梯 / 可用率 15m / 7d日均） · 点线空心环 本机实测'
              : 'Solid dot OpenRouter · Dashed diamond Vercel (1h step TTFT / 15m uptime / 7d daily) · Dotted hollow ring Mine'
          }
        >
          {readoutItems.clock && (
            <span className="text-[9.5px] font-semibold text-hud-muted shrink-0">
              {readoutItems.clock}
            </span>
          )}
          {readoutItems.rows.map((row) => (
            <span key={row.id} className="inline-flex items-center gap-1 min-w-0">
              {row.source === 'vercel' ? (
                <span className="w-1.5 h-1.5 rotate-45 shrink-0" style={{ background: row.color }} />
              ) : row.isLocal ? (
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ background: 'var(--hud-card)', border: `1.5px solid ${row.color}` }}
                />
              ) : (
                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: row.color }} />
              )}
              <span className="font-hud text-[9.5px] text-hud-muted truncate">{row.label}</span>
              <span className="font-semibold text-hud-fg">{row.val}</span>
              {row.sub && <span className="text-[8.5px] text-hud-muted">({row.sub})</span>}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export const GlobalTrendView = memo(GlobalTrendViewImpl);
