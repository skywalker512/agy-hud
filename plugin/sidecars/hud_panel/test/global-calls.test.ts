import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildGlobalCallsReport,
  formatGlobalCallsMarkdown,
  parseGlobalCallsWindow,
} from '../lib/global-calls.ts';

test('parseGlobalCallsWindow handles aliases and defaults cleanly', () => {
  assert.equal(parseGlobalCallsWindow('1h'), '1h');
  assert.equal(parseGlobalCallsWindow('60m'), '1h');
  assert.equal(parseGlobalCallsWindow('6h'), '6h');
  assert.equal(parseGlobalCallsWindow('2h'), '6h');
  assert.equal(parseGlobalCallsWindow('24h'), '24h');
  assert.equal(parseGlobalCallsWindow('1d'), '24h');
  assert.equal(parseGlobalCallsWindow('7d'), '7d');
  assert.equal(parseGlobalCallsWindow('1w'), '7d');
  assert.equal(parseGlobalCallsWindow('30d'), '30d');
  assert.equal(parseGlobalCallsWindow('1m'), '30d');
  assert.equal(parseGlobalCallsWindow('invalid', '24h'), '24h');
  assert.equal(parseGlobalCallsWindow(undefined), '1h');
});

test('buildGlobalCallsReport aggregates cross-session all-model metrics, deduplicates, and filters by family', () => {
  const nowMs = Date.UTC(2026, 11, 11, 12, 0, 0);
  const hour = 3_600_000;
  const day = 86_400_000;

  const graph = {
    indexing: false,
    totalDbFiles: 3,
    sqTitleOverrides: new Map([['c2', 'CLI Refactor Session']]),
    summaries: [
      {
        id: 'c1',
        title: 'Neon Main Chat',
        source: 'app',
        latestTsMs: nowMs - 1 * hour,
        costUSD: 2.5,
        recentCalls: [
          // Within 24h: warm hit, normal TTFT
          {
            ts: nowMs - 2 * hour,
            source: 'app',
            poolKey: 'gemini',
            family: 'gemini-4-neon',
            newInput: 5_000,
            cachedInput: 95_000,
            outputTokens: 1_200,
            costUSD: 0.12,
            cacheSavedUSD: 0.45,
            ttftSec: 4.0,
            genTps: 180.0,
            botId: 'b1',
          },
          // Duplicate botId:ts should be ignored
          {
            ts: nowMs - 2 * hour,
            source: 'app',
            poolKey: 'gemini',
            family: 'gemini-4-neon',
            newInput: 5_000,
            cachedInput: 95_000,
            outputTokens: 1_200,
            costUSD: 0.12,
            cacheSavedUSD: 0.45,
            ttftSec: 4.0,
            genTps: 180.0,
            botId: 'b1',
          },
          // Within 24h: severe TTFT (>10s) & cold start (0% cache, 120k new)
          {
            ts: nowMs - 1 * hour,
            source: 'app',
            poolKey: 'gemini',
            family: 'gemini-4-neon',
            newInput: 120_000,
            cachedInput: 0,
            outputTokens: 800,
            costUSD: 0.65,
            cacheSavedUSD: 0,
            ttftSec: 16.5,
            genTps: 0, // buffered -> excluded from TPS stats
            botId: 'b2',
          },
        ],
      },
      {
        id: 'c2',
        title: 'Raw Title',
        source: 'cli',
        latestTsMs: nowMs - 3 * day,
        costUSD: 1.2,
        recentCalls: [
          // 3 days ago: Claude Opus CLI call (outside 24h, inside 7d)
          {
            ts: nowMs - 3 * day,
            source: 'cli',
            poolKey: 'claude_gpt',
            family: 'claude-opus-5-5',
            newInput: 10_000,
            cachedInput: 90_000,
            outputTokens: 900,
            costUSD: 0.42,
            cacheSavedUSD: 1.2,
            ttftSec: 5.5,
            genTps: 110.0,
            botId: 'b3',
          },
        ],
      },
      {
        id: 'c3',
        title: 'Old 20d Session',
        source: 'app',
        latestTsMs: nowMs - 20 * day,
        costUSD: 0.8,
        recentCalls: [
          // 20 days ago: Hydrogen (outside 7d, inside 30d)
          {
            ts: nowMs - 20 * day,
            source: 'app',
            poolKey: 'gemini',
            family: 'gemini-4-hydrogen',
            newInput: 30_000,
            cachedInput: 20_000,
            outputTokens: 600,
            costUSD: 0.08,
            cacheSavedUSD: 0.04,
            ttftSec: 2.2,
            genTps: 310.0,
            botId: 'b4',
          },
        ],
      },
    ],
  };

  // 1h window (default): 5m buckets; only the call at nowMs - 1h is right on boundary, test 1h vs 6h
  const r1h = buildGlobalCallsReport(graph, { window: '1h', nowMs });
  assert.equal(r1h.bucketMs, 5 * 60_000);
  assert.equal(r1h.summary.calls, 1);
  assert.equal(r1h.suggestedWindow, null);

  // 6h window: 15m buckets; includes both calls from c1 (1h and 2h ago)
  const r6h = buildGlobalCallsReport(graph, { window: '6h', nowMs });
  assert.equal(r6h.bucketMs, 15 * 60_000);
  assert.equal(r6h.summary.calls, 2);

  // 24h window: only c1's 2 deduplicated calls
  const r24 = buildGlobalCallsReport(graph, { window: '24h', nowMs });
  assert.equal(r24.available, true);
  assert.equal(r24.summary.calls, 2);
  assert.equal(r24.summary.conversations, 1);
  assert.equal(r24.summary.ttft.n, 2);
  assert.equal(r24.summary.ttft.slow3, 2);
  assert.equal(r24.summary.ttft.slow10, 1);
  assert.equal(r24.summary.ttft.max, 16.5);
  assert.equal(r24.summary.tps.n, 1);
  assert.equal(r24.summary.tps.p50, 180);
  // Weighted cache: 95k / (95k + 125k) = 43.2%
  assert.equal(r24.summary.cache.hitPct, 43.2);
  assert.equal(r24.summary.cache.coldCalls, 1);
  assert.equal(r24.summary.cache.savedUSD, 0.45);
  assert.equal(r24.models.length, 1);
  assert.equal(r24.anomalies.slowest[0].ttftSec, 16.5);
  assert.equal(r24.anomalies.coldest.length, 1);
  assert.equal(r24.anomalies.coldest[0].newInput, 120_000);

  // 7d window: includes c1 (gemini-4-neon) + c2 (claude-opus-5-5), excludes c3
  const r7 = buildGlobalCallsReport(graph, { window: '7d', nowMs });
  assert.equal(r7.summary.calls, 3);
  assert.equal(r7.summary.conversations, 2);
  assert.equal(r7.summary.sources.app, 2);
  assert.equal(r7.summary.sources.cli, 1);
  assert.equal(r7.models.length, 2);
  assert.equal(r7.models[0].family, 'gemini-4-neon');
  assert.equal(r7.models[1].family, 'claude-opus-5-5');

  // Filtering by claude-opus-5-5 keeps models[] complete (2 models) while narrowing summary/anomalies
  const r7Claude = buildGlobalCallsReport(graph, { window: '7d', family: 'claude-opus-5-5', nowMs });
  assert.equal(r7Claude.family, 'claude-opus-5-5');
  assert.equal(r7Claude.models.length, 2);
  assert.equal(r7Claude.summary.calls, 1);
  assert.equal(r7Claude.summary.cache.hitPct, 90);
  assert.equal(r7Claude.anomalies.recent[0].convTitle, 'CLI Refactor Session');

  // 30d window: includes all 4 calls across 3 models and uses local day buckets
  const r30 = buildGlobalCallsReport(graph, { window: '30d', nowMs });
  assert.equal(r30.summary.calls, 4);
  assert.equal(r30.models.length, 3);
  assert.ok(r30.buckets.length >= 3);
  assert.equal(r30.anomalies.coldest.length, 2); // 120k new + 30k new

  // Markdown report smoke test
  const md = formatGlobalCallsMarkdown(r7);
  assert.match(md, /AGY-HUD Global Calls \(7d · All Models\)/);
  assert.match(md, /gemini-4-neon/);
  assert.match(md, /claude-opus-5-5/);
});

test('buildGlobalCallsReport suggests the shortest non-empty wider window when short window is empty', () => {
  const nowMs = Date.UTC(2026, 11, 11, 12, 0, 0);
  const graph = {
    indexing: false,
    totalDbFiles: 1,
    summaries: [
      {
        id: 'c-old',
        title: 'Earlier Today',
        source: 'app',
        latestTsMs: nowMs - 3 * 3_600_000,
        costUSD: 0.5,
        recentCalls: [
          {
            ts: nowMs - 3 * 3_600_000,
            source: 'app',
            poolKey: 'gemini',
            family: 'gemini-4-neon',
            newInput: 8_000,
            cachedInput: 40_000,
            outputTokens: 500,
            costUSD: 0.05,
            ttftSec: 3.2,
            genTps: 190,
            botId: 'b-old',
          },
        ],
      },
    ],
  };

  const r1h = buildGlobalCallsReport(graph, { window: '1h', nowMs });
  assert.equal(r1h.summary.calls, 0);
  assert.equal(r1h.suggestedWindow, '6h');
});

test('buildGlobalCallsReport handles empty graph gracefully', () => {
  const report = buildGlobalCallsReport({ summaries: [], totalDbFiles: 0, indexing: false }, { window: '7d' });
  assert.equal(report.available, true);
  assert.equal(report.summary.calls, 0);
  assert.equal(report.summary.ttft.p50, null);
  assert.equal(report.summary.cache.hitPct, null);
  assert.deepEqual(report.models, []);
  assert.deepEqual(report.buckets, []);
  assert.deepEqual(report.anomalies.slowest, []);
});
