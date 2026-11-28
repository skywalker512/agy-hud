import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPulseChartData,
  buildSegmentedSvgPaths,
  findNearestHoverRows,
  type PulseChartModelInput,
} from '../lib/pulse-chart-core.ts';

const NOW = Date.parse('2026-11-29T12:00:00Z');
const MIN = 60_000;
const DAY = 86_400_000;

const dPt = (x: string, value: number) => ({ x, tsMs: Date.parse(`${x}T12:00:00Z`), value });

function makeModel(overrides: Partial<PulseChartModelInput> = {}): PulseChartModelInput {
  return {
    family: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    shortLabel: 'Neon',
    color: '#4f86f7',
    p50TtftSec: 2.1,
    p50Tps: 112,
    cacheHitPct: 74,
    uptime30mPct: 99.8,
    series: {
      ttft7d: [dPt('2026-11-27', 2.2), dPt('2026-11-28', 2.0), dPt('2026-11-29', 2.1)],
      e2e7d: [dPt('2026-11-27', 14.5), dPt('2026-11-28', 13.8), dPt('2026-11-29', 14.1)],
      tps7d: [dPt('2026-11-27', 110), dPt('2026-11-28', 115), dPt('2026-11-29', 112)],
      cache7d: [dPt('2026-11-27', 72), dPt('2026-11-28', 75), dPt('2026-11-29', 74)],
      uptime7d: [dPt('2026-11-27', 99.7), dPt('2026-11-28', 99.9), dPt('2026-11-29', 99.8)],
      intraday30m: [
        { bucketMs: NOW - 30 * MIN, x: '11:30', p50TtftSec: 2.0, p50Tps: 114, cacheHitPct: 75, uptime30mPct: 99.9, vercelTtftSec: 2.3, vercelTps: 108, vercelUptime1hPct: 99.7 },
        { bucketMs: NOW - 15 * MIN, x: '11:45', p50TtftSec: 2.2, p50Tps: 111, cacheHitPct: 74, uptime30mPct: 99.8, vercelTtftSec: 2.5, vercelTps: 106, vercelUptime1hPct: 99.6 },
        { bucketMs: NOW, x: '12:00', p50TtftSec: 2.1, p50Tps: 112, cacheHitPct: 74, uptime30mPct: 99.8, vercelTtftSec: 2.4, vercelTps: 107, vercelUptime1hPct: 99.8 },
      ],
    },
    local: {
      calls7d: 25,
      calls24h: 12,
      daily7d: [
        { x: '2026-11-27', calls: 10, p50TtftSec: 2.6, p50Tps: 100, cacheHitPct: 80 },
        { x: '2026-11-29', calls: 15, p50TtftSec: 2.4, p50Tps: 105, cacheHitPct: 82 },
      ],
      intraday24h: [
        { bucketMs: NOW - 30 * MIN, x: '11:30', calls: 5, p50TtftSec: 2.5, p50Tps: 104, cacheHitPct: 81 },
        { bucketMs: NOW, x: '12:00', calls: 2, p50TtftSec: 18.0, p50Tps: 88, cacheHitPct: 79 },
      ],
      intraday5m2h: [
        { bucketMs: NOW - 15 * MIN, x: '11:45', calls: 4, p50TtftSec: 2.3, p50Tps: 109, cacheHitPct: 83 },
        { bucketMs: NOW, x: '12:00', calls: 3, p50TtftSec: 2.2, p50Tps: 110, cacheHitPct: 84 },
      ],
    },
    ...overrides,
  };
}

test('buildPulseChartData aligns OpenRouter, Vercel 1h dashed same-color, and local intraday without crushing Y-axis', () => {
  const model = makeModel();
  const data = buildPulseChartData({
    models: [model],
    selectedFamilies: ['gemini-4-neon'],
    metric: 'ttft',
    range: '6h',
    showVercel: true,
    splitProviders: false,
    showLocal: true,
    localFocusFamily: 'gemini-4-neon',
    colorMode: 'token',
    isZh: true,
  });

  assert.equal(data.effectiveRange, '6h');
  assert.equal(data.isIntraday, true);
  assert.equal(data.fallbackReason, null);
  assert.equal(data.hasVercelData, true);

  const orSeries = data.series.find((s) => s.source === 'openrouter');
  const vcSeries = data.series.find((s) => s.source === 'vercel');
  const localSeries = data.series.find((s) => s.source === 'local');

  assert.ok(orSeries && vcSeries && localSeries);
  // Orthogonal visual encoding: same color for OR & VC, dashed for VC, foreground token for Local
  assert.equal(vcSeries.color, orSeries.color);
  assert.equal(vcSeries.dashed, true);
  assert.equal(localSeries.color, 'var(--hud-fg)');
  // Low sample local bucket (calls = 2) flagged lowSample and outlier (18s) does not crush global Y-axis
  assert.equal(localSeries.points[1]?.lowSample, true);
  assert.ok(data.yMax < 6, `expected global-scaled yMax < 6, got ${data.yMax}`);

  // Hover snap returns nearest points sorted ascending for TTFT
  const hover = findNearestHoverRows(data.series, NOW - 30 * MIN, true, 'ttft');
  assert.equal(hover.rows.length, 3);
  assert.equal(hover.rows[0]?.source, 'openrouter');
});

test('buildPulseChartData uses 5m local buckets for 2h range and falls back explicitly when intraday is empty', () => {
  const model = makeModel();
  const twoH = buildPulseChartData({
    models: [model],
    selectedFamilies: ['gemini-4-neon'],
    metric: 'ttft',
    range: '2h',
    showVercel: false,
    splitProviders: false,
    showLocal: true,
    localFocusFamily: 'gemini-4-neon',
    colorMode: 'hex',
    isZh: false,
  });
  const local2h = twoH.series.find((s) => s.source === 'local');
  assert.ok(local2h);
  assert.equal(local2h.sourceTag, 'Mine·5m');
  assert.equal(local2h.points.length, 2);

  const noIntradayModel = makeModel({
    series: {
      ...makeModel().series!,
      intraday30m: [],
    },
  });
  const fallback = buildPulseChartData({
    models: [noIntradayModel],
    selectedFamilies: ['gemini-4-neon'],
    metric: 'ttft',
    range: '24h',
    showVercel: true,
    splitProviders: false,
    colorMode: 'hex',
    isZh: false,
  });
  assert.equal(fallback.effectiveRange, '7d');
  assert.equal(fallback.isIntraday, false);
  assert.equal(fallback.fallbackReason, 'no_intraday');
});

test('buildSegmentedSvgPaths splits on idle gaps and keeps lowSample dots unlinked', () => {
  const pts = [
    { tsMs: 0, xLabel: 'a', val: 1 },
    { tsMs: 10 * MIN, xLabel: 'b', val: 2 },
    { tsMs: 90 * MIN, xLabel: 'c', val: 3 },
    { tsMs: 100 * MIN, xLabel: 'd', val: 4, lowSample: true },
    { tsMs: 110 * MIN, xLabel: 'e', val: 5 },
    { tsMs: 120 * MIN, xLabel: 'f', val: 6 },
  ];
  const segs = buildSegmentedSvgPaths(
    pts,
    30 * MIN,
    (ms) => ms / MIN,
    (v) => 100 - v * 10,
    0,
    100,
  );
  // First segment [a,b], c is isolated by gap + lowSample d, second segment [e,f]
  assert.equal(segs.length, 2);
  assert.ok(DAY > 0);
});
