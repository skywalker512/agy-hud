import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  buildPulseChartData,
  buildSegmentedSvgPaths,
  clampNum,
  findNearestHoverRows,
  fmtPulseAxisTick,
  fmtPulseHoverHeader,
  fmtPulseMetricVal,
  fmtPulseTimeLabel,
  type PulseChartMetric,
  type PulseRange,
} from '../../../plugin/sidecars/hud_panel/lib/pulse-chart-core.ts';
import type { Locale } from '../i18n/content';
import type { PulseModelData } from './pulseApi';

export type { PulseChartMetric, PulseRange };

interface PulseChartProps {
  models: PulseModelData[];
  selectedFamilies: string[];
  metric: PulseChartMetric;
  range: PulseRange;
  showVercel: boolean;
  splitProviders: boolean;
  locale: Locale;
  height?: number;
  error?: string | null;
  onRetry?: () => void;
}

export function PulseChart({
  models,
  selectedFamilies,
  metric,
  range,
  showVercel,
  splitProviders,
  locale,
  height = 312,
  error,
  onRetry,
}: PulseChartProps) {
  const isZh = locale === 'zh';
  const boxRef = useRef<HTMLDivElement>(null);
  const [svgW, setSvgW] = useState(720);
  const [hoverMs, setHoverMs] = useState<number | null>(null);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    if (el.clientWidth > 0) setSvgW(Math.max(300, Math.round(el.clientWidth)));
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width || el.clientWidth;
      if (w > 0) setSvgW(Math.max(300, Math.round(w)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const chart = useMemo(
    () =>
      buildPulseChartData({
        models,
        selectedFamilies,
        metric,
        range,
        showVercel,
        splitProviders,
        colorMode: 'hex',
        isZh,
      }),
    [models, selectedFamilies, metric, range, showVercel, splitProviders, isZh],
  );

  const { series, isIntraday, minMs, maxMs, yMin, yMax, fallbackReason } = chart;
  const hasPlot = series.length > 0 && maxMs > minMs;

  const svgH = height;
  const padTop = 18;
  const padBottom = 30;
  const padLeft = 46;
  const showEndpointLabels = svgW >= 540 && series.length <= 8;
  const padRight = showEndpointLabels ? 128 : 18;
  const plotW = Math.max(120, svgW - padLeft - padRight);
  const chartH = svgH - padTop - padBottom;
  const yBase = padTop + chartH;

  const yTicks = [yMax, yMin + (yMax - yMin) * 0.67, yMin + (yMax - yMin) * 0.33, yMin];
  const valY = (v: number) => padTop + chartH - clampNum((v - yMin) / Math.max(0.001, yMax - yMin), 0, 1) * chartH;
  const timeX = (ts: number) =>
    maxMs <= minMs ? padLeft + plotW / 2 : padLeft + clampNum((ts - minMs) / (maxMs - minMs), 0, 1) * plotW;

  const xTickTimes = useMemo(() => {
    if (!hasPlot) return [];
    const span = maxMs - minMs;
    return [minMs, minMs + span * 0.25, minMs + span * 0.5, minMs + span * 0.75, maxMs];
  }, [hasPlot, minMs, maxMs]);

  // Distinct timestamps for keyboard Left/Right stepping
  const allTimestamps = useMemo(() => {
    const set = new Set<number>();
    for (const s of series) {
      for (const pt of s.points) set.add(pt.tsMs);
    }
    return [...set].sort((a, b) => a - b);
  }, [series]);

  // De-overlap right-edge endpoint labels (keep concise so text stays strictly within padRight)
  const endLabels = useMemo(() => {
    if (!showEndpointLabels || !hasPlot) return [];
    const items = series
      .map((s) => ({
        id: s.id,
        label: s.source === 'vercel' ? `V·${s.label.replace(/^Vercel\s*·\s*/i, '')}` : s.label,
        valText: fmtPulseMetricVal(s.latestVal, metric),
        color: s.color,
        dashed: s.dashed,
        y: valY(s.latestVal),
      }))
      .sort((a, b) => a.y - b.y);
    const minGap = 15;
    const minY = padTop + 8;
    const maxY = yBase - 4;
    for (let i = 1; i < items.length; i++) {
      if (items[i].y - items[i - 1].y < minGap) items[i].y = items[i - 1].y + minGap;
    }
    for (let i = items.length - 1; i >= 0; i--) {
      items[i].y = clampNum(items[i].y, minY, maxY);
      if (i < items.length - 1 && items[i + 1].y - items[i].y < minGap) {
        items[i].y = Math.max(minY, items[i + 1].y - minGap);
      }
    }
    // Final forward pass prevents top-edge pileup when multiple series cluster near yMax
    for (let i = 1; i < items.length; i++) {
      if (items[i].y - items[i - 1].y < minGap) {
        items[i].y = Math.min(maxY, items[i - 1].y + minGap);
      }
    }
    return items;
  }, [series, showEndpointLabels, hasPlot, metric, yMin, yMax]);

  const hoverInfo = useMemo(() => {
    if (hoverMs === null || !hasPlot) return null;
    const res = findNearestHoverRows(series, hoverMs, isIntraday, metric);
    return res.rows.length > 0 ? res : null;
  }, [hoverMs, hasPlot, series, isIntraday, metric]);

  const hoverX = hoverInfo ? timeX(hoverInfo.anchorMs) : 0;
  const popLeft = useMemo(() => {
    if (!hoverInfo) return 8;
    const popW = 236;
    const raw = hoverX > padLeft + plotW * 0.54 ? hoverX - popW - 14 : hoverX + 14;
    return clampNum(Math.round(raw), 8, Math.max(8, svgW - popW - 8));
  }, [hoverInfo, hoverX, svgW, plotW]);

  const handleKeyDown = (e: KeyboardEvent) => {
    if (allTimestamps.length < 2) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      setHoverMs((cur) => {
        if (cur === null) return allTimestamps[0];
        const next = allTimestamps.find((t) => t > cur);
        return next ?? allTimestamps[allTimestamps.length - 1];
      });
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setHoverMs((cur) => {
        if (cur === null) return allTimestamps[allTimestamps.length - 1];
        for (let i = allTimestamps.length - 1; i >= 0; i--) {
          if (allTimestamps[i] < cur) return allTimestamps[i];
        }
        return allTimestamps[0];
      });
    } else if (e.key === 'Escape') {
      setHoverMs(null);
    }
  };

  return (
    <div ref={boxRef} class="relative w-full select-none">
      {fallbackReason === 'no_intraday' && hasPlot && (
        <div
          class="mb-2 flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1 font-mono text-[11px]"
          style={{ borderColor: 'var(--tint-out-border)', background: 'var(--tint-out)', color: 'var(--seg-out)' }}
        >
          <span>
            {isZh
              ? '实时 5m 环形缓存暂不可用（直连或冷启动采集中），已自动显示 7 天日线'
              : 'Live 5m intraday cache unavailable (direct mode or warming up) — showing 7d daily curves'}
          </span>
        </div>
      )}

      {!hasPlot ? (
        <div
          class="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface-2)] px-4 text-center text-[13px] text-[var(--muted)]"
          style={{ height: `${svgH}px` }}
        >
          {error ? (
            <>
              <span class="font-medium text-[var(--seg-bad)]">
                {isZh ? '暂时无法拉取大盘曲线数据' : 'Unable to load Gemini Pulse curves'}
              </span>
              <span class="max-w-md font-mono text-[11.5px] text-[var(--muted)]">{error}</span>
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  class="cursor-pointer rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--fg)] transition-colors hover:border-[var(--accent)]"
                >
                  {isZh ? '重试拉取' : 'Retry'}
                </button>
              )}
            </>
          ) : isZh ? (
            '正在同步 Gemini 大盘曲线数据…'
          ) : (
            'Syncing Gemini Pulse curves…'
          )}
        </div>
      ) : (
        <div class="relative w-full">
          <svg
            tabIndex={0}
            role="img"
            aria-label={isZh ? 'Gemini 大盘趋势图，支持左右方向键巡检' : 'Gemini Pulse trend chart, use Left/Right arrows to inspect'}
            onKeyDown={handleKeyDown}
            class="block w-full overflow-hidden rounded-lg outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
            style={{ height: `${svgH}px` }}
            viewBox={`0 0 ${svgW} ${svgH}`}
            onPointerMove={(e: PointerEvent) => {
              const svgEl = e.currentTarget as SVGSVGElement | null;
              if (!svgEl) return;
              const rect = svgEl.getBoundingClientRect();
              const scaleX = rect.width > 0 ? svgW / rect.width : 1;
              const localX = (e.clientX - rect.left) * scaleX;
              const frac = clampNum((localX - padLeft) / Math.max(1, plotW), 0, 1);
              setHoverMs(minMs + frac * (maxMs - minMs));
            }}
            onPointerLeave={() => setHoverMs(null)}
          >
            {yTicks.map((tv, i) => {
              const gy = valY(tv);
              return (
                <g key={`grid-${i}`}>
                  <line
                    x1={padLeft}
                    y1={gy.toFixed(1)}
                    x2={(padLeft + plotW).toFixed(1)}
                    y2={gy.toFixed(1)}
                    stroke="var(--fg)"
                    stroke-width="1"
                    stroke-dasharray={i === yTicks.length - 1 ? undefined : '2 4'}
                    opacity={i === yTicks.length - 1 ? 0.16 : 0.08}
                  />
                  <text
                    x={(padLeft - 8).toFixed(1)}
                    y={(gy + 3.5).toFixed(1)}
                    text-anchor="end"
                    fill="var(--faint)"
                    font-size="11"
                    font-family="var(--font-mono)"
                  >
                    {fmtPulseAxisTick(tv, metric)}
                  </text>
                </g>
              );
            })}

            {series.map((s) => {
              const paths = buildSegmentedSvgPaths(
                s.points,
                s.maxConnectGapMs,
                timeX,
                valY,
                padTop,
                yBase,
                s.stepped ? 'step' : 'monotone',
              );
              const hoveredPt = hoverInfo?.rows.find((r) => r.id === s.id);
              const isRef = Boolean(s.isReference);
              return (
                <g key={s.id}>
                  {paths.map((d, pi) => (
                    <path
                      key={`${s.id}-seg-${pi}`}
                      d={d}
                      fill="none"
                      stroke={s.color}
                      stroke-width={isRef ? '1.6' : s.dashed ? '1.9' : '2.3'}
                      stroke-dasharray={isRef ? '4 4' : s.dashed ? '5 3' : undefined}
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      opacity={isRef ? '0.68' : s.dashed ? '0.86' : '0.94'}
                    />
                  ))}
                  {s.points.map((pt, pi) => {
                    const isHov = hoveredPt?.tsMs === pt.tsMs;
                    const isLast = pi === s.points.length - 1;
                    const isStepTransition = Boolean(s.stepped && pi > 0 && pt.val !== s.points[pi - 1].val);
                    if (s.stepped) {
                      if (!isHov && !isLast && !isStepTransition) return null;
                    } else if (isIntraday && s.points.length > 24 && !isHov && !isLast) {
                      return null;
                    }
                    const cx = timeX(pt.tsMs);
                    const isClampedHigh = pt.val > yMax;
                    const cy = isClampedHigh ? padTop + 2 : valY(pt.val);
                    if (s.source === 'vercel') {
                      const sz = isHov ? 4.5 : 3.2;
                      return (
                        <g key={`${s.id}-${pt.tsMs}`}>
                          <rect
                            x={(cx - sz).toFixed(1)}
                            y={(cy - sz).toFixed(1)}
                            width={(sz * 2).toFixed(1)}
                            height={(sz * 2).toFixed(1)}
                            transform={`rotate(45 ${cx.toFixed(1)} ${cy.toFixed(1)})`}
                            fill={s.color}
                            stroke="var(--surface)"
                            stroke-width="1.2"
                          />
                          {isClampedHigh && (
                            <text
                              x={cx.toFixed(1)}
                              y={(padTop - 4).toFixed(1)}
                              text-anchor="middle"
                              fill="var(--seg-out)"
                              font-size="10"
                              font-weight="700"
                              font-family="var(--font-mono)"
                            >
                              ↑
                            </text>
                          )}
                        </g>
                      );
                    }
                    return (
                      <circle
                        key={`${s.id}-${pt.tsMs}`}
                        cx={cx.toFixed(1)}
                        cy={cy.toFixed(1)}
                        r={isHov ? 4.8 : isLast ? 3.8 : 2.5}
                        fill={s.color}
                        stroke="var(--surface)"
                        stroke-width="1.5"
                      />
                    );
                  })}
                </g>
              );
            })}

            {endLabels.map((lbl) => (
              <text
                key={`end-${lbl.id}`}
                x={(padLeft + plotW + 8).toFixed(1)}
                y={(lbl.y + 3.5).toFixed(1)}
                fill={lbl.color}
                font-size="10.5"
                font-weight="600"
                font-family="var(--font-mono)"
                opacity={lbl.dashed ? 0.85 : 1}
              >
                {lbl.label} {lbl.valText}
              </text>
            ))}

            {xTickTimes.map((ts, idx) => (
              <text
                key={`xt-${idx}`}
                x={timeX(ts).toFixed(1)}
                y={(svgH - 6).toFixed(1)}
                text-anchor={idx === 0 ? 'start' : idx === xTickTimes.length - 1 ? 'end' : 'middle'}
                fill="var(--faint)"
                font-size="11"
                font-family="var(--font-mono)"
              >
                {fmtPulseTimeLabel(ts, isIntraday)}
              </text>
            ))}

            {hoverInfo && (
              <line
                x1={hoverX.toFixed(1)}
                y1={padTop}
                x2={hoverX.toFixed(1)}
                y2={yBase.toFixed(1)}
                stroke="var(--accent)"
                stroke-width="1.2"
                stroke-dasharray="3 3"
                opacity="0.65"
              />
            )}
          </svg>

          {hoverInfo && (
            <div
              class="pulse-tooltip-follow pointer-events-none absolute top-2 z-20 w-[236px] rounded-xl border border-[var(--border-strong)] bg-[var(--surface)]/95 p-3 shadow-lg backdrop-blur-md"
              style={{ left: `${popLeft}px` }}
            >
              <div class="mb-1.5 flex items-center justify-between border-b border-[var(--border)] pb-1 font-mono text-[10.5px] font-semibold text-[var(--muted)]">
                <span>{fmtPulseTimeLabel(hoverInfo.anchorMs, isIntraday)}</span>
                <span>{fmtPulseHoverHeader(metric, isIntraday, isZh)}</span>
              </div>
              <div class="flex flex-col gap-1">
                {hoverInfo.rows.map((row, ri) => (
                  <div key={row.id} class="flex items-center justify-between gap-2 text-[11.5px] tabular-nums">
                    <span class="flex min-w-0 items-center gap-1.5 text-[var(--fg)]">
                      <span
                        class="h-2 w-2 shrink-0"
                        style={{
                          background: row.color,
                          borderRadius: row.source === 'vercel' ? '1px' : '9999px',
                          transform: row.source === 'vercel' ? 'rotate(45deg)' : undefined,
                        }}
                      />
                      <span class="truncate">{row.label}</span>
                      <span class="shrink-0 font-mono text-[9.5px] text-[var(--faint)]">{row.sourceTag}</span>
                    </span>
                    <span
                      class={`shrink-0 font-mono font-semibold ${
                        ri === 0 && hoverInfo.rows.length > 1 ? 'text-[var(--seg-cache)]' : 'text-[var(--fg)]'
                      }`}
                    >
                      {fmtPulseMetricVal(row.val, metric)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
