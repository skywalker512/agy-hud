/**
 * Shared, dependency-free Gemini Pulse Chart Core.
 *
 * Used identically by:
 * - AGY-HUD sidecar plugin (`web/src/components/calls/GlobalTrendView.tsx`)
 * - Launch site `/pulse/` (`site/src/pulse/PulseChart.tsx`)
 *
 * Guarantees identical time-proportional X positioning, unified `2h | 6h | 24h | 7d`
 * range derivation, orthogonal visual encoding (Color = Model, Stroke = Source),
 * gap-aware local segmented paths, and consistent Y-axis & tooltip formatting.
 */
import type {
  GeminiIntradayPoint,
  GeminiModelSources,
  GeminiTimeSeriesPoint,
  GeminiUptimeBucket,
} from './pulse-core.ts';

export type PulseRange = '2h' | '6h' | '24h' | '7d';
export type PulseChartMetric = 'ttft' | 'e2e' | 'tps' | 'cache' | 'uptime';
export type PulseSeriesSource = 'openrouter' | 'vercel' | 'local';

export interface PulseLocalDailyInput {
  x: string;
  calls: number;
  p50TtftSec: number | null;
  p50Tps: number | null;
  cacheHitPct: number | null;
}

export interface PulseLocalIntradayInput {
  bucketMs: number;
  x: string;
  calls: number;
  p50TtftSec: number | null;
  p50Tps: number | null;
  cacheHitPct: number | null;
}

export interface PulseLocalBaselineInput {
  calls7d: number;
  calls24h?: number;
  calls30m?: number;
  daily7d?: PulseLocalDailyInput[];
  daily7dMatched?: PulseLocalDailyInput[];
  intraday24h?: PulseLocalIntradayInput[];
  intraday24hMatched?: PulseLocalIntradayInput[];
  intraday5m2h?: PulseLocalIntradayInput[];
  intraday5m2hMatched?: PulseLocalIntradayInput[];
}

export interface PulseChartModelInput {
  family: string;
  label: string;
  shortLabel?: string;
  color?: string;
  p50TtftSec: number | null;
  p50Tps: number | null;
  cacheHitPct: number | null;
  uptime30mPct: number | null;
  sources?: GeminiModelSources;
  series?: {
    ttft7d: GeminiTimeSeriesPoint[];
    vercelTtft7d?: GeminiTimeSeriesPoint[];
    e2e7d?: GeminiTimeSeriesPoint[];
    tps7d: GeminiTimeSeriesPoint[];
    cache7d: GeminiTimeSeriesPoint[];
    uptime7d?: GeminiTimeSeriesPoint[];
    vercelUptime7d?: GeminiTimeSeriesPoint[];
    uptime24h?: GeminiUptimeBucket[];
    intraday30m?: GeminiIntradayPoint[];
  };
  local?: PulseLocalBaselineInput | null;
}

export interface PulseChartPoint {
  tsMs: number;
  xLabel: string;
  val: number;
  calls?: number;
  lowSample?: boolean;
}

export interface PulseChartSeries {
  id: string;
  family: string;
  label: string;
  source: PulseSeriesSource;
  sourceTag: string;
  color: string;
  dashed?: boolean;
  stepped?: boolean;
  isReference?: boolean;
  isLocal?: boolean;
  maxConnectGapMs: number;
  points: PulseChartPoint[];
  latestVal: number;
}

export interface PulseChartData {
  effectiveRange: PulseRange;
  isIntraday: boolean;
  fallbackReason: 'e2e_daily_only' | 'no_intraday' | null;
  minMs: number;
  maxMs: number;
  actualSpanHours: number | null;
  hasVercelData: boolean;
  series: PulseChartSeries[];
  yMin: number;
  yMax: number;
}

export const PULSE_MODEL_COLORS_HEX: Record<string, string> = {
  'gemini-4-neon': '#4f86f7',
  'gemini-4-hydrogen': '#34d399',
  'gemini-4-carbon': '#a78bfa',
  'gemini-4-argon': '#fbbf24',
  'gemini-3.8-flash': '#f87171',
};

export const PULSE_MODEL_COLORS_TOKEN: Record<string, string> = {
  'gemini-4-neon': 'var(--seg-input)',
  'gemini-4-hydrogen': 'var(--seg-cache)',
  'gemini-4-carbon': 'var(--seg-think)',
  'gemini-4-argon': 'var(--seg-out)',
  'gemini-3.8-flash': 'var(--hud-bad)',
};

const FALLBACK_HEX = ['#4f86f7', '#34d399', '#a78bfa', '#fbbf24', '#f87171'] as const;
const FALLBACK_TOKEN = ['var(--seg-input)', 'var(--seg-cache)', 'var(--seg-think)', 'var(--seg-out)', 'var(--hud-bad)'] as const;

export function clampNum(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function niceMaxValue(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 10;
  const exp = Math.floor(Math.log10(v));
  const base = 10 ** exp;
  const f = v / base;
  const step = f <= 1.2 ? 1.2 : f <= 1.5 ? 1.5 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 3 ? 3 : f <= 4 ? 4 : f <= 5 ? 5 : f <= 6 ? 6 : f <= 8 ? 8 : 10;
  return step * base;
}

export function shortModelLabel(label: string): string {
  return label
    .replace(/^Gemini\s+/i, '')
    .replace(/^4\s+Hydrogen$/i, 'Hydrogen')
    .replace(/^4\s+Carbon$/i, 'Carbon')
    .replace(/^4\s+Neon$/i, 'Neon')
    .replace(/^4\s+Argon$/i, 'Argon');
}

export function getModelSeriesColor(
  family: string,
  index: number,
  colorMode: 'hex' | 'token' = 'hex',
  explicitColor?: string,
): string {
  if (colorMode === 'token') {
    return PULSE_MODEL_COLORS_TOKEN[family] || FALLBACK_TOKEN[index % FALLBACK_TOKEN.length];
  }
  return explicitColor || PULSE_MODEL_COLORS_HEX[family] || FALLBACK_HEX[index % FALLBACK_HEX.length];
}

export function getProviderSeriesColor(provider: string, idx: number, colorMode: 'hex' | 'token' = 'hex'): string {
  if (/vertex/i.test(provider)) return colorMode === 'token' ? 'var(--seg-input)' : '#4f86f7';
  if (/ai\s*studio/i.test(provider)) return colorMode === 'token' ? 'var(--seg-out)' : '#fbbf24';
  return colorMode === 'token' ? FALLBACK_TOKEN[idx % FALLBACK_TOKEN.length] : FALLBACK_HEX[idx % FALLBACK_HEX.length];
}

export function rangeToHours(range: PulseRange): number {
  if (range === '2h') return 2;
  if (range === '6h') return 6;
  return 24;
}

export function fmtPulseMetricVal(val: number, metric: PulseChartMetric): string {
  if (metric === 'ttft' || metric === 'e2e') {
    if (val < 1) return `${Math.round(val * 1000)}ms`;
    return `${val.toFixed(val >= 10 ? 1 : 2)}s`;
  }
  if (metric === 'tps') return `${Math.round(val)} t/s`;
  if (metric === 'uptime') return val >= 99.95 ? '100%' : `${val.toFixed(1)}%`;
  return `${Math.round(val)}%`;
}

export function fmtPulseAxisTick(val: number, metric: PulseChartMetric): string {
  if (metric === 'ttft' || metric === 'e2e') return val >= 10 ? `${Math.round(val)}s` : `${val.toFixed(1)}s`;
  if (metric === 'tps') return `${Math.round(val)}`;
  return `${Math.round(val)}%`;
}

export function fmtPulseTimeLabel(tsMs: number, isIntraday: boolean, compact = false): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return '';
  const d = new Date(tsMs);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  if (!isIntraday) return `${mm}-${dd}`;
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return compact ? `${hh}:${mi}` : `${mm}-${dd} ${hh}:${mi}`;
}

export function fmtPulseHoverHeader(metric: PulseChartMetric, isIntraday: boolean, isZh: boolean): string {
  if (isIntraday) {
    return isZh ? '30m滚动 · 5m采样' : '30m rolling · 5m';
  }
  if (metric === 'uptime') return isZh ? '日均可用率' : 'Daily Avg';
  if (metric === 'cache') return isZh ? '日均缓存' : 'Daily Cache';
  return isZh ? '日均 P50' : 'Daily P50';
}

export function buildMonotoneSvgPath(
  pts: Array<{ x: number; y: number }>,
  yTop: number,
  yBottom: number,
): string {
  const n = pts.length;
  if (n < 2) return '';
  if (n === 2) return `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}L${pts[1].x.toFixed(1)},${pts[1].y.toFixed(1)}`;
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1].x - pts[i].x;
    d.push(dx !== 0 ? (pts[i + 1].y - pts[i].y) / dx : 0);
  }
  const m: number[] = new Array(n).fill(0);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  }
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const a = m[i] / d[i];
      const b = m[i + 1] / d[i];
      const h = Math.hypot(a, b);
      if (h > 3) {
        const s = 3 / h;
        m[i] = s * a * d[i];
        m[i + 1] = s * b * d[i];
      }
    }
  }
  let path = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const dx = (pts[i + 1].x - pts[i].x) / 3;
    const c1x = pts[i].x + dx;
    const c1y = clampNum(pts[i].y + m[i] * dx, yTop, yBottom);
    const c2x = pts[i + 1].x - dx;
    const c2y = clampNum(pts[i + 1].y - m[i + 1] * dx, yTop, yBottom);
    path += `C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${pts[i + 1].x.toFixed(1)},${pts[i + 1].y.toFixed(1)}`;
  }
  return path;
}

/**
 * Build an honest step-after SVG path for coarse fixed-bucket series (e.g. Vercel's hourly TTFT buckets),
 * avoiding misleading cubic spline interpolation between hour boundaries.
 */
export function buildStepSvgPath(
  pts: Array<{ x: number; y: number }>,
  yTop: number,
  yBottom: number,
): string {
  const n = pts.length;
  if (n < 2) return '';
  let lastY = clampNum(pts[0].y, yTop, yBottom);
  let path = `M${pts[0].x.toFixed(1)},${lastY.toFixed(1)}`;
  for (let i = 1; i < n; i++) {
    const x = pts[i].x;
    const y = clampNum(pts[i].y, yTop, yBottom);
    if (Math.abs(y - lastY) >= 0.05) {
      path += `H${x.toFixed(1)}V${y.toFixed(1)}`;
      lastY = y;
    } else if (i === n - 1) {
      path += `H${x.toFixed(1)}`;
    }
  }
  return path;
}

/**
 * Split points into gap-free contiguous runs so sparse local bursts or sampling outages
 * never draw misleading bridges across idle gaps, and low-sample (n < 3) dots stay unlinked.
 */
export function buildSegmentedSvgPaths(
  points: PulseChartPoint[],
  maxConnectGapMs: number,
  toX: (tsMs: number) => number,
  toY: (val: number) => number,
  yTop: number,
  yBottom: number,
  mode: 'monotone' | 'step' = 'monotone',
): string[] {
  const runs: Array<Array<{ x: number; y: number }>> = [];
  let curRun: Array<{ x: number; y: number }> = [];
  let prevTs = 0;

  for (const pt of points) {
    if (pt.lowSample) {
      if (curRun.length >= 2) runs.push(curRun);
      curRun = [];
      prevTs = 0;
      continue;
    }
    if (curRun.length > 0 && maxConnectGapMs > 0 && pt.tsMs - prevTs > maxConnectGapMs) {
      if (curRun.length >= 2) runs.push(curRun);
      curRun = [];
    }
    curRun.push({ x: toX(pt.tsMs), y: toY(pt.val) });
    prevTs = pt.tsMs;
  }
  if (curRun.length >= 2) runs.push(curRun);

  const builder = mode === 'step' ? buildStepSvgPath : buildMonotoneSvgPath;
  return runs.map((run) => builder(run, yTop, yBottom)).filter(Boolean);
}

function parseDateMs(raw: string): number {
  if (!raw) return 0;
  const iso = raw.includes('T') ? raw : raw.includes(' ') ? `${raw.replace(' ', 'T')}Z` : `${raw}T12:00:00Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export function buildPulseChartData(params: {
  models: PulseChartModelInput[];
  selectedFamilies: string[];
  metric: PulseChartMetric;
  range: PulseRange;
  showVercel: boolean;
  splitProviders: boolean;
  showLocal?: boolean;
  matchLocalCtx?: boolean;
  localFocusFamily?: string;
  colorMode?: 'hex' | 'token';
  isZh: boolean;
}): PulseChartData {
  const {
    models,
    selectedFamilies,
    metric,
    range,
    showVercel,
    splitProviders,
    showLocal = false,
    matchLocalCtx = false,
    localFocusFamily,
    colorMode = 'hex',
    isZh,
  } = params;

  const targetModels = selectedFamilies
    .map((f) => models.find((m) => m.family === f))
    .filter((m): m is PulseChartModelInput => Boolean(m));

  const modelIdxMap = new Map(models.map((m, i) => [m.family, i]));

  if (!targetModels.length) {
    return {
      effectiveRange: range,
      isIntraday: range !== '7d',
      fallbackReason: null,
      minMs: 0,
      maxMs: 0,
      actualSpanHours: null,
      hasVercelData: false,
      series: [],
      yMin: 0,
      yMax: 100,
    };
  }

  // Count available intraday points across selected models
  let maxIntradayPts = 0;
  for (const m of targetModels) {
    maxIntradayPts = Math.max(maxIntradayPts, m.series?.intraday30m?.length || 0);
  }

  let effectiveRange: PulseRange = range;
  let fallbackReason: PulseChartData['fallbackReason'] = null;
  if (metric === 'e2e' && range !== '7d') {
    effectiveRange = '7d';
    fallbackReason = 'e2e_daily_only';
  } else if (range !== '7d' && maxIntradayPts < 2) {
    effectiveRange = '7d';
    fallbackReason = 'no_intraday';
  }

  const isIntraday = effectiveRange !== '7d';
  const singleModel = targetModels.length === 1 ? targetModels[0] : null;
  const series: PulseChartSeries[] = [];
  let minMs = Infinity;
  let maxMs = -Infinity;
  let actualSpanHours: number | null = null;
  let hasVercelData = false;

  if (isIntraday) {
    const hours = rangeToHours(effectiveRange);
    let latestMs = 0;
    let earliestAllMs = Infinity;
    for (const m of targetModels) {
      for (const pt of m.series?.intraday30m || []) {
        if (pt.bucketMs > latestMs) latestMs = pt.bucketMs;
        if (pt.bucketMs < earliestAllMs) earliestAllMs = pt.bucketMs;
      }
    }
    const windowMs = hours * 3_600_000;
    const windowCutoff = latestMs > 0 ? latestMs - windowMs : 0;
    if (latestMs > 0 && earliestAllMs < Infinity) {
      actualSpanHours = Math.max(0.1, (latestMs - Math.max(earliestAllMs, windowCutoff)) / 3_600_000);
    }

    const filterPts = (pts: GeminiIntradayPoint[] | undefined) =>
      (pts || []).filter((pt) => pt.bucketMs >= windowCutoff).sort((a, b) => a.bucketMs - b.bucketMs);

    const pickOrVal = (pt: GeminiIntradayPoint): number | null => {
      if (metric === 'ttft') return pt.p50TtftSec;
      if (metric === 'tps') return pt.p50Tps;
      if (metric === 'cache') return pt.cacheHitPct;
      // Consistent 30m rolling uptime first (fallback to 5m only when 30m missing)
      return pt.uptime30mPct ?? pt.uptime5mPct ?? null;
    };

    const pickVercelVal = (pt: GeminiIntradayPoint): number | null => {
      // Vercel TPS uses a different throughput definition (systematically 1.4-2.4x OpenRouter);
      // only overlay Vercel on directly comparable TTFT (hourly bucket) and Uptime (15m rolling preferred).
      if (metric === 'ttft') return pt.vercelTtftSec ?? null;
      if (metric === 'uptime') return pt.vercelUptime15mPct ?? pt.vercelUptime1hPct ?? null;
      return null;
    };

    const isValidMetricVal = (v: number | null): v is number => {
      if (typeof v !== 'number' || !Number.isFinite(v)) return false;
      // Preserve 0% uptime / cache points during outages instead of silently dropping them
      if (metric === 'uptime' || metric === 'cache') return v >= 0 && v <= 100;
      return v > 0;
    };

    // Check if any Vercel intraday points exist for selected models
    for (const m of targetModels) {
      let vcCount = 0;
      for (const pt of filterPts(m.series?.intraday30m)) {
        const vv = pickVercelVal(pt);
        if (isValidMetricVal(vv)) vcCount += 1;
      }
      if (vcCount >= 2) hasVercelData = true;
    }

    // 1) OpenRouter series (optionally split by provider when soloing a single model on non-uptime metrics)
    let didSplitProviders = false;
    if (splitProviders && singleModel && metric !== 'uptime') {
      const filtered = filterPts(singleModel.series?.intraday30m);
      const provs = new Set<string>();
      for (const pt of filtered) {
        for (const k of Object.keys(pt.byProvider || {})) provs.add(k);
      }
      if (provs.size >= 2) {
        didSplitProviders = true;
        let ci = 0;
        for (const prov of provs) {
          const pts: PulseChartPoint[] = [];
          for (const b of filtered) {
            const pObj = b.byProvider?.[prov];
            const v = metric === 'ttft' ? pObj?.ttft : metric === 'tps' ? pObj?.tps : pObj?.cache;
            if (isValidMetricVal(v ?? null)) {
              pts.push({ tsMs: b.bucketMs, xLabel: b.x, val: v as number });
            }
          }
          if (pts.length) {
            series.push({
              id: `or-prov:${prov}`,
              family: singleModel.family,
              label: prov,
              source: 'openrouter',
              sourceTag: 'OR·30m',
              color: getProviderSeriesColor(prov, ci++, colorMode),
              maxConnectGapMs: 20 * 60_000,
              points: pts,
              latestVal: pts[pts.length - 1].val,
            });
          }
        }
      }
    }

    if (!didSplitProviders) {
      for (const m of targetModels) {
        const filtered = filterPts(m.series?.intraday30m);
        const color = getModelSeriesColor(m.family, modelIdxMap.get(m.family) || 0, colorMode, m.color);
        const short = m.shortLabel || shortModelLabel(m.label);
        const pts: PulseChartPoint[] = [];
        for (const b of filtered) {
          const v = pickOrVal(b);
          if (isValidMetricVal(v)) {
            pts.push({ tsMs: b.bucketMs, xLabel: b.x, val: v });
          }
        }
        if (pts.length) {
          series.push({
            id: `or:${m.family}`,
            family: m.family,
            label: short,
            source: 'openrouter',
            sourceTag: 'OR·30m',
            color,
            maxConnectGapMs: 20 * 60_000,
            points: pts,
            latestVal: pts[pts.length - 1].val,
          });
        }
      }
    }

    // 2) Explicit Vercel AI Gateway overlay:
    //    - TTFT is hourly-bucketed on Vercel -> render honestly as step-after (and as a subtle 1h reference line on 2h)
    //    - Uptime prefers 15m rolling (updates every 5m) -> smooth dashed curve
    if (showVercel && !didSplitProviders && (metric === 'ttft' || metric === 'uptime')) {
      for (const m of targetModels) {
        const filtered = filterPts(m.series?.intraday30m);
        const color = getModelSeriesColor(m.family, modelIdxMap.get(m.family) || 0, colorMode, m.color);
        const short = m.shortLabel || shortModelLabel(m.label);
        const vPts: PulseChartPoint[] = [];
        let has15mUptime = false;
        for (const b of filtered) {
          if (metric === 'uptime' && typeof b.vercelUptime15mPct === 'number' && Number.isFinite(b.vercelUptime15mPct)) {
            has15mUptime = true;
          }
          const v = pickVercelVal(b);
          if (isValidMetricVal(v)) {
            vPts.push({ tsMs: b.bucketMs, xLabel: b.x, val: v });
          }
        }
        if (vPts.length >= 2) {
          const isTtft = metric === 'ttft';
          const isShortRef = isTtft && effectiveRange === '2h';
          const sourceTag = isTtft
            ? isShortRef
              ? (isZh ? 'Vercel 1h参考' : 'Vercel 1h ref')
              : (isZh ? 'Vercel 1h桶' : 'Vercel 1h')
            : has15mUptime
              ? 'Vercel 15m'
              : 'Vercel 1h';
          series.push({
            id: `vc:${m.family}`,
            family: m.family,
            label: `Vercel · ${short}`,
            source: 'vercel',
            sourceTag,
            color,
            dashed: true,
            stepped: isTtft,
            isReference: isShortRef,
            maxConnectGapMs: 20 * 60_000,
            points: vPts,
            latestVal: vPts[vPts.length - 1].val,
          });
        }
      }
    }

    for (const s of series) {
      for (const pt of s.points) {
        if (pt.tsMs < minMs) minMs = pt.tsMs;
        if (pt.tsMs > maxMs) maxMs = pt.tsMs;
      }
    }

    // 3) Local Intraday Overlay (30m P50 buckets on 6h/24h; 5m fine buckets on 2h)
    if (showLocal && (metric === 'ttft' || metric === 'tps' || metric === 'cache') && minMs < maxMs) {
      const localModel =
        (singleModel && (singleModel.local?.calls24h || 0) > 0 ? singleModel : null) ||
        targetModels.find((m) => m.family === localFocusFamily && (m.local?.calls24h || 0) > 0) ||
        targetModels.find((m) => (m.local?.calls24h || 0) > 0) ||
        null;

      if (localModel?.local) {
        const pickLocalPts = (buckets: PulseLocalIntradayInput[], is5m: boolean): PulseChartPoint[] => {
          const out: PulseChartPoint[] = [];
          for (const b of buckets) {
            if (b.bucketMs < minMs - 15 * 60_000 || b.bucketMs > maxMs + 15 * 60_000) continue;
            const v = metric === 'ttft' ? b.p50TtftSec : metric === 'tps' ? b.p50Tps : b.cacheHitPct;
            const valid = typeof v === 'number' && Number.isFinite(v) && (metric === 'cache' ? v >= 0 : v > 0);
            if (valid) {
              out.push({
                tsMs: clampNum(b.bucketMs, minMs, maxMs),
                xLabel: b.x,
                val: v,
                calls: b.calls,
                // On 6h/24h 30m buckets, require n >= 3 to connect; n = 1..2 render as faint unlinked dots
                lowSample: !is5m && b.calls < 3,
              });
            }
          }
          return out;
        };

        const raw5m = (matchLocalCtx && localModel.local.intraday5m2hMatched?.length
          ? localModel.local.intraday5m2hMatched
          : localModel.local.intraday5m2h) || [];
        const raw30m = (matchLocalCtx && localModel.local.intraday24hMatched?.length
          ? localModel.local.intraday24hMatched
          : localModel.local.intraday24h) || [];

        let use5m = effectiveRange === '2h';
        let pts = use5m ? pickLocalPts(raw5m, true) : pickLocalPts(raw30m, false);

        // On 6h, if a newly started session only has 0-1 30m buckets in window, fall back to finer 5m buckets
        if (!use5m && effectiveRange === '6h' && pts.length < 2) {
          const finePts = pickLocalPts(raw5m, true);
          if (finePts.length >= 2) {
            use5m = true;
            pts = finePts;
          }
        }

        if (pts.length > 0) {
          const short = localModel.shortLabel || shortModelLabel(localModel.label);
          const ctxTag = matchLocalCtx ? ' <100k' : '';
          series.push({
            id: `local:${localModel.family}`,
            family: localModel.family,
            label: isZh ? `本机 · ${short}${ctxTag}` : `Mine · ${short}${ctxTag}`,
            source: 'local',
            sourceTag: use5m ? (isZh ? '本机·5m' : 'Mine·5m') : (isZh ? '本机·30m' : 'Mine·30m'),
            color: colorMode === 'token' ? 'var(--hud-fg)' : 'var(--fg)',
            dashed: true,
            isLocal: true,
            maxConnectGapMs: use5m ? 15 * 60_000 : 35 * 60_000,
            points: pts,
            latestVal: pts[pts.length - 1].val,
          });
        }
      }
    }
  } else {
    // 7d daily OpenRouter mode (clean daily points — no synthetic __live30m__ stitch!)
    const pick7d = (m: PulseChartModelInput): GeminiTimeSeriesPoint[] => {
      if (metric === 'ttft') return m.series?.ttft7d || [];
      if (metric === 'e2e') return m.series?.e2e7d || [];
      if (metric === 'tps') return m.series?.tps7d || [];
      if (metric === 'cache') return m.series?.cache7d || [];
      return m.series?.uptime7d || [];
    };

    const pickVercel7d = (m: PulseChartModelInput): GeminiTimeSeriesPoint[] => {
      if (metric === 'ttft') return m.series?.vercelTtft7d || [];
      if (metric === 'uptime') return m.series?.vercelUptime7d || [];
      return [];
    };

    const isValid7d = (v: number | undefined): v is number => {
      if (typeof v !== 'number' || !Number.isFinite(v)) return false;
      if (metric === 'uptime' || metric === 'cache') return v >= 0 && v <= 100;
      return v > 0;
    };

    for (const m of targetModels) {
      let vcCount = 0;
      for (const pt of pickVercel7d(m)) {
        const ts = pt.tsMs || parseDateMs(pt.x);
        if (ts > 0 && isValid7d(pt.value)) vcCount += 1;
      }
      if (vcCount >= 2) hasVercelData = true;
    }

    let didSplitProviders = false;
    if (splitProviders && singleModel) {
      const arr = pick7d(singleModel);
      const provs = new Set<string>();
      for (const pt of arr) {
        for (const k of Object.keys(pt.byProvider || {})) provs.add(k);
      }
      if (provs.size >= 2) {
        didSplitProviders = true;
        let ci = 0;
        for (const prov of provs) {
          const pts: PulseChartPoint[] = [];
          for (const pt of arr) {
            const v = pt.byProvider?.[prov];
            const ts = pt.tsMs || parseDateMs(pt.x);
            const valid = typeof v === 'number' && Number.isFinite(v) && (metric === 'uptime' || metric === 'cache' ? v >= 0 && v <= 100 : v > 0);
            if (valid && ts > 0) {
              pts.push({ tsMs: ts, xLabel: pt.x, val: v });
            }
          }
          pts.sort((a, b) => a.tsMs - b.tsMs);
          if (pts.length) {
            series.push({
              id: `or-prov:${prov}`,
              family: singleModel.family,
              label: prov,
              source: 'openrouter',
              sourceTag: 'OR·7d',
              color: getProviderSeriesColor(prov, ci++, colorMode),
              maxConnectGapMs: 36 * 3_600_000,
              points: pts,
              latestVal: pts[pts.length - 1].val,
            });
          }
        }
      }
    }

    if (!didSplitProviders) {
      for (const m of targetModels) {
        const color = getModelSeriesColor(m.family, modelIdxMap.get(m.family) || 0, colorMode, m.color);
        const short = m.shortLabel || shortModelLabel(m.label);
        const pts: PulseChartPoint[] = [];
        for (const pt of pick7d(m)) {
          const ts = pt.tsMs || parseDateMs(pt.x);
          if (ts > 0 && isValid7d(pt.value)) {
            pts.push({ tsMs: ts, xLabel: pt.x, val: pt.value });
          }
        }
        pts.sort((a, b) => a.tsMs - b.tsMs);
        if (pts.length) {
          series.push({
            id: `or:${m.family}`,
            family: m.family,
            label: short,
            source: 'openrouter',
            sourceTag: 'OR·7d',
            color,
            maxConnectGapMs: 36 * 3_600_000,
            points: pts,
            latestVal: pts[pts.length - 1].val,
          });
        }
      }

      // 7d daily Vercel overlay (1:1 daily granularity match with OpenRouter 7d curves)
      if (showVercel && (metric === 'ttft' || metric === 'uptime')) {
        for (const m of targetModels) {
          const color = getModelSeriesColor(m.family, modelIdxMap.get(m.family) || 0, colorMode, m.color);
          const short = m.shortLabel || shortModelLabel(m.label);
          const vPts: PulseChartPoint[] = [];
          for (const pt of pickVercel7d(m)) {
            const ts = pt.tsMs || parseDateMs(pt.x);
            if (ts > 0 && isValid7d(pt.value)) {
              vPts.push({ tsMs: ts, xLabel: pt.x, val: pt.value });
            }
          }
          vPts.sort((a, b) => a.tsMs - b.tsMs);
          if (vPts.length >= 2) {
            series.push({
              id: `vc:${m.family}`,
              family: m.family,
              label: `Vercel · ${short}`,
              source: 'vercel',
              sourceTag: 'Vercel 7d',
              color,
              dashed: true,
              maxConnectGapMs: 48 * 3_600_000,
              points: vPts,
              latestVal: vPts[vPts.length - 1].val,
            });
          }
        }
      }
    }

    for (const s of series) {
      for (const pt of s.points) {
        if (pt.tsMs < minMs) minMs = pt.tsMs;
        if (pt.tsMs > maxMs) maxMs = pt.tsMs;
      }
    }

    // Local 7d daily overlay (genuine daily points only — no fabricated flat baseline!)
    if (showLocal && (metric === 'ttft' || metric === 'tps' || metric === 'cache') && minMs < maxMs) {
      const localModel =
        (singleModel && (singleModel.local?.calls7d || 0) > 0 ? singleModel : null) ||
        targetModels.find((m) => m.family === localFocusFamily && (m.local?.calls7d || 0) > 0) ||
        targetModels.find((m) => (m.local?.calls7d || 0) > 0) ||
        null;

      if (localModel?.local) {
        const dailySrc =
          (matchLocalCtx && localModel.local.daily7dMatched?.length
            ? localModel.local.daily7dMatched
            : localModel.local.daily7d) || [];
        const pts: PulseChartPoint[] = [];
        for (const d of dailySrc) {
          const ts = parseDateMs(d.x);
          if (ts < minMs - 12 * 3_600_000 || ts > maxMs + 12 * 3_600_000) continue;
          const v = metric === 'ttft' ? d.p50TtftSec : metric === 'tps' ? d.p50Tps : d.cacheHitPct;
          if (typeof v === 'number' && v > 0) {
            pts.push({
              tsMs: clampNum(ts, minMs, maxMs),
              xLabel: d.x,
              val: v,
              calls: d.calls,
              lowSample: d.calls < 3,
            });
          }
        }
        pts.sort((a, b) => a.tsMs - b.tsMs);
        if (pts.length > 0) {
          const short = localModel.shortLabel || shortModelLabel(localModel.label);
          const ctxTag = matchLocalCtx ? ' <100k' : '';
          series.push({
            id: `local:${localModel.family}`,
            family: localModel.family,
            label: isZh ? `本机 · ${short}${ctxTag}` : `Mine · ${short}${ctxTag}`,
            source: 'local',
            sourceTag: isZh ? '本机·日均' : 'Mine·7d',
            color: colorMode === 'token' ? 'var(--hud-fg)' : 'var(--fg)',
            dashed: true,
            isLocal: true,
            maxConnectGapMs: 36 * 3_600_000,
            points: pts,
            latestVal: pts[pts.length - 1].val,
          });
        }
      }
    }
  }

  if (!Number.isFinite(minMs) || !Number.isFinite(maxMs)) {
    minMs = 0;
    maxMs = 0;
  }

  // Compute Y-axis bounds strictly from global (non-local) series when present so local or sparse-route
  // Vercel outliers (e.g. a single 670s hung request on a low-traffic Vertex route) never crush global lines.
  const robustUpperBound = (vals: number[]): number => {
    if (!vals.length) return 0;
    const rawMax = Math.max(...vals);
    if (vals.length < 8) return rawMax;
    const sorted = [...vals].sort((a, b) => a - b);
    const p95 = sorted[Math.floor((sorted.length - 1) * 0.95)];
    if (p95 > 0 && rawMax > Math.max(p95 * 3.5, 45)) {
      return Math.max(p95 * 1.4, Math.min(rawMax, p95 * 2.5));
    }
    return rawMax;
  };

  const orVals = series.filter((s) => s.source === 'openrouter').flatMap((s) => s.points.map((p) => p.val));
  const vcVals = series.filter((s) => s.source === 'vercel').flatMap((s) => s.points.map((p) => p.val));
  const globalVals = [...orVals, ...vcVals];
  const scaleVals = globalVals.length ? globalVals : series.flatMap((s) => s.points.map((p) => p.val));
  let yMin = 0;
  let yMax = 100;
  if (scaleVals.length) {
    const lo = Math.min(...scaleVals);
    if (metric === 'uptime') {
      if (lo >= 97) {
        yMin = 95;
        yMax = 100;
      } else if (lo >= 90) {
        yMin = 85;
        yMax = 100;
      } else {
        yMin = Math.max(0, Math.floor((lo - 5) / 10) * 10);
        yMax = 100;
      }
    } else if (metric === 'cache') {
      yMin = 0;
      yMax = 100;
    } else {
      let hi: number;
      if (orVals.length > 0) {
        const orHi = robustUpperBound(orVals);
        const vcCap = Math.max(orHi * 2.2, 25);
        const vcClampedHi = vcVals.length > 0 ? Math.min(robustUpperBound(vcVals), vcCap) : 0;
        hi = Math.max(orHi, vcClampedHi);
      } else {
        hi = robustUpperBound(scaleVals);
      }
      yMin = 0;
      yMax = niceMaxValue(hi * 1.12);
    }
  }

  return {
    effectiveRange,
    isIntraday,
    fallbackReason,
    minMs,
    maxMs,
    actualSpanHours,
    hasVercelData,
    series,
    yMin,
    yMax,
  };
}

export interface PulseHoverRow {
  id: string;
  label: string;
  source: PulseSeriesSource;
  sourceTag: string;
  color: string;
  isLocal?: boolean;
  val: number;
  calls?: number;
  lowSample?: boolean;
  tsMs: number;
}

/**
 * Find each series' nearest point to a target timestamp within a sensible snap tolerance,
 * avoiding false interpolation across idle gaps.
 */
export function findNearestHoverRows(
  series: PulseChartSeries[],
  targetMs: number,
  isIntraday: boolean,
  metric: PulseChartMetric,
): { anchorMs: number; rows: PulseHoverRow[] } {
  const globalTolMs = isIntraday ? 15 * 60_000 : 18 * 3_600_000;
  const localTolMs = isIntraday ? 22 * 60_000 : 18 * 3_600_000;
  const rows: PulseHoverRow[] = [];
  let bestAnchorMs = targetMs;
  let bestGlobalDist = Infinity;

  for (const s of series) {
    const tol = s.isLocal ? localTolMs : globalTolMs;
    let bestPt: PulseChartPoint | null = null;
    let bestDist = Infinity;
    for (const pt of s.points) {
      const dist = Math.abs(pt.tsMs - targetMs);
      if (dist <= tol && dist < bestDist) {
        bestDist = dist;
        bestPt = pt;
      }
    }
    if (bestPt) {
      if (!s.isLocal && bestDist < bestGlobalDist) {
        bestGlobalDist = bestDist;
        bestAnchorMs = bestPt.tsMs;
      }
      rows.push({
        id: s.id,
        label: s.label,
        source: s.source,
        sourceTag: s.sourceTag,
        color: s.color,
        isLocal: s.isLocal,
        val: bestPt.val,
        calls: bestPt.calls,
        lowSample: bestPt.lowSample,
        tsMs: bestPt.tsMs,
      });
    }
  }

  const lowerBetter = metric === 'ttft' || metric === 'e2e';
  rows.sort((a, b) => (lowerBetter ? a.val - b.val : b.val - a.val));
  return { anchorMs: bestAnchorMs, rows };
}
