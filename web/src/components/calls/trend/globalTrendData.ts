import {
  getModelSeriesColor,
  PULSE_MODEL_COLORS_TOKEN,
  shortModelLabel,
  type PulseChartData,
  type PulseChartMetric,
  type PulseRange,
} from '../../../../../plugin/sidecars/hud_panel/lib/pulse-chart-core.ts';
import type { GeminiModelGlobalPulse } from '../../../types/telemetry';
import { fmtSec, fmtTps } from '../../../utils/format';

export type GlobalTrendMetric = PulseChartMetric;

export interface GlobalSummaryCell {
  k: string;
  v: string;
  sub: string;
  tone: string;
}

// Stable, permanent color per Gemini family so toggling models NEVER shifts line/pill colors.
export const GEMINI_FAMILY_COLORS: Record<string, string> = PULSE_MODEL_COLORS_TOKEN;

export function stableGeminiModelColor(family: string, modelListIndex = 0): string {
  return getModelSeriesColor(family, modelListIndex, 'token');
}

export function shortGlobalModelName(label: string): string {
  return shortModelLabel(label).replace(/^Hydrogen$/, 'Hydro');
}

export function fmtGlobalSummaryVal(val: number, metric: PulseChartMetric): string {
  if (metric === 'ttft' || metric === 'e2e') return fmtSec(val);
  if (metric === 'tps') return `${fmtTps(val)} t/s`;
  if (metric === 'uptime') return val >= 99.95 ? '100%' : `${val.toFixed(1)}%`;
  return `${Math.round(val)}%`;
}

export function buildPluginPulseSummaryCells(params: {
  chartData: PulseChartData;
  metric: PulseChartMetric;
  effectiveRange: PulseRange;
  focusModel: GeminiModelGlobalPulse | null;
  matchLocalCtx: boolean;
  isZh: boolean;
}): GlobalSummaryCell[] {
  const { chartData, metric, effectiveRange, focusModel, matchLocalCtx, isZh } = params;
  if (!focusModel) return [];

  const shortName = shortGlobalModelName(focusModel.label);
  const cells: GlobalSummaryCell[] = [];

  // Cell 1: OpenRouter global benchmark for the focus model
  const orSeries = chartData.series.find((s) => s.source === 'openrouter' && s.family === focusModel.family);
  const orLatest = orSeries?.latestVal ?? null;
  if (orLatest !== null) {
    const tone =
      metric === 'uptime'
        ? orLatest >= 99
          ? 'text-hud-ok'
          : orLatest >= 95
            ? 'text-hud-warn'
            : 'text-hud-bad'
        : metric === 'ttft'
          ? orLatest <= 3.5
            ? 'text-hud-ok'
            : orLatest <= 7
              ? 'text-hud-fg'
              : 'text-hud-warn'
          : 'text-hud-fg';
    cells.push({
      k: isZh ? `OR · ${shortName}` : `OR · ${shortName}`,
      v: fmtGlobalSummaryVal(orLatest, metric),
      sub: chartData.isIntraday
        ? isZh ? 'OpenRouter 30m P50' : 'OpenRouter 30m P50'
        : isZh ? 'OpenRouter 7d 日均' : 'OpenRouter 7d daily',
      tone,
    });
  }

  // Cell 2: Vercel AI Gateway 1h cross-check when available (or P90 tail on TTFT/E2E)
  const vc = focusModel.sources?.vercel;
  const vcVal =
    metric === 'ttft'
      ? vc?.p50TtftSec ?? null
      : metric === 'tps'
        ? vc?.p50Tps ?? null
        : metric === 'uptime'
          ? vc?.uptime1hPct ?? vc?.uptime15mPct ?? null
          : null;
  if (vcVal !== null && Number.isFinite(vcVal)) {
    cells.push({
      k: isZh ? 'Vercel 1h 旁证' : 'Vercel 1h',
      v: fmtGlobalSummaryVal(vcVal, metric),
      sub:
        metric === 'ttft' && vc?.p95TtftSec != null
          ? `P95 ${fmtSec(vc.p95TtftSec)}`
          : isZh ? 'AI Gateway 独立源' : 'AI Gateway independent',
      tone: 'text-hud-fg',
    });
  } else if (metric === 'ttft' && focusModel.p90TtftSec != null) {
    cells.push({
      k: isZh ? '大盘 P90 尾部' : 'Global P90',
      v: fmtSec(focusModel.p90TtftSec),
      sub: isZh ? 'OpenRouter 30m 长尾' : 'OpenRouter 30m tail',
      tone: focusModel.p90TtftSec > 10 ? 'text-hud-warn' : 'text-hud-fg',
    });
  }

  // Cell 3: Local实测 aligned with active window (never mislabeling 24h/7d as 30m)
  const loc = focusModel.local;
  if (loc && metric !== 'uptime' && metric !== 'e2e') {
    const matched = matchLocalCtx && (loc.matched100k?.calls || 0) >= 3 ? loc.matched100k : null;
    let localVal: number | null = null;
    let localSub = '';

    if (matched) {
      localVal = metric === 'ttft' ? matched.p50TtftSec : metric === 'tps' ? matched.p50Tps : matched.cacheHitPct;
      localSub = isZh ? `7d <100k (n=${matched.calls})` : `7d <100k (n=${matched.calls})`;
    } else if (chartData.isIntraday) {
      if ((loc.calls30m || 0) > 0) {
        localVal =
          metric === 'ttft'
            ? loc.p50Ttft30mSec ?? null
            : metric === 'tps'
              ? loc.p50Tps30m ?? null
              : loc.cacheHit30mPct ?? null;
        localSub = isZh ? `本机 30m (n=${loc.calls30m})` : `Local 30m (n=${loc.calls30m})`;
      } else if ((loc.calls24h || 0) > 0) {
        localVal =
          metric === 'ttft'
            ? loc.p50Ttft24hSec ?? null
            : metric === 'tps'
              ? loc.p50Tps24h ?? null
              : loc.cacheHit24hPct ?? null;
        localSub = isZh ? `本机 24h (n=${loc.calls24h})` : `Local 24h (n=${loc.calls24h})`;
      }
    } else if (loc.calls7d > 0) {
      localVal = metric === 'ttft' ? loc.p50TtftSec : metric === 'tps' ? loc.p50Tps : loc.cacheHitPct;
      localSub = isZh ? `本机 7d (n=${loc.calls7d})` : `Local 7d (n=${loc.calls7d})`;
    }

    if (localVal !== null) {
      let tone = 'text-hud-fg';
      if (orLatest !== null) {
        const better = metric === 'ttft' ? localVal <= orLatest * 1.15 : localVal >= orLatest * 0.9;
        const worse = metric === 'ttft' ? localVal > orLatest * 1.6 : localVal < orLatest * 0.7;
        tone = better ? 'text-hud-ok' : worse ? 'text-hud-warn' : 'text-hud-fg';
      }
      cells.push({
        k: isZh ? '本机实测' : 'Your Local',
        v: fmtGlobalSummaryVal(localVal, metric),
        sub: localSub,
        tone,
      });
    }
  }

  // Cell 4: Window span & coverage honesty
  const pointCount = orSeries?.points.length || 0;
  const spanLabel = chartData.isIntraday
    ? chartData.actualSpanHours !== null
      ? `${chartData.actualSpanHours < 1 ? `${Math.max(5, Math.round(chartData.actualSpanHours * 60))}m` : `${chartData.actualSpanHours.toFixed(1)}h`} / ${effectiveRange}`
      : effectiveRange
    : '7d';
  cells.push({
    k: isZh ? '时间跨度' : 'Window Span',
    v: spanLabel,
    sub: chartData.isIntraday
      ? isZh ? `${pointCount} 个 5m 切片` : `${pointCount} × 5m buckets`
      : isZh ? `${pointCount} 天日线` : `${pointCount} daily pts`,
    tone: 'text-hud-fg',
  });

  return cells.slice(0, 4);
}
