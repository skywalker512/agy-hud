/**
 * Cross-session, all-model local invocation aggregator for the Calls tab "Global" view
 * and the CLI `--global` read-only telemetry report.
 *
 * Consumes `graph.summaries[].recentCalls` (30-day rolling window already populated by
 * `summarizeConversationDb`) so zero extra SQLite reads are needed once indexed.
 */
import { localDayKey } from './constants.ts';

export type GlobalCallsWindow = '1h' | '6h' | '24h' | '7d' | '30d';

export interface GlobalCallsSummary {
  calls: number;
  conversations: number;
  sources: { app: number; cli: number; ide: number };
  ttft: {
    n: number;
    p50: number | null;
    p90: number | null;
    p95: number | null;
    avg: number | null;
    max: number | null;
    slow3: number;
    slow10: number;
  };
  tps: {
    n: number;
    p50: number | null;
    avg: number | null;
    peak: number | null;
  };
  cache: {
    hitPct: number | null;
    cachedInput: number;
    newInput: number;
    outputTokens: number;
    savedUSD: number;
    coldCalls: number;
    promptCalls: number;
  };
  costUSD: number;
  avgPromptTokens: number | null;
  medianPromptTokens: number | null;
}

export interface GlobalCallsModelRow {
  family: string;
  poolKey: string;
  calls: number;
  conversations: number;
  sources: { app: number; cli: number; ide: number };
  ttftP50: number | null;
  ttftP90: number | null;
  ttftP95: number | null;
  ttftAvg: number | null;
  slow3Count: number;
  slow10Count: number;
  tpsP50: number | null;
  tpsAvg: number | null;
  cacheHitPct: number | null;
  coldCalls: number;
  promptCalls: number;
  cachedInput: number;
  newInput: number;
  outputTokens: number;
  costUSD: number;
  savedUSD: number;
  medianPromptTokens: number | null;
}

export interface GlobalCallsBucket {
  bucketMs: number;
  bucketEndMs: number;
  label: string;
  calls: number;
  conversations: number;
  ttftP50: number | null;
  ttftP95: number | null;
  ttftAvg: number | null;
  tpsP50: number | null;
  tpsAvg: number | null;
  cacheHitPct: number | null;
  cachedInput: number;
  newInput: number;
  outputTokens: number;
  costUSD: number;
  savedUSD: number;
  coldCalls: number;
  slow10Count: number;
  medianPromptTokens: number | null;
}

export interface GlobalCallAnomalyItem {
  ts: number;
  convId: string;
  convTitle: string;
  source: 'app' | 'cli' | 'ide';
  family: string;
  poolKey: string;
  ttftSec: number | null;
  genTps: number | null;
  newInput: number;
  cachedInput: number;
  outputTokens: number;
  totalPromptTokens: number;
  cacheHitPct: number | null;
  costUSD: number;
  savedUSD: number;
  isCold: boolean;
  isSlowTtft: boolean;
  isSevereTtft: boolean;
}

export interface GlobalCallsReport {
  available: boolean;
  generatedAtMs: number;
  window: GlobalCallsWindow;
  windowStartMs: number;
  windowEndMs: number;
  bucketMs: number;
  family: string;
  suggestedWindow: GlobalCallsWindow | null;
  indexing: boolean;
  indexedCount: number;
  dbCount: number;
  summary: GlobalCallsSummary;
  models: GlobalCallsModelRow[];
  buckets: GlobalCallsBucket[];
  anomalies: {
    slowest: GlobalCallAnomalyItem[];
    coldest: GlobalCallAnomalyItem[];
    recent: GlobalCallAnomalyItem[];
  };
}

export interface BuildGlobalCallsOptions {
  window?: GlobalCallsWindow | string;
  family?: string;
  nowMs?: number;
  anomalyLimit?: number;
}

interface NormalizedCall {
  ts: number;
  convId: string;
  convTitle: string;
  source: 'app' | 'cli' | 'ide';
  family: string;
  poolKey: string;
  newInput: number;
  cachedInput: number;
  outputTokens: number;
  totalPromptTokens: number;
  cacheHitPct: number | null;
  costUSD: number;
  savedUSD: number;
  ttftSec: number | null;
  genTps: number | null;
  isCold: boolean;
  isSlowTtft: boolean;
  isSevereTtft: boolean;
}

const WINDOW_ORDER: readonly GlobalCallsWindow[] = ['1h', '6h', '24h', '7d', '30d'];

const WINDOW_DURATION_MS: Record<GlobalCallsWindow, number> = {
  '1h': 1 * 3_600_000,
  '6h': 6 * 3_600_000,
  '24h': 24 * 3_600_000,
  '7d': 7 * 86_400_000,
  '30d': 30 * 86_400_000,
};

const WINDOW_BUCKET_MS: Record<GlobalCallsWindow, number> = {
  '1h': 5 * 60_000,
  '6h': 15 * 60_000,
  '24h': 30 * 60_000,
  '7d': 6 * 3_600_000,
  '30d': 86_400_000,
};

const COLD_MIN_PROMPT_TOKENS = 10_000;
const COLD_NEW_INPUT_THRESHOLD = 25_000;
const COLD_CACHE_PCT_THRESHOLD = 60;
const SLOW_TTFT_SEC = 3;
const SEVERE_TTFT_SEC = 10;

const reportCache = new Map<string, GlobalCallsReport>();
const MAX_CACHE_ENTRIES = 16;

export function parseGlobalCallsWindow(raw: unknown, fallback: GlobalCallsWindow = '1h'): GlobalCallsWindow {
  if (raw === '1h' || raw === '6h' || raw === '24h' || raw === '7d' || raw === '30d') return raw;
  const s = String(raw || '').trim().toLowerCase();
  if (s === '1h' || s === '60m') return '1h';
  if (s === '6h' || s === '2h') return '6h';
  if (s === '24h' || s === '1d') return '24h';
  if (s === '7d' || s === '1w') return '7d';
  if (s === '30d' || s === '1m') return '30d';
  return fallback;
}

function roundNum(v: number | null | undefined, digits = 2): number | null {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  return Number(v.toFixed(digits));
}

function quantile(sortedAsc: number[], q: number): number | null {
  if (!sortedAsc.length) return null;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const idx = (sortedAsc.length - 1) * Math.max(0, Math.min(1, q));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo);
}

function mean(vals: number[]): number | null {
  if (!vals.length) return null;
  let s = 0;
  for (let i = 0; i < vals.length; i++) s += vals[i];
  return s / vals.length;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatBucketLabel(bucketMs: number, win: GlobalCallsWindow): string {
  const d = new Date(bucketMs);
  const mm = pad2(d.getMonth() + 1);
  const dd = pad2(d.getDate());
  if (win === '30d') return `${mm}-${dd}`;
  const hh = pad2(d.getHours());
  const mi = pad2(d.getMinutes());
  if (win === '1h' || win === '6h' || win === '24h') return `${hh}:${mi}`;
  return `${mm}-${dd} ${hh}:00`;
}

function localDayStartMs(tsMs: number): number {
  const d = new Date(tsMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
}

function buildGraphGlobalSig(graph: any, win: GlobalCallsWindow, family: string, nowMs: number): string {
  const summaries = Array.isArray(graph?.summaries) ? graph.summaries : [];
  const bucket15s = Math.floor(nowMs / 15_000);
  let acc = `${win}|${family}|${bucket15s}|${graph?.indexing ? 1 : 0}|${graph?.totalDbFiles || 0}|${summaries.length}`;
  for (let i = 0; i < summaries.length; i++) {
    const s = summaries[i];
    const rcLen = Array.isArray(s?.recentCalls) ? s.recentCalls.length : 0;
    const lastTs = rcLen > 0 ? Number(s.recentCalls[rcLen - 1]?.ts || 0) : 0;
    acc += `|${s.id || i}:${rcLen}:${lastTs}:${s.costUSD || 0}`;
  }
  return acc;
}

function summarizeCalls(list: NormalizedCall[]): GlobalCallsSummary {
  const ttfts: number[] = [];
  const tps: number[] = [];
  const prompts: number[] = [];
  const convSet = new Set<string>();
  const sources = { app: 0, cli: 0, ide: 0 };
  let slow3 = 0;
  let slow10 = 0;
  let cachedInput = 0;
  let newInput = 0;
  let outputTokens = 0;
  let costUSD = 0;
  let savedUSD = 0;
  let coldCalls = 0;
  let promptCalls = 0;

  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c.convId) convSet.add(c.convId);
    sources[c.source] += 1;
    cachedInput += c.cachedInput;
    newInput += c.newInput;
    outputTokens += c.outputTokens;
    costUSD += c.costUSD;
    savedUSD += c.savedUSD;
    if (c.totalPromptTokens > 0) prompts.push(c.totalPromptTokens);
    if (c.totalPromptTokens >= COLD_MIN_PROMPT_TOKENS) {
      promptCalls += 1;
      if (c.isCold) coldCalls += 1;
    }
    if (c.ttftSec !== null) {
      ttfts.push(c.ttftSec);
      if (c.isSlowTtft) slow3 += 1;
      if (c.isSevereTtft) slow10 += 1;
    }
    if (c.genTps !== null) {
      tps.push(c.genTps);
    }
  }

  ttfts.sort((a, b) => a - b);
  tps.sort((a, b) => a - b);
  prompts.sort((a, b) => a - b);
  const totalPrompt = cachedInput + newInput;

  return {
    calls: list.length,
    conversations: convSet.size,
    sources,
    ttft: {
      n: ttfts.length,
      p50: roundNum(quantile(ttfts, 0.5), 2),
      p90: roundNum(quantile(ttfts, 0.9), 2),
      p95: roundNum(quantile(ttfts, 0.95), 2),
      avg: roundNum(mean(ttfts), 2),
      max: ttfts.length ? roundNum(ttfts[ttfts.length - 1], 2) : null,
      slow3,
      slow10,
    },
    tps: {
      n: tps.length,
      p50: roundNum(quantile(tps, 0.5), 1),
      avg: roundNum(mean(tps), 1),
      peak: tps.length ? roundNum(tps[tps.length - 1], 1) : null,
    },
    cache: {
      hitPct: totalPrompt > 0 ? roundNum((cachedInput / totalPrompt) * 100, 1) : null,
      cachedInput,
      newInput,
      outputTokens,
      savedUSD: Number(savedUSD.toFixed(4)),
      coldCalls,
      promptCalls,
    },
    costUSD: Number(costUSD.toFixed(4)),
    avgPromptTokens: prompts.length ? Math.round(mean(prompts) || 0) : null,
    medianPromptTokens: prompts.length ? Math.round(quantile(prompts, 0.5) || 0) : null,
  };
}

function toAnomalyItem(c: NormalizedCall): GlobalCallAnomalyItem {
  return {
    ts: c.ts,
    convId: c.convId,
    convTitle: c.convTitle,
    source: c.source,
    family: c.family,
    poolKey: c.poolKey,
    ttftSec: c.ttftSec !== null ? roundNum(c.ttftSec, 2) : null,
    genTps: c.genTps !== null ? roundNum(c.genTps, 1) : null,
    newInput: c.newInput,
    cachedInput: c.cachedInput,
    outputTokens: c.outputTokens,
    totalPromptTokens: c.totalPromptTokens,
    cacheHitPct: c.cacheHitPct !== null ? roundNum(c.cacheHitPct, 1) : null,
    costUSD: Number(c.costUSD.toFixed(5)),
    savedUSD: Number(c.savedUSD.toFixed(5)),
    isCold: c.isCold,
    isSlowTtft: c.isSlowTtft,
    isSevereTtft: c.isSevereTtft,
  };
}

export function buildGlobalCallsReport(
  graph: any,
  opts: BuildGlobalCallsOptions = {},
): GlobalCallsReport {
  const win = parseGlobalCallsWindow(opts.window, '1h');
  const familyFilter = typeof opts.family === 'string' && opts.family.trim() && opts.family !== 'all'
    ? opts.family.trim()
    : 'all';
  const nowMs = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const anomalyLimit = Math.max(5, Math.min(80, opts.anomalyLimit ?? 40));

  const useCache = opts.anomalyLimit === undefined;
  const sig = useCache ? buildGraphGlobalSig(graph, win, familyFilter, nowMs) : '';
  if (useCache && reportCache.has(sig)) {
    return reportCache.get(sig)!;
  }

  const windowStartMs = nowMs - WINDOW_DURATION_MS[win];
  const bucketMs = WINDOW_BUCKET_MS[win];
  const summaries = Array.isArray(graph?.summaries) ? graph.summaries : [];
  const sqTitles: Map<string, string> | undefined = graph?.sqTitleOverrides;

  const seenBotTs = new Set<string>();
  const windowCalls: NormalizedCall[] = [];
  let latestAnyCallTs = 0;

  for (let i = 0; i < summaries.length; i++) {
    const s = summaries[i];
    if (!s || !Array.isArray(s.recentCalls) || s.recentCalls.length === 0) continue;
    if (typeof s.latestTsMs === 'number' && s.latestTsMs > latestAnyCallTs && s.latestTsMs <= nowMs + 60_000) {
      latestAnyCallTs = s.latestTsMs;
    }
    if (typeof s.latestTsMs === 'number' && s.latestTsMs > 0 && s.latestTsMs < windowStartMs) continue;
    const convId = String(s.id || '');
    const convTitle = (sqTitles?.get(convId) || s.title || '').trim();
    const convSrc = s.source === 'cli' || s.source === 'ide' ? s.source : 'app';

    for (let j = 0; j < s.recentCalls.length; j++) {
      const c = s.recentCalls[j];
      const ts = Number(c?.ts || 0);
      if (ts > latestAnyCallTs && ts <= nowMs + 60_000) latestAnyCallTs = ts;
      if (!(ts >= windowStartMs && ts <= nowMs + 60_000)) continue;
      if (c.botId) {
        const dedupKey = `${c.botId}:${ts}`;
        if (seenBotTs.has(dedupKey)) continue;
        seenBotTs.add(dedupKey);
      }

      const newInput = Math.max(0, Number(c.newInput || 0));
      const cachedInput = Math.max(0, Number(c.cachedInput || 0));
      const outputTokens = Math.max(0, Number(c.outputTokens || 0));
      const totalPromptTokens = newInput + cachedInput;
      const cacheHitPct = totalPromptTokens > 0 ? (cachedInput / totalPromptTokens) * 100 : null;
      const rawTtft = typeof c.ttftSec === 'number' && Number.isFinite(c.ttftSec) && c.ttftSec > 0 && c.ttftSec < 300
        ? c.ttftSec
        : null;
      const rawTps = typeof c.genTps === 'number' && Number.isFinite(c.genTps) && c.genTps > 0 && c.genTps < 2000
        ? c.genTps
        : null;
      const isCold = totalPromptTokens >= COLD_MIN_PROMPT_TOKENS
        && (newInput >= COLD_NEW_INPUT_THRESHOLD || (cacheHitPct !== null && cacheHitPct < COLD_CACHE_PCT_THRESHOLD));
      const isSlowTtft = rawTtft !== null && rawTtft > SLOW_TTFT_SEC;
      const isSevereTtft = rawTtft !== null && rawTtft > SEVERE_TTFT_SEC;
      const source = c.source === 'cli' || c.source === 'ide' ? c.source : convSrc;
      const family = String(c.family || 'unknown').trim() || 'unknown';
      const poolKey = String(c.poolKey || 'other').trim() || 'other';
      const costUSD = Number.isFinite(Number(c.costUSD)) ? Math.max(0, Number(c.costUSD)) : 0;
      const savedUSD = Number.isFinite(Number(c.cacheSavedUSD)) ? Math.max(0, Number(c.cacheSavedUSD)) : 0;

      windowCalls.push({
        ts,
        convId,
        convTitle,
        source,
        family,
        poolKey,
        newInput,
        cachedInput,
        outputTokens,
        totalPromptTokens,
        cacheHitPct,
        costUSD,
        savedUSD,
        ttftSec: rawTtft,
        genTps: rawTps,
        isCold,
        isSlowTtft,
        isSevereTtft,
      });
    }
  }

  // Group all calls by model family (unfiltered so the comparison table always shows the full mix)
  const byFamily = new Map<string, { poolKey: string; calls: NormalizedCall[] }>();
  for (let i = 0; i < windowCalls.length; i++) {
    const c = windowCalls[i];
    let slot = byFamily.get(c.family);
    if (!slot) {
      slot = { poolKey: c.poolKey, calls: [] };
      byFamily.set(c.family, slot);
    }
    slot.calls.push(c);
  }

  const models: GlobalCallsModelRow[] = [...byFamily.entries()]
    .map(([family, { poolKey, calls }]) => {
      const s = summarizeCalls(calls);
      return {
        family,
        poolKey,
        calls: s.calls,
        conversations: s.conversations,
        sources: s.sources,
        ttftP50: s.ttft.p50,
        ttftP90: s.ttft.p90,
        ttftP95: s.ttft.p95,
        ttftAvg: s.ttft.avg,
        slow3Count: s.ttft.slow3,
        slow10Count: s.ttft.slow10,
        tpsP50: s.tps.p50,
        tpsAvg: s.tps.avg,
        cacheHitPct: s.cache.hitPct,
        coldCalls: s.cache.coldCalls,
        promptCalls: s.cache.promptCalls,
        cachedInput: s.cache.cachedInput,
        newInput: s.cache.newInput,
        outputTokens: s.cache.outputTokens,
        costUSD: s.costUSD,
        savedUSD: s.cache.savedUSD,
        medianPromptTokens: s.medianPromptTokens,
      };
    })
    .sort((a, b) => (b.calls - a.calls) || (b.costUSD - a.costUSD) || a.family.localeCompare(b.family));

  const effectiveFamily = familyFilter !== 'all' && byFamily.has(familyFilter) ? familyFilter : 'all';
  const activeCalls = effectiveFamily === 'all' ? windowCalls : (byFamily.get(effectiveFamily)?.calls || []);
  const summary = summarizeCalls(activeCalls);

  // Time-series bucketing
  const bucketMap = new Map<number, { endMs: number; label: string; calls: NormalizedCall[] }>();
  for (let i = 0; i < activeCalls.length; i++) {
    const c = activeCalls[i];
    let bStart: number;
    let bEnd: number;
    let label: string;
    if (win === '30d') {
      bStart = localDayStartMs(c.ts);
      const d = new Date(bStart);
      bEnd = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime();
      label = localDayKey(c.ts).slice(5);
    } else {
      bStart = Math.floor(c.ts / bucketMs) * bucketMs;
      bEnd = bStart + bucketMs;
      label = formatBucketLabel(bStart, win);
    }
    let slot = bucketMap.get(bStart);
    if (!slot) {
      slot = { endMs: bEnd, label, calls: [] };
      bucketMap.set(bStart, slot);
    }
    slot.calls.push(c);
  }

  const buckets: GlobalCallsBucket[] = [...bucketMap.entries()]
    .sort(([a], [b]) => a - b)
    .map(([bStart, slot]) => {
      const s = summarizeCalls(slot.calls);
      return {
        bucketMs: bStart,
        bucketEndMs: slot.endMs,
        label: slot.label,
        calls: s.calls,
        conversations: s.conversations,
        ttftP50: s.ttft.p50,
        ttftP95: s.ttft.p95,
        ttftAvg: s.ttft.avg,
        tpsP50: s.tps.p50,
        tpsAvg: s.tps.avg,
        cacheHitPct: s.cache.hitPct,
        cachedInput: s.cache.cachedInput,
        newInput: s.cache.newInput,
        outputTokens: s.cache.outputTokens,
        costUSD: s.costUSD,
        savedUSD: s.cache.savedUSD,
        coldCalls: s.cache.coldCalls,
        slow10Count: s.ttft.slow10,
        medianPromptTokens: s.medianPromptTokens,
      };
    });

  // Anomaly & recent call feeds
  const slowest = activeCalls
    .filter((c) => c.isSlowTtft && c.ttftSec !== null)
    .sort((a, b) => ((b.ttftSec || 0) - (a.ttftSec || 0)) || (b.ts - a.ts))
    .slice(0, anomalyLimit)
    .map(toAnomalyItem);

  const coldest = activeCalls
    .filter((c) => c.isCold)
    .sort((a, b) => (b.newInput - a.newInput) || (b.ts - a.ts))
    .slice(0, anomalyLimit)
    .map(toAnomalyItem);

  const recent = [...activeCalls]
    .sort((a, b) => b.ts - a.ts)
    .slice(0, anomalyLimit)
    .map(toAnomalyItem);

  let suggestedWindow: GlobalCallsWindow | null = null;
  if (windowCalls.length === 0 && latestAnyCallTs > 0) {
    const curIdx = WINDOW_ORDER.indexOf(win);
    for (let k = curIdx + 1; k < WINDOW_ORDER.length; k++) {
      const cand = WINDOW_ORDER[k];
      if (latestAnyCallTs >= nowMs - WINDOW_DURATION_MS[cand]) {
        suggestedWindow = cand;
        break;
      }
    }
  }

  const report: GlobalCallsReport = {
    available: true,
    generatedAtMs: nowMs,
    window: win,
    windowStartMs,
    windowEndMs: nowMs,
    bucketMs,
    family: effectiveFamily,
    suggestedWindow,
    indexing: Boolean(graph?.indexing),
    indexedCount: summaries.length,
    dbCount: Number(graph?.totalDbFiles || summaries.length),
    summary,
    models,
    buckets,
    anomalies: { slowest, coldest, recent },
  };

  if (useCache) {
    if (reportCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = reportCache.keys().next().value;
      if (oldestKey !== undefined) reportCache.delete(oldestKey);
    }
    reportCache.set(sig, report);
  }
  return report;
}

function fmtTokCompact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
}

function fmtUsdSimple(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '$0.00';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

export function formatGlobalCallsMarkdown(report: GlobalCallsReport): string {
  const s = report.summary;
  const lines: string[] = [];
  const scopeLabel = report.family === 'all' ? 'All Models' : report.family;
  lines.push(`# AGY-HUD Global Calls (${report.window} · ${scopeLabel})`);
  lines.push('');
  lines.push(
    `- **Volume**: ${s.calls} calls across ${s.conversations} conversations ` +
    `(App ${s.sources.app} · CLI ${s.sources.cli}${s.sources.ide ? ` · IDE ${s.sources.ide}` : ''}) · ` +
    `Indexed ${report.indexedCount}/${report.dbCount} DBs`,
  );
  lines.push(
    `- **TTFT**: P50 ${s.ttft.p50 ?? '--'}s · P95 ${s.ttft.p95 ?? '--'}s · Avg ${s.ttft.avg ?? '--'}s · ` +
    `>10s: ${s.ttft.slow10}${s.ttft.n > 0 ? ` (${((s.ttft.slow10 / s.ttft.n) * 100).toFixed(1)}%)` : ''}`,
  );
  lines.push(
    `- **GEN TPS**: P50 ${s.tps.p50 ?? '--'} t/s · Avg ${s.tps.avg ?? '--'} t/s · Peak ${s.tps.peak ?? '--'} t/s`,
  );
  lines.push(
    `- **Prompt Cache**: ${s.cache.hitPct !== null ? `${s.cache.hitPct}%` : '--'} ` +
    `(${fmtTokCompact(s.cache.cachedInput)} cached / ${fmtTokCompact(s.cache.newInput)} new · ` +
    `${s.cache.coldCalls} cold starts · saved ${fmtUsdSimple(s.cache.savedUSD)})`,
  );
  lines.push(`- **Est. Spend**: ${fmtUsdSimple(s.costUSD)} · Output ${fmtTokCompact(s.cache.outputTokens)}`);

  if (report.models.length > 0) {
    lines.push('');
    lines.push('## Models');
    lines.push('| Model | Calls | TTFT P50 / P95 | GEN P50 | Cache | Cold | Spend |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const m of report.models) {
      lines.push(
        `| ${m.family} | ${m.calls} | ${m.ttftP50 ?? '--'}s / ${m.ttftP95 ?? '--'}s | ` +
        `${m.tpsP50 ?? '--'} t/s | ${m.cacheHitPct !== null ? `${m.cacheHitPct}%` : '--'} | ` +
        `${m.coldCalls} | ${fmtUsdSimple(m.costUSD)} |`,
      );
    }
  }

  if (report.anomalies.slowest.length > 0) {
    lines.push('');
    lines.push('## Slowest TTFT Calls');
    for (const item of report.anomalies.slowest.slice(0, 8)) {
      const clock = new Date(item.ts).toISOString().slice(5, 16).replace('T', ' ');
      lines.push(
        `- \`${clock}\` **${item.ttftSec}s** · ${item.family} · ` +
        `cache ${item.cacheHitPct !== null ? `${item.cacheHitPct}%` : '--'} · ` +
        `ctx ${fmtTokCompact(item.totalPromptTokens)} · ${item.convTitle || item.convId.slice(0, 8)}`,
      );
    }
  }

  return lines.join('\n');
}
