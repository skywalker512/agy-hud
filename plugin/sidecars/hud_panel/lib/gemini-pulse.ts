/**
 * Gemini Global Pulse & TTFT Attribution.
 *
 * Fetches read-only public Gemini telemetry from:
 * - OpenRouter public model pages & endpoint status (30m P50/P75/P90 TTFT, P50/P90 TPS,
 *   global cache hit rate, 30m uptime & provider degradation flags; zero API key required)
 * - Google Cloud Service Health incidents.json (active Vertex AI / Gemini outages)
 *
 * Combines global upstream telemetry with the user's 7-day local per-model baseline
 * (stratified by cache hit vs cold prefill) to attribute slow TTFT to:
 * - `upstream_degraded`: whole Gemini upstream / OpenRouter global pool is slow or degraded
 * - `cache_miss`: cold prompt prefill (large uncached newInput / low cache hit)
 * - `large_context`: prompt context is unusually large relative to global average
 * - `normal`: within expected latency bounds (or no evidence-backed root cause)
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveGeminiPulsePath } from './constants.ts';
import {
  GEMINI_PULSE_FAMILY_SET,
  GEMINI_PULSE_MODELS,
  PULSE_TTFT_THRESHOLDS,
  buildVercelHistoryUrl,
  clampPct,
  classifyModelPulseStatus,
  classifyModelPulseWithReason,
  classifyTtftTone,
  computeSeriesMedian,
  downsampleUptimeBuckets,
  finiteNum,
  formatUtcBucketLabel,
  hasAnyLiveMetric,
  mergeIntradayHistory,
  normalizeProviderLabel,
  parseGcpGeminiIncidents,
  parseOpenRouterComparisonSeries,
  parseOpenRouterEndpointsJson,
  parseOpenRouterModelHtml,
  parseOpenRouterUptimeBuckets,
  parseVercelEndpointsJson,
  parseVercelMetricsHistoryDaily,
  parseVercelUptimeHistoryDaily,
  sanitizeEndpointPulses,
  sanitizeGcpIncidentUrl,
  sanitizeIncident,
  sanitizeIntradayPoints,
  sanitizeModelSources,
  sanitizePulseRoutes,
  sanitizeSeriesPoints,
  sanitizeStatusReason,
  sanitizeUptimeBuckets,
  type GcpActiveIncident,
  type GeminiEndpointPulse,
  type GeminiIntradayPoint,
  type GeminiModelSources,
  type GeminiModelTimeSeries,
  type GeminiPulseModelSpec,
  type GeminiSourcePulse,
  type GeminiTimeSeriesPoint,
  type GeminiUptimeBucket,
  type PulseHealthStatus,
  type PulseRouteInfo,
  type PulseStatusReason,
} from './pulse-core.ts';
import {
  computeLocalGeminiBaselines,
  evaluateTtftAttribution,
  type GeminiLocalBaseline,
  type GeminiLocalCtxBucket,
  type GeminiLocalDailyPoint,
  type GeminiModelGlobalPulse,
  type GeminiPulseCacheFile,
  type GeminiPulseSnapshot,
  type TtftAttribution,
  type TtftVerdictKind,
} from './pulse/local-baselines.ts';
import { resolveModelFamily } from './quota-solver.ts';

export {
  GEMINI_PULSE_MODELS,
  PULSE_TTFT_THRESHOLDS,
  buildVercelHistoryUrl,
  classifyModelPulseStatus,
  classifyModelPulseWithReason,
  classifyTtftTone,
  computeLocalGeminiBaselines,
  computeSeriesMedian,
  downsampleUptimeBuckets,
  evaluateTtftAttribution,
  formatUtcBucketLabel,
  mergeIntradayHistory,
  parseGcpGeminiIncidents,
  parseOpenRouterComparisonSeries,
  parseOpenRouterEndpointsJson,
  parseOpenRouterModelHtml,
  parseOpenRouterUptimeBuckets,
  parseVercelEndpointsJson,
  parseVercelMetricsHistoryDaily,
  parseVercelUptimeHistoryDaily,
  sanitizeGcpIncidentUrl,
  type GcpActiveIncident,
  type GeminiEndpointPulse,
  type GeminiIntradayPoint,
  type GeminiLocalBaseline,
  type GeminiLocalCtxBucket,
  type GeminiLocalDailyPoint,
  type GeminiModelGlobalPulse,
  type GeminiModelSources,
  type GeminiModelTimeSeries,
  type GeminiPulseCacheFile,
  type GeminiPulseModelSpec,
  type GeminiPulseSnapshot,
  type GeminiSourcePulse,
  type GeminiTimeSeriesPoint,
  type GeminiUptimeBucket,
  type PulseHealthStatus,
  type PulseRouteInfo,
  type PulseStatusReason,
  type TtftAttribution,
  type TtftVerdictKind,
};

export const PULSE_TTL_MS = 5 * 60_000;
const PULSE_FETCH_TIMEOUT_MS = 8_000;
const REMOTE_MAX_STALE_MS = 20 * 60_000;
const MAX_REMOTE_FEED_BYTES = 5 * 1024 * 1024;

function readPluginVersion(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const manifestPath = join(here, '..', '..', '..', 'plugin.json');
    const raw = JSON.parse(readFileSync(manifestPath, 'utf-8'));
    if (typeof raw?.version === 'string' && raw.version.trim()) {
      return raw.version.trim();
    }
  } catch {
    /* fallback below */
  }
  return '1.9.0';
}

const PLUGIN_VERSION = readPluginVersion();
const PULSE_UA = `agy-hud/${PLUGIN_VERSION}`;
const PULSE_HTML_UA = `Mozilla/5.0 (compatible; agy-hud/${PLUGIN_VERSION})`;

const ALLOWED_PULSE_HOSTS = new Set(['openrouter.ai', 'ai-gateway.vercel.sh', 'vercel.com', 'status.cloud.google.com']);

function isAllowedPulseUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'https:' && ALLOWED_PULSE_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function summarizeModelPulse(
  spec: GeminiPulseModelSpec,
  htmlParsed: {
    permaslug?: string | null;
    weightedCacheHitPct: number | null;
    endpoints: GeminiEndpointPulse[];
    uptime24h?: GeminiUptimeBucket[];
    toolCallErrorPct?: number | null;
    toolCalls24h?: number;
    reasoningSharePct?: number | null;
    avgPromptTokens?: number | null;
    avgOutputTokens?: number | null;
  },
  epParsed: {
    uptime5mPct?: number | null;
    uptime30mPct: number | null;
    uptime1dPct?: number | null;
    degradedProviders: string[];
    routes?: PulseRouteInfo[];
  },
  activeIncidents: GcpActiveIncident[],
  seriesOverride?: Partial<GeminiModelTimeSeries>,
  vercelSource?: GeminiSourcePulse | null,
): GeminiModelGlobalPulse {
  const eps = htmlParsed.endpoints.filter((e) => e.p50TtftSec !== null || e.p50Tps !== null);
  // Primary endpoint is the highest-volume active provider (e.g. Google Vertex 30k req/30m).
  const primary = eps[0] || null;
  const totalReq = eps.reduce((acc, e) => acc + (e.requestCount || 0), 0);

  const p50TtftSec = primary?.p50TtftSec ?? null;
  const p75TtftSec = primary?.p75TtftSec ?? null;
  const p90TtftSec = primary?.p90TtftSec ?? null;
  const p95TtftSec = primary?.p95TtftSec ?? null;
  const p99TtftSec = primary?.p99TtftSec ?? null;
  const meanTtftSec = primary?.meanTtftSec ?? null;
  const p50Tps = primary?.p50Tps ?? null;
  const p90Tps = primary?.p90Tps ?? null;
  const cacheHitPct = htmlParsed.weightedCacheHitPct ?? primary?.cacheHitPct ?? null;
  const rawProv = primary?.providerName || primary?.providerSlug || vercelSource?.primaryProvider || '';
  const primaryProvider = /vertex/i.test(rawProv)
    ? 'Google Vertex'
    : /ai[- ]?studio/i.test(rawProv)
      ? 'AI Studio'
      : rawProv;

  const { status, reason: statusReason } = classifyModelPulseWithReason(
    {
      uptime30mPct: epParsed.uptime30mPct,
      degradedProviders: epParsed.degradedProviders,
      p50TtftSec,
      p90TtftSec,
      vercel: vercelSource ?? null,
      baseline7dTtftSec: computeSeriesMedian(seriesOverride?.ttft7d),
      recentIntraday: seriesOverride?.intraday30m,
    },
    activeIncidents,
  );

  const sources: GeminiModelSources = {
    ...(p50TtftSec !== null || p50Tps !== null || epParsed.uptime30mPct !== null
      ? {
          openrouter: {
            p50TtftSec,
            ...(p90TtftSec !== null ? { p90TtftSec } : {}),
            ...(p95TtftSec !== null ? { p95TtftSec } : {}),
            p50Tps,
            ...(epParsed.uptime30mPct !== null ? { uptime30mPct: epParsed.uptime30mPct } : {}),
            ...(epParsed.uptime1dPct !== null && epParsed.uptime1dPct !== undefined ? { uptime1dPct: epParsed.uptime1dPct } : {}),
            ...(cacheHitPct !== null ? { cacheHitPct } : {}),
            windowMinutes: primary?.windowMinutes || 30,
            primaryProvider,
            ...(epParsed.degradedProviders.length > 0 ? { degradedProviders: epParsed.degradedProviders } : {}),
          },
        }
      : {}),
    ...(vercelSource ? { vercel: vercelSource } : {}),
  };

  const series: GeminiModelTimeSeries = {
    ttft7d: seriesOverride?.ttft7d || [],
    ...(seriesOverride?.vercelTtft7d?.length ? { vercelTtft7d: seriesOverride.vercelTtft7d } : {}),
    ...(seriesOverride?.e2e7d?.length ? { e2e7d: seriesOverride.e2e7d } : {}),
    tps7d: seriesOverride?.tps7d || [],
    cache7d: seriesOverride?.cache7d || [],
    ...(seriesOverride?.uptime7d?.length ? { uptime7d: seriesOverride.uptime7d } : {}),
    ...(seriesOverride?.vercelUptime7d?.length ? { vercelUptime7d: seriesOverride.vercelUptime7d } : {}),
    uptime24h: seriesOverride?.uptime24h || htmlParsed.uptime24h || [],
    ...(seriesOverride?.intraday30m?.length ? { intraday30m: seriesOverride.intraday30m } : {}),
  };
  const hasSeries =
    series.ttft7d.length > 0 ||
    (series.vercelTtft7d?.length || 0) > 0 ||
    (series.e2e7d?.length || 0) > 0 ||
    series.tps7d.length > 0 ||
    series.cache7d.length > 0 ||
    (series.uptime7d?.length || 0) > 0 ||
    (series.vercelUptime7d?.length || 0) > 0 ||
    series.uptime24h.length > 0 ||
    (series.intraday30m?.length || 0) > 0;

  return {
    family: spec.family,
    slug: spec.slug,
    ...(htmlParsed.permaslug ? { permaslug: htmlParsed.permaslug } : {}),
    label: spec.label,
    status,
    statusReason,
    p50TtftSec,
    p75TtftSec,
    p90TtftSec,
    ...(p95TtftSec !== null ? { p95TtftSec } : {}),
    ...(p99TtftSec !== null ? { p99TtftSec } : {}),
    ...(meanTtftSec !== null ? { meanTtftSec } : {}),
    p50Tps,
    p90Tps,
    cacheHitPct,
    ...(epParsed.uptime5mPct !== null && epParsed.uptime5mPct !== undefined ? { uptime5mPct: epParsed.uptime5mPct } : {}),
    uptime30mPct: epParsed.uptime30mPct,
    ...(epParsed.uptime1dPct !== null && epParsed.uptime1dPct !== undefined ? { uptime1dPct: epParsed.uptime1dPct } : {}),
    ...(htmlParsed.toolCallErrorPct !== null && htmlParsed.toolCallErrorPct !== undefined ? { toolCallErrorPct: htmlParsed.toolCallErrorPct } : {}),
    ...(htmlParsed.toolCalls24h ? { toolCalls24h: htmlParsed.toolCalls24h } : {}),
    ...(htmlParsed.reasoningSharePct !== null && htmlParsed.reasoningSharePct !== undefined ? { reasoningSharePct: htmlParsed.reasoningSharePct } : {}),
    ...(htmlParsed.avgPromptTokens !== null && htmlParsed.avgPromptTokens !== undefined ? { avgPromptTokens: htmlParsed.avgPromptTokens } : {}),
    ...(htmlParsed.avgOutputTokens !== null && htmlParsed.avgOutputTokens !== undefined ? { avgOutputTokens: htmlParsed.avgOutputTokens } : {}),
    ...(primary?.effectiveInputPrice !== null && primary?.effectiveInputPrice !== undefined ? { effectiveInputPrice: primary.effectiveInputPrice } : {}),
    ...(primary?.effectiveOutputPrice !== null && primary?.effectiveOutputPrice !== undefined ? { effectiveOutputPrice: primary.effectiveOutputPrice } : {}),
    requestCount30m: totalReq,
    windowMinutes: primary?.windowMinutes || 30,
    primaryProvider,
    degradedProviders: epParsed.degradedProviders,
    endpoints: eps.slice(0, 6),
    ...(epParsed.routes && epParsed.routes.length > 0 ? { routes: epParsed.routes } : {}),
    ...(Object.keys(sources).length > 0 ? { sources } : {}),
    ...(hasSeries ? { series } : {}),
  };
}

// ---------------------------------------------------------------------------
// Cache & background fetcher (non-blocking, disk-persisted, strict allowlist)
// ---------------------------------------------------------------------------

let memCache: GeminiPulseCacheFile | null = null;
let memCachePath = '';
let fetchInFlight: Promise<GeminiPulseCacheFile> | null = null;
let pulseSeq = 0;
const lastKnownEnabledByPath = new Map<string, boolean>();

export function getGeminiPulseVersion(): number {
  return pulseSeq;
}

export function getFailureBackoffMs(failCount: number): number {
  if (!Number.isFinite(failCount) || failCount <= 0) return 0;
  return Math.min(15 * 60_000, 60_000 * 2 ** Math.min(4, failCount - 1));
}

function loadDiskCache(cachePath: string): GeminiPulseCacheFile {
  if (memCache && memCachePath === cachePath) return memCache;
  let loaded: GeminiPulseCacheFile | null = null;
  try {
    if (cachePath && existsSync(cachePath)) {
      const raw = JSON.parse(readFileSync(cachePath, 'utf-8'));
      if (raw && typeof raw === 'object' && raw.version >= 1 && raw.version <= 4) {
        const enabled = raw.enabled !== false;
        lastKnownEnabledByPath.set(cachePath, enabled);
        loaded = {
          version: raw.version,
          enabled,
          fetchedAtMs: typeof raw.fetchedAtMs === 'number' && Number.isFinite(raw.fetchedAtMs) ? raw.fetchedAtMs : 0,
          ...(typeof raw.checkedAtMs === 'number' && Number.isFinite(raw.checkedAtMs) ? { checkedAtMs: raw.checkedAtMs } : {}),
          ...(typeof raw.lastAttemptMs === 'number' && Number.isFinite(raw.lastAttemptMs) ? { lastAttemptMs: raw.lastAttemptMs } : {}),
          ...(typeof raw.failCount === 'number' && Number.isFinite(raw.failCount) && raw.failCount > 0 ? { failCount: raw.failCount } : {}),
          ...(raw.sourceChannel === 'worker' || raw.sourceChannel === 'direct' ? { sourceChannel: raw.sourceChannel } : {}),
          models: Array.isArray(raw.models) ? raw.models : [],
          incidents: Array.isArray(raw.incidents)
            ? raw.incidents.map(sanitizeIncident).filter((x: GcpActiveIncident | null): x is GcpActiveIncident => x !== null)
            : [],
          ...(typeof raw.error === 'string' && raw.error ? { error: raw.error } : {}),
        };
      }
    }
  } catch {
    /* ignore corrupt cache; preserve last known opt-out preference below */
  }
  const fallbackEnabled = lastKnownEnabledByPath.has(cachePath) ? lastKnownEnabledByPath.get(cachePath)! : true;
  memCache = loaded || { version: 4, enabled: fallbackEnabled, fetchedAtMs: 0, models: [], incidents: [] };
  memCachePath = cachePath;
  return memCache;
}

function saveDiskCache(cachePath: string, data: GeminiPulseCacheFile): void {
  memCache = data;
  memCachePath = cachePath;
  if (cachePath) lastKnownEnabledByPath.set(cachePath, data.enabled);
  if (!cachePath) return;
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    // Atomic compact write: write temp sibling and rename so a crash/tear never corrupts the cache
    const tmpPath = `${cachePath}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmpPath, JSON.stringify(data), 'utf-8');
    renameSync(tmpPath, cachePath);
  } catch {
    /* non-fatal cache write error */
  }
}

export function setGeminiPulseEnabled(
  enabled: boolean,
  opts: { appDataDir?: string; cachePath?: string } = {},
): GeminiPulseCacheFile {
  const cachePath = opts.cachePath || resolveGeminiPulsePath(opts.appDataDir);
  const cur = loadDiskCache(cachePath);
  const next: GeminiPulseCacheFile = { ...cur, enabled: Boolean(enabled) };
  saveDiskCache(cachePath, next);
  pulseSeq += 1;
  return next;
}

async function fetchTextSafe(url: string, fetchImpl: typeof globalThis.fetch, headers: Record<string, string>) {
  if (!isAllowedPulseUrl(url)) throw new Error(`Disallowed pulse URL: ${url}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PULSE_FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { headers, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export const DEFAULT_GEMINI_PULSE_FEED_URL = 'https://agy-hud.512.pub';

function isEnvOfflineOverride(rawUrl?: string): boolean {
  const candidate = (rawUrl !== undefined ? rawUrl : process.env.AGY_HUD_PULSE_FEED_URL || '').trim().toLowerCase();
  return candidate === 'none' || candidate === 'off' || candidate === 'offline';
}

function resolveRemoteFeedEndpoint(rawUrl?: string): string | null {
  const envVal = process.env.AGY_HUD_PULSE_FEED_URL;
  const candidate = (rawUrl !== undefined ? rawUrl : envVal !== undefined ? envVal : DEFAULT_GEMINI_PULSE_FEED_URL).trim();
  if (!candidate || candidate.toLowerCase() === 'direct' || isEnvOfflineOverride(candidate)) return null;
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'https:') return null;
    if (u.pathname.endsWith('.json')) return u.toString();
    u.pathname = `${u.pathname.replace(/\/+$/, '')}/v1/pulse.json`;
    return u.toString();
  } catch {
    return null;
  }
}

function sanitizeRemoteModel(raw: unknown): GeminiModelGlobalPulse | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const family = typeof r.family === 'string' ? r.family : '';
  if (!GEMINI_PULSE_FAMILY_SET.has(family)) return null;
  const spec = GEMINI_PULSE_MODELS.find((m) => m.family === family);
  if (!spec) return null;

  const status: PulseHealthStatus =
    r.status === 'outage' || r.status === 'degraded' || r.status === 'ok' ? r.status : 'ok';
  const p50TtftSec = finiteNum(r.p50TtftSec);
  const p75TtftSec = finiteNum(r.p75TtftSec);
  const p90TtftSec = finiteNum(r.p90TtftSec);
  const p95TtftSec = finiteNum(r.p95TtftSec);
  const p99TtftSec = finiteNum(r.p99TtftSec);
  const meanTtftSec = finiteNum(r.meanTtftSec);
  const p50Tps = finiteNum(r.p50Tps);
  const p90Tps = finiteNum(r.p90Tps);
  const cacheHitPct = clampPct(r.cacheHitPct, 1);
  const uptime5mPct = clampPct(r.uptime5mPct, 1);
  const uptime30mPct = clampPct(r.uptime30mPct, 1);
  const uptime1dPct = clampPct(r.uptime1dPct, 1);

  if (!hasAnyLiveMetric({ p50TtftSec, p50Tps, cacheHitPct, uptime5mPct, uptime30mPct })) {
    return null;
  }

  const reqCount = finiteNum(r.requestCount30m);
  const winMin = finiteNum(r.windowMinutes);
  const toolCalls = finiteNum(r.toolCalls24h);
  const degradedProviders = Array.isArray(r.degradedProviders)
    ? r.degradedProviders.filter((p): p is string => typeof p === 'string').map((p) => p.slice(0, 64))
    : [];
  const endpoints = sanitizeEndpointPulses(r.endpoints);
  const routes = sanitizePulseRoutes(r.routes);
  const sources = sanitizeModelSources(r.sources);
  const statusReason = sanitizeStatusReason(r.statusReason);
  const rawSeries = (r.series && typeof r.series === 'object' ? r.series : {}) as Record<string, unknown>;
  const vercelTtft7d = sanitizeSeriesPoints(rawSeries.vercelTtft7d);
  const vercelUptime7d = sanitizeSeriesPoints(rawSeries.vercelUptime7d);
  const series: GeminiModelTimeSeries = {
    ttft7d: sanitizeSeriesPoints(rawSeries.ttft7d),
    ...(vercelTtft7d.length ? { vercelTtft7d } : {}),
    ...(sanitizeSeriesPoints(rawSeries.e2e7d).length ? { e2e7d: sanitizeSeriesPoints(rawSeries.e2e7d) } : {}),
    tps7d: sanitizeSeriesPoints(rawSeries.tps7d),
    cache7d: sanitizeSeriesPoints(rawSeries.cache7d),
    ...(sanitizeSeriesPoints(rawSeries.uptime7d).length ? { uptime7d: sanitizeSeriesPoints(rawSeries.uptime7d) } : {}),
    ...(vercelUptime7d.length ? { vercelUptime7d } : {}),
    uptime24h: sanitizeUptimeBuckets(rawSeries.uptime24h),
    ...(sanitizeIntradayPoints(rawSeries.intraday30m).length
      ? { intraday30m: sanitizeIntradayPoints(rawSeries.intraday30m) }
      : {}),
  };

  return {
    family: spec.family,
    slug: spec.slug,
    ...(typeof r.permaslug === 'string' && /^google\/[a-zA-Z0-9._-]+$/.test(r.permaslug) ? { permaslug: r.permaslug } : {}),
    label: spec.label,
    status,
    ...(statusReason ? { statusReason } : {}),
    p50TtftSec,
    p75TtftSec,
    p90TtftSec,
    ...(p95TtftSec !== null ? { p95TtftSec } : {}),
    ...(p99TtftSec !== null ? { p99TtftSec } : {}),
    ...(meanTtftSec !== null ? { meanTtftSec } : {}),
    p50Tps,
    p90Tps,
    cacheHitPct,
    ...(uptime5mPct !== null ? { uptime5mPct } : {}),
    uptime30mPct,
    ...(uptime1dPct !== null ? { uptime1dPct } : {}),
    ...(finiteNum(r.toolCallErrorPct) !== null ? { toolCallErrorPct: finiteNum(r.toolCallErrorPct) } : {}),
    ...(toolCalls !== null && toolCalls > 0 ? { toolCalls24h: Math.round(toolCalls) } : {}),
    ...(clampPct(r.reasoningSharePct, 1) !== null ? { reasoningSharePct: clampPct(r.reasoningSharePct, 1) } : {}),
    ...(finiteNum(r.avgPromptTokens) !== null ? { avgPromptTokens: Math.round(finiteNum(r.avgPromptTokens)!) } : {}),
    ...(finiteNum(r.avgOutputTokens) !== null ? { avgOutputTokens: Math.round(finiteNum(r.avgOutputTokens)!) } : {}),
    ...(finiteNum(r.effectiveInputPrice) !== null ? { effectiveInputPrice: finiteNum(r.effectiveInputPrice) } : {}),
    ...(finiteNum(r.effectiveOutputPrice) !== null ? { effectiveOutputPrice: finiteNum(r.effectiveOutputPrice) } : {}),
    requestCount30m: reqCount !== null && reqCount > 0 ? Math.round(reqCount) : 0,
    windowMinutes: winMin !== null && winMin > 0 ? Math.round(winMin) : 30,
    primaryProvider: normalizeProviderLabel(typeof r.primaryProvider === 'string' ? r.primaryProvider : ''),
    degradedProviders,
    endpoints,
    ...(routes.length > 0 ? { routes } : {}),
    ...(sources ? { sources } : {}),
    series,
  };
}

async function tryFetchRemotePulseFeed(
  feedUrl: string,
  fetchImpl: typeof globalThis.fetch,
  nowMs: number,
): Promise<{ fetchedAtMs: number; models: GeminiModelGlobalPulse[]; incidents: GcpActiveIncident[] } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PULSE_FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(feedUrl, {
      headers: { 'User-Agent': PULSE_UA, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    // Cap body size to 5MB and parse safely from text
    const text = typeof res.text === 'function' ? await res.text() : JSON.stringify(await res.json());
    if (!text || text.length > MAX_REMOTE_FEED_BYTES) return null;
    const json = JSON.parse(text);
    if (!json || !Array.isArray(json.models) || json.models.length === 0) return null;
    const remoteFetchedAt = finiteNum(json.fetchedAtMs);
    if (remoteFetchedAt === null || remoteFetchedAt <= 0) return null;
    // Reject stale remote snapshots (>20 min old) so sidecar falls back to direct OpenRouter
    if (nowMs - remoteFetchedAt > REMOTE_MAX_STALE_MS) return null;

    const models = json.models
      .map(sanitizeRemoteModel)
      .filter((m: GeminiModelGlobalPulse | null): m is GeminiModelGlobalPulse => m !== null);
    if (models.length === 0) return null;

    const incidents = Array.isArray(json.incidents)
      ? json.incidents.map(sanitizeIncident).filter((x: GcpActiveIncident | null): x is GcpActiveIncident => x !== null)
      : [];

    return {
      fetchedAtMs: Math.min(remoteFetchedAt, nowMs + 60_000),
      models,
      incidents,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function refreshGeminiPulse(opts: {
  appDataDir?: string;
  cachePath?: string;
  force?: boolean;
  allowWhenDisabled?: boolean;
  fetchImpl?: typeof globalThis.fetch;
  feedUrl?: string;
  nowMs?: number;
} = {}): Promise<GeminiPulseCacheFile> {
  const cachePath = opts.cachePath || resolveGeminiPulsePath(opts.appDataDir);
  const nowMs = opts.nowMs ?? Date.now();
  let cur = loadDiskCache(cachePath);

  // Privacy guard: never make network requests when disabled or explicitly overridden offline via env
  if (isEnvOfflineOverride(opts.feedUrl)) {
    return { ...cur, enabled: false };
  }
  if (!cur.enabled && !opts.allowWhenDisabled) return cur;

  const lastFreshCheck = cur.checkedAtMs || cur.fetchedAtMs;
  if (!opts.force && lastFreshCheck > 0 && nowMs - lastFreshCheck < PULSE_TTL_MS && cur.models.length > 0) {
    return cur;
  }
  if (!opts.force && (cur.failCount || 0) > 0 && (cur.lastAttemptMs || 0) > 0) {
    if (nowMs - cur.lastAttemptMs! < getFailureBackoffMs(cur.failCount!)) {
      return cur;
    }
  }

  if (fetchInFlight) {
    if (!opts.force) return fetchInFlight;
    // Wait for the in-flight run to settle so concurrent force refreshes never race on stale `cur`
    try {
      await fetchInFlight;
    } catch {
      /* ignore prior failure */
    }
    cur = loadDiskCache(cachePath);
    if (!cur.enabled && !opts.allowWhenDisabled) return cur;
  }

  const prevByFamily = new Map<string, GeminiModelGlobalPulse>(
    cur.models.map((m) => [m.family, m]),
  );

  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  let run: Promise<GeminiPulseCacheFile> | null = null;
  run = (async (): Promise<GeminiPulseCacheFile> => {
    try {
      // Optional remote Cloudflare Worker Gemini Pulse feed (auto-falls back to direct OpenRouter on failure/staleness)
      const feedEndpoint = resolveRemoteFeedEndpoint(opts.feedUrl);
      if (feedEndpoint) {
        const remote = await tryFetchRemotePulseFeed(feedEndpoint, fetchImpl, nowMs);
        if (remote) {
          const mergedModels = remote.models.map((rm) => {
            const prev = prevByFamily.get(rm.family);
            const intraday30m = mergeIntradayHistory(
              prev?.series?.intraday30m,
              {
                ...rm,
                vercelTtftSec: rm.sources?.vercel?.p50TtftSec ?? null,
                vercelTps: rm.sources?.vercel?.p50Tps ?? null,
                vercelUptime15mPct: rm.sources?.vercel?.uptime15mPct ?? null,
                vercelUptime1hPct: rm.sources?.vercel?.uptime1hPct ?? rm.sources?.vercel?.uptime15mPct ?? null,
              },
              remote.fetchedAtMs,
              rm.series?.intraday30m,
            );
            const vercelTtft7d = rm.series?.vercelTtft7d?.length ? rm.series.vercelTtft7d : prev?.series?.vercelTtft7d;
            const e2e7d = rm.series?.e2e7d?.length ? rm.series.e2e7d : prev?.series?.e2e7d;
            const uptime7d = rm.series?.uptime7d?.length ? rm.series.uptime7d : prev?.series?.uptime7d;
            const vercelUptime7d = rm.series?.vercelUptime7d?.length ? rm.series.vercelUptime7d : prev?.series?.vercelUptime7d;
            return {
              ...rm,
              series: {
                ttft7d: rm.series?.ttft7d?.length ? rm.series.ttft7d : (prev?.series?.ttft7d || []),
                ...(vercelTtft7d?.length ? { vercelTtft7d } : {}),
                ...(e2e7d?.length ? { e2e7d } : {}),
                tps7d: rm.series?.tps7d?.length ? rm.series.tps7d : (prev?.series?.tps7d || []),
                cache7d: rm.series?.cache7d?.length ? rm.series.cache7d : (prev?.series?.cache7d || []),
                ...(uptime7d?.length ? { uptime7d } : {}),
                ...(vercelUptime7d?.length ? { vercelUptime7d } : {}),
                uptime24h: rm.series?.uptime24h?.length ? rm.series.uptime24h : (prev?.series?.uptime24h || []),
                ...(intraday30m.length ? { intraday30m } : {}),
              },
            };
          });
          const latestDisk = loadDiskCache(cachePath);
          if (!latestDisk.enabled && !opts.allowWhenDisabled) return latestDisk;
          const next: GeminiPulseCacheFile = {
            version: 4,
            enabled: latestDisk.enabled,
            fetchedAtMs: remote.fetchedAtMs,
            checkedAtMs: nowMs,
            lastAttemptMs: nowMs,
            sourceChannel: 'worker',
            models: mergedModels,
            incidents: remote.incidents,
          };
          saveDiskCache(cachePath, next);
          pulseSeq += 1;
          return next;
        }
      }

      const gcpPromise = fetchTextSafe(
        'https://status.cloud.google.com/incidents.json',
        fetchImpl,
        { 'User-Agent': PULSE_UA, Accept: 'application/json' },
      )
        .then((txt) => parseGcpGeminiIncidents(JSON.parse(txt)))
        .catch(() => [] as GcpActiveIncident[]);

      const allSlugs = GEMINI_PULSE_MODELS.map((m) => m.slug);
      const vercel7dPromise = Promise.allSettled([
        fetchTextSafe(
          buildVercelHistoryUrl('metrics', allSlugs, '1w', 'daily'),
          fetchImpl,
          { 'User-Agent': PULSE_UA, Accept: 'application/json' },
        ),
        fetchTextSafe(
          buildVercelHistoryUrl('uptime', allSlugs, '1w', 'hourly'),
          fetchImpl,
          { 'User-Agent': PULSE_UA, Accept: 'application/json' },
        ),
      ]).then(([mRes, uRes]) => {
        let ttftBySlug: Record<string, GeminiTimeSeriesPoint[]> = {};
        let uptimeBySlug: Record<string, GeminiTimeSeriesPoint[]> = {};
        if (mRes.status === 'fulfilled') {
          try { ttftBySlug = parseVercelMetricsHistoryDaily(JSON.parse(mRes.value)); } catch { /* ignore */ }
        }
        if (uRes.status === 'fulfilled') {
          try { uptimeBySlug = parseVercelUptimeHistoryDaily(JSON.parse(uRes.value)); } catch { /* ignore */ }
        }
        return { ttftBySlug, uptimeBySlug };
      });

      const modelPromises = GEMINI_PULSE_MODELS.map(async (spec) => {
        const [htmlRes, epRes, vercelRes] = await Promise.allSettled([
          fetchTextSafe(
            `https://openrouter.ai/${spec.slug}`,
            fetchImpl,
            { 'User-Agent': PULSE_HTML_UA, Accept: 'text/html' },
          ),
          fetchTextSafe(
            `https://openrouter.ai/api/v1/models/${spec.slug}/endpoints`,
            fetchImpl,
            { 'User-Agent': PULSE_UA, Accept: 'application/json' },
          ),
          fetchTextSafe(
            `https://ai-gateway.vercel.sh/v1/models/${spec.slug}/endpoints`,
            fetchImpl,
            { 'User-Agent': PULSE_UA, Accept: 'application/json' },
          ),
        ]);
        const htmlParsed = htmlRes.status === 'fulfilled'
          ? parseOpenRouterModelHtml(htmlRes.value)
          : { permaslug: null, weightedCacheHitPct: null, endpoints: [], uptime24h: [] };
        let epParsed: {
          uptime5mPct?: number | null;
          uptime30mPct: number | null;
          uptime1dPct?: number | null;
          degradedProviders: string[];
          permaslugFallback?: string | null;
          routes?: PulseRouteInfo[];
        } = { uptime5mPct: null, uptime30mPct: null, uptime1dPct: null, degradedProviders: [], permaslugFallback: null, routes: [] };
        if (epRes.status === 'fulfilled') {
          try {
            epParsed = parseOpenRouterEndpointsJson(JSON.parse(epRes.value));
          } catch {
            /* ignore */
          }
        }
        let vercelSource: GeminiSourcePulse | null = null;
        if (vercelRes.status === 'fulfilled') {
          try {
            vercelSource = parseVercelEndpointsJson(JSON.parse(vercelRes.value));
          } catch {
            /* ignore */
          }
        }

        // Fetch public OpenRouter 7d comparison time-series (TTFT / E2E / TPS / Cache / Uptime) via permaslug
        let ttft7d: GeminiTimeSeriesPoint[] = [];
        let e2e7d: GeminiTimeSeriesPoint[] = [];
        let tps7d: GeminiTimeSeriesPoint[] = [];
        let cache7d: GeminiTimeSeriesPoint[] = [];
        let uptime7d: GeminiTimeSeriesPoint[] = [];
        const ps = htmlParsed.permaslug || epParsed.permaslugFallback;
        if (ps) {
          const qs = `permaslug=${encodeURIComponent(ps)}`;
          const hdrs = { 'User-Agent': PULSE_HTML_UA, Accept: 'application/json' };
          const [latRes, e2eRes, tpsRes, cacheRes, upRes] = await Promise.allSettled([
            fetchTextSafe(`https://openrouter.ai/api/frontend/v1/stats/latency-comparison?${qs}`, fetchImpl, hdrs),
            fetchTextSafe(`https://openrouter.ai/api/frontend/v1/stats/latency-e2e-comparison?${qs}`, fetchImpl, hdrs),
            fetchTextSafe(`https://openrouter.ai/api/frontend/v1/stats/throughput-comparison?${qs}`, fetchImpl, hdrs),
            fetchTextSafe(`https://openrouter.ai/api/frontend/v1/stats/cache-hit-rate-comparison?${qs}`, fetchImpl, hdrs),
            fetchTextSafe(`https://openrouter.ai/api/frontend/v1/stats/uptime-comparison?${qs}`, fetchImpl, hdrs),
          ]);
          if (latRes.status === 'fulfilled') {
            try {
              ttft7d = parseOpenRouterComparisonSeries(JSON.parse(latRes.value), 'ttft', htmlParsed.endpoints);
            } catch { /* ignore */ }
          }
          if (e2eRes.status === 'fulfilled') {
            try {
              e2e7d = parseOpenRouterComparisonSeries(JSON.parse(e2eRes.value), 'e2e', htmlParsed.endpoints);
            } catch { /* ignore */ }
          }
          if (tpsRes.status === 'fulfilled') {
            try {
              tps7d = parseOpenRouterComparisonSeries(JSON.parse(tpsRes.value), 'tps', htmlParsed.endpoints);
            } catch { /* ignore */ }
          }
          if (cacheRes.status === 'fulfilled') {
            try {
              cache7d = parseOpenRouterComparisonSeries(JSON.parse(cacheRes.value), 'cache', htmlParsed.endpoints);
            } catch { /* ignore */ }
          }
          if (upRes.status === 'fulfilled') {
            try {
              uptime7d = parseOpenRouterComparisonSeries(JSON.parse(upRes.value), 'uptime', htmlParsed.endpoints);
            } catch { /* ignore */ }
          }
        }

        return {
          spec,
          htmlParsed,
          epParsed,
          vercelSource,
          series: { ttft7d, e2e7d, tps7d, cache7d, uptime7d, uptime24h: htmlParsed.uptime24h },
          ok: htmlRes.status === 'fulfilled' || epRes.status === 'fulfilled' || vercelSource !== null,
        };
      });

      const [incidents, vercel7dRes, results] = await Promise.all([
        gcpPromise,
        vercel7dPromise,
        Promise.all(modelPromises),
      ]);
      const anyOk = results.some((r) => r.ok);
      if (!anyOk) {
        const latestDisk = loadDiskCache(cachePath);
        if (!latestDisk.enabled && !opts.allowWhenDisabled) return latestDisk;
        const errMsg = 'Unable to reach OpenRouter or Vercel Gemini stats';
        const failed: GeminiPulseCacheFile = {
          ...latestDisk,
          lastAttemptMs: nowMs,
          failCount: (latestDisk.failCount || 0) + 1,
          error: errMsg,
        };
        saveDiskCache(cachePath, failed);
        if (latestDisk.error !== errMsg) pulseSeq += 1;
        return failed;
      }

      const snapMs = opts.nowMs ?? Date.now();
      const models = results
        .filter((r) => r.ok)
        .map((r) => {
          const prev = prevByFamily.get(r.spec.family);
          const vercelTtft7d = vercel7dRes.ttftBySlug[r.spec.slug] || prev?.series?.vercelTtft7d || [];
          const vercelUptime7d = vercel7dRes.uptimeBySlug[r.spec.slug] || prev?.series?.vercelUptime7d || [];
          const base = summarizeModelPulse(
            r.spec,
            r.htmlParsed,
            r.epParsed,
            incidents,
            {
              ...r.series,
              ...(vercelTtft7d.length ? { vercelTtft7d } : {}),
              ...(vercelUptime7d.length ? { vercelUptime7d } : {}),
              ...(prev?.series?.intraday30m?.length ? { intraday30m: prev.series.intraday30m } : {}),
            },
            r.vercelSource,
          );
          const intraday30m = mergeIntradayHistory(
            prev?.series?.intraday30m,
            {
              ...base,
              vercelTtftSec: r.vercelSource?.p50TtftSec ?? null,
              vercelTps: r.vercelSource?.p50Tps ?? null,
              vercelUptime15mPct: r.vercelSource?.uptime15mPct ?? null,
              vercelUptime1hPct: r.vercelSource?.uptime1hPct ?? r.vercelSource?.uptime15mPct ?? null,
            },
            snapMs,
          );
          if (intraday30m.length > 0) {
            base.series = {
              ttft7d: base.series?.ttft7d?.length ? base.series.ttft7d : (prev?.series?.ttft7d || []),
              ...(vercelTtft7d.length ? { vercelTtft7d } : {}),
              ...(base.series?.e2e7d?.length ? { e2e7d: base.series.e2e7d } : {}),
              tps7d: base.series?.tps7d?.length ? base.series.tps7d : (prev?.series?.tps7d || []),
              cache7d: base.series?.cache7d?.length ? base.series.cache7d : (prev?.series?.cache7d || []),
              ...(base.series?.uptime7d?.length ? { uptime7d: base.series.uptime7d } : {}),
              ...(vercelUptime7d.length ? { vercelUptime7d } : {}),
              uptime24h: base.series?.uptime24h?.length ? base.series.uptime24h : (prev?.series?.uptime24h || []),
              intraday30m,
            };
          }
          return base;
        });

      const latestDisk = loadDiskCache(cachePath);
      if (!latestDisk.enabled && !opts.allowWhenDisabled) return latestDisk;
      const next: GeminiPulseCacheFile = {
        version: 4,
        enabled: latestDisk.enabled,
        fetchedAtMs: snapMs,
        checkedAtMs: snapMs,
        lastAttemptMs: snapMs,
        sourceChannel: 'direct',
        models,
        incidents,
      };
      saveDiskCache(cachePath, next);
      pulseSeq += 1;
      return next;
    } catch (err: any) {
      const latestDisk = loadDiskCache(cachePath);
      if (!latestDisk.enabled && !opts.allowWhenDisabled) return latestDisk;
      const errMsg = err?.message || String(err);
      const failed: GeminiPulseCacheFile = {
        ...latestDisk,
        lastAttemptMs: nowMs,
        failCount: (latestDisk.failCount || 0) + 1,
        error: errMsg,
      };
      saveDiskCache(cachePath, failed);
      if (latestDisk.error !== errMsg) pulseSeq += 1;
      return failed;
    } finally {
      if (fetchInFlight === run) {
        fetchInFlight = null;
      }
    }
  })();

  fetchInFlight = run;
  return run;
}

/**
 * Non-blocking read for `/api/stats`: returns cached/disk Gemini pulse enriched with
 * local 7-day baselines and current TTFT attribution, kicking off a background refresh
 * if the cache is empty or stale (>5m) and not inside exponential failure backoff.
 */
export function buildGeminiPulseSnapshot({
  appDataDir,
  cachePath,
  summaries = [],
  latest = null,
  currentModel = null,
  inFlightCount = 0,
  mediaPayload = null,
  nowMs = Date.now(),
  triggerRefresh = true,
}: {
  appDataDir?: string;
  cachePath?: string;
  summaries?: any[];
  latest?: any;
  currentModel?: any;
  inFlightCount?: number;
  mediaPayload?: any;
  nowMs?: number;
  triggerRefresh?: boolean;
}): GeminiPulseSnapshot {
  const path = cachePath || resolveGeminiPulsePath(appDataDir);
  const cache = loadDiskCache(path);
  const needsSeriesUpgrade =
    cache.version < 4 &&
    cache.models.length > 0 &&
    !cache.models.some((m) => m.series && ((m.series.e2e7d?.length || 0) > 0 || (m.series.intraday30m?.length || 0) > 0));
  const isStale = !(cache.fetchedAtMs > 0) || (nowMs - cache.fetchedAtMs >= PULSE_TTL_MS) || needsSeriesUpgrade;
  const lastCheckMs = cache.checkedAtMs || cache.fetchedAtMs;
  const needsCheck = !(lastCheckMs > 0) || (nowMs - lastCheckMs >= PULSE_TTL_MS) || needsSeriesUpgrade;
  const inBackoff =
    (cache.failCount || 0) > 0 &&
    (cache.lastAttemptMs || 0) > 0 &&
    nowMs - cache.lastAttemptMs! < getFailureBackoffMs(cache.failCount!);

  if (triggerRefresh && cache.enabled && needsCheck && !inBackoff && !fetchInFlight) {
    void refreshGeminiPulse({ appDataDir, cachePath: path, force: needsSeriesUpgrade, nowMs }).catch(() => {});
  }

  const localBaselines = computeLocalGeminiBaselines(summaries, nowMs);
  const models: GeminiModelGlobalPulse[] = cache.enabled
    ? cache.models.map((m) => ({ ...m, local: localBaselines[m.family] || null }))
    : [];
  const incidents = cache.enabled ? cache.incidents : [];

  const activeProbe = latest || currentModel;
  const activeFamily = activeProbe
    ? resolveModelFamily(activeProbe.modelId, activeProbe.modelDisplay, activeProbe.model)
    : '';
  const activeModel = activeFamily.startsWith('gemini')
    ? (models.find((m) => m.family === activeFamily) || null)
    : null;

  const attribution = activeFamily.startsWith('gemini') && latest
    ? evaluateTtftAttribution({
        latest,
        globalModel: activeModel,
        localBaseline: localBaselines[activeFamily] || null,
        activeIncidents: incidents,
        inFlightCount,
        mediaPayload,
      })
    : null;

  let overallStatus: PulseHealthStatus | 'unknown' = 'unknown';
  if (cache.enabled && (models.length > 0 || incidents.length > 0)) {
    if (incidents.some((i) => i.severity === 'high') || models.some((m) => m.status === 'outage')) {
      overallStatus = 'outage';
    } else if (incidents.length > 0 || models.some((m) => m.status === 'degraded')) {
      overallStatus = 'degraded';
    } else {
      overallStatus = 'ok';
    }
  }

  return {
    enabled: cache.enabled,
    available: cache.enabled && models.length > 0,
    loading: cache.enabled && Boolean(fetchInFlight) && models.length === 0,
    stale: cache.enabled && isStale && models.length > 0,
    fetchedAtMs: cache.fetchedAtMs,
    overallStatus,
    ...(cache.sourceChannel ? { sourceChannel: cache.sourceChannel } : {}),
    models,
    incidents,
    activeFamily: activeFamily.startsWith('gemini') ? activeFamily : '',
    activeModel,
    attribution,
    ...(cache.error ? { error: cache.error } : {}),
  };
}
