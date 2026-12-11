import {
  GEMINI_PULSE_MODELS,
  classifyModelPulseWithReason,
  computeSeriesMedian,
  finiteNum,
  normalizeProviderLabel,
  parseGcpGeminiIncidents,
  parseOpenRouterComparisonSeries,
  parseVercelEndpointsJson,
  roundNum,
  sanitizeGcpIncidentUrl,
  sanitizeIncident,
  sanitizeIntradayPoints,
  sanitizeModelSources,
  sanitizePulseRoutes,
  sanitizeSeriesPoints,
  sanitizeStatusReason,
  type GcpActiveIncident,
  type GeminiIntradayPoint,
  type GeminiModelSources,
  type GeminiPulseModelSpec,
  type GeminiTimeSeriesPoint,
  type PulseHealthStatus,
  type PulseStatusReason,
} from '../../../plugin/sidecars/hud_panel/lib/pulse-core.ts';

export type GeminiSpec = GeminiPulseModelSpec;
export const GEMINI_SPECS: readonly GeminiSpec[] = GEMINI_PULSE_MODELS;
export type PulseTimeSeriesPoint = GeminiTimeSeriesPoint;
export type PulseIntradayPoint = GeminiIntradayPoint;
export type GcpIncident = GcpActiveIncident;
export type { GeminiModelSources, PulseStatusReason };

export { sanitizeGcpIncidentUrl };

export interface PulseEndpointRoute {
  providerName: string;
  tag: string;
  serviceTier: string;
  status: number;
  uptime5m: number | null;
  uptime30m: number | null;
  uptime1d: number | null;
  contextLength: number | null;
  maxCompletionTokens: number | null;
  promptPerM: number | null;
  cachedPerM: number | null;
  completionPerM: number | null;
}

export interface PulseModelData {
  family: string;
  slug: string;
  permaslug?: string;
  label: string;
  shortLabel: string;
  color: string;
  status: PulseHealthStatus;
  statusReason?: PulseStatusReason;
  p50TtftSec: number | null;
  p75TtftSec: number | null;
  p90TtftSec: number | null;
  p95TtftSec: number | null;
  p99TtftSec: number | null;
  meanTtftSec: number | null;
  p50Tps: number | null;
  p90Tps: number | null;
  e2eLatestSec: number | null;
  cacheHitPct: number | null;
  uptime5mPct: number | null;
  uptime30mPct: number | null;
  uptime1dPct: number | null;
  toolCallErrorPct: number | null;
  toolCalls24h: number;
  reasoningSharePct: number | null;
  avgPromptTokens: number | null;
  avgOutputTokens: number | null;
  effectiveInputPrice: number | null;
  effectiveOutputPrice: number | null;
  requestCount30m: number;
  degradedProviders: string[];
  routes: PulseEndpointRoute[];
  sources?: GeminiModelSources;
  series: {
    ttft7d: PulseTimeSeriesPoint[];
    vercelTtft7d?: PulseTimeSeriesPoint[];
    e2e7d: PulseTimeSeriesPoint[];
    tps7d: PulseTimeSeriesPoint[];
    cache7d: PulseTimeSeriesPoint[];
    uptime7d: PulseTimeSeriesPoint[];
    vercelUptime7d?: PulseTimeSeriesPoint[];
    intraday30m: PulseIntradayPoint[];
  };
}

export interface PulseDashboardData {
  mode: 'worker' | 'direct';
  feedUrl?: string;
  fetchedAtMs: number;
  models: PulseModelData[];
  incidents: GcpIncident[];
}

const CACHE_KEY = 'agy-hud-gemini-pulse-web-v2';
const FEED_URL_KEY = 'agy-hud-gemini-pulse-feed-url';
export const DEFAULT_WORKER_FEED_URL = 'https://agy-hud.512.pub';
export const PULSE_STALE_MS = 20 * 60_000;
const MAX_FEED_BODY_BYTES = 5 * 1024 * 1024;

export function isPulseStale(fetchedAtMs: number, nowMs = Date.now()): boolean {
  return !fetchedAtMs || nowMs - fetchedAtMs > PULSE_STALE_MS;
}

export function formatAgeText(fetchedAtMs: number, isZh: boolean, nowMs = Date.now()): string {
  if (!fetchedAtMs) return isZh ? '未同步' : 'Not synced';
  const diffSec = Math.max(0, Math.round((nowMs - fetchedAtMs) / 1000));
  if (diffSec < 60) return isZh ? '刚刚更新' : 'Just now';
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return isZh ? `${mins} 分钟前` : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return isZh ? `${hrs} 小时${rem ? ` ${rem} 分` : ''}前` : `${hrs}h${rem ? ` ${rem}m` : ''} ago`;
}

function parsePricePerM(raw: unknown): number | null {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return roundNum(n * 1_000_000, 3);
}

function isValidHttpsFeedUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function getSavedFeedUrl(): string {
  try {
    const qs = new URLSearchParams(window.location.search).get('feed');
    if (qs !== null) {
      const trimmed = qs.trim();
      if (trimmed === 'direct' || trimmed === 'none') {
        return '';
      }
      if (isValidHttpsFeedUrl(trimmed)) {
        return trimmed.replace(/\/+$/, '');
      }
    }
    const saved = localStorage.getItem(FEED_URL_KEY);
    if (saved === null) return DEFAULT_WORKER_FEED_URL;
    if (saved === 'direct') return '';
    const clean = saved.trim().replace(/\/+$/, '');
    return isValidHttpsFeedUrl(clean) ? clean : DEFAULT_WORKER_FEED_URL;
  } catch {
    return DEFAULT_WORKER_FEED_URL;
  }
}

export function saveFeedUrl(url: string): void {
  try {
    const clean = url.trim().replace(/\/+$/, '');
    if (!clean) {
      localStorage.setItem(FEED_URL_KEY, 'direct');
    } else if (isValidHttpsFeedUrl(clean)) {
      localStorage.setItem(FEED_URL_KEY, clean);
    }
  } catch {
    /* ignore */
  }
}

export function loadCachedPulse(): PulseDashboardData | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PulseDashboardData;
    if (parsed && Array.isArray(parsed.models) && parsed.models.length > 0) {
      const safeIncidents = Array.isArray(parsed.incidents)
        ? parsed.incidents.map(sanitizeIncident).filter((x): x is GcpIncident => x !== null)
        : [];
      return {
        ...parsed,
        incidents: safeIncidents,
      };
    }
  } catch {
    /* ignore */
  }
  return null;
}

function saveCachedPulse(data: PulseDashboardData): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(data));
  } catch {
    /* ignore */
  }
}

async function fetchJson<T>(url: string, timeoutMs = 8000, maxBytes = MAX_FEED_BODY_BYTES): Promise<T | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length > maxBytes) return null;
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

async function fetchModelRoutes(slug: string): Promise<{ permaslug: string | null; routes: PulseEndpointRoute[] }> {
  const json = await fetchJson<{ data?: { endpoints?: Array<Record<string, any>> } }>(
    `https://openrouter.ai/api/v1/models/${slug}/endpoints`,
  );
  const eps = Array.isArray(json?.data?.endpoints) ? json.data.endpoints : [];
  let permaslug: string | null = null;
  const routes: PulseEndpointRoute[] = [];
  for (const e of eps) {
    if (!permaslug && typeof e?.name === 'string') {
      const m = /(google\/[a-zA-Z0-9._-]+)$/.exec(e.name.trim());
      if (m) permaslug = m[1];
    }
    routes.push({
      providerName: normalizeProviderLabel(String(e?.tag || e?.provider_name || '')),
      tag: String(e?.tag || ''),
      serviceTier: String(e?.service_tier || 'standard'),
      status: finiteNum(e?.status) ?? 0,
      uptime5m: finiteNum(e?.uptime_last_5m) !== null ? roundNum(e.uptime_last_5m, 1) : null,
      uptime30m: finiteNum(e?.uptime_last_30m) !== null ? roundNum(e.uptime_last_30m, 1) : null,
      uptime1d: finiteNum(e?.uptime_last_1d) !== null ? roundNum(e.uptime_last_1d, 1) : null,
      contextLength: finiteNum(e?.context_length),
      maxCompletionTokens: finiteNum(e?.max_completion_tokens),
      promptPerM: parsePricePerM(e?.pricing?.prompt),
      cachedPerM: parsePricePerM(e?.pricing?.input_cache_read),
      completionPerM: parsePricePerM(e?.pricing?.completion),
    });
  }
  return { permaslug, routes };
}

function mapEmbeddedRoutes(rawRoutes: unknown): PulseEndpointRoute[] {
  return sanitizePulseRoutes(rawRoutes).map((r) => ({
    providerName: r.provider,
    tag: r.tag,
    serviceTier: r.tag.includes('/priority') ? 'priority' : r.tag.includes('/flex') ? 'flex' : 'standard',
    status: r.status,
    uptime5m: r.uptime5mPct,
    uptime30m: r.uptime30mPct,
    uptime1d: r.uptime1dPct,
    contextLength: r.contextLength,
    maxCompletionTokens: null,
    promptPerM: r.promptPricePerM,
    cachedPerM: null,
    completionPerM: r.completionPricePerM,
  }));
}

async function tryFetchWorkerFeed(feedUrl: string): Promise<PulseDashboardData | null> {
  const endpoint = feedUrl.endsWith('.json') ? feedUrl : `${feedUrl.replace(/\/+$/, '')}/v1/pulse.json`;
  const json = await fetchJson<any>(endpoint, 8000);
  if (!json || !Array.isArray(json.models) || json.models.length === 0) return null;

  // Only enrich routes from OpenRouter directly if the Worker snapshot predates embedded `routes[]`
  const hasEmbeddedRoutes = json.models.some((m: any) => Array.isArray(m?.routes) && m.routes.length > 0);
  const routeMap = new Map<string, PulseEndpointRoute[]>();
  if (!hasEmbeddedRoutes) {
    const routeEnrich = Promise.all(
      GEMINI_SPECS.map(async (spec) => {
        try {
          const { routes } = await fetchModelRoutes(spec.slug);
          routeMap.set(spec.family, routes);
        } catch {
          /* non-fatal */
        }
      }),
    );
    await Promise.race([routeEnrich, new Promise((r) => setTimeout(r, 1500))]);
  }

  const models: PulseModelData[] = GEMINI_SPECS.map((spec) => {
    const m = json.models.find((row: any) => row && row.family === spec.family) || {};
    const ttft7d = sanitizeSeriesPoints(m.series?.ttft7d);
    const vercelTtft7d = sanitizeSeriesPoints(m.series?.vercelTtft7d);
    const e2e7d = sanitizeSeriesPoints(m.series?.e2e7d);
    const tps7d = sanitizeSeriesPoints(m.series?.tps7d);
    const cache7d = sanitizeSeriesPoints(m.series?.cache7d);
    const rawUptime7d = sanitizeSeriesPoints(m.series?.uptime7d);
    const uptime7d = rawUptime7d.length > 8 ? rawUptime7d.slice(-8) : rawUptime7d;
    const rawVercelUptime7d = sanitizeSeriesPoints(m.series?.vercelUptime7d);
    const vercelUptime7d = rawVercelUptime7d.length > 8 ? rawVercelUptime7d.slice(-8) : rawVercelUptime7d;
    const intraday30m = sanitizeIntradayPoints(m.series?.intraday30m);
    const degradedProviders = Array.isArray(m.degradedProviders)
      ? m.degradedProviders.filter((p: unknown): p is string => typeof p === 'string').map((p: string) => p.slice(0, 64))
      : [];
    const reqCount = finiteNum(m.requestCount30m);
    const toolCalls = finiteNum(m.toolCalls24h);
    const embeddedRoutes = mapEmbeddedRoutes(m.routes);
    const sources = sanitizeModelSources(m.sources);
    const statusReason = sanitizeStatusReason(m.statusReason);
    return {
      family: spec.family,
      slug: spec.slug,
      permaslug: typeof m.permaslug === 'string' && /^google\/[a-zA-Z0-9._-]+$/.test(m.permaslug) ? m.permaslug : undefined,
      label: spec.label,
      shortLabel: spec.shortLabel,
      color: spec.color,
      status: m.status === 'outage' || m.status === 'degraded' ? m.status : 'ok',
      ...(statusReason ? { statusReason } : {}),
      p50TtftSec: finiteNum(m.p50TtftSec),
      p75TtftSec: finiteNum(m.p75TtftSec),
      p90TtftSec: finiteNum(m.p90TtftSec),
      p95TtftSec: finiteNum(m.p95TtftSec),
      p99TtftSec: finiteNum(m.p99TtftSec),
      meanTtftSec: finiteNum(m.meanTtftSec),
      p50Tps: finiteNum(m.p50Tps),
      p90Tps: finiteNum(m.p90Tps),
      e2eLatestSec: e2e7d.length ? e2e7d[e2e7d.length - 1].value : null,
      cacheHitPct: finiteNum(m.cacheHitPct),
      uptime5mPct: finiteNum(m.uptime5mPct),
      uptime30mPct: finiteNum(m.uptime30mPct),
      uptime1dPct: finiteNum(m.uptime1dPct),
      toolCallErrorPct: finiteNum(m.toolCallErrorPct),
      toolCalls24h: toolCalls !== null && toolCalls > 0 ? Math.round(toolCalls) : 0,
      reasoningSharePct: finiteNum(m.reasoningSharePct),
      avgPromptTokens: finiteNum(m.avgPromptTokens),
      avgOutputTokens: finiteNum(m.avgOutputTokens),
      effectiveInputPrice: finiteNum(m.effectiveInputPrice),
      effectiveOutputPrice: finiteNum(m.effectiveOutputPrice),
      requestCount30m: reqCount !== null && reqCount > 0 ? Math.round(reqCount) : 0,
      degradedProviders,
      routes: embeddedRoutes.length > 0 ? embeddedRoutes : routeMap.get(spec.family) || [],
      ...(sources ? { sources } : {}),
      series: {
        ttft7d,
        ...(vercelTtft7d.length ? { vercelTtft7d } : {}),
        e2e7d,
        tps7d,
        cache7d,
        uptime7d,
        ...(vercelUptime7d.length ? { vercelUptime7d } : {}),
        intraday30m,
      },
    };
  });

  const safeIncidents = Array.isArray(json.incidents)
    ? json.incidents.map(sanitizeIncident).filter((x: GcpIncident | null): x is GcpIncident => x !== null)
    : [];

  const fetchedAtMs = finiteNum(json.fetchedAtMs);
  const data: PulseDashboardData = {
    mode: 'worker',
    feedUrl,
    fetchedAtMs: fetchedAtMs !== null && fetchedAtMs > 0 ? fetchedAtMs : Date.now(),
    models,
    incidents: safeIncidents,
  };
  if (feedUrl === DEFAULT_WORKER_FEED_URL) {
    saveCachedPulse(data);
  }
  return data;
}

export async function fetchLiveGeminiPulse(feedUrl?: string): Promise<PulseDashboardData> {
  const cleanFeed = (feedUrl || '').trim();
  if (cleanFeed && isValidHttpsFeedUrl(cleanFeed)) {
    const workerData = await tryFetchWorkerFeed(cleanFeed);
    if (workerData) return workerData;
  }

  // Direct zero-server browser live fetch (OpenRouter + Vercel AI Gateway + GCP Service Health)
  const gcpPromise = fetchJson<Array<Record<string, any>>>('https://status.cloud.google.com/incidents.json').then(
    (raw) => parseGcpGeminiIncidents(raw),
  );

  const modelPromises = GEMINI_SPECS.map(async (spec) => {
    const [{ permaslug, routes }, vercelRaw] = await Promise.all([
      fetchModelRoutes(spec.slug),
      fetchJson<any>(`https://ai-gateway.vercel.sh/v1/models/${spec.slug}/endpoints`, 6000),
    ]);
    const vercel = parseVercelEndpointsJson(vercelRaw);
    const stdRoutes = routes.filter((r) => r.tag === 'google-vertex/global' || r.tag === 'google-ai-studio');
    const pool = stdRoutes.length ? stdRoutes : routes;
    const up5s = pool.map((r) => r.uptime5m).filter((v): v is number => v !== null);
    const up30s = pool.map((r) => r.uptime30m).filter((v): v is number => v !== null);
    const up1ds = pool.map((r) => r.uptime1d).filter((v): v is number => v !== null);
    const uptime5mPct = up5s.length ? roundNum(Math.min(...up5s), 1) : null;
    const uptime30mPct = up30s.length ? roundNum(Math.min(...up30s), 1) : null;
    const uptime1dPct = up1ds.length ? roundNum(Math.min(...up1ds), 1) : null;
    const degradedProviders = [
      ...new Set(
        pool.filter((r) => r.status < 0 || (r.uptime30m !== null && r.uptime30m < 95)).map((r) => r.providerName),
      ),
    ];

    let ttft7d: PulseTimeSeriesPoint[] = [];
    let e2e7d: PulseTimeSeriesPoint[] = [];
    let tps7d: PulseTimeSeriesPoint[] = [];
    let cache7d: PulseTimeSeriesPoint[] = [];
    let uptime7d: PulseTimeSeriesPoint[] = [];

    if (permaslug) {
      const qs = `permaslug=${encodeURIComponent(permaslug)}`;
      const [latR, e2eR, tpsR, cacheR, upR] = await Promise.all([
        fetchJson<any>(`https://openrouter.ai/api/frontend/v1/stats/latency-comparison?${qs}`),
        fetchJson<any>(`https://openrouter.ai/api/frontend/v1/stats/latency-e2e-comparison?${qs}`),
        fetchJson<any>(`https://openrouter.ai/api/frontend/v1/stats/throughput-comparison?${qs}`),
        fetchJson<any>(`https://openrouter.ai/api/frontend/v1/stats/cache-hit-rate-comparison?${qs}`),
        fetchJson<any>(`https://openrouter.ai/api/frontend/v1/stats/uptime-comparison?${qs}`),
      ]);
      ttft7d = parseOpenRouterComparisonSeries(latR, 'ttft');
      e2e7d = parseOpenRouterComparisonSeries(e2eR, 'e2e');
      tps7d = parseOpenRouterComparisonSeries(tpsR, 'tps');
      cache7d = parseOpenRouterComparisonSeries(cacheR, 'cache');
      uptime7d = parseOpenRouterComparisonSeries(upR, 'uptime');
    }

    const latestTtft = ttft7d.length ? ttft7d[ttft7d.length - 1].value : null;
    const latestE2e = e2e7d.length ? e2e7d[e2e7d.length - 1].value : null;
    const latestTps = tps7d.length ? tps7d[tps7d.length - 1].value : null;
    const latestCache = cache7d.length ? cache7d[cache7d.length - 1].value : null;

    return {
      spec,
      permaslug: permaslug || undefined,
      routes,
      vercel,
      uptime5mPct,
      uptime30mPct,
      uptime1dPct,
      degradedProviders,
      latestTtft,
      latestE2e,
      latestTps,
      latestCache,
      series: { ttft7d, e2e7d, tps7d, cache7d, uptime7d, intraday30m: [] as PulseIntradayPoint[] },
    };
  });

  const [incidents, rows] = await Promise.all([gcpPromise, Promise.all(modelPromises)]);
  const anyData = rows.some((r) => r.routes.length > 0 || r.vercel !== null || r.latestTtft !== null);
  if (!anyData) {
    throw new Error('Unable to reach OpenRouter or Vercel AI Gateway');
  }

  const models: PulseModelData[] = rows.map((r) => {
    const { status, reason: statusReason } = classifyModelPulseWithReason(
      {
        uptime30mPct: r.uptime30mPct,
        degradedProviders: r.degradedProviders,
        p50TtftSec: r.latestTtft,
        p90TtftSec: null,
        vercel: r.vercel,
        baseline7dTtftSec: computeSeriesMedian(r.series.ttft7d),
      },
      incidents,
    );
    const sources: GeminiModelSources = {
      ...(r.latestTtft !== null || r.latestTps !== null || r.uptime30mPct !== null
        ? {
            openrouter: {
              p50TtftSec: r.latestTtft,
              p50Tps: r.latestTps,
              uptime30mPct: r.uptime30mPct,
              uptime1dPct: r.uptime1dPct,
              cacheHitPct: r.latestCache,
              // Direct browser fallback only has OpenRouter 7d daily averages for TTFT/TPS
              // (the 30m SSR page is CORS-blocked), so report 1440m honestly instead of 30m.
              windowMinutes: 1440,
              primaryProvider: r.routes[0]?.providerName || 'Google Vertex',
            },
          }
        : {}),
      ...(r.vercel ? { vercel: r.vercel } : {}),
    };
    return {
      family: r.spec.family,
      slug: r.spec.slug,
      permaslug: r.permaslug,
      label: r.spec.label,
      shortLabel: r.spec.shortLabel,
      color: r.spec.color,
      status,
      statusReason,
      p50TtftSec: r.latestTtft,
      p75TtftSec: null,
      p90TtftSec: null,
      p95TtftSec: null,
      p99TtftSec: null,
      meanTtftSec: null,
      p50Tps: r.latestTps,
      p90Tps: null,
      e2eLatestSec: r.latestE2e,
      cacheHitPct: r.latestCache,
      uptime5mPct: r.uptime5mPct,
      uptime30mPct: r.uptime30mPct,
      uptime1dPct: r.uptime1dPct,
      toolCallErrorPct: null,
      toolCalls24h: 0,
      reasoningSharePct: null,
      avgPromptTokens: null,
      avgOutputTokens: null,
      effectiveInputPrice: null,
      effectiveOutputPrice: null,
      requestCount30m: 0,
      degradedProviders: r.degradedProviders,
      routes: r.routes,
      ...(Object.keys(sources).length > 0 ? { sources } : {}),
      series: r.series,
    };
  });

  const data: PulseDashboardData = {
    mode: 'direct',
    fetchedAtMs: Date.now(),
    models,
    incidents,
  };
  // Do not overwrite an existing Worker cache with degraded direct-browser daily fallback
  if (!loadCachedPulse()) saveCachedPulse(data);
  return data;
}
