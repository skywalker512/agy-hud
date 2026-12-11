/**
 * Shared, dependency-free Gemini Pulse core: model catalog, OpenRouter SSR/API parsers,
 * GCP incident filtering & URL sanitization, status classification, and 5m intraday ring buffer.
 *
 * Consumed directly by:
 * - AGY-HUD sidecar (`plugin/sidecars/hud_panel/lib/gemini-pulse.ts`, Node 22 native TS)
 * - Cloudflare Worker (`workers/gemini-pulse/src/index.ts`, Wrangler/esbuild)
 * - Launch site `/pulse/` (`site/src/pulse/pulseApi.ts`, Vite)
 *
 * Lives inside `plugin/` so the installed Antigravity sidecar stays 100% self-contained.
 */

export interface GeminiPulseModelSpec {
  family: string;
  slug: string;
  label: string;
  shortLabel: string;
  color: string;
}

export const GEMINI_PULSE_MODELS: readonly GeminiPulseModelSpec[] = Object.freeze([
  { family: 'gemini-4-neon', slug: 'google/gemini-4-neon', label: 'Gemini 4 Neon', shortLabel: 'Neon', color: '#4f86f7' },
  { family: 'gemini-4-hydrogen', slug: 'google/gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', shortLabel: 'Hydrogen', color: '#34d399' },
  { family: 'gemini-4-carbon', slug: 'google/gemini-4-carbon', label: 'Gemini 4 Carbon', shortLabel: 'Carbon', color: '#a78bfa' },
  { family: 'gemini-4-argon', slug: 'google/gemini-4-argon', label: 'Gemini 4 Argon', shortLabel: 'Argon', color: '#fbbf24' },
  { family: 'gemini-3.8-flash', slug: 'google/gemini-3.8-flash', label: 'Gemini 3.8 Flash', shortLabel: '3.8 Flash', color: '#f87171' },
]);

export const GEMINI_PULSE_FAMILY_SET: ReadonlySet<string> = new Set(
  GEMINI_PULSE_MODELS.map((m) => m.family),
);

export const GCP_STATUS_ROOT = 'https://status.cloud.google.com/';
export const GCP_GEMINI_RE = /vertex|gemini|generative|ai platform|cloud ai|model garden/i;

export const INTRADAY_BUCKET_MS = 5 * 60_000;
export const INTRADAY_MAX_AGE_MS = 24 * 3_600_000;
export const INTRADAY_MAX_POINTS = 288;

export const PULSE_TTFT_THRESHOLDS = Object.freeze({
  warnSec: 4.0,
  badSec: 8.0,
  degradedP50Sec: 9.0,
  degradedP90Sec: 20.0,
  outageUptimePct: 85,
  degradedUptimePct: 98,
  dualSourceHealthyTtftSec: 3.5,
});

export function computeSeriesMedian(points?: ReadonlyArray<{ value: number }> | null): number | null {
  if (!points || points.length === 0) return null;
  const vals = points
    .map((p) => p?.value)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);
  if (!vals.length) return null;
  const mid = Math.floor(vals.length / 2);
  return vals.length % 2 === 1 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
}

/**
 * Classify a model's current TTFT relative to its own 7-day median baseline so
 * slow-by-design thinking models (4-8s normal P50) aren't permanently painted amber.
 */
export function classifyTtftTone(
  ttftSec: number | null | undefined,
  baseline7dSec?: number | null,
): 'ok' | 'warn' | 'bad' {
  if (typeof ttftSec !== 'number' || !Number.isFinite(ttftSec) || ttftSec <= 0) return 'ok';
  const base = typeof baseline7dSec === 'number' && Number.isFinite(baseline7dSec) && baseline7dSec > 0
    ? baseline7dSec
    : null;
  const badLimit = base !== null ? Math.max(PULSE_TTFT_THRESHOLDS.badSec, base * 2.2) : PULSE_TTFT_THRESHOLDS.badSec;
  const warnLimit = base !== null ? Math.max(PULSE_TTFT_THRESHOLDS.warnSec, base * 1.45) : PULSE_TTFT_THRESHOLDS.warnSec;
  if (ttftSec >= badLimit) return 'bad';
  if (ttftSec >= warnLimit) return 'warn';
  return 'ok';
}

export type PulseHealthStatus = 'ok' | 'degraded' | 'outage';

export type PulseStatusReason =
  | 'ok'
  | 'gcp_incident'
  | 'uptime_outage'
  | 'uptime_degraded'
  | 'provider_degraded'
  | 'high_p50'
  | 'high_p90'
  | 'openrouter_routing';

export interface PulseRouteInfo {
  tag: string;
  provider: string;
  status: number;
  uptime5mPct: number | null;
  uptime30mPct: number | null;
  uptime1dPct: number | null;
  promptPricePerM: number | null;
  completionPricePerM: number | null;
  contextLength: number | null;
}

export interface GeminiVercelEndpointPulse {
  provider: string;
  providerSlug: string;
  status: number;
  p50TtftSec: number | null;
  p95TtftSec: number | null;
  p50Tps: number | null;
  p95Tps: number | null;
  uptime15mPct: number | null;
  uptime1hPct: number | null;
  uptime1dPct: number | null;
}

export interface GeminiSourcePulse {
  p50TtftSec: number | null;
  p90TtftSec?: number | null;
  p95TtftSec?: number | null;
  p50Tps: number | null;
  p95Tps?: number | null;
  uptime15mPct?: number | null;
  uptime30mPct?: number | null;
  uptime1hPct?: number | null;
  uptime1dPct?: number | null;
  cacheHitPct?: number | null;
  windowMinutes: number;
  primaryProvider: string;
  degradedProviders?: string[];
  endpoints?: GeminiVercelEndpointPulse[];
}

export interface GeminiModelSources {
  openrouter?: GeminiSourcePulse | null;
  vercel?: GeminiSourcePulse | null;
}

export interface GeminiEndpointPulse {
  endpointId: string;
  providerName: string;
  providerSlug: string;
  cacheHitPct: number | null;
  p50TtftSec: number | null;
  p75TtftSec: number | null;
  p90TtftSec: number | null;
  p95TtftSec?: number | null;
  p99TtftSec?: number | null;
  meanTtftSec?: number | null;
  p50Tps: number | null;
  p75Tps?: number | null;
  p90Tps: number | null;
  p95Tps?: number | null;
  p99Tps?: number | null;
  effectiveInputPrice?: number | null;
  effectiveOutputPrice?: number | null;
  totalTokens?: number;
  requestCount: number;
  windowMinutes: number;
}

export interface GeminiTimeSeriesPoint {
  x: string;
  tsMs: number;
  value: number;
  byProvider?: Record<string, number>;
}

export interface GeminiUptimeBucket {
  x: string;
  tsMs: number;
  availability: number;
  rawAvailability: number | null;
}

export interface GeminiIntradayPoint {
  bucketMs: number;
  x: string;
  p50TtftSec: number | null;
  p90TtftSec?: number | null;
  p99TtftSec?: number | null;
  p50Tps: number | null;
  cacheHitPct: number | null;
  uptime5mPct?: number | null;
  uptime30mPct: number | null;
  requestCount30m?: number;
  vercelTtftSec?: number | null;
  vercelTps?: number | null;
  vercelUptime15mPct?: number | null;
  vercelUptime1hPct?: number | null;
  byProvider?: Record<string, { ttft?: number | null; tps?: number | null; cache?: number | null }>;
}

export interface GeminiModelTimeSeries {
  ttft7d: GeminiTimeSeriesPoint[];
  vercelTtft7d?: GeminiTimeSeriesPoint[];
  e2e7d?: GeminiTimeSeriesPoint[];
  tps7d: GeminiTimeSeriesPoint[];
  cache7d: GeminiTimeSeriesPoint[];
  uptime7d?: GeminiTimeSeriesPoint[];
  vercelUptime7d?: GeminiTimeSeriesPoint[];
  uptime24h: GeminiUptimeBucket[];
  intraday30m?: GeminiIntradayPoint[];
}

export interface GcpActiveIncident {
  id: string;
  service: string;
  severity: string;
  impact: string;
  summary: string;
  begin: string;
  url: string;
}

export interface OpenRouterHtmlParsed {
  permaslug: string | null;
  weightedCacheHitPct: number | null;
  endpoints: GeminiEndpointPulse[];
  uptime24h: GeminiUptimeBucket[];
  toolCallErrorPct?: number | null;
  toolCalls24h?: number;
  reasoningSharePct?: number | null;
  avgPromptTokens?: number | null;
  avgOutputTokens?: number | null;
}

export interface OpenRouterEndpointsParsed {
  uptime5mPct: number | null;
  uptime30mPct: number | null;
  uptime1dPct: number | null;
  degradedProviders: string[];
  permaslugFallback: string | null;
  endpointCount: number;
  routes: PulseRouteInfo[];
}

export function roundNum(v: number | null | undefined, digits = 2): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

export function finiteNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function clampPct(v: unknown, digits = 1): number | null {
  const n = finiteNum(v);
  if (n === null) return null;
  const r = roundNum(n, digits);
  if (r === null) return null;
  return Math.max(0, Math.min(100, r));
}

export function normalizeProviderLabel(raw: string): string {
  const s = String(raw || '').trim();
  if (/vertex/i.test(s)) return 'Google Vertex';
  if (/ai[- ]?studio/i.test(s)) return 'AI Studio';
  return s.replace(/\s*\(\d+\)\s*$/, '').trim() || 'Provider';
}

export function parseUtcTimestampMs(raw: string): number {
  const s = String(raw || '').trim();
  if (!s) return 0;
  // "2026-11-23 03:50:00" or "2026-11-18"
  const iso = s.includes('T')
    ? s
    : s.includes(' ')
      ? `${s.replace(' ', 'T')}Z`
      : `${s}T12:00:00Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export function formatUtcBucketLabel(ms: number): string {
  const iso = new Date(ms).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

/**
 * Strictly enforce that incident links point to `https://status.cloud.google.com/...`.
 * Blocks `javascript:`, `data:`, and arbitrary third-party URLs from untrusted feeds.
 */
export function sanitizeGcpIncidentUrl(raw: unknown): string {
  if (typeof raw !== 'string') return GCP_STATUS_ROOT;
  const trimmed = raw.trim();
  if (!trimmed) return GCP_STATUS_ROOT;
  if (/^https:\/\/status\.cloud\.google\.com(\/|$)/i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      if (u.protocol === 'https:' && u.hostname.toLowerCase() === 'status.cloud.google.com') {
        return u.toString();
      }
    } catch {
      return GCP_STATUS_ROOT;
    }
  }
  return GCP_STATUS_ROOT;
}

/**
 * Sanitize an untrusted incident record (from remote feeds or localStorage cache).
 */
export function sanitizeIncident(raw: unknown): GcpActiveIncident | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id.slice(0, 80) : '';
  const summary = typeof r.summary === 'string' ? r.summary.slice(0, 240) : '';
  if (!id && !summary) return null;
  return {
    id: id || summary.slice(0, 32),
    service: typeof r.service === 'string' && r.service.trim() ? r.service.slice(0, 120) : 'Google Cloud AI',
    severity: typeof r.severity === 'string' && r.severity.trim() ? r.severity.toLowerCase().slice(0, 32) : 'medium',
    impact: typeof r.impact === 'string' && r.impact.trim() ? r.impact.slice(0, 64) : 'SERVICE_DISRUPTION',
    summary,
    begin: typeof r.begin === 'string' ? r.begin.slice(0, 64) : '',
    url: sanitizeGcpIncidentUrl(r.url),
  };
}

/**
 * Evenly downsample 24h availability buckets to <=maxPoints while preserving the latest point
 * and keeping the lowest availability (outage dip) in every window.
 */
export function downsampleUptimeBuckets(
  parsed: GeminiUptimeBucket[],
  maxPoints = 72,
): GeminiUptimeBucket[] {
  if (parsed.length <= maxPoints) return parsed;
  const out: GeminiUptimeBucket[] = [];
  const step = Math.ceil(parsed.length / maxPoints);
  for (let i = 0; i < parsed.length; i += step) {
    let chosen = parsed[i];
    for (let j = i + 1; j < Math.min(parsed.length, i + step); j++) {
      if (parsed[j].availability < chosen.availability) chosen = parsed[j];
    }
    out.push(chosen);
  }
  const last = parsed[parsed.length - 1];
  if (out[out.length - 1]?.x !== last.x) out.push(last);
  return out;
}

/**
 * Extract 24h availability buckets embedded in OpenRouter model SSR HTML (`model-uptime`).
 */
export function parseOpenRouterUptimeBuckets(unescHtml: string): GeminiUptimeBucket[] {
  const m = /"buckets":(\[\{"timestamp":"[^"]+"[\s\S]*?\}\])/.exec(unescHtml);
  if (!m) return [];
  try {
    const arr = JSON.parse(m[1]);
    if (!Array.isArray(arr) || !arr.length) return [];
    const parsed: GeminiUptimeBucket[] = [];
    for (const row of arr) {
      if (!row || typeof row.timestamp !== 'string') continue;
      const avail = clampPct(row.availability, 2);
      if (avail === null) continue;
      const rawAvail = clampPct(row.availabilityWithoutRouting, 2);
      const tsMs = parseUtcTimestampMs(row.timestamp);
      parsed.push({
        x: row.timestamp.slice(0, 16),
        tsMs,
        availability: avail,
        rawAvailability: rawAvail,
      });
    }
    return downsampleUptimeBuckets(parsed, 72);
  } catch {
    return [];
  }
}

/**
 * Parse OpenRouter `/api/frontend/v1/stats/{latency,latency-e2e,throughput,cache-hit-rate,uptime}-comparison` JSON.
 */
export function parseOpenRouterComparisonSeries(
  raw: any,
  kind: 'ttft' | 'e2e' | 'tps' | 'cache' | 'uptime',
  endpoints: Array<{ endpointId?: string; providerName?: string; providerSlug?: string }> = [],
): GeminiTimeSeriesPoint[] {
  const rows = Array.isArray(raw?.data) ? raw.data : [];
  if (!rows.length) return [];

  const epPriority = new Map<string, number>();
  const epLabel = new Map<string, string>();
  endpoints.forEach((ep, idx) => {
    const id = String(ep.endpointId || '');
    if (id) {
      epPriority.set(id, idx);
      epLabel.set(id, normalizeProviderLabel(String(ep.providerName || ep.providerSlug || '')));
    }
  });
  const primaryId = String(endpoints[0]?.endpointId || '');

  const out: GeminiTimeSeriesPoint[] = [];
  for (const row of rows) {
    if (!row || typeof row.x !== 'string' || !row.y || typeof row.y !== 'object') continue;
    const xLabel = row.x.slice(0, 10);
    const tsMs = parseUtcTimestampMs(row.x);
    const entries = Object.entries(row.y as Record<string, unknown>)
      .filter(([, v]) => typeof v === 'number' && Number.isFinite(v) && v > 0)
      .map(([epId, v]) => {
        const num = v as number;
        const scaled =
          kind === 'ttft' || kind === 'e2e'
            ? roundNum(num / 1000, 2) ?? 0
            : kind === 'cache'
              ? Math.max(0, Math.min(100, roundNum(num, 1) ?? 0))
              : kind === 'uptime'
                ? Math.max(0, Math.min(100, roundNum(num, 2) ?? 0))
                : roundNum(num, 1) ?? 0;
        return {
          epId,
          val: scaled,
          prio: epPriority.has(epId) ? epPriority.get(epId)! : 999,
          provider: epLabel.get(epId) || '',
        };
      })
      .filter((e) => e.val > 0);

    if (!entries.length) continue;

    // Headline value: primary high-volume endpoint if present, otherwise median across endpoints
    const primaryHit = primaryId ? entries.find((e) => e.epId === primaryId) : null;
    let headline = primaryHit ? primaryHit.val : null;
    if (headline === null) {
      const known = entries.filter((e) => e.prio < 999).sort((a, b) => a.prio - b.prio);
      if (known.length > 0) {
        headline = known[0].val;
      } else {
        const vals = entries.map((e) => e.val).sort((a, b) => a - b);
        const mid = Math.floor(vals.length / 2);
        headline = vals.length % 2 === 1 ? vals[mid] : roundNum((vals[mid - 1] + vals[mid]) / 2, kind === 'tps' || kind === 'cache' ? 1 : 2) ?? vals[mid];
      }
    }

    const byProvider: Record<string, number> = {};
    const sortedKnown = entries.filter((e) => e.provider).sort((a, b) => a.prio - b.prio);
    for (const e of sortedKnown) {
      if (!(e.provider in byProvider)) {
        byProvider[e.provider] = e.val;
      }
    }

    out.push({
      x: xLabel,
      tsMs,
      value: headline,
      ...(Object.keys(byProvider).length > 0 ? { byProvider } : {}),
    });
  }

  // OpenRouter's uptime-comparison endpoint returns 11-31 days while other 7d curves return ~8 days;
  // trim uptime to the latest 8 points so 7d charts align cleanly across metrics.
  if (kind === 'uptime' && out.length > 8) {
    return out.slice(-8);
  }
  return out;
}

/**
 * Low-CPU targeted extractor for OpenRouter model page SSR HTML.
 * Avoids full-page string unescaping (safe within Cloudflare Workers' 10ms CPU budget),
 * anchors stats objects strictly to `"stats":`, and downsamples 24h uptime evenly.
 */
export function parseOpenRouterModelHtml(html: string): OpenRouterHtmlParsed {
  if (!html || typeof html !== 'string') {
    return { permaslug: null, weightedCacheHitPct: null, endpoints: [], uptime24h: [] };
  }

  // 1) Permaslug
  let permaslug: string | null = null;
  let psPos = 0;
  while (psPos >= 0 && !permaslug) {
    const idx = html.indexOf('permaslug', psPos);
    if (idx < 0) break;
    const chunk = html.slice(Math.max(0, idx - 4), idx + 140).replace(/\\"/g, '"');
    const m = /"permaslug":"(google\/[a-zA-Z0-9._-]+)"/.exec(chunk);
    if (m) permaslug = m[1];
    psPos = idx + 12;
  }

  // 2) Weighted cache hit rate + providerSummaries metadata
  let weightedCacheHitPct: number | null = null;
  const providerMeta = new Map<
    string,
    {
      providerName?: string;
      providerSlug?: string;
      cacheHitRate?: number;
      totalTokens?: number;
      effectiveInputPrice?: number;
      effectiveOutputPrice?: number;
    }
  >();
  let cachePos = 0;
  while (cachePos >= 0) {
    const idx = html.indexOf('weightedCacheHitRate', cachePos);
    if (idx < 0) break;
    const chunk = html.slice(Math.max(0, idx - 4), idx + 6000).replace(/\\"/g, '"');
    const cm = /"weightedCacheHitRate":([0-9.]+|null),"providerSummaries":(\[[^\]]*\])/.exec(chunk);
    if (cm) {
      if (cm[1] !== 'null') {
        const rate = Number(cm[1]);
        if (Number.isFinite(rate) && rate >= 0 && rate <= 1) {
          weightedCacheHitPct = roundNum(rate * 100, 1);
        }
      }
      try {
        const arr = JSON.parse(cm[2]);
        if (Array.isArray(arr)) {
          for (const p of arr) {
            if (p && typeof p.endpointId === 'string') {
              providerMeta.set(p.endpointId, p);
            }
          }
        }
      } catch {
        /* ignore malformed chunk */
      }
    }
    cachePos = idx + 24;
  }

  // 3) Latest daily aggregate stats (tool-call error rate, reasoning share & avg prompt/output tokens)
  let toolCallErrorPct: number | null = null;
  let toolCalls24h = 0;
  let reasoningSharePct: number | null = null;
  let avgPromptTokens: number | null = null;
  let avgOutputTokens: number | null = null;
  const toolIdx = html.lastIndexOf('requests_with_tool_call_errors');
  if (toolIdx >= 0) {
    const chunk = html.slice(Math.max(0, toolIdx - 560), toolIdx + 120).replace(/\\"/g, '"');
    const dm =
      /"total_completion_tokens":(\d+)(?:,"total_prompt_tokens":(\d+))?[^}]*?"total_native_tokens_reasoning":(\d+)(?:,"count":(\d+))?[^}]*?"total_tool_calls":(\d+),"requests_with_tool_call_errors":(\d+)/.exec(
        chunk,
      );
    if (dm) {
      const compTok = Number(dm[1]);
      const promptTok = dm[2] ? Number(dm[2]) : 0;
      const reasonTok = Number(dm[3]);
      const reqCnt = dm[4] ? Number(dm[4]) : 0;
      const toolCalls = Number(dm[5]);
      const toolErrs = Number(dm[6]);
      if (Number.isFinite(toolCalls) && toolCalls > 0) {
        toolCalls24h = toolCalls;
        toolCallErrorPct = roundNum((toolErrs / toolCalls) * 100, 2);
      }
      if (Number.isFinite(compTok) && compTok > 0 && Number.isFinite(reasonTok) && reasonTok >= 0) {
        reasoningSharePct = Math.max(0, Math.min(100, roundNum((reasonTok / compTok) * 100, 1) ?? 0));
      }
      if (Number.isFinite(reqCnt) && reqCnt > 0) {
        if (Number.isFinite(promptTok) && promptTok > 0) avgPromptTokens = Math.round(promptTok / reqCnt);
        if (Number.isFinite(compTok) && compTok > 0) avgOutputTokens = Math.round(compTok / reqCnt);
      }
    }
  }

  // 4) 30m endpoint stats blocks anchored strictly on `"stats":`
  const byEp = new Map<string, GeminiEndpointPulse>();
  let stPos = 0;
  while (stPos >= 0) {
    const idx = html.indexOf('endpoint_id', stPos);
    if (idx < 0) break;
    const chunk = html.slice(Math.max(0, idx - 32), idx + 760).replace(/\\"/g, '"');
    const sm = /"stats":(\{"endpoint_id":"[^"]+"[^}]+\})/.exec(chunk);
    if (sm) {
      try {
        const st = JSON.parse(sm[1]);
        if (st && typeof st.endpoint_id === 'string' && !byEp.has(st.endpoint_id)) {
          const meta = providerMeta.get(st.endpoint_id);
          const p50Ms = typeof st.p50_latency === 'number' && st.p50_latency > 0 ? st.p50_latency : null;
          const p75Ms = typeof st.p75_latency === 'number' && st.p75_latency > 0 ? st.p75_latency : null;
          const p90Ms = typeof st.p90_latency === 'number' && st.p90_latency > 0 ? st.p90_latency : null;
          const p95Ms = typeof st.p95_latency === 'number' && st.p95_latency > 0 ? st.p95_latency : null;
          const p99Ms = typeof st.p99_latency === 'number' && st.p99_latency > 0 ? st.p99_latency : null;
          const meanMs = typeof st.mean_latency === 'number' && st.mean_latency > 0 ? st.mean_latency : null;
          const p50Tps = typeof st.p50_throughput === 'number' && st.p50_throughput > 0 ? st.p50_throughput : null;
          const p75Tps = typeof st.p75_throughput === 'number' && st.p75_throughput > 0 ? st.p75_throughput : null;
          const p90Tps = typeof st.p90_throughput === 'number' && st.p90_throughput > 0 ? st.p90_throughput : null;
          const p95Tps = typeof st.p95_throughput === 'number' && st.p95_throughput > 0 ? st.p95_throughput : null;
          const p99Tps = typeof st.p99_throughput === 'number' && st.p99_throughput > 0 ? st.p99_throughput : null;
          const cacheHitPct =
            typeof meta?.cacheHitRate === 'number' && meta.cacheHitRate >= 0 && meta.cacheHitRate <= 1
              ? roundNum(meta.cacheHitRate * 100, 1)
              : null;
          const effIn =
            typeof meta?.effectiveInputPrice === 'number' && Number.isFinite(meta.effectiveInputPrice)
              ? roundNum(meta.effectiveInputPrice, 3)
              : null;
          const effOut =
            typeof meta?.effectiveOutputPrice === 'number' && Number.isFinite(meta.effectiveOutputPrice)
              ? roundNum(meta.effectiveOutputPrice, 2)
              : null;
          byEp.set(st.endpoint_id, {
            endpointId: st.endpoint_id,
            providerName: typeof meta?.providerName === 'string' ? meta.providerName : '',
            providerSlug: typeof meta?.providerSlug === 'string' ? meta.providerSlug : '',
            cacheHitPct,
            p50TtftSec: p50Ms !== null ? roundNum(p50Ms / 1000, 2) : null,
            p75TtftSec: p75Ms !== null ? roundNum(p75Ms / 1000, 2) : null,
            p90TtftSec: p90Ms !== null ? roundNum(p90Ms / 1000, 2) : null,
            ...(p95Ms !== null ? { p95TtftSec: roundNum(p95Ms / 1000, 2) } : {}),
            ...(p99Ms !== null ? { p99TtftSec: roundNum(p99Ms / 1000, 2) } : {}),
            ...(meanMs !== null ? { meanTtftSec: roundNum(meanMs / 1000, 2) } : {}),
            p50Tps: p50Tps !== null ? roundNum(p50Tps, 1) : null,
            ...(p75Tps !== null ? { p75Tps: roundNum(p75Tps, 1) } : {}),
            p90Tps: p90Tps !== null ? roundNum(p90Tps, 1) : null,
            ...(p95Tps !== null ? { p95Tps: roundNum(p95Tps, 1) } : {}),
            ...(p99Tps !== null ? { p99Tps: roundNum(p99Tps, 1) } : {}),
            ...(effIn !== null ? { effectiveInputPrice: effIn } : {}),
            ...(effOut !== null ? { effectiveOutputPrice: effOut } : {}),
            ...(typeof meta?.totalTokens === 'number' && meta.totalTokens > 0 ? { totalTokens: Math.round(meta.totalTokens) } : {}),
            requestCount: typeof st.request_count === 'number' && st.request_count > 0 ? Math.round(st.request_count) : 0,
            windowMinutes: typeof st.window_minutes === 'number' && st.window_minutes > 0 ? st.window_minutes : 30,
          });
        }
      } catch {
        /* ignore malformed stats object */
      }
    }
    stPos = idx + 16;
  }

  const endpoints = [...byEp.values()].sort((a, b) => b.requestCount - a.requestCount);

  // 5) 24h availability buckets (targeted slice around `availabilityWithoutRouting` or `buckets`)
  let uptime24h: GeminiUptimeBucket[] = [];
  const availIdx = html.indexOf('availabilityWithoutRouting');
  const bStart = availIdx >= 0 ? html.lastIndexOf('buckets', availIdx) : html.indexOf('buckets');
  if (bStart >= 0) {
    const bChunk = html.slice(Math.max(0, bStart - 4), bStart + 28000).replace(/\\"/g, '"');
    uptime24h = parseOpenRouterUptimeBuckets(bChunk);
  }

  return {
    permaslug,
    weightedCacheHitPct,
    endpoints,
    uptime24h,
    ...(toolCallErrorPct !== null ? { toolCallErrorPct } : {}),
    ...(toolCalls24h > 0 ? { toolCalls24h } : {}),
    ...(reasoningSharePct !== null ? { reasoningSharePct } : {}),
    ...(avgPromptTokens !== null ? { avgPromptTokens } : {}),
    ...(avgOutputTokens !== null ? { avgOutputTokens } : {}),
  };
}

/**
 * Parse OpenRouter `/api/v1/models/<slug>/endpoints` JSON for 5m/30m/1d uptime & provider status flags.
 */
export function parseOpenRouterEndpointsJson(raw: any): OpenRouterEndpointsParsed {
  const eps = Array.isArray(raw?.data?.endpoints) ? raw.data.endpoints : [];
  if (!eps.length) {
    return {
      uptime5mPct: null,
      uptime30mPct: null,
      uptime1dPct: null,
      degradedProviders: [],
      permaslugFallback: null,
      endpointCount: 0,
      routes: [],
    };
  }

  let permaslugFallback: string | null = null;
  for (const e of eps) {
    if (!permaslugFallback && typeof e?.name === 'string') {
      const m = /(google\/[a-zA-Z0-9._-]+)$/.exec(e.name.trim());
      if (m) permaslugFallback = m[1];
    }
  }

  const isStandard = (tag: string) => {
    const t = String(tag || '').toLowerCase();
    return t === 'google-vertex/global' || t === 'google-ai-studio';
  };
  const stdEps = eps.filter((e: any) => isStandard(e?.tag));
  const pool = stdEps.length > 0 ? stdEps : eps;

  const uptimes5m: number[] = [];
  const uptimes30m: number[] = [];
  const uptimes1d: number[] = [];
  const degradedProviders: string[] = [];
  for (const e of pool) {
    const tag = String(e?.tag || e?.provider_name || 'provider');
    const up5 = clampPct(e?.uptime_last_5m, 1);
    const up30 = clampPct(e?.uptime_last_30m, 1);
    const up1d = clampPct(e?.uptime_last_1d, 1);
    if (up5 !== null) uptimes5m.push(up5);
    if (up30 !== null) uptimes30m.push(up30);
    if (up1d !== null) uptimes1d.push(up1d);
    const st = typeof e?.status === 'number' ? e.status : 0;
    // Do not mark a route degraded when its 30m uptime is >= 99% despite a stale negative status flag
    if ((up30 !== null && up30 < 95) || (st < 0 && (up30 === null || up30 < 99))) {
      const label = normalizeProviderLabel(tag);
      if (!degradedProviders.includes(label)) degradedProviders.push(label);
    }
  }

  const routes: PulseRouteInfo[] = eps.slice(0, 12).map((e: any) => {
    const tag = String(e?.tag || e?.provider_name || 'provider').slice(0, 80);
    const rawPrompt = e?.pricing?.prompt !== undefined ? Number(e.pricing.prompt) : NaN;
    const rawComp = e?.pricing?.completion !== undefined ? Number(e.pricing.completion) : NaN;
    return {
      tag,
      provider: normalizeProviderLabel(String(e?.provider_name || tag)),
      status: typeof e?.status === 'number' && Number.isFinite(e.status) ? e.status : 0,
      uptime5mPct: clampPct(e?.uptime_last_5m, 1),
      uptime30mPct: clampPct(e?.uptime_last_30m, 1),
      uptime1dPct: clampPct(e?.uptime_last_1d, 1),
      promptPricePerM: Number.isFinite(rawPrompt) && rawPrompt >= 0 ? roundNum(rawPrompt * 1_000_000, 3) : null,
      completionPricePerM: Number.isFinite(rawComp) && rawComp >= 0 ? roundNum(rawComp * 1_000_000, 2) : null,
      contextLength: typeof e?.context_length === 'number' && Number.isFinite(e.context_length) && e.context_length > 0
        ? Math.round(e.context_length)
        : null,
    };
  });

  return {
    uptime5mPct: uptimes5m.length > 0 ? roundNum(Math.min(...uptimes5m), 1) : null,
    uptime30mPct: uptimes30m.length > 0 ? roundNum(Math.min(...uptimes30m), 1) : null,
    uptime1dPct: uptimes1d.length > 0 ? roundNum(Math.min(...uptimes1d), 1) : null,
    degradedProviders,
    permaslugFallback,
    endpointCount: eps.length,
    routes,
  };
}

/**
 * Parse Vercel AI Gateway `/v1/models/<slug>/endpoints` JSON (1h latency/throughput + 15m/1h/1d uptime).
 * Handles nullable `latency_last_1h` / `throughput_last_1h` cleanly (e.g. `google` provider).
 */
export function parseVercelEndpointsJson(raw: any): GeminiSourcePulse | null {
  const eps = Array.isArray(raw?.data?.endpoints) ? raw.data.endpoints : [];
  if (!eps.length) return null;

  const parsedEps: GeminiVercelEndpointPulse[] = [];
  const up15s: number[] = [];
  const up1hs: number[] = [];
  const up1ds: number[] = [];
  const degradedProviders: string[] = [];

  for (const e of eps) {
    if (!e || typeof e !== 'object') continue;
    const slug = String(e.provider_name || e.name || '').trim().toLowerCase();
    const provider = slug === 'vertex'
      ? 'Google Vertex'
      : slug === 'google'
        ? 'Google AI'
        : normalizeProviderLabel(String(e.provider_name || e.name || 'Provider'));
    const status = typeof e.status === 'number' && Number.isFinite(e.status) ? e.status : 0;
    const lat = e.latency_last_1h && typeof e.latency_last_1h === 'object' ? e.latency_last_1h : null;
    const thr = e.throughput_last_1h && typeof e.throughput_last_1h === 'object' ? e.throughput_last_1h : null;
    const p50Ms = finiteNum(lat?.p50);
    const p95Ms = finiteNum(lat?.p95);
    const p50Tps = finiteNum(thr?.p50);
    const p95Tps = finiteNum(thr?.p95);
    const u15 = clampPct(e.uptime_last_15m, 1);
    const u1h = clampPct(e.uptime_last_1h, 1);
    const u1d = clampPct(e.uptime_last_1d, 1);
    if (u15 !== null) up15s.push(u15);
    if (u1h !== null) up1hs.push(u1h);
    if (u1d !== null) up1ds.push(u1d);
    parsedEps.push({
      provider,
      providerSlug: slug.slice(0, 48),
      status,
      p50TtftSec: p50Ms !== null && p50Ms > 0 ? roundNum(p50Ms / 1000, 2) : null,
      p95TtftSec: p95Ms !== null && p95Ms > 0 ? roundNum(p95Ms / 1000, 2) : null,
      p50Tps: p50Tps !== null && p50Tps > 0 ? roundNum(p50Tps, 1) : null,
      p95Tps: p95Tps !== null && p95Tps > 0 ? roundNum(p95Tps, 1) : null,
      uptime15mPct: u15,
      uptime1hPct: u1h,
      uptime1dPct: u1d,
    });
  }

  if (!parsedEps.length) return null;

  // Prefer Vertex when it carries sane live 1h latency/throughput (avoid sparse-route >180s hung outliers when a healthy sibling exists)
  const MAX_SANE_TTFT_SEC = 180;
  const withSaneTtft = parsedEps.filter((e) => e.p50TtftSec !== null && e.p50TtftSec <= MAX_SANE_TTFT_SEC);
  const withPerf = parsedEps.filter((e) => e.p50TtftSec !== null || e.p50Tps !== null);
  const primary =
    withSaneTtft.find((e) => e.providerSlug === 'vertex') ||
    withSaneTtft[0] ||
    withPerf.find((e) => e.providerSlug === 'vertex') ||
    withPerf[0] ||
    parsedEps.find((e) => e.providerSlug === 'vertex') ||
    parsedEps[0];

  // Track primary endpoint uptime & degradation (prefer 15m fine-grained uptime; avoid letting a secondary/idle endpoint falsely degrade Vertex)
  const uptime15mPct = primary.uptime15mPct ?? (up15s.length > 0 ? roundNum(Math.min(...up15s), 1) : null);
  const uptime1hPct = primary.uptime1hPct ?? (up1hs.length > 0 ? roundNum(Math.min(...up1hs), 1) : null);
  const uptime1dPct = primary.uptime1dPct ?? (up1ds.length > 0 ? roundNum(Math.min(...up1ds), 1) : null);
  const primaryUptime = primary.uptime15mPct ?? primary.uptime1hPct;
  if (
    (primaryUptime !== null && primaryUptime < 95) ||
    (primary.status < 0 && (primaryUptime === null || primaryUptime < 99))
  ) {
    degradedProviders.push(primary.provider);
  }

  if (
    primary.p50TtftSec === null &&
    primary.p50Tps === null &&
    uptime15mPct === null &&
    uptime1hPct === null
  ) {
    return null;
  }

  return {
    p50TtftSec: primary.p50TtftSec,
    ...(primary.p95TtftSec !== null ? { p95TtftSec: primary.p95TtftSec } : {}),
    p50Tps: primary.p50Tps,
    ...(primary.p95Tps !== null ? { p95Tps: primary.p95Tps } : {}),
    ...(uptime15mPct !== null ? { uptime15mPct } : {}),
    ...(uptime1hPct !== null ? { uptime1hPct } : {}),
    ...(uptime1dPct !== null ? { uptime1dPct } : {}),
    windowMinutes: 60,
    primaryProvider: primary.provider,
    ...(degradedProviders.length > 0 ? { degradedProviders } : {}),
    endpoints: parsedEps,
  };
}

/**
 * Build a batched multi-model URL for Vercel AI Gateway public history APIs
 * (`gateway-model-metrics/history` or `gateway-model-uptime/history`).
 */
export function buildVercelHistoryUrl(
  kind: 'metrics' | 'uptime',
  slugs: readonly string[],
  window: '1w' | '1d' | '1h',
  granularity: 'daily' | 'hourly' | 'quarterly' | 'minute',
): string {
  const params = new URLSearchParams();
  for (const slug of slugs) {
    if (slug) params.append('model', slug);
  }
  params.append('window', window);
  params.append('granularity', granularity);
  const path = kind === 'metrics'
    ? 'https://vercel.com/api/ai/gateway-model-metrics/history'
    : 'https://vercel.com/api/ai/gateway-model-uptime/history';
  return `${path}?${params.toString()}`;
}

/**
 * Parse Vercel AI Gateway `/api/ai/gateway-model-metrics/history?window=1w&granularity=daily`
 * into per-model 7d daily P50 TTFT series (keyed by model slug, e.g. `google/gemini-4-neon`).
 * Prefers `vertex` when well-covered, otherwise picks the highest-coverage provider so sparse
 * Vertex models still get clean 7d curves. Filters out extreme >180s sparse-sample outliers.
 */
export function parseVercelMetricsHistoryDaily(raw: any): Record<string, GeminiTimeSeriesPoint[]> {
  const results = Array.isArray(raw?.results) ? raw.results : [];
  if (!results.length) return {};

  const MAX_SANE_MS = 180_000;
  const byModel = new Map<string, Map<string, Map<string, { tsMs: number; val: number }>>>();

  for (const row of results) {
    if (!row || typeof row.model !== 'string' || typeof row.provider !== 'string') continue;
    const provRaw = row.provider.trim().toLowerCase();
    if (!provRaw || provRaw === 'gateway') continue;
    const buckets = Array.isArray(row.buckets) ? row.buckets : [];
    for (const b of buckets) {
      if (!b || typeof b.timestamp !== 'string') continue;
      const p50Ms = finiteNum(b?.latency?.p50);
      if (p50Ms === null || p50Ms <= 0 || p50Ms > MAX_SANE_MS) continue;
      const x = b.timestamp.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(x)) continue;
      const val = roundNum(p50Ms / 1000, 2);
      if (val === null || val <= 0) continue;
      let provMap = byModel.get(row.model);
      if (!provMap) {
        provMap = new Map();
        byModel.set(row.model, provMap);
      }
      let dayMap = provMap.get(provRaw);
      if (!dayMap) {
        dayMap = new Map();
        provMap.set(provRaw, dayMap);
      }
      dayMap.set(x, { tsMs: parseUtcTimestampMs(x), val });
    }
  }

  const out: Record<string, GeminiTimeSeriesPoint[]> = {};
  for (const [modelSlug, provMap] of byModel.entries()) {
    const provs = [...provMap.entries()].sort((a, b) => b[1].size - a[1].size);
    if (!provs.length) continue;
    const vertexEntry = provs.find(([p]) => p === 'vertex');
    const bestEntry = provs[0];
    const primarySlug =
      vertexEntry && (vertexEntry[1].size >= 4 || vertexEntry[1].size >= bestEntry[1].size)
        ? 'vertex'
        : bestEntry[0];

    const primaryDays = provMap.get(primarySlug)!;
    const allDates = [...primaryDays.keys()].sort();
    const series: GeminiTimeSeriesPoint[] = [];
    for (const x of allDates) {
      const hit = primaryDays.get(x);
      if (!hit) continue;
      const byProvider: Record<string, number> = {};
      for (const [pSlug, dMap] of provMap.entries()) {
        const pv = dMap.get(x);
        if (!pv) continue;
        const label = pSlug === 'vertex' ? 'Google Vertex' : pSlug === 'google' ? 'Google AI' : normalizeProviderLabel(pSlug);
        byProvider[label] = pv.val;
      }
      series.push({
        x,
        tsMs: hit.tsMs,
        value: hit.val,
        ...(Object.keys(byProvider).length > 0 ? { byProvider } : {}),
      });
    }
    if (series.length > 0) {
      out[modelSlug] = series.length > 8 ? series.slice(-8) : series;
    }
  }

  return out;
}

/**
 * Parse Vercel AI Gateway `/api/ai/gateway-model-uptime/history?window=1w&granularity=hourly`
 * and aggregate hourly uptime buckets into daily 7d averages per model slug (trimmed to latest 8 days).
 */
export function parseVercelUptimeHistoryDaily(raw: any): Record<string, GeminiTimeSeriesPoint[]> {
  const results = Array.isArray(raw?.results) ? raw.results : [];
  if (!results.length) return {};

  const byModel = new Map<string, Map<string, Map<string, { sum: number; count: number }>>>();

  for (const row of results) {
    if (!row || typeof row.model !== 'string' || typeof row.provider !== 'string') continue;
    const provRaw = row.provider.trim().toLowerCase();
    if (!provRaw) continue;
    const buckets = Array.isArray(row.buckets) ? row.buckets : [];
    for (const b of buckets) {
      if (!b || typeof b.timestamp !== 'string') continue;
      const up = clampPct(b.uptime, 2);
      if (up === null) continue;
      const x = b.timestamp.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(x)) continue;
      let provMap = byModel.get(row.model);
      if (!provMap) {
        provMap = new Map();
        byModel.set(row.model, provMap);
      }
      let dayMap = provMap.get(provRaw);
      if (!dayMap) {
        dayMap = new Map();
        provMap.set(provRaw, dayMap);
      }
      const acc = dayMap.get(x) || { sum: 0, count: 0 };
      acc.sum += up;
      acc.count += 1;
      dayMap.set(x, acc);
    }
  }

  const out: Record<string, GeminiTimeSeriesPoint[]> = {};
  for (const [modelSlug, provMap] of byModel.entries()) {
    const primarySlug = provMap.has('vertex')
      ? 'vertex'
      : provMap.has('ai-gateway')
        ? 'ai-gateway'
        : [...provMap.keys()][0];
    if (!primarySlug) continue;
    const primaryDays = provMap.get(primarySlug)!;
    const allDates = [...primaryDays.keys()].sort();
    const series: GeminiTimeSeriesPoint[] = [];
    for (const x of allDates) {
      const acc = primaryDays.get(x);
      if (!acc || acc.count <= 0) continue;
      const val = clampPct(acc.sum / acc.count, 2);
      if (val === null) continue;
      const byProvider: Record<string, number> = {};
      for (const [pSlug, dMap] of provMap.entries()) {
        if (pSlug === 'ai-gateway') continue;
        const pAcc = dMap.get(x);
        if (!pAcc || pAcc.count <= 0) continue;
        const pVal = clampPct(pAcc.sum / pAcc.count, 2);
        if (pVal === null) continue;
        const label = pSlug === 'vertex' ? 'Google Vertex' : pSlug === 'google' ? 'Google AI' : normalizeProviderLabel(pSlug);
        byProvider[label] = pVal;
      }
      series.push({
        x,
        tsMs: parseUtcTimestampMs(x),
        value: val,
        ...(Object.keys(byProvider).length > 0 ? { byProvider } : {}),
      });
    }
    if (series.length > 0) {
      out[modelSlug] = series.length > 8 ? series.slice(-8) : series;
    }
  }

  return out;
}

/**
 * Filter Google Cloud Service Health incidents.json for active Gemini / Vertex AI disruptions.
 */
export function parseGcpGeminiIncidents(raw: any): GcpActiveIncident[] {
  if (!Array.isArray(raw)) return [];
  const out: GcpActiveIncident[] = [];
  for (const inc of raw) {
    if (!inc || inc.end) continue;
    const service = String(inc.service_name || '');
    const desc = String(inc.external_desc || inc.most_recent_update?.text || '');
    const products = Array.isArray(inc.affected_products)
      ? inc.affected_products.map((p: any) => String(p?.title || '')).join(' ')
      : '';
    const matchesGemini = GCP_GEMINI_RE.test(`${service} ${desc} ${products}`);
    const isMajorMulti = /multiple products/i.test(service) && String(inc.severity || '').toLowerCase() === 'high';
    if (!matchesGemini && !isMajorMulti) continue;
    const rawUri =
      typeof inc.uri === 'string' && inc.uri
        ? inc.uri.startsWith('http')
          ? inc.uri
          : `${GCP_STATUS_ROOT}${inc.uri.replace(/^\/+/, '')}`
        : GCP_STATUS_ROOT;
    out.push({
      id: String(inc.id || inc.number || ''),
      service: service || 'Google Cloud AI',
      severity: String(inc.severity || 'medium').toLowerCase(),
      impact: String(inc.status_impact || 'SERVICE_DISRUPTION'),
      summary: desc.slice(0, 180),
      begin: String(inc.begin || inc.created || ''),
      url: sanitizeGcpIncidentUrl(rawUri),
    });
  }
  return out;
}

export function classifyModelPulseWithReason(
  params: {
    uptime30mPct: number | null;
    degradedProviders: string[];
    p50TtftSec: number | null;
    p90TtftSec: number | null;
    vercel?: GeminiSourcePulse | null;
    baseline7dTtftSec?: number | null;
    /** Optional trailing 5m intraday history to guard against Vercel's hourly latency bucket lag */
    recentIntraday?: ReadonlyArray<{
      bucketMs?: number;
      p50TtftSec?: number | null;
      p90TtftSec?: number | null;
      vercelTtftSec?: number | null;
    }>;
  },
  activeIncidents: GcpActiveIncident[],
): { status: PulseHealthStatus; reason: PulseStatusReason } {
  const hasHighIncident = activeIncidents.some((i) => i.severity === 'high' || /OUTAGE/i.test(i.impact));
  if (hasHighIncident) {
    return { status: 'outage', reason: 'gcp_incident' };
  }
  const v = params.vercel ?? null;
  const vUptime15 = v?.uptime15mPct ?? null;
  const vUptime1h = v?.uptime1hPct ?? null;
  const vUptime = vUptime15 ?? vUptime1h;
  if (
    (params.uptime30mPct !== null && params.uptime30mPct < PULSE_TTFT_THRESHOLDS.outageUptimePct) ||
    (vUptime !== null && vUptime < PULSE_TTFT_THRESHOLDS.outageUptimePct)
  ) {
    return { status: 'outage', reason: 'uptime_outage' };
  }
  if (activeIncidents.length > 0) {
    return { status: 'degraded', reason: 'gcp_incident' };
  }
  if (
    (params.uptime30mPct !== null && params.uptime30mPct < PULSE_TTFT_THRESHOLDS.degradedUptimePct) ||
    (vUptime !== null && vUptime < PULSE_TTFT_THRESHOLDS.degradedUptimePct)
  ) {
    return { status: 'degraded', reason: 'uptime_degraded' };
  }
  if (params.degradedProviders.length > 0 || (v?.degradedProviders && v.degradedProviders.length > 0)) {
    return { status: 'degraded', reason: 'provider_degraded' };
  }

  const base7d =
    typeof params.baseline7dTtftSec === 'number' && Number.isFinite(params.baseline7dTtftSec) && params.baseline7dTtftSec > 0
      ? params.baseline7dTtftSec
      : null;
  const p50Limit = base7d !== null ? Math.max(4.5, base7d * 1.85) : PULSE_TTFT_THRESHOLDS.degradedP50Sec;
  const p90Limit = base7d !== null ? Math.max(15.0, base7d * 3.8) : PULSE_TTFT_THRESHOLDS.degradedP90Sec;
  const vercelHealthyCap = base7d !== null
    ? Math.max(PULSE_TTFT_THRESHOLDS.dualSourceHealthyTtftSec, base7d * 1.35)
    : PULSE_TTFT_THRESHOLDS.dualSourceHealthyTtftSec;

  const orSlowP50 = params.p50TtftSec !== null && params.p50TtftSec >= p50Limit;
  const orSlowP90 = params.p90TtftSec !== null && params.p90TtftSec >= p90Limit;
  if (orSlowP50 || orSlowP90) {
    // Dual-source consensus: require BOTH 15m and 1h Vercel uptime >= 99% (so a fresh 15m dip vetoes consensus)
    // and, when >= 60m of intraday history is available, verify Vercel's hourly latency bucket has actually
    // had time to cover the slowdown (either OR stayed slow >= 60m or Vercel refreshed during the slow streak).
    const vUptimeMin =
      vUptime15 !== null && vUptime1h !== null
        ? Math.min(vUptime15, vUptime1h)
        : vUptime;
    const vercelHealthy =
      v !== null &&
      v.p50TtftSec !== null &&
      v.p50TtftSec <= vercelHealthyCap &&
      (vUptimeMin === null || vUptimeMin >= 99);

    let vercelFreshForSpike = true;
    const hist = params.recentIntraday;
    if (vercelHealthy && hist && hist.length >= 12) {
      const tail = hist.slice(-13);
      let slowStreak = 1; // include current observation
      let vcRefreshedDuringStreak = false;
      let prevVc = v.p50TtftSec;
      for (let i = tail.length - 1; i >= 0; i--) {
        const pt = tail[i];
        const ptSlow =
          (typeof pt?.p50TtftSec === 'number' && pt.p50TtftSec >= p50Limit) ||
          (typeof pt?.p90TtftSec === 'number' && pt.p90TtftSec >= p90Limit);
        if (!ptSlow) break;
        slowStreak += 1;
        if (typeof pt?.vercelTtftSec === 'number' && prevVc !== null && pt.vercelTtftSec !== prevVc) {
          vcRefreshedDuringStreak = true;
        }
        if (typeof pt?.vercelTtftSec === 'number') prevVc = pt.vercelTtftSec;
      }
      vercelFreshForSpike = slowStreak >= 12 || vcRefreshedDuringStreak;
    }

    if (vercelHealthy && vercelFreshForSpike) {
      return { status: 'ok', reason: 'openrouter_routing' };
    }
    return { status: 'degraded', reason: orSlowP50 ? 'high_p50' : 'high_p90' };
  }

  if (
    params.p50TtftSec === null &&
    v !== null &&
    v.p50TtftSec !== null &&
    v.p50TtftSec >= p50Limit
  ) {
    return { status: 'degraded', reason: 'high_p50' };
  }

  return { status: 'ok', reason: 'ok' };
}

export function classifyModelPulseStatus(
  params: {
    uptime30mPct: number | null;
    degradedProviders: string[];
    p50TtftSec: number | null;
    p90TtftSec: number | null;
    vercel?: GeminiSourcePulse | null;
  },
  activeIncidents: GcpActiveIncident[],
): PulseHealthStatus {
  return classifyModelPulseWithReason(params, activeIncidents).status;
}

export function hasAnyLiveMetric(sample: {
  p50TtftSec?: number | null;
  p50Tps?: number | null;
  cacheHitPct?: number | null;
  uptime5mPct?: number | null;
  uptime30mPct?: number | null;
}): boolean {
  return (
    finiteNum(sample.p50TtftSec) !== null ||
    finiteNum(sample.p50Tps) !== null ||
    finiteNum(sample.cacheHitPct) !== null ||
    finiteNum(sample.uptime5mPct) !== null ||
    finiteNum(sample.uptime30mPct) !== null
  );
}

/**
 * Append a live snapshot into a 24-hour 5-minute ring buffer (up to 288 points).
 * Never appends an all-null point when upstream fetches failed or returned empty data.
 */
export function mergeIntradayHistory(
  existing: GeminiIntradayPoint[] | undefined,
  current: {
    p50TtftSec: number | null;
    p90TtftSec?: number | null;
    p99TtftSec?: number | null;
    p50Tps: number | null;
    cacheHitPct: number | null;
    uptime5mPct?: number | null;
    uptime30mPct: number | null;
    requestCount30m?: number;
    vercelTtftSec?: number | null;
    vercelTps?: number | null;
    vercelUptime15mPct?: number | null;
    vercelUptime1hPct?: number | null;
    endpoints?: Array<{
      providerName?: string;
      providerSlug?: string;
      p50TtftSec?: number | null;
      p50Tps?: number | null;
      cacheHitPct?: number | null;
    }>;
  },
  nowMs = Date.now(),
  extraPoints?: GeminiIntradayPoint[],
): GeminiIntradayPoint[] {
  const cutoff = nowMs - INTRADAY_MAX_AGE_MS;
  const byBucket = new Map<number, GeminiIntradayPoint>();
  for (const list of [existing || [], extraPoints || []]) {
    for (const pt of list) {
      if (!pt || typeof pt.bucketMs !== 'number' || !Number.isFinite(pt.bucketMs) || pt.bucketMs < cutoff) continue;
      if (!hasAnyLiveMetric(pt)) continue;
      byBucket.set(pt.bucketMs, pt);
    }
  }

  if (hasAnyLiveMetric(current)) {
    const bucketMs = Math.floor(nowMs / INTRADAY_BUCKET_MS) * INTRADAY_BUCKET_MS;
    const byProvider: Record<string, { ttft?: number | null; tps?: number | null; cache?: number | null }> = {};
    for (const ep of current.endpoints || []) {
      const prov = normalizeProviderLabel(String(ep.providerName || ep.providerSlug || ''));
      if (!prov || prov in byProvider) continue;
      byProvider[prov] = {
        ttft: finiteNum(ep.p50TtftSec),
        tps: finiteNum(ep.p50Tps),
        cache: finiteNum(ep.cacheHitPct),
      };
    }
    byBucket.set(bucketMs, {
      bucketMs,
      x: formatUtcBucketLabel(bucketMs),
      p50TtftSec: finiteNum(current.p50TtftSec),
      ...(finiteNum(current.p90TtftSec) !== null ? { p90TtftSec: finiteNum(current.p90TtftSec) } : {}),
      ...(finiteNum(current.p99TtftSec) !== null ? { p99TtftSec: finiteNum(current.p99TtftSec) } : {}),
      p50Tps: finiteNum(current.p50Tps),
      cacheHitPct: finiteNum(current.cacheHitPct),
      ...(finiteNum(current.uptime5mPct) !== null ? { uptime5mPct: finiteNum(current.uptime5mPct) } : {}),
      uptime30mPct: finiteNum(current.uptime30mPct),
      ...(typeof current.requestCount30m === 'number' && current.requestCount30m > 0
        ? { requestCount30m: Math.round(current.requestCount30m) }
        : {}),
      ...(finiteNum(current.vercelTtftSec) !== null ? { vercelTtftSec: finiteNum(current.vercelTtftSec) } : {}),
      ...(finiteNum(current.vercelTps) !== null ? { vercelTps: finiteNum(current.vercelTps) } : {}),
      ...(clampPct(current.vercelUptime15mPct, 1) !== null ? { vercelUptime15mPct: clampPct(current.vercelUptime15mPct, 1) } : {}),
      ...(clampPct(current.vercelUptime1hPct, 1) !== null ? { vercelUptime1hPct: clampPct(current.vercelUptime1hPct, 1) } : {}),
      ...(Object.keys(byProvider).length > 0 ? { byProvider } : {}),
    });
  }

  return [...byBucket.values()]
    .sort((a, b) => a.bucketMs - b.bucketMs)
    .slice(-INTRADAY_MAX_POINTS);
}

// ---------------------------------------------------------------------------
// Remote feed payload sanitizers (shared by sidecar & `/pulse/` site)
// ---------------------------------------------------------------------------

export function sanitizeSeriesPoints(raw: unknown, maxLen = 64): GeminiTimeSeriesPoint[] {
  if (!Array.isArray(raw)) return [];
  const out: GeminiTimeSeriesPoint[] = [];
  for (const item of raw) {
    if (out.length >= maxLen) break;
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const x = typeof r.x === 'string' ? r.x.slice(0, 32) : '';
    const val = finiteNum(r.value);
    if (!x || val === null) continue;
    const tsMs = finiteNum(r.tsMs) ?? parseUtcTimestampMs(x);
    let byProvider: Record<string, number> | undefined;
    if (r.byProvider && typeof r.byProvider === 'object' && !Array.isArray(r.byProvider)) {
      const clean: Record<string, number> = {};
      for (const [k, v] of Object.entries(r.byProvider as Record<string, unknown>)) {
        const n = finiteNum(v);
        if (k && n !== null) clean[k.slice(0, 48)] = n;
      }
      if (Object.keys(clean).length > 0) byProvider = clean;
    }
    out.push({ x, tsMs, value: val, ...(byProvider ? { byProvider } : {}) });
  }
  return out;
}

export function sanitizeUptimeBuckets(raw: unknown, maxLen = 96): GeminiUptimeBucket[] {
  if (!Array.isArray(raw)) return [];
  const out: GeminiUptimeBucket[] = [];
  for (const item of raw) {
    if (out.length >= maxLen) break;
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const x = typeof r.x === 'string' ? r.x.slice(0, 32) : '';
    const availability = clampPct(r.availability, 2);
    if (!x || availability === null) continue;
    out.push({
      x,
      tsMs: finiteNum(r.tsMs) ?? parseUtcTimestampMs(x),
      availability,
      rawAvailability: clampPct(r.rawAvailability, 2),
    });
  }
  return out;
}

export function sanitizeIntradayPoints(raw: unknown, maxLen = INTRADAY_MAX_POINTS): GeminiIntradayPoint[] {
  if (!Array.isArray(raw)) return [];
  const out: GeminiIntradayPoint[] = [];
  for (const item of raw) {
    if (out.length >= maxLen) break;
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const bucketMs = finiteNum(r.bucketMs);
    if (bucketMs === null || bucketMs <= 0) continue;
    const pt: GeminiIntradayPoint = {
      bucketMs,
      x: typeof r.x === 'string' && r.x ? r.x.slice(0, 32) : formatUtcBucketLabel(bucketMs),
      p50TtftSec: finiteNum(r.p50TtftSec),
      ...(finiteNum(r.p90TtftSec) !== null ? { p90TtftSec: finiteNum(r.p90TtftSec) } : {}),
      ...(finiteNum(r.p99TtftSec) !== null ? { p99TtftSec: finiteNum(r.p99TtftSec) } : {}),
      p50Tps: finiteNum(r.p50Tps),
      cacheHitPct: clampPct(r.cacheHitPct, 1),
      ...(clampPct(r.uptime5mPct, 1) !== null ? { uptime5mPct: clampPct(r.uptime5mPct, 1) } : {}),
      uptime30mPct: clampPct(r.uptime30mPct, 1),
      ...(finiteNum(r.requestCount30m) !== null && (r.requestCount30m as number) > 0
        ? { requestCount30m: Math.round(r.requestCount30m as number) }
        : {}),
      ...(finiteNum(r.vercelTtftSec) !== null ? { vercelTtftSec: finiteNum(r.vercelTtftSec) } : {}),
      ...(finiteNum(r.vercelTps) !== null ? { vercelTps: finiteNum(r.vercelTps) } : {}),
      ...(clampPct(r.vercelUptime15mPct, 1) !== null ? { vercelUptime15mPct: clampPct(r.vercelUptime15mPct, 1) } : {}),
      ...(clampPct(r.vercelUptime1hPct, 1) !== null ? { vercelUptime1hPct: clampPct(r.vercelUptime1hPct, 1) } : {}),
    };
    if (r.byProvider && typeof r.byProvider === 'object' && !Array.isArray(r.byProvider)) {
      const bp: Record<string, { ttft?: number | null; tps?: number | null; cache?: number | null }> = {};
      for (const [k, v] of Object.entries(r.byProvider as Record<string, unknown>)) {
        if (!k || !v || typeof v !== 'object') continue;
        const vr = v as Record<string, unknown>;
        bp[k.slice(0, 48)] = {
          ttft: finiteNum(vr.ttft),
          tps: finiteNum(vr.tps),
          cache: clampPct(vr.cache, 1),
        };
      }
      if (Object.keys(bp).length > 0) pt.byProvider = bp;
    }
    if (hasAnyLiveMetric(pt)) out.push(pt);
  }
  return out;
}

export function sanitizeEndpointPulses(raw: unknown, maxLen = 8): GeminiEndpointPulse[] {
  if (!Array.isArray(raw)) return [];
  const out: GeminiEndpointPulse[] = [];
  for (const item of raw) {
    if (out.length >= maxLen) break;
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const endpointId = typeof r.endpointId === 'string' ? r.endpointId.slice(0, 128) : '';
    if (!endpointId) continue;
    out.push({
      endpointId,
      providerName: typeof r.providerName === 'string' ? r.providerName.slice(0, 80) : '',
      providerSlug: typeof r.providerSlug === 'string' ? r.providerSlug.slice(0, 80) : '',
      cacheHitPct: clampPct(r.cacheHitPct, 1),
      p50TtftSec: finiteNum(r.p50TtftSec),
      p75TtftSec: finiteNum(r.p75TtftSec),
      p90TtftSec: finiteNum(r.p90TtftSec),
      ...(finiteNum(r.p95TtftSec) !== null ? { p95TtftSec: finiteNum(r.p95TtftSec) } : {}),
      ...(finiteNum(r.p99TtftSec) !== null ? { p99TtftSec: finiteNum(r.p99TtftSec) } : {}),
      ...(finiteNum(r.meanTtftSec) !== null ? { meanTtftSec: finiteNum(r.meanTtftSec) } : {}),
      p50Tps: finiteNum(r.p50Tps),
      ...(finiteNum(r.p75Tps) !== null ? { p75Tps: finiteNum(r.p75Tps) } : {}),
      p90Tps: finiteNum(r.p90Tps),
      ...(finiteNum(r.p95Tps) !== null ? { p95Tps: finiteNum(r.p95Tps) } : {}),
      ...(finiteNum(r.p99Tps) !== null ? { p99Tps: finiteNum(r.p99Tps) } : {}),
      ...(finiteNum(r.effectiveInputPrice) !== null ? { effectiveInputPrice: finiteNum(r.effectiveInputPrice) } : {}),
      ...(finiteNum(r.effectiveOutputPrice) !== null ? { effectiveOutputPrice: finiteNum(r.effectiveOutputPrice) } : {}),
      ...(finiteNum(r.totalTokens) !== null && (r.totalTokens as number) > 0 ? { totalTokens: Math.round(r.totalTokens as number) } : {}),
      requestCount: finiteNum(r.requestCount) !== null && (r.requestCount as number) > 0 ? Math.round(r.requestCount as number) : 0,
      windowMinutes: finiteNum(r.windowMinutes) !== null && (r.windowMinutes as number) > 0 ? Math.round(r.windowMinutes as number) : 30,
    });
  }
  return out;
}

export function sanitizePulseRoutes(raw: unknown, maxLen = 12): PulseRouteInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: PulseRouteInfo[] = [];
  for (const item of raw) {
    if (out.length >= maxLen) break;
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const tag = typeof r.tag === 'string' ? r.tag.slice(0, 80) : '';
    if (!tag) continue;
    out.push({
      tag,
      provider: typeof r.provider === 'string' ? r.provider.slice(0, 64) : normalizeProviderLabel(tag),
      status: finiteNum(r.status) ?? 0,
      uptime5mPct: clampPct(r.uptime5mPct, 1),
      uptime30mPct: clampPct(r.uptime30mPct, 1),
      uptime1dPct: clampPct(r.uptime1dPct, 1),
      promptPricePerM: finiteNum(r.promptPricePerM),
      completionPricePerM: finiteNum(r.completionPricePerM),
      contextLength: finiteNum(r.contextLength) !== null && (r.contextLength as number) > 0
        ? Math.round(r.contextLength as number)
        : null,
    });
  }
  return out;
}

function sanitizeSourcePulse(raw: unknown): GeminiSourcePulse | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const p50TtftSec = finiteNum(r.p50TtftSec);
  const p50Tps = finiteNum(r.p50Tps);
  const uptime15mPct = clampPct(r.uptime15mPct, 1);
  const uptime30mPct = clampPct(r.uptime30mPct, 1);
  const uptime1hPct = clampPct(r.uptime1hPct, 1);
  const uptime1dPct = clampPct(r.uptime1dPct, 1);
  if (
    p50TtftSec === null &&
    p50Tps === null &&
    uptime15mPct === null &&
    uptime30mPct === null &&
    uptime1hPct === null
  ) {
    return null;
  }
  const degradedProviders = Array.isArray(r.degradedProviders)
    ? r.degradedProviders.filter((p): p is string => typeof p === 'string').map((p) => p.slice(0, 64))
    : [];
  const endpoints: GeminiVercelEndpointPulse[] = [];
  if (Array.isArray(r.endpoints)) {
    for (const ep of r.endpoints.slice(0, 6)) {
      if (!ep || typeof ep !== 'object') continue;
      const e = ep as Record<string, unknown>;
      endpoints.push({
        provider: typeof e.provider === 'string' ? e.provider.slice(0, 64) : 'Provider',
        providerSlug: typeof e.providerSlug === 'string' ? e.providerSlug.slice(0, 48) : '',
        status: finiteNum(e.status) ?? 0,
        p50TtftSec: finiteNum(e.p50TtftSec),
        p95TtftSec: finiteNum(e.p95TtftSec),
        p50Tps: finiteNum(e.p50Tps),
        p95Tps: finiteNum(e.p95Tps),
        uptime15mPct: clampPct(e.uptime15mPct, 1),
        uptime1hPct: clampPct(e.uptime1hPct, 1),
        uptime1dPct: clampPct(e.uptime1dPct, 1),
      });
    }
  }
  return {
    p50TtftSec,
    ...(finiteNum(r.p90TtftSec) !== null ? { p90TtftSec: finiteNum(r.p90TtftSec) } : {}),
    ...(finiteNum(r.p95TtftSec) !== null ? { p95TtftSec: finiteNum(r.p95TtftSec) } : {}),
    p50Tps,
    ...(finiteNum(r.p95Tps) !== null ? { p95Tps: finiteNum(r.p95Tps) } : {}),
    ...(uptime15mPct !== null ? { uptime15mPct } : {}),
    ...(uptime30mPct !== null ? { uptime30mPct } : {}),
    ...(uptime1hPct !== null ? { uptime1hPct } : {}),
    ...(uptime1dPct !== null ? { uptime1dPct } : {}),
    ...(clampPct(r.cacheHitPct, 1) !== null ? { cacheHitPct: clampPct(r.cacheHitPct, 1) } : {}),
    windowMinutes: finiteNum(r.windowMinutes) !== null && (r.windowMinutes as number) > 0
      ? Math.round(r.windowMinutes as number)
      : 60,
    primaryProvider: typeof r.primaryProvider === 'string' ? r.primaryProvider.slice(0, 64) : '',
    ...(degradedProviders.length > 0 ? { degradedProviders } : {}),
    ...(endpoints.length > 0 ? { endpoints } : {}),
  };
}

export function sanitizeModelSources(raw: unknown): GeminiModelSources | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const openrouter = sanitizeSourcePulse(r.openrouter);
  const vercel = sanitizeSourcePulse(r.vercel);
  if (!openrouter && !vercel) return undefined;
  return {
    ...(openrouter ? { openrouter } : {}),
    ...(vercel ? { vercel } : {}),
  };
}

const VALID_STATUS_REASONS = new Set<PulseStatusReason>([
  'ok',
  'gcp_incident',
  'uptime_outage',
  'uptime_degraded',
  'provider_degraded',
  'high_p50',
  'high_p90',
  'openrouter_routing',
]);

export function sanitizeStatusReason(raw: unknown): PulseStatusReason | undefined {
  return typeof raw === 'string' && VALID_STATUS_REASONS.has(raw as PulseStatusReason)
    ? (raw as PulseStatusReason)
    : undefined;
}
