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
  // Orthogonal visual encoding: same color for OpenRouter & Vercel, dashed step for Vercel TTFT, foreground token for Local
  assert.equal(vcSeries.color, orSeries.color);
  assert.equal(vcSeries.dashed, true);
  assert.equal(vcSeries.stepped, true);
  assert.equal(vcSeries.isReference, false);
  assert.equal(vcSeries.sourceTag, 'Vercel 1h桶');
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

test('buildPulseChartData preserves 0% uptime outages, excludes Vercel on TPS, and skips Vercel during provider split', () => {
  const m = makeModel({
    series: {
      ...makeModel().series!,
      intraday30m: [
        { bucketMs: NOW - 15 * MIN, x: '11:45', p50TtftSec: 2.0, p50Tps: 110, cacheHitPct: 70, uptime30mPct: 0, vercelTtftSec: 2.2, vercelTps: 190, vercelUptime1hPct: 0, byProvider: { Vertex: { ttft: 2.0, tps: 110 }, 'AI Studio': { ttft: 2.4, tps: 90 } } },
        { bucketMs: NOW, x: '12:00', p50TtftSec: 2.1, p50Tps: 112, cacheHitPct: 72, uptime30mPct: 100, vercelTtftSec: 2.3, vercelTps: 195, vercelUptime1hPct: 100, byProvider: { Vertex: { ttft: 2.1, tps: 112 }, 'AI Studio': { ttft: 2.5, tps: 95 } } },
      ],
    },
  });

  // 0% uptime point must be retained
  const up = buildPulseChartData({
    models: [m],
    selectedFamilies: ['gemini-4-neon'],
    metric: 'uptime',
    range: '6h',
    showVercel: true,
    splitProviders: false,
    isZh: true,
  });
  const orUp = up.series.find((s) => s.source === 'openrouter');
  const vcUp = up.series.find((s) => s.source === 'vercel');
  assert.equal(orUp?.points[0]?.val, 0);
  assert.equal(vcUp?.points[0]?.val, 0);

  // TPS must NOT overlay Vercel (incompatible throughput definition)
  const tps = buildPulseChartData({
    models: [m],
    selectedFamilies: ['gemini-4-neon'],
    metric: 'tps',
    range: '6h',
    showVercel: true,
    splitProviders: false,
    isZh: true,
  });
  assert.equal(tps.series.some((s) => s.source === 'vercel'), false);

  // Provider split must suppress Vercel overlay even if showVercel is true
  const split = buildPulseChartData({
    models: [m],
    selectedFamilies: ['gemini-4-neon'],
    metric: 'ttft',
    range: '6h',
    showVercel: true,
    splitProviders: true,
    isZh: true,
  });
  assert.equal(split.series.some((s) => s.source === 'vercel'), false);
});

test('buildPulseChartData falls back to 5m local buckets on 6h when 30m only has 1 bucket in window', () => {
  const m = makeModel({
    local: {
      calls7d: 10,
      calls24h: 10,
      intraday24h: [
        { bucketMs: NOW, x: '12:00', calls: 7, p50TtftSec: 2.4, p50Tps: 105, cacheHitPct: 80 },
      ],
      intraday5m2h: [
        { bucketMs: NOW - 15 * MIN, x: '11:45', calls: 4, p50TtftSec: 2.3, p50Tps: 109, cacheHitPct: 83 },
        { bucketMs: NOW, x: '12:00', calls: 3, p50TtftSec: 2.2, p50Tps: 110, cacheHitPct: 84 },
      ],
    },
  });
  const res = buildPulseChartData({
    models: [m],
    selectedFamilies: ['gemini-4-neon'],
    metric: 'ttft',
    range: '6h',
    showVercel: false,
    splitProviders: false,
    showLocal: true,
    localFocusFamily: 'gemini-4-neon',
    isZh: true,
  });
  const local = res.series.find((s) => s.source === 'local');
  assert.ok(local);
  assert.equal(local.sourceTag, '本机·5m');
  assert.equal(local.points.length, 2);
});

test('buildPulseChartData renders 2h Vercel TTFT as 1h ref step, prefers 15m uptime, overlays 7d Vercel, and guards Y-axis outliers', () => {
  const m = makeModel({
    series: {
      ...makeModel().series!,
      vercelTtft7d: [dPt('2026-11-27', 2.4), dPt('2026-11-28', 2.1), dPt('2026-11-29', 2.2)],
      vercelUptime7d: [dPt('2026-11-27', 99.8), dPt('2026-11-28', 99.9), dPt('2026-11-29', 99.9)],
      intraday30m: [
        { bucketMs: NOW - 45 * MIN, x: '11:15', p50TtftSec: 2.0, p50Tps: 114, cacheHitPct: 75, uptime30mPct: 99.9, vercelTtftSec: 2.3, vercelUptime15mPct: 99.2, vercelUptime1hPct: 99.8 },
        { bucketMs: NOW - 30 * MIN, x: '11:30', p50TtftSec: 2.1, p50Tps: 113, cacheHitPct: 75, uptime30mPct: 99.9, vercelTtftSec: 2.3, vercelUptime15mPct: 99.4, vercelUptime1hPct: 99.8 },
        { bucketMs: NOW - 15 * MIN, x: '11:45', p50TtftSec: 2.2, p50Tps: 111, cacheHitPct: 74, uptime30mPct: 99.8, vercelTtftSec: 2.6, vercelUptime15mPct: 99.6, vercelUptime1hPct: 99.7 },
        { bucketMs: NOW, x: '12:00', p50TtftSec: 2.1, p50Tps: 112, cacheHitPct: 74, uptime30mPct: 99.8, vercelTtftSec: 2.6, vercelUptime15mPct: 99.9, vercelUptime1hPct: 99.8 },
      ],
    },
  });

  // 1) 2h TTFT flags Vercel as stepped reference line + buildSegmentedSvgPaths('step') outputs H/V without cubic curves
  const twoH = buildPulseChartData({
    models: [m],
    selectedFamilies: ['gemini-4-neon'],
    metric: 'ttft',
    range: '2h',
    showVercel: true,
    splitProviders: false,
    isZh: true,
  });
  const vc2h = twoH.series.find((s) => s.source === 'vercel');
  assert.ok(vc2h);
  assert.equal(vc2h.stepped, true);
  assert.equal(vc2h.isReference, true);
  assert.equal(vc2h.sourceTag, 'Vercel 1h参考');
  const stepPaths = buildSegmentedSvgPaths(vc2h.points, vc2h.maxConnectGapMs, (t) => (t - (NOW - 45 * MIN)) / MIN, (v) => 100 - v * 10, 0, 100, 'step');
  assert.equal(stepPaths.length, 1);
  assert.match(stepPaths[0], /^M[\d.]+,[\d.]+H[\d.]+V[\d.]+H[\d.]+$/);
  assert.ok(!stepPaths[0].includes('C'));

  // 2) Intraday Uptime prefers vercelUptime15mPct and renders smooth (non-stepped) with 'Vercel 15m' tag
  const up = buildPulseChartData({
    models: [m],
    selectedFamilies: ['gemini-4-neon'],
    metric: 'uptime',
    range: '6h',
    showVercel: true,
    splitProviders: false,
    isZh: true,
  });
  const vcUp = up.series.find((s) => s.source === 'vercel');
  assert.ok(vcUp);
  assert.equal(vcUp.stepped, false);
  assert.equal(vcUp.sourceTag, 'Vercel 15m');
  assert.equal(vcUp.points[0]?.val, 99.2);

  // 3) 7d TTFT and 7d Uptime overlay Vercel daily series
  const d7Ttft = buildPulseChartData({
    models: [m],
    selectedFamilies: ['gemini-4-neon'],
    metric: 'ttft',
    range: '7d',
    showVercel: true,
    splitProviders: false,
    isZh: true,
  });
  assert.equal(d7Ttft.hasVercelData, true);
  const vc7d = d7Ttft.series.find((s) => s.source === 'vercel');
  assert.ok(vc7d);
  assert.equal(vc7d.sourceTag, 'Vercel 7d');
  assert.equal(vc7d.stepped, undefined);
  assert.equal(vc7d.points.length, 3);

  const d7Up = buildPulseChartData({
    models: [m],
    selectedFamilies: ['gemini-4-neon'],
    metric: 'uptime',
    range: '7d',
    showVercel: true,
    splitProviders: false,
    isZh: false,
  });
  assert.equal(d7Up.hasVercelData, true);
  assert.equal(d7Up.series.find((s) => s.source === 'vercel')?.sourceTag, 'Vercel 7d');

  // 4) Extreme sparse-route Vercel TTFT outlier (670.39s) must NOT crush global Y-axis
  const spiky = makeModel({
    series: {
      ...makeModel().series!,
      intraday30m: Array.from({ length: 12 }, (_, i) => ({
        bucketMs: NOW - (11 - i) * 5 * MIN,
        x: `11:${String(i * 5).padStart(2, '0')}`,
        p50TtftSec: 4.2,
        p50Tps: 90,
        cacheHitPct: 80,
        uptime30mPct: 99.9,
        vercelTtftSec: i === 5 ? 670.39 : 5.1,
        vercelUptime15mPct: 99.5,
      })),
    },
  });
  const guarded = buildPulseChartData({
    models: [spiky],
    selectedFamilies: ['gemini-4-neon'],
    metric: 'ttft',
    range: '6h',
    showVercel: true,
    splitProviders: false,
    isZh: true,
  });
  assert.ok(guarded.yMax <= 35, `expected outlier-guarded yMax <= 35, got ${guarded.yMax}`);
});
