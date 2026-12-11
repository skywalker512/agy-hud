import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  GEMINI_PULSE_MODELS,
  buildGeminiPulseSnapshot,
  classifyModelPulseWithReason,
  computeLocalGeminiBaselines,
  downsampleUptimeBuckets,
  evaluateTtftAttribution,
  getFailureBackoffMs,
  getGeminiPulseVersion,
  mergeIntradayHistory,
  parseGcpGeminiIncidents,
  parseOpenRouterComparisonSeries,
  parseOpenRouterEndpointsJson,
  parseOpenRouterModelHtml,
  parseOpenRouterUptimeBuckets,
  parseVercelEndpointsJson,
  parseVercelMetricsHistoryDaily,
  parseVercelUptimeHistoryDaily,
  refreshGeminiPulse,
  sanitizeGcpIncidentUrl,
  setGeminiPulseEnabled,
  summarizeModelPulse,
} from '../lib/gemini-pulse.ts';

test('parseOpenRouterModelHtml extracts 30m latency/throughput stats and weighted cache hit rate', () => {
  const fakeHtml = `
    <html><script>self.__next_f.push([1,"{\\"weightedCacheHitRate\\":0.8375,\\"providerSummaries\\":[{\\"endpointId\\":\\"ep-vertex\\",\\"providerName\\":\\"Google Vertex (4)\\",\\"providerSlug\\":\\"google-vertex\\",\\"cacheHitRate\\":0.832,\\"totalTokens\\":18941459479},{\\"endpointId\\":\\"ep-studio\\",\\"providerName\\":\\"Google AI Studio (2)\\",\\"providerSlug\\":\\"google-ai-studio\\",\\"cacheHitRate\\":0.858,\\"totalTokens\\":3894886215}]}"])</script>
    <script>self.__next_f.push([1,"{\\"stats\\":{\\"endpoint_id\\":\\"ep-studio\\",\\"p50_latency\\":6226,\\"p75_latency\\":8441,\\"p90_latency\\":12081,\\"p50_throughput\\":71,\\"p90_throughput\\":23,\\"request_count\\":3958,\\"window_minutes\\":30}}"])</script>
    <script>self.__next_f.push([1,"{\\"stats\\":{\\"endpoint_id\\":\\"ep-vertex\\",\\"p50_latency\\":4827,\\"p75_latency\\":7474,\\"p90_latency\\":11182,\\"p50_throughput\\":76,\\"p90_throughput\\":25,\\"request_count\\":30713,\\"window_minutes\\":30}}"])</script></html>
  `;
  const parsed = parseOpenRouterModelHtml(fakeHtml);
  assert.equal(parsed.weightedCacheHitPct, 83.8);
  assert.equal(parsed.endpoints.length, 2);
  // Sorted descending by requestCount so high-volume Google Vertex is primary
  assert.equal(parsed.endpoints[0].endpointId, 'ep-vertex');
  assert.equal(parsed.endpoints[0].p50TtftSec, 4.83);
  assert.equal(parsed.endpoints[0].p90TtftSec, 11.18);
  assert.equal(parsed.endpoints[0].p50Tps, 76);
  assert.equal(parsed.endpoints[0].cacheHitPct, 83.2);
  assert.equal(parsed.endpoints[0].requestCount, 30713);
});

test('parseOpenRouterEndpointsJson and parseGcpGeminiIncidents detect degraded providers and active AI outages', () => {
  const ep = parseOpenRouterEndpointsJson({
    data: {
      endpoints: [
        { tag: 'google-vertex/global', status: -2, uptime_last_30m: 80 },
        { tag: 'google-ai-studio', status: 0, uptime_last_30m: 100 },
        { tag: 'google-vertex/global/priority', status: 0, uptime_last_30m: 0 }, // ignored because standard endpoints exist
      ],
    },
  });
  assert.equal(ep.uptime30mPct, 80);
  assert.deepEqual(ep.degradedProviders, ['Google Vertex']);

  const incidents = parseGcpGeminiIncidents([
    { id: 'resolved-1', service_name: 'Vertex AI', severity: 'high', end: '2026-11-20T00:00:00Z', external_desc: 'Resolved' },
    { id: 'other-1', service_name: 'Cloud Storage', severity: 'medium', end: '', external_desc: 'GCS issue' },
    { id: 'active-ai', service_name: 'Vertex AI', severity: 'medium', status_impact: 'SERVICE_DISRUPTION', end: '', external_desc: 'Elevated Gemini API latency', uri: 'incidents/active-ai' },
  ]);
  assert.equal(incidents.length, 1);
  assert.equal(incidents[0].id, 'active-ai');
  assert.equal(incidents[0].url, 'https://status.cloud.google.com/incidents/active-ai');

  const summary = summarizeModelPulse(
    GEMINI_PULSE_MODELS[2],
    { weightedCacheHitPct: 82, endpoints: [{ endpointId: 'ep-1', providerName: 'Google Vertex', providerSlug: 'google-vertex', cacheHitPct: 82, p50TtftSec: 12.2, p75TtftSec: 19, p90TtftSec: 36.7, p50Tps: 35, p90Tps: 12, requestCount: 18000, windowMinutes: 30 }] },
    ep,
    incidents,
  );
  assert.equal(summary.status, 'outage'); // uptime 80 < 85
});

test('computeLocalGeminiBaselines stratifies hit vs cold-miss TTFT and evaluateTtftAttribution classifies all 5 verdicts', () => {
  const now = 1_800_000_000_000;
  const recentCalls = [
    // Recent 30m cached hit calls (~1.2s TTFT)
    { ts: now - 10 * 60_000, poolKey: 'gemini', family: 'gemini-4-hydrogen', newInput: 3000, cachedInput: 90000, ttftSec: 1.1, genTps: 140 },
    { ts: now - 15 * 60_000, poolKey: 'gemini', family: 'gemini-4-hydrogen', newInput: 4000, cachedInput: 95000, ttftSec: 1.2, genTps: 145 },
    { ts: now - 20 * 60_000, poolKey: 'gemini', family: 'gemini-4-hydrogen', newInput: 5000, cachedInput: 100000, ttftSec: 1.3, genTps: 150 },
    // Older (>30m, <24h) cold prefill calls (~5.0s TTFT)
    { ts: now - 3300_000, poolKey: 'gemini', family: 'gemini-4-hydrogen', newInput: 80000, cachedInput: 0, ttftSec: 4.8, genTps: 135 },
    { ts: now - 3200_000, poolKey: 'gemini', family: 'gemini-4-hydrogen', newInput: 90000, cachedInput: 10000, ttftSec: 5.0, genTps: 130 },
    { ts: now - 3100_000, poolKey: 'gemini', family: 'gemini-4-hydrogen', newInput: 110000, cachedInput: 5000, ttftSec: 5.4, genTps: 128 },
    // Ignored: non-Gemini and >7d old
    { ts: now - 3000_000, poolKey: 'claude_gpt', family: 'claude-opus-5-5', newInput: 2000, cachedInput: 50000, ttftSec: 9.0, genTps: 50 },
    { ts: now - 9 * 86_400_000, poolKey: 'gemini', family: 'gemini-4-hydrogen', newInput: 2000, cachedInput: 50000, ttftSec: 30.0, genTps: 10 },
  ];

  const baselines = computeLocalGeminiBaselines([{ latestTsMs: now - 10 * 60_000, recentCalls }], now);
  const hb = baselines['gemini-4-hydrogen'];
  assert.ok(hb);
  assert.equal(hb.calls7d, 6);
  assert.equal(hb.calls24h, 6);
  assert.equal(hb.calls30m, 3);
  assert.equal(hb.p50Ttft30mSec, 1.2);
  assert.equal(hb.p50Tps30m, 145);
  assert.ok(Array.isArray(hb.daily7d) && hb.daily7d.length >= 1);
  assert.equal(hb.daily7d[0].calls, 6);
  assert.equal(hb.hitP50TtftSec, 1.2);
  assert.equal(hb.missP50TtftSec, 5.0);
  assert.equal(baselines['claude-opus-5-5'], undefined);

  const healthyGlobal = {
    family: 'gemini-4-hydrogen',
    slug: 'google/gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    status: 'ok' as const,
    p50TtftSec: 1.4,
    p75TtftSec: 2.1,
    p90TtftSec: 3.0,
    p50Tps: 149,
    p90Tps: 90,
    cacheHitPct: 79.3,
    uptime30mPct: 100,
    requestCount30m: 22000,
    windowMinutes: 30,
    primaryProvider: 'Google Vertex',
    degradedProviders: [],
  };

  // 1) Normal fast call
  const vNormal = evaluateTtftAttribution({
    latest: { modelId: 'gemini-4-hydrogen', ttftSec: 1.3, newInput: 4000, cachedInput: 90000, genTps: 145 },
    globalModel: healthyGlobal,
    localBaseline: hb,
    activeIncidents: [],
    inFlightCount: 0,
  });
  assert.equal(vNormal?.verdict, 'normal');

  // 2) Slow local call with healthy global pool & high cache hit does NOT guess account/network throttling
  const vUnexplained = evaluateTtftAttribution({
    latest: { modelId: 'gemini-4-hydrogen', ttftSec: 9.2, newInput: 3000, cachedInput: 95000, genTps: 120 },
    globalModel: healthyGlobal,
    localBaseline: hb,
    activeIncidents: [],
    inFlightCount: 0,
  });
  assert.equal(vUnexplained?.verdict, 'normal');

  // 3) Cold prefill cache miss (120k uncached input)
  const vCold = evaluateTtftAttribution({
    latest: { modelId: 'gemini-4-hydrogen', ttftSec: 10.5, newInput: 120_000, cachedInput: 5000, genTps: 130 },
    globalModel: healthyGlobal,
    localBaseline: hb,
    activeIncidents: [],
    inFlightCount: 0,
  });
  assert.equal(vCold?.verdict, 'cache_miss');

  // 4) Multiple active local sessions do NOT fabricate a concurrency-queue verdict
  const vConc = evaluateTtftAttribution({
    latest: { modelId: 'gemini-4-hydrogen', ttftSec: 6.5, newInput: 4000, cachedInput: 90000, genTps: 110 },
    globalModel: healthyGlobal,
    localBaseline: hb,
    activeIncidents: [],
    inFlightCount: 3,
  });
  assert.equal(vConc?.verdict, 'normal');

  // 5) Upstream degraded / global pool slow
  const vUpstream = evaluateTtftAttribution({
    latest: { modelId: 'gemini-4-hydrogen', ttftSec: 8.5, newInput: 4000, cachedInput: 90000, genTps: 90 },
    globalModel: { ...healthyGlobal, status: 'degraded', p50TtftSec: 6.8, p90TtftSec: 18.0, uptime30mPct: 92 },
    localBaseline: hb,
    activeIncidents: [],
    inFlightCount: 0,
  });
  assert.equal(vUpstream?.verdict, 'upstream_degraded');

  // 6) Non-Gemini model returns null (Gemini-only scope)
  const vClaude = evaluateTtftAttribution({
    latest: { modelId: 'claude-opus-5-5', ttftSec: 9.0, newInput: 3000, cachedInput: 80000, genTps: 50 },
    globalModel: null,
    localBaseline: null,
    activeIncidents: [],
  });
  assert.equal(vClaude, null);
});

test('refreshGeminiPulse persists disk cache and setGeminiPulseEnabled toggles offline mode cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-gemini-pulse-'));
  const cachePath = join(dir, 'gemini-pulse-cache.json');
  try {
    const mockFetch = (async (url: string) => {
      if (url.includes('status.cloud.google.com')) {
        return { ok: true, status: 200, text: async () => '[]' };
      }
      if (url.endsWith('/endpoints')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ data: { endpoints: [{ tag: 'google-vertex/global', status: 0, uptime_last_30m: 100 }] } }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => `{"weightedCacheHitRate":0.84,"providerSummaries":[{"endpointId":"ep1","providerName":"Google Vertex","providerSlug":"google-vertex","cacheHitRate":0.84,"totalTokens":1000}]}{"stats":{"endpoint_id":"ep1","p50_latency":4800,"p75_latency":7100,"p90_latency":11000,"p50_throughput":76,"p90_throughput":25,"request_count":30000,"window_minutes":30}}`,
      };
    }) as any;

    const cached = await refreshGeminiPulse({ cachePath, force: true, feedUrl: 'direct', fetchImpl: mockFetch });
    assert.equal(cached.models.length, GEMINI_PULSE_MODELS.length);
    assert.equal(existsSync(cachePath), true);

    const snap = buildGeminiPulseSnapshot({
      cachePath,
      triggerRefresh: false,
      latest: { modelId: 'gemini-4-neon', ttftSec: 5.1, newInput: 5000, cachedInput: 80000, genTps: 72 },
    });
    assert.equal(snap.available, true);
    assert.equal(snap.overallStatus, 'ok');
    assert.equal(snap.sourceChannel, 'direct');
    assert.equal(snap.activeFamily, 'gemini-4-neon');
    assert.equal(snap.activeModel?.p50TtftSec, 4.8);
    // Normal 4.8s global P50 on a thinking model without 7d baseline deviation should NOT falsely blame upstream
    assert.equal(snap.attribution?.verdict, 'normal');

    // Disable -> offline mode returns empty models & available=false
    setGeminiPulseEnabled(false, { cachePath });
    const offSnap = buildGeminiPulseSnapshot({ cachePath, triggerRefresh: false });
    assert.equal(offSnap.enabled, false);
    assert.equal(offSnap.available, false);
    assert.equal(offSnap.models.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseOpenRouterComparisonSeries and parseOpenRouterUptimeBuckets extract 7d curves and 24h availability series', () => {
  const endpoints = [
    {
      endpointId: 'ep-vertex',
      providerName: 'Google Vertex (4)',
      providerSlug: 'google-vertex',
      cacheHitPct: 83.2,
      p50TtftSec: 4.5,
      p75TtftSec: 7.0,
      p90TtftSec: 11.0,
      p50Tps: 80,
      p90Tps: 25,
      requestCount: 30000,
      windowMinutes: 30,
    },
    {
      endpointId: 'ep-studio',
      providerName: 'Google AI Studio (2)',
      providerSlug: 'google-ai-studio',
      cacheHitPct: 85.0,
      p50TtftSec: 5.2,
      p75TtftSec: 8.1,
      p90TtftSec: 12.0,
      p50Tps: 72,
      p90Tps: 22,
      requestCount: 5000,
      windowMinutes: 30,
    },
  ];

  const latSeries = parseOpenRouterComparisonSeries(
    {
      data: [
        { x: '2026-11-22', y: { 'ep-vertex': 2400, 'ep-studio': 3800 } },
        { x: '2026-11-23', y: { 'ep-vertex': 4100, 'ep-studio': 5200 } },
      ],
    },
    'ttft',
    endpoints,
  );
  assert.equal(latSeries.length, 2);
  assert.equal(latSeries[0].x, '2026-11-22');
  assert.equal(latSeries[0].value, 2.4);
  assert.equal(latSeries[0].byProvider?.['Google Vertex'], 2.4);
  assert.equal(latSeries[0].byProvider?.['AI Studio'], 3.8);

  const tpsSeries = parseOpenRouterComparisonSeries(
    { data: [{ x: '2026-11-23', y: { 'ep-vertex': 84.5, 'ep-studio': 92 } }] },
    'tps',
    endpoints,
  );
  assert.equal(tpsSeries[0].value, 84.5);
  assert.equal(tpsSeries[0].byProvider?.['AI Studio'], 92);

  const buckets = parseOpenRouterUptimeBuckets(
    '"buckets":[{"timestamp":"2026-11-23 03:50:00","availability":99.71,"availabilityWithoutRouting":99.11},{"timestamp":"2026-11-23 04:00:00","availability":98.5,"availabilityWithoutRouting":97.2}]',
  );
  assert.equal(buckets.length, 2);
  assert.equal(buckets[0].availability, 99.71);
  assert.equal(buckets[0].rawAvailability, 99.11);
  assert.equal(buckets[1].x, '2026-11-23 04:00');
});

test('parseOpenRouterModelHtml extracts P95/P99, tool call error rate, reasoning share & mergeIntradayHistory maintains 24h 5m ring buffer', () => {
  const html = `
    <script>self.__next_f.push([1,"{\\"weightedCacheHitRate\\":0.82,\\"providerSummaries\\":[{\\"endpointId\\":\\"ep-v\\",\\"providerName\\":\\"Google Vertex (4)\\",\\"providerSlug\\":\\"google-vertex\\",\\"cacheHitRate\\":0.82,\\"effectiveInputPrice\\":0.66,\\"effectiveOutputPrice\\":15,\\"totalTokens\\":44000000000}]}"])</script>
    <script>self.__next_f.push([1,"{\\"stats\\":{\\"endpoint_id\\":\\"ep-v\\",\\"p50_latency\\":4300,\\"p75_latency\\":7400,\\"p90_latency\\":13900,\\"p95_latency\\":20600,\\"p99_latency\\":40290,\\"mean_latency\\":7080,\\"p50_throughput\\":67,\\"p90_throughput\\":18,\\"request_count\\":22476,\\"window_minutes\\":30}}"])</script>
    <script>self.__next_f.push([1,"{\\"total_completion_tokens\\":200000,\\"total_native_tokens_reasoning\\":84000,\\"total_tool_calls\\":10000,\\"requests_with_tool_call_errors\\":125}"])</script>
  `;
  const parsed = parseOpenRouterModelHtml(html);
  assert.equal(parsed.endpoints[0].p95TtftSec, 20.6);
  assert.equal(parsed.endpoints[0].p99TtftSec, 40.29);
  assert.equal(parsed.endpoints[0].meanTtftSec, 7.08);
  assert.equal(parsed.endpoints[0].effectiveInputPrice, 0.66);
  assert.equal(parsed.toolCalls24h, 10000);
  assert.equal(parsed.toolCallErrorPct, 1.25);
  assert.equal(parsed.reasoningSharePct, 42);

  const e2eSeries = parseOpenRouterComparisonSeries(
    { data: [{ x: '2026-11-23', y: { 'ep-v': 10200 } }] },
    'e2e',
    parsed.endpoints,
  );
  assert.equal(e2eSeries[0].value, 10.2);

  const t0 = Date.UTC(2026, 10, 24, 10, 7, 0);
  const tOld = t0 - 26 * 3_600_000;
  const model = summarizeModelPulse(
    GEMINI_PULSE_MODELS[0],
    parsed,
    { uptime5mPct: 100, uptime30mPct: 99.8, uptime1dPct: 99.9, degradedProviders: [] },
    [],
  );
  assert.equal(model.p99TtftSec, 40.29);
  assert.equal(model.toolCallErrorPct, 1.25);
  assert.equal(model.uptime5mPct, 100);

  const merged = mergeIntradayHistory(
    [
      { bucketMs: tOld, x: '2026-11-23 08:00', p50TtftSec: 9.9, p50Tps: 40, cacheHitPct: 70, uptime30mPct: 99 },
      { bucketMs: Date.UTC(2026, 10, 24, 10, 0, 0), x: '2026-11-24 10:00', p50TtftSec: 4.1, p50Tps: 70, cacheHitPct: 81, uptime30mPct: 100 },
    ],
    model,
    t0,
  );
  assert.equal(merged.length, 2); // pruned >24h old bucket, kept 10:00 + added 10:05
  assert.equal(merged[1].x, '2026-11-24 10:05');
  assert.equal(merged[1].p50TtftSec, 4.3);
  assert.equal(merged[1].p99TtftSec, 40.29);
  assert.equal(merged[1].uptime5mPct, 100);
});

test('avgPromptTokens extraction, context-bucketed local baselines, isBuffered filtering, and large_context TTFT verdict', () => {
  const html = `<script>self.__next_f.push([1,"{\\"total_completion_tokens\\":200000000,\\"total_prompt_tokens\\":8000000000,\\"total_native_tokens_reasoning\\":100000000,\\"count\\":100000,\\"total_tool_calls\\":50000,\\"requests_with_tool_call_errors\\":200}"])</script>`;
  const parsed = parseOpenRouterModelHtml(html);
  assert.equal(parsed.avgPromptTokens, 80000);
  assert.equal(parsed.avgOutputTokens, 2000);

  const now = 1_800_000_000_000;
  const recentCalls = [
    // Small context (<100k) fast calls
    { ts: now - 10 * 60_000, poolKey: 'gemini', family: 'gemini-4-neon', newInput: 4000, cachedInput: 50000, ttftSec: 4.0, genTps: 160 },
    { ts: now - 20 * 60_000, poolKey: 'gemini', family: 'gemini-4-neon', newInput: 4000, cachedInput: 60000, ttftSec: 4.2, genTps: 155 },
    { ts: now - 30 * 60_000, poolKey: 'gemini', family: 'gemini-4-neon', newInput: 4000, cachedInput: 65000, ttftSec: 4.4, genTps: 150 },
    // Buffered turn should be excluded from TPS
    { ts: now - 35 * 60_000, poolKey: 'gemini', family: 'gemini-4-neon', newInput: 4000, cachedInput: 50000, ttftSec: 4.1, genTps: 999, isBuffered: true },
    // Large context (>=200k) slower calls
    { ts: now - 40 * 60_000, poolKey: 'gemini', family: 'gemini-4-neon', newInput: 5000, cachedInput: 220000, ttftSec: 7.4, genTps: 135 },
    { ts: now - 50 * 60_000, poolKey: 'gemini', family: 'gemini-4-neon', newInput: 5000, cachedInput: 230000, ttftSec: 7.6, genTps: 130 },
    { ts: now - 60 * 60_000, poolKey: 'gemini', family: 'gemini-4-neon', newInput: 5000, cachedInput: 240000, ttftSec: 7.8, genTps: 128 },
    { ts: now - 70 * 60_000, poolKey: 'gemini', family: 'gemini-4-neon', newInput: 5000, cachedInput: 250000, ttftSec: 7.5, genTps: 132 },
    { ts: now - 80 * 60_000, poolKey: 'gemini', family: 'gemini-4-neon', newInput: 5000, cachedInput: 260000, ttftSec: 7.9, genTps: 129 },
  ];
  const baselines = computeLocalGeminiBaselines([{ latestTsMs: now - 10 * 60_000, recentCalls }], now);
  const nb = baselines['gemini-4-neon'];
  assert.ok(nb);
  assert.equal(nb.matched100k?.calls, 4);
  assert.equal(nb.matched100k?.p50TtftSec, 4.1);
  assert.equal(nb.matched100k?.p50Tps, 155); // excludes isBuffered 999!
  assert.ok((nb.ctxBuckets || []).some((b) => b.key === '>=200k' && b.calls === 5 && b.p50TtftSec === 7.6));

  const vLarge = evaluateTtftAttribution({
    latest: { modelId: 'gemini-4-neon', ttftSec: 8.2, newInput: 6000, cachedInput: 230000, genTps: 130 },
    globalModel: {
      family: 'gemini-4-neon',
      slug: 'google/gemini-4-neon',
      label: 'Gemini 4 Neon',
      status: 'ok',
      p50TtftSec: 3.9,
      p75TtftSec: 6.0,
      p90TtftSec: 11.0,
      p50Tps: 70,
      p90Tps: 20,
      cacheHitPct: 83,
      uptime30mPct: 100,
      avgPromptTokens: 80000,
      requestCount30m: 20000,
      windowMinutes: 30,
      primaryProvider: 'Google Vertex',
      degradedProviders: [],
    },
    localBaseline: nb,
    activeIncidents: [],
    inFlightCount: 0,
  });
  assert.equal(vLarge?.verdict, 'large_context');
  assert.equal(vLarge?.currentCtxTokens, 236000);
  assert.equal(vLarge?.globalAvgCtxTokens, 80000);
  assert.equal(vLarge?.localBucket, '>=200k');
});

test('sanitizeGcpIncidentUrl blocks javascript: and non-GCP origins, and downsampleUptimeBuckets preserves dips across 24h', () => {
  assert.equal(sanitizeGcpIncidentUrl('javascript:alert(1)'), 'https://status.cloud.google.com/');
  assert.equal(sanitizeGcpIncidentUrl('https://evil.example/phish'), 'https://status.cloud.google.com/');
  assert.equal(
    sanitizeGcpIncidentUrl('https://status.cloud.google.com/incidents/abc123'),
    'https://status.cloud.google.com/incidents/abc123',
  );

  // 144 10-minute buckets covering a full 24h window with an outage dip at index 37
  const tStart = Date.UTC(2026, 10, 23, 0, 0, 0);
  const buckets = Array.from({ length: 144 }, (_, i) => ({
    x: new Date(tStart + i * 10 * 60_000).toISOString().slice(0, 16).replace('T', ' '),
    tsMs: tStart + i * 10 * 60_000,
    availability: i === 37 ? 74.5 : 100,
    rawAvailability: i === 37 ? 70.0 : 100,
  }));
  const down = downsampleUptimeBuckets(buckets, 72);
  assert.ok(down.length <= 73);
  assert.equal(down[0].tsMs, buckets[0].tsMs);
  assert.equal(down[down.length - 1].tsMs, buckets[buckets.length - 1].tsMs);
  assert.ok(down.some((b) => b.availability === 74.5), 'must preserve outage dip');
});

test('remote feed validation, staleness fallback, refresh-while-disabled privacy, and failure backoff', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-pulse-hardening-'));
  const cachePath = join(dir, 'pulse.json');
  try {
    const now = 1_800_000_000_000;
    let fetchCalls = 0;

    // 1) Valid remote feed with untrusted incident URL, unknown family, and empty ttft7d
    const remoteFetch = (async () => {
      fetchCalls += 1;
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            fetchedAtMs: now - 2 * 60_000,
            models: [
              {
                family: 'gemini-4-neon',
                status: 'ok',
                p50TtftSec: 3.1,
                p50Tps: 88,
                cacheHitPct: 82,
                uptime30mPct: 100,
                series: { ttft7d: [], tps7d: [], cache7d: [], uptime24h: [] },
              },
              {
                family: 'evil-injected-model',
                status: 'ok',
                p50TtftSec: 1.0,
              },
            ],
            incidents: [
              {
                id: 'inc-xss',
                service: 'Vertex AI',
                severity: 'medium',
                impact: 'SERVICE_DISRUPTION',
                summary: 'Test',
                begin: '2026-11-24T00:00:00Z',
                url: 'javascript:alert(1)',
              },
            ],
          }),
      };
    }) as any;

    const first = await refreshGeminiPulse({
      cachePath,
      force: true,
      feedUrl: 'https://agy-hud.512.pub',
      fetchImpl: remoteFetch,
      nowMs: now,
    });
    assert.equal(first.models.length, 1);
    assert.equal(first.models[0].family, 'gemini-4-neon');
    assert.equal(first.fetchedAtMs, now - 2 * 60_000);
    assert.equal(first.incidents[0].url, 'https://status.cloud.google.com/');

    // 2) Privacy: once disabled, even force=true MUST NOT perform network requests
    setGeminiPulseEnabled(false, { cachePath });
    const callsBefore = fetchCalls;
    await refreshGeminiPulse({
      cachePath,
      force: true,
      feedUrl: 'https://agy-hud.512.pub',
      fetchImpl: remoteFetch,
      nowMs: now + 10 * 60_000,
    });
    assert.equal(fetchCalls, callsBefore);

    // 3) Stale remote feed (>20m old) falls back to direct fetch
    setGeminiPulseEnabled(true, { cachePath });
    let hitDirect = false;
    const staleRemoteThenDirect = (async (url: string) => {
      if (url.includes('agy-hud.512.pub')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              fetchedAtMs: now - 45 * 60_000, // 45m stale!
              models: [{ family: 'gemini-4-neon', status: 'ok', p50TtftSec: 9.9 }],
            }),
        };
      }
      hitDirect = true;
      if (url.includes('status.cloud.google.com')) return { ok: true, status: 200, text: async () => '[]' };
      if (url.endsWith('/endpoints')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ data: { endpoints: [{ tag: 'google-vertex/global', status: 0, uptime_last_30m: 99.5 }] } }) };
      }
      return { ok: false, status: 503, text: async () => '' };
    }) as any;
    const fellBack = await refreshGeminiPulse({
      cachePath,
      force: true,
      feedUrl: 'https://agy-hud.512.pub',
      fetchImpl: staleRemoteThenDirect,
      nowMs: now + 12 * 60_000,
    });
    assert.equal(hitDirect, true);
    assert.equal(fellBack.models[0].uptime30mPct, 99.5);

    // 4) Failure backoff & pulseSeq stability on repeated identical errors
    const allFailFetch = (async () => ({ ok: false, status: 503, text: async () => '' })) as any;
    const fail1 = await refreshGeminiPulse({
      cachePath,
      force: true,
      feedUrl: 'direct',
      fetchImpl: allFailFetch,
      nowMs: now + 20 * 60_000,
    });
    assert.equal(fail1.failCount, 1);
    assert.equal(getFailureBackoffMs(1), 60_000);
    assert.equal(getFailureBackoffMs(5), 15 * 60_000);
    const seqAfterFail1 = getGeminiPulseVersion();

    // Non-forced call within backoff window returns cached without retrying
    let retryCount = 0;
    const countingFail = (async () => { retryCount += 1; return { ok: false, status: 503, text: async () => '' }; }) as any;
    await refreshGeminiPulse({
      cachePath,
      force: false,
      feedUrl: 'direct',
      fetchImpl: countingFail,
      nowMs: now + 20 * 60_000 + 20_000,
    });
    assert.equal(retryCount, 0);

    // Second identical failure does NOT bump pulseSeq
    await refreshGeminiPulse({
      cachePath,
      force: true,
      feedUrl: 'direct',
      fetchImpl: allFailFetch,
      nowMs: now + 25 * 60_000,
    });
    assert.equal(getGeminiPulseVersion(), seqAfterFail1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseVercelEndpointsJson, dual-source consensus, 7d uptime trimming, and embedded routes', () => {
  // 1) Vercel endpoint parser handles nullable google provider + live vertex ms->s latency & throughput
  const vercel = parseVercelEndpointsJson({
    data: {
      endpoints: [
        {
          name: 'google | google/gemini-4-neon',
          provider_name: 'google',
          status: 0,
          uptime_last_15m: 100,
          uptime_last_1h: 100,
          uptime_last_1d: 99.98,
          latency_last_1h: null,
          throughput_last_1h: null,
        },
        {
          name: 'vertex | google/gemini-4-neon',
          provider_name: 'vertex',
          status: 0,
          uptime_last_15m: 99.6,
          uptime_last_1h: 99.7,
          uptime_last_1d: 99.8,
          latency_last_1h: { p50: 3120, p95: 8450 },
          throughput_last_1h: { p50: 128, p95: 158 },
        },
      ],
    },
  });
  assert.ok(vercel);
  assert.equal(vercel.primaryProvider, 'Google Vertex');
  assert.equal(vercel.p50TtftSec, 3.12);
  assert.equal(vercel.p95TtftSec, 8.45);
  assert.equal(vercel.p50Tps, 128);
  assert.equal(vercel.p95Tps, 158);
  assert.equal(vercel.uptime1hPct, 99.7);
  assert.equal(vercel.windowMinutes, 60);

  // 2) Dual-source consensus: OpenRouter slow (10.5s) while Vercel Vertex is fast (3.12s) & 99.7% up -> openrouter_routing, status 'ok'
  const consensus = classifyModelPulseWithReason(
    { uptime30mPct: 100, degradedProviders: [], p50TtftSec: 10.5, p90TtftSec: 22, vercel },
    [],
  );
  assert.equal(consensus.status, 'ok');
  assert.equal(consensus.reason, 'openrouter_routing');

  // Relative 7d baseline: thinking model (7d med 5.5s) with OR spike 11s while Vercel stays at 6.1s (<= 1.35 * 5.5s) -> openrouter_routing
  const thinkingConsensus = classifyModelPulseWithReason(
    { uptime30mPct: 100, degradedProviders: [], p50TtftSec: 11.0, p90TtftSec: 22, vercel: { ...vercel, p50TtftSec: 6.1 }, baseline7dTtftSec: 5.5 },
    [],
  );
  assert.equal(thinkingConsensus.status, 'ok');
  assert.equal(thinkingConsensus.reason, 'openrouter_routing');

  // Secondary Vercel endpoint low uptime (94.8%) must NOT falsely degrade healthy primary Vertex (99.7%)
  const vercelWithFlakySecondary = parseVercelEndpointsJson({
    data: {
      endpoints: [
        { name: 'google | google/gemini-4-carbon', provider_name: 'google', status: 0, uptime_last_1h: 94.8, latency_last_1h: null, throughput_last_1h: null },
        { name: 'vertex | google/gemini-4-carbon', provider_name: 'vertex', status: 0, uptime_last_1h: 99.7, latency_last_1h: { p50: 5400 }, throughput_last_1h: { p50: 85 } },
      ],
    },
  });
  assert.equal(vercelWithFlakySecondary?.uptime1hPct, 99.7);
  assert.equal(vercelWithFlakySecondary?.degradedProviders, undefined);

  // OpenRouter route with status=-2 but 100% uptime must NOT trigger false provider_degraded
  const ep100 = parseOpenRouterEndpointsJson({
    data: { endpoints: [{ tag: 'google-ai-studio', status: -2, uptime_last_30m: 100 }] },
  });
  assert.deepEqual(ep100.degradedProviders, []);

  // If Vercel is also slow (6.2s without thinking baseline), mark degraded with high_p50
  const bothSlow = classifyModelPulseWithReason(
    { uptime30mPct: 100, degradedProviders: [], p50TtftSec: 10.5, p90TtftSec: 22, vercel: { ...vercel, p50TtftSec: 6.2 } },
    [],
  );
  assert.equal(bothSlow.status, 'degraded');
  assert.equal(bothSlow.reason, 'high_p50');

  // 3) 7d uptime comparison is trimmed to latest 8 days to align with other 7d series
  const rawUptime = {
    data: Array.from({ length: 14 }, (_, i) => ({
      x: `2026-11-${String(i + 1).padStart(2, '0')}`,
      y: { ep1: 99.5 + (i % 2) * 0.4 },
    })),
  };
  const trimmed = parseOpenRouterComparisonSeries(rawUptime, 'uptime', [{ endpointId: 'ep1', providerName: 'Google Vertex' }]);
  assert.equal(trimmed.length, 8);
  assert.equal(trimmed[0].x, '2026-11-07');
  assert.equal(trimmed[7].x, '2026-11-14');

  // 4) parseOpenRouterEndpointsJson embeds routes with pricing per 1M tokens
  const ep = parseOpenRouterEndpointsJson({
    data: {
      endpoints: [
        {
          tag: 'google-vertex/global',
          provider_name: 'Google Vertex',
          status: 0,
          uptime_last_5m: 100,
          uptime_last_30m: 99.9,
          uptime_last_1d: 99.8,
          context_length: 1000000,
          pricing: { prompt: '0.000003', completion: '0.000015' },
        },
      ],
    },
  });
  assert.equal(ep.routes.length, 1);
  assert.equal(ep.routes[0].promptPricePerM, 3);
  assert.equal(ep.routes[0].completionPricePerM, 15);
  assert.equal(ep.routes[0].contextLength, 1000000);

  // 5) computeLocalGeminiBaselines produces sparse 30m (24h) and 5m (2h) intraday buckets
  const now = 1_800_000_000_000;
  const localIntraday = computeLocalGeminiBaselines([
    {
      latestTsMs: now - 10 * 60_000,
      recentCalls: [
        { ts: now - 10 * 60_000, poolKey: 'gemini', family: 'gemini-4-neon', newInput: 4000, cachedInput: 50000, ttftSec: 2.1, genTps: 110 },
        { ts: now - 12 * 60_000, poolKey: 'gemini', family: 'gemini-4-neon', newInput: 4000, cachedInput: 50000, ttftSec: 2.3, genTps: 115 },
        { ts: now - 14 * 60_000, poolKey: 'gemini', family: 'gemini-4-neon', newInput: 4000, cachedInput: 50000, ttftSec: 2.5, genTps: 120 },
        { ts: now - 4 * 3_600_000, poolKey: 'gemini', family: 'gemini-4-neon', newInput: 4000, cachedInput: 180000, ttftSec: 6.0, genTps: 90 },
      ],
    },
  ], now);
  const neon = localIntraday['gemini-4-neon'];
  assert.ok(neon);
  assert.equal(neon.intraday24h?.length, 2);
  assert.equal(neon.intraday24hMatched?.length, 1); // excludes 184k call
  assert.equal(neon.intraday5m2h?.length, 2); // 10m and 12m/14m buckets within last 2h
});

test('AGY_HUD_PULSE_FEED_URL=none enforces strict offline mode and remote feed merge preserves Vercel intraday fields', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-pulse-offline-'));
  const cachePath = join(dir, 'cache.json');
  try {
    let called = 0;
    const spyFetch = (async () => {
      called += 1;
      return { ok: true, status: 200, text: async () => '{}' };
    }) as any;
    const off = await refreshGeminiPulse({ cachePath, force: true, feedUrl: 'none', fetchImpl: spyFetch });
    assert.equal(called, 0);
    assert.equal(off.enabled, false);

    // Remote feed merge must preserve Vercel fields on latest intraday bucket
    const now = 1_800_000_000_000;
    const remoteFetch = (async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        fetchedAtMs: now - 30_000,
        models: [
          {
            family: 'gemini-4-neon',
            status: 'ok',
            p50TtftSec: 4.5,
            p50Tps: 76,
            cacheHitPct: 82,
            uptime30mPct: 100,
            sources: {
              vercel: { p50TtftSec: 3.9, p50Tps: 128, uptime15mPct: 99.4, uptime1hPct: 99.7, windowMinutes: 60, primaryProvider: 'Google Vertex' },
            },
            series: {
              ttft7d: [],
              vercelTtft7d: [{ x: '2027-01-14', tsMs: now - 86_400_000, value: 3.7 }],
              tps7d: [],
              cache7d: [],
              vercelUptime7d: [{ x: '2027-01-14', tsMs: now - 86_400_000, value: 99.8 }],
              uptime24h: [],
              intraday30m: [
                { bucketMs: Math.floor((now - 30_000) / 300_000) * 300_000, x: '2027-01-15 08:00', p50TtftSec: 4.5, p50Tps: 76, cacheHitPct: 82, uptime30mPct: 100, vercelTtftSec: 3.9, vercelTps: 128, vercelUptime15mPct: 99.4, vercelUptime1hPct: 99.7 },
              ],
            },
          },
        ],
        incidents: [],
      }),
    })) as any;
    const synced = await refreshGeminiPulse({ cachePath, force: true, allowWhenDisabled: true, feedUrl: 'https://agy-hud.512.pub', fetchImpl: remoteFetch, nowMs: now });
    const latestPt = synced.models[0]?.series?.intraday30m?.slice(-1)[0];
    assert.equal(latestPt?.vercelTtftSec, 3.9);
    assert.equal(latestPt?.vercelTps, 128);
    assert.equal(latestPt?.vercelUptime15mPct, 99.4);
    assert.equal(latestPt?.vercelUptime1hPct, 99.7);
    assert.equal(synced.models[0]?.series?.vercelTtft7d?.[0]?.value, 3.7);
    assert.equal(synced.models[0]?.series?.vercelUptime7d?.[0]?.value, 99.8);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseVercelMetricsHistoryDaily, parseVercelUptimeHistoryDaily, sparse outlier fallback, and hourly-lag consensus guard', () => {
  // 1) Metrics 7d daily parser: prefers well-covered vertex, falls back to google for sparse vertex, filters >180s spikes
  const dailyMetrics = parseVercelMetricsHistoryDaily({
    window: '1w',
    granularity: 'daily',
    results: [
      {
        model: 'google/gemini-4-neon',
        provider: 'vertex',
        buckets: [
          { timestamp: '2026-11-28 00:00:00', latency: { p50: 4310 } },
          { timestamp: '2026-11-29 00:00:00', latency: { p50: 4595 } },
          { timestamp: '2026-11-30 00:00:00', latency: { p50: 4653 } },
          { timestamp: '2026-12-01 00:00:00', latency: { p50: 4806 } },
        ],
      },
      {
        model: 'google/gemini-4-argon',
        provider: 'vertex',
        buckets: [
          { timestamp: '2026-12-01 00:00:00', latency: { p50: 670390 } }, // >180s outlier filtered
        ],
      },
      {
        model: 'google/gemini-4-argon',
        provider: 'google',
        buckets: [
          { timestamp: '2026-11-29 00:00:00', latency: { p50: 3910 } },
          { timestamp: '2026-11-30 00:00:00', latency: { p50: 1880 } },
          { timestamp: '2026-12-01 00:00:00', latency: { p50: 1640 } },
        ],
      },
    ],
  });
  assert.equal(dailyMetrics['google/gemini-4-neon']?.length, 4);
  assert.equal(dailyMetrics['google/gemini-4-neon']?.[3]?.value, 4.81);
  assert.equal(dailyMetrics['google/gemini-4-argon']?.length, 3);
  assert.equal(dailyMetrics['google/gemini-4-argon']?.[2]?.value, 1.64);

  // 2) Uptime 7d hourly -> daily average aggregation
  const dailyUptime = parseVercelUptimeHistoryDaily({
    window: '1w',
    granularity: 'hourly',
    results: [
      {
        model: 'google/gemini-4-neon',
        provider: 'vertex',
        buckets: [
          { timestamp: '2026-11-30 00:00:00', uptime: 100 },
          { timestamp: '2026-11-30 01:00:00', uptime: 99.6 },
          { timestamp: '2026-12-01 00:00:00', uptime: 99.9 },
        ],
      },
    ],
  });
  assert.equal(dailyUptime['google/gemini-4-neon']?.length, 2);
  assert.equal(dailyUptime['google/gemini-4-neon']?.[0]?.value, 99.8);
  assert.equal(dailyUptime['google/gemini-4-neon']?.[1]?.value, 99.9);

  // 3) parseVercelEndpointsJson skips sparse >180s vertex hung outlier when healthy google sibling exists
  const saneFallback = parseVercelEndpointsJson({
    data: {
      endpoints: [
        { name: 'google | google/gemini-4-argon', provider_name: 'google', status: 0, uptime_last_15m: 100, uptime_last_1h: 100, latency_last_1h: { p50: 1800 } },
        { name: 'vertex | google/gemini-4-argon', provider_name: 'vertex', status: 0, uptime_last_15m: 98, uptime_last_1h: 98, latency_last_1h: { p50: 670390 } },
      ],
    },
  });
  assert.equal(saneFallback?.primaryProvider, 'Google AI');
  assert.equal(saneFallback?.p50TtftSec, 1.8);

  // 4) Fresh 15m Vercel uptime dip vetoes openrouter_routing even when 1h uptime & TTFT look fine
  const dip15m = classifyModelPulseWithReason(
    {
      uptime30mPct: 100,
      degradedProviders: [],
      p50TtftSec: 11.5,
      p90TtftSec: 22,
      vercel: { p50TtftSec: 2.5, p50Tps: 120, uptime15mPct: 98.4, uptime1hPct: 99.6, windowMinutes: 60, primaryProvider: 'Google Vertex' },
    },
    [],
  );
  assert.equal(dip15m.status, 'degraded');
  assert.equal(dip15m.reason, 'high_p50');

  // 5) Hourly-bucket lag guard: fresh 15m OR spike while Vercel 1h hasn't rolled over stays degraded;
  //    once spike persists >= 60m (or Vercel refreshes and stays healthy), classifies openrouter_routing
  const vcFast = { p50TtftSec: 2.6, p50Tps: 120, uptime15mPct: 99.9, uptime1hPct: 99.9, windowMinutes: 60, primaryProvider: 'Google Vertex' };
  const freshSpikeHist = [
    ...Array.from({ length: 10 }, () => ({ p50TtftSec: 2.8, vercelTtftSec: 2.6 })),
    ...Array.from({ length: 3 }, () => ({ p50TtftSec: 11.2, vercelTtftSec: 2.6 })),
  ];
  const freshRes = classifyModelPulseWithReason(
    { uptime30mPct: 100, degradedProviders: [], p50TtftSec: 11.5, p90TtftSec: 18, vercel: vcFast, recentIntraday: freshSpikeHist },
    [],
  );
  assert.equal(freshRes.status, 'degraded');
  assert.equal(freshRes.reason, 'high_p50');

  const sustainedHist = Array.from({ length: 12 }, () => ({ p50TtftSec: 11.2, vercelTtftSec: 2.6 }));
  const sustainedRes = classifyModelPulseWithReason(
    { uptime30mPct: 100, degradedProviders: [], p50TtftSec: 11.5, p90TtftSec: 18, vercel: vcFast, recentIntraday: sustainedHist },
    [],
  );
  assert.equal(sustainedRes.status, 'ok');
  assert.equal(sustainedRes.reason, 'openrouter_routing');

  const refreshedDuringSpikeHist = [
    ...Array.from({ length: 10 }, () => ({ p50TtftSec: 2.8, vercelTtftSec: 2.9 })),
    { p50TtftSec: 10.5, vercelTtftSec: 2.9 },
    { p50TtftSec: 11.1, vercelTtftSec: 2.6 },
  ];
  const refreshedRes = classifyModelPulseWithReason(
    { uptime30mPct: 100, degradedProviders: [], p50TtftSec: 11.5, p90TtftSec: 18, vercel: vcFast, recentIntraday: refreshedDuringSpikeHist },
    [],
  );
  assert.equal(refreshedRes.status, 'ok');
  assert.equal(refreshedRes.reason, 'openrouter_routing');
});
