import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { computeCallCost, getCurrentPricingSig, poolKeyForModel } from '../lib/pricing.ts';
import { attachQuotaBudgetEstimates, attachTelemetryQuotaPredictions } from '../lib/quota-budget.ts';
import { FIT_SCHEMA_VERSION } from '../lib/quota-solver.ts';
import {
  FAMILY_CLASSIFIER_VERSION,
  buildAccountTierKey,
  computeBaseReferenceUSD,
  hasTrustedPoolFit,
  ingestQuotaObservation,
  isCallOwnedByOtherAccount,
  loadQuotaFitStore,
  reconcilePoolSamplesPricing,
  resolveAccountId,
  resolveModelFamily,
  selectConsensusGamma,
  solvePoolFitModel,
} from '../lib/quota-fitter.ts';

function makeGeminiCall(ts, modelId, newIn, cached, out) {
  const c = computeCallCost(modelId, modelId, modelId, newIn, cached, out, 0);
  return {
    ts,
    genUncertainStartTs: ts,
    poolKey: 'gemini',
    modelId,
    modelDisplay: modelId,
    model: modelId,
    newInput: newIn,
    cachedInput: cached,
    outputTokens: out,
    costUSD: c.costUSD,
    priced: true,
  };
}

function makeUltraQuota(tsMs, reset5h, reset7d, used5Pct, used7Pct) {
  return {
    available: true,
    planName: 'Pro',
    tierName: 'Google AI Ultra',
    teamsTier: 'TEAMS_TIER_PRO',
    reqStartedAtMs: tsMs - 100,
    fetchedAtMs: tsMs,
    pools: [
      {
        label: 'Gemini',
        remainingPct: Number((100 - used5Pct).toFixed(6)),
        resetAtMs: reset5h,
        windows: [
          { spanKey: '5h', label: '5h', remainingPct: Number((100 - used5Pct).toFixed(6)), resetTime: '', resetAtMs: reset5h },
          { spanKey: '7d', label: '7d', remainingPct: Number((100 - used7Pct).toFixed(6)), resetTime: '', resetAtMs: reset7d },
        ],
      },
    ],
  };
}

test('cold-start 5h_boot with external burn stays anchored at $150/$600 (prov.) without deflating to $135.6/$542.3', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-cold-boot-'));
  const calPath = join(dir, 'quota-calibration.json');
  const fitPath = join(dir, 'quota-model-fit.json');
  try {
    const tBoot = 1_795_267_491_187;
    const reset5h = tBoot + 32 * 60_000 + 53_000; // ~4.45h into active 5h window
    const reset7d = reset5h + 6 * 24 * 3_600_000 + 19 * 3_600_000;
    const w5Start = reset5h - 5 * 3_600_000;

    // Local spend = $6.372 (Neon $3.437 + Hydrogen $2.935) while server used 4.7003% ($7.05 at $150 -> $0.68 external burn)
    const calls = [
      makeGeminiCall(w5Start + 1_000_000, 'gemini-4-neon', 496_792, 5_953_555, 70_265),
      makeGeminiCall(w5Start + 2_000_000, 'gemini-4-hydrogen', 1_098_289, 12_634_601, 45_316),
    ];

    const res = attachQuotaBudgetEstimates(
      makeUltraQuota(tBoot, reset5h, reset7d, 4.7003, 1.175075),
      { summaries: [{ latestTsMs: tBoot - 10_000, recentCalls: calls }] },
      { calibrationPath: calPath, fitPath, nowMs: tBoot },
    );

    const w5 = res.pools[0].windows.find((w) => w.spanKey === '5h');
    const w7 = res.pools[0].windows.find((w) => w.spanKey === '7d');

    assert.ok(Math.abs(w5.estFullUSD - 150) < 0.1, `expected 5h cap ~$150 (not $135.6), got ${w5.estFullUSD}`);
    assert.ok(Math.abs(w7.estFullUSD - 600) < 0.5, `expected 7d cap ~$600 (not $542.3), got ${w7.estFullUSD}`);
    assert.equal(w5.estConfidence, 'low');
    assert.equal(w7.estConfidence, 'low');
    assert.equal(w5.estRemoteUSD, 0);
    assert.equal(w7.estRemoteUSD, 0);
    // Must not pollute legacy calibration file with depressed boot ratio
    assert.equal(existsSync(calPath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('real-world boot + single-sample +508% spike + clean deltas never jumps to $135.6 or $49.5', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-no-jump-'));
  const calPath = join(dir, 'quota-calibration.json');
  const fitPath = join(dir, 'quota-model-fit.json');
  try {
    const tBoot = 1_795_267_491_187;
    const reset5h = tBoot + 32 * 60_000 + 53_000;
    const reset7d = reset5h + 6 * 24 * 3_600_000 + 19 * 3_600_000;
    const w5Start = reset5h - 5 * 3_600_000;

    const calls = [
      makeGeminiCall(w5Start + 1_000_000, 'gemini-4-neon', 496_792, 5_953_555, 70_265),
      makeGeminiCall(w5Start + 2_000_000, 'gemini-4-hydrogen', 1_098_289, 12_634_601, 45_316),
    ];

    let used5 = 4.7003;
    let used7 = 1.175075;
    const observe = (tsMs) => attachQuotaBudgetEstimates(
      makeUltraQuota(tsMs, reset5h, reset7d, used5, used7),
      { summaries: [{ latestTsMs: tsMs, recentCalls: [...calls] }] },
      { calibrationPath: calPath, fitPath, nowMs: tsMs },
    );

    // Step 1: 5h_boot (shortCleanCount = 0)
    const r1 = observe(tBoot);
    // Step 2: 1st delta with +0.174% (+508%) cache-flush spike (shortCleanCount = 1)
    const t1 = tBoot + 17_002;
    calls.push(makeGeminiCall(tBoot + 8_000, 'gemini-4-neon', 5_746, 202_462, 247)); // $0.0513
    used5 += 0.208095;
    used7 += 0.05202;
    const r2 = observe(t1);

    // Step 3..6: 4 clean deltas matching $150/5h (gamma=4)
    const cleanDeltas = [
      { dt: 18_293, tokens: [5_044, 207_293, 454], du5: 0.035351, du7: 0.00885 },
      { dt: 17_293, tokens: [6_086, 213_460, 312], du5: 0.036639, du7: 0.00916 },
      { dt: 22_463, tokens: [6_921, 160_801, 4_969], du5: 0.079600, du7: 0.019903 },
      { dt: 20_477, tokens: [10_408, 108_096, 1_304], du5: 0.044660, du7: 0.01117 },
    ];
    let curTs = t1;
    const results = [r1, r2];
    for (const d of cleanDeltas) {
      calls.push(makeGeminiCall(curTs + 8_000, 'gemini-4-neon', d.tokens[0], d.tokens[1], d.tokens[2]));
      curTs += d.dt;
      used5 += d.du5;
      used7 += d.du7;
      results.push(observe(curTs));
    }

    for (let i = 0; i < results.length; i++) {
      const pool = results[i].pools[0];
      const w5 = pool.windows.find((w) => w.spanKey === '5h');
      const w7 = pool.windows.find((w) => w.spanKey === '7d');
      assert.ok(
        w5.estFullUSD >= 148 && w5.estFullUSD <= 152,
        `step ${i + 1}: expected 5h cap in [148, 152], got ${w5.estFullUSD}`,
      );
      assert.ok(
        w7.estFullUSD >= 590 && w7.estFullUSD <= 610,
        `step ${i + 1}: expected 7d cap in [590, 610], got ${w7.estFullUSD}`,
      );
      const neon = pool.fitSummary?.models?.find((m) => m.family === 'gemini-4-neon');
      assert.ok(
        neon && neon.k >= 0.95 && neon.k <= 1.05,
        `step ${i + 1}: expected neon k near 1.0, got ${neon?.k}`,
      );
    }

    // Final step must reach high quality with exact $150/$600
    const finalPool = results.at(-1).pools[0];
    assert.equal(finalPool.fitSummary.quality, 'high');
    assert.equal(finalPool.windows.find((w) => w.spanKey === '5h').estConfidence, 'high');
    assert.ok(Math.abs(finalPool.fitSummary.full5hUSD - 150) < 0.25);
    assert.ok(Math.abs(finalPool.fitSummary.full7dUSD - 600) < 1.5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cold-start Carbon (k=3) normalizes effective spend to $150/$600 (prov.) instead of raw $50', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-carbon-cold-'));
  const calPath = join(dir, 'quota-calibration.json');
  const fitPath = join(dir, 'quota-model-fit.json');
  try {
    const tBoot = 1_800_000_000_000;
    const reset5h = tBoot + 3 * 3_600_000;
    const reset7d = tBoot + 6 * 24 * 3_600_000;
    const w5Start = reset5h - 5 * 3_600_000;

    // Carbon baseUSD = (500k*$2 + 0 + 100k*$10)/1e6 = $2.00; at k=3 -> 4.0% of $150 (raw $2/4% = $50!)
    const calls = [makeGeminiCall(w5Start + 600_000, 'gemini-4-carbon', 500_000, 0, 100_000)];
    const res = attachQuotaBudgetEstimates(
      makeUltraQuota(tBoot, reset5h, reset7d, 4.0, 1.0),
      { summaries: [{ latestTsMs: tBoot - 10_000, recentCalls: calls }] },
      { calibrationPath: calPath, fitPath, nowMs: tBoot },
    );

    const w5 = res.pools[0].windows.find((w) => w.spanKey === '5h');
    const w7 = res.pools[0].windows.find((w) => w.spanKey === '7d');
    assert.ok(Math.abs(w5.estFullUSD - 150) < 0.1, `expected $150 (prov.), got ${w5.estFullUSD}`);
    assert.ok(Math.abs(w7.estFullUSD - 600) < 0.5, `expected $600 (prov.), got ${w7.estFullUSD}`);
    assert.ok(Math.abs(w5.estEffectiveSpentUSD - 6.0) < 0.05);
    assert.equal(w5.estConfidence, 'low');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('non-Ultra tier ($30 Gemini 5h cap) avoids false $150 anchor and converges to $30 after 2+ agreeing deltas', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-pro-tier-'));
  const calPath = join(dir, 'quota-calibration.json');
  const fitPath = join(dir, 'quota-model-fit.json');
  try {
    const tBoot = 1_810_000_000_000;
    const reset5h = tBoot + 3 * 3_600_000;
    const reset7d = tBoot + 6 * 24 * 3_600_000;
    const w5Start = reset5h - 5 * 3_600_000;

    // $1.50 Hydrogen burns 5.0% -> true cap = $30 (0.20x of $150 Ultra prior)
    const calls = [makeGeminiCall(w5Start + 600_000, 'gemini-4-hydrogen', 500_000, 0, 100_000)];
    let used5 = 5.0;
    let used7 = 1.25;

    const observe = (tsMs) => attachQuotaBudgetEstimates(
      {
        ...makeUltraQuota(tsMs, reset5h, reset7d, used5, used7),
        tierName: 'Google AI Pro',
      },
      { summaries: [{ latestTsMs: tsMs, recentCalls: [...calls] }] },
      { calibrationPath: calPath, fitPath, nowMs: tsMs },
    );

    const rBoot = observe(tBoot);
    const w5Boot = rBoot.pools[0].windows.find((w) => w.spanKey === '5h');
    assert.ok(Math.abs(w5Boot.estFullUSD - 30) < 0.5, `expected cold-start ~$30 (not $150), got ${w5Boot.estFullUSD}`);
    assert.equal(w5Boot.estConfidence, 'low');

    // Add 3 clean short deltas at true $30 cap ($0.30 -> +1.0% 5h, +0.25% 7d)
    let curTs = tBoot;
    let lastRes = rBoot;
    for (let i = 0; i < 3; i++) {
      calls.push(makeGeminiCall(curTs + 10_000, 'gemini-4-hydrogen', 100_000, 0, 20_000)); // $0.30
      curTs += 30_000;
      used5 += 1.0;
      used7 += 0.25;
      lastRes = observe(curTs);
    }

    const w5Final = lastRes.pools[0].windows.find((w) => w.spanKey === '5h');
    const w7Final = lastRes.pools[0].windows.find((w) => w.spanKey === '7d');
    assert.ok(Math.abs(w5Final.estFullUSD - 30) < 0.5, `expected converged 5h cap ~$30, got ${w5Final.estFullUSD}`);
    assert.ok(Math.abs(w7Final.estFullUSD - 120) < 2.0, `expected converged 7d cap ~$120, got ${w7Final.estFullUSD}`);

    // Sanity check persisted fit file reflects true $30 tier
    const savedFit = JSON.parse(readFileSync(fitPath, 'utf-8'));
    const ps: any = Object.values(savedFit.pools)[0];
    assert.ok(Math.abs(ps.fit.full5hUSD - 30) < 0.5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('k-multiplier quota fitter recovers Hydrogen 1x & Carbon 3x, resists long-window pollution, separates pool gammas, and predicts per-call quota % ± CI', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-kfit-'));
  const calPath = join(dir, 'quota-calibration.json');
  const fitPath = join(dir, 'quota-model-fit.json');
  try {
    const tBase = 1_810_000_000_000;
    const reset5h = tBase + 4 * 3_600_000;
    const reset7d = tBase + 5 * 24 * 3_600_000;

    // Ground truth:
    // Gemini pool: F_5h = $150, gamma = 4.0 (F_7d = $600), Hydrogen k = 1.0, Carbon k = 3.0
    // Claude & GPT pool: F_5h = $12, gamma = 2.0 (F_7d = $24), Sonnet k = 1.0
    const allGemCalls: any[] = [];
    const allClaudeCalls: any[] = [];
    let gemU5 = 0;
    let gemU7 = 0;
    let claudeU5 = 0;
    let claudeU7 = 0;
    let curMs = tBase;

    const makeSnap = (tsMs) => ({
      available: true,
      planName: 'Pro',
      tierName: 'Pro',
      teamsTier: 'PRO',
      reqStartedAtMs: tsMs - 80,
      fetchedAtMs: tsMs,
      pools: [
        {
          label: 'Gemini',
          remainingPct: 100 - gemU5,
          resetAtMs: reset5h,
          windows: [
            { spanKey: '5h', label: '5h', remainingPct: Number((100 - gemU5).toFixed(6)), resetTime: '', resetAtMs: reset5h },
            { spanKey: '7d', label: '7d', remainingPct: Number((100 - gemU7).toFixed(6)), resetTime: '', resetAtMs: reset7d },
          ],
        },
        {
          label: 'Claude & GPT',
          remainingPct: 100 - claudeU5,
          resetAtMs: reset5h,
          windows: [
            { spanKey: '5h', label: '5h', remainingPct: Number((100 - claudeU5).toFixed(6)), resetTime: '', resetAtMs: reset5h },
            { spanKey: '7d', label: '7d', remainingPct: Number((100 - claudeU7).toFixed(6)), resetTime: '', resetAtMs: reset7d },
          ],
        },
      ],
    });

    const stepAndObserve = (dtSec, gemSpecs, claudeSpecs, extGem5hPct = 0) => {
      const nextMs = curMs + dtSec * 1000;
      for (let i = 0; i < gemSpecs.length; i++) {
        const sp = gemSpecs[i];
        const callTs = curMs + Math.floor(((i + 1) / (gemSpecs.length + 1)) * (dtSec * 1000 - 4_000)) + 2_000;
        const c = computeCallCost(sp.modelId, sp.modelId, sp.modelId, sp.newIn, sp.cached, sp.out, 0);
        const trueK = sp.modelId.includes('carbon') ? 3.0 : 1.0;
        const d5 = (trueK * c.costUSD / 150) * 100;
        gemU5 += d5;
        gemU7 += d5 / 4.0;
        allGemCalls.push({
          ts: callTs,
          poolKey: 'gemini',
          modelId: sp.modelId,
          modelDisplay: sp.modelId,
          model: sp.modelId,
          newInput: sp.newIn,
          cachedInput: sp.cached,
          outputTokens: sp.out,
          costUSD: c.costUSD,
          priced: true,
        });
      }
      gemU5 += extGem5hPct;
      gemU7 += extGem5hPct / 4.0;

      for (let i = 0; i < claudeSpecs.length; i++) {
        const sp = claudeSpecs[i];
        const callTs = curMs + 3_000 + i * 2_000;
        const c = computeCallCost(sp.modelId, sp.modelId, sp.modelId, sp.newIn, sp.cached, sp.out, 0);
        const d5 = (1.0 * c.costUSD / 12) * 100;
        claudeU5 += d5;
        claudeU7 += d5 / 2.0;
        allClaudeCalls.push({
          ts: callTs,
          poolKey: 'claude_gpt',
          modelId: sp.modelId,
          modelDisplay: sp.modelId,
          model: sp.modelId,
          newInput: sp.newIn,
          cachedInput: sp.cached,
          outputTokens: sp.out,
          costUSD: c.costUSD,
          priced: true,
        });
      }

      curMs = nextMs;
      return attachQuotaBudgetEstimates(
        makeSnap(curMs),
        {
          summaries: [
            { latestTsMs: curMs, recentCalls: [...allGemCalls] },
            { latestTsMs: curMs, recentCalls: [...allClaudeCalls] },
          ],
        },
        { calibrationPath: calPath, fitPath, nowMs: curMs },
      );
    };

    // Baseline anchor at tBase
    attachQuotaBudgetEstimates(
      makeSnap(curMs),
      { summaries: [] },
      { calibrationPath: calPath, fitPath, nowMs: curMs },
    );

    // 8 short clean micro-windows (<= 120s) mixing Hydrogen and Carbon + Claude Sonnet
    const shortSchedule = [
      [{ modelId: 'gemini-4-hydrogen', newIn: 12_000, cached: 50_000, out: 1_500 }],
      [{ modelId: 'gemini-4-carbon', newIn: 20_000, cached: 80_000, out: 2_500 }],
      [{ modelId: 'gemini-4-hydrogen', newIn: 30_000, cached: 120_000, out: 4_000 }],
      [
        { modelId: 'gemini-4-hydrogen', newIn: 15_000, cached: 60_000, out: 2_000 },
        { modelId: 'gemini-4-carbon', newIn: 18_000, cached: 40_000, out: 3_000 },
      ],
      [{ modelId: 'gemini-4-carbon', newIn: 25_000, cached: 100_000, out: 3_500 }],
      [{ modelId: 'gemini-4-hydrogen', newIn: 40_000, cached: 150_000, out: 5_000 }],
      [{ modelId: 'gemini-4-carbon', newIn: 15_000, cached: 90_000, out: 2_000 }],
      [
        { modelId: 'gemini-4-hydrogen', newIn: 22_000, cached: 80_000, out: 2_800 },
        { modelId: 'gemini-4-carbon', newIn: 12_000, cached: 70_000, out: 1_800 },
      ],
    ];

    let cleanRes;
    for (const gemSpecs of shortSchedule) {
      cleanRes = stepAndObserve(
        90,
        gemSpecs,
        [{ modelId: 'claude-sonnet-5-5', newIn: 10_000, cached: 30_000, out: 1_200 }],
      );
    }

    const gemPoolClean = cleanRes.pools[0];
    const claudePoolClean = cleanRes.pools[1];
    assert.equal(gemPoolClean.fitSummary.quality, 'high');
    assert.ok(gemPoolClean.fitSummary.holdoutCount >= 2);
    assert.ok(gemPoolClean.fitSummary.oosRelErrPct < 1.0);
    assert.ok(Math.abs(gemPoolClean.fitSummary.gamma - 4.0) < 0.02);
    assert.ok(Math.abs(claudePoolClean.fitSummary.gamma - 2.0) < 0.02);
    assert.ok(Math.abs(gemPoolClean.fitSummary.full5hUSD - 150) < 1.5);
    assert.ok(Math.abs(gemPoolClean.fitSummary.full7dUSD - 600) < 6.0);
    assert.ok(Math.abs(claudePoolClean.fitSummary.full5hUSD - 12) < 0.3);
    assert.ok(Math.abs(claudePoolClean.fitSummary.full7dUSD - 24) < 0.6);

    const hFit = gemPoolClean.fitSummary.models.find((m) => m.family === 'gemini-4-hydrogen');
    const cFit = gemPoolClean.fitSummary.models.find((m) => m.family === 'gemini-4-carbon');
    assert.ok(hFit && Math.abs(hFit.k - 1.0) < 0.03);
    assert.ok(cFit && Math.abs(cFit.k - 3.0) < 0.06);

    // Pure local Carbon + Hydrogen spend must NOT trigger false cloud spend!
    const gemWin5hClean = gemPoolClean.windows.find((w) => w.spanKey === '5h');
    assert.equal(gemWin5hClean.estRemoteUSD, 0);
    assert.ok(gemWin5hClean.estEffectiveSpentUSD > gemWin5hClean.estSpentUSD * 1.5);

    // Now inject a long 40-minute interval with +2.0% external cloud burn ($3.00 of $150):
    // 1) Long window must NOT corrupt k_carbon (3.0) or F_5h ($150)
    // 2) Signed window residual surfaces ~$3.00 ± CI cloud spend
    const extRes = stepAndObserve(
      2400,
      [{ modelId: 'gemini-4-hydrogen', newIn: 10_000, cached: 40_000, out: 1_000 }],
      [],
      2.0,
    );
    const gemAfterExt = extRes.pools[0];
    assert.ok(Math.abs(gemAfterExt.fitSummary.full5hUSD - 150) < 1.5);
    const cAfterExt = gemAfterExt.fitSummary.models.find((m) => m.family === 'gemini-4-carbon');
    assert.ok(Math.abs(cAfterExt.k - 3.0) < 0.06);
    const gemWin5hExt = gemAfterExt.windows.find((w) => w.spanKey === '5h');
    assert.ok(Math.abs(gemWin5hExt.estRemoteUSD - 3.0) < 0.15);
    assert.ok(gemWin5hExt.estRemoteUSDPlusMinus > 0 && gemWin5hExt.estRemoteUSDPlusMinus < 0.5);
    assert.ok(extRes.remoteEstimate.activeWindowPlusMinusUSD > 0);

    // Verify per-call quota predictions on telemetry (both Hydrogen 1x and Carbon 3x)
    const fakeTelemetry = {
      invocations: [
        {
          idx: 0,
          modelId: 'gemini-4-hydrogen',
          modelDisplay: 'Gemini Hydrogen',
          model: 'gemini-4-hydrogen',
          newInput: 9_192,
          cachedInput: 50_758,
          outputTokens: 1_585,
        },
        {
          idx: 1,
          modelId: 'gemini-4-carbon',
          modelDisplay: 'Gemini Carbon',
          model: 'gemini-4-carbon',
          newInput: 10_000,
          cachedInput: 50_000,
          outputTokens: 2_000,
        },
      ],
      latest: {
        idx: 1,
        modelId: 'gemini-4-carbon',
        modelDisplay: 'Gemini Carbon',
        model: 'gemini-4-carbon',
        newInput: 10_000,
        cachedInput: 50_000,
        outputTokens: 2_000,
      },
      compactions: [],
    };
    const decorated = attachTelemetryQuotaPredictions(fakeTelemetry, extRes, { fitPath });
    // INV 51 exact check from verify.py: 0.019658% on Hydrogen
    assert.ok(Math.abs(decorated.invocations[0].quotaPct5h - 0.019658) < 0.0003);
    assert.ok(Math.abs(decorated.invocations[0].quotaPct7d - 0.019658 / 4) < 0.0001);
    assert.equal(decorated.invocations[0].quotaFitSource, 'fitted');
    assert.ok(decorated.invocations[0].quotaPct5hErr > 0);
    // Carbon call: baseUSD = (10k*2 + 50k*0.1 + 2k*10)/1e6 = $0.045 -> 3x * $0.045 / $150 = 0.090%
    assert.ok(Math.abs(decorated.invocations[1].quotaPct5h - 0.09) < 0.002);
    assert.ok(Math.abs(decorated.invocations[1].quotaMultiplierK - 3.0) < 0.06);
    assert.ok(Math.abs(decorated.latest.quotaPct5h - 0.09) < 0.002);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P0-P3 regression: Carbon-only short windows anchor F=$150/k=3 without Hydrogen long-window distortion, Claude fits 3-param provisional tokenWeights, tool-stall boundary is caught, and 7d unmodeled family uses prior', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-p0p3-'));
  const calPath = join(dir, 'quota-calibration.json');
  const fitPath = join(dir, 'quota-model-fit.json');
  try {
    const t0 = 1_820_000_000_000;
    const w5Start = t0 - 1600_000; // 26.7m into active 5h window (so 5h_boot is a long window!)
    const reset5h = w5Start + 5 * 3_600_000;
    const reset7d = w5Start + 4 * 24 * 3_600_000;

    const calls: any[] = [];
    let gemU5 = 0;
    let gemU7 = 0;
    let claudeU5 = 0;
    let claudeU7 = 0;

    const pushGem = (uncStartTs, completedTs, modelId, newIn, cached, out) => {
      const c = computeCallCost(modelId, modelId, modelId, newIn, cached, out, 0);
      const kTrue = modelId.includes('carbon') ? 3.0 : 1.0;
      const d5 = (kTrue * c.costUSD / 150) * 100;
      calls.push({
        ts: completedTs,
        genUncertainStartTs: uncStartTs,
        poolKey: 'gemini',
        modelId,
        modelDisplay: modelId,
        model: modelId,
        newInput: newIn,
        cachedInput: cached,
        outputTokens: out,
        costUSD: c.costUSD,
        priced: true,
      });
      return d5;
    };

    const pushClaudeOpus = (ts, newIn, cached, out) => {
      const c = computeCallCost('claude-opus-5-5', 'Claude Opus', 'claude-opus-5-5', newIn, cached, out, 0);
      // Simulate Anthropic 1.25x prompt-cache write on newInput: [5.0, 0.2, 20.0] on F_5h = $12.50 -> [40, 1.6, 160] %/M
      const d5 = ((newIn * 40 + cached * 1.6 + out * 160) / 1e6);
      calls.push({
        ts,
        endTs: ts,
        poolKey: 'claude_gpt',
        modelId: 'claude-opus-5-5',
        modelDisplay: 'Claude Opus',
        model: 'claude-opus-5-5',
        newInput: newIn,
        cachedInput: cached,
        outputTokens: out,
        costUSD: c.costUSD,
        priced: true,
      });
      return d5;
    };

    // Earlier 7d-only Flash call (unmodeled in 5h short windows -> tests P3!) + $6.00 (+1.0% on 7d) external Gemini burn
    const flashD5 = pushGem(w5Start - 24 * 3_600_000, w5Start - 24 * 3_600_000, 'gemini-3.8-flash', 400_000, 1_000_000, 50_000);
    gemU7 += flashD5 / 4.0 + 1.0; // +1.0% external 7d burn = $6.00 of $600

    // Boot long window (1600s) containing Hydrogen + Carbon + +0.30% unexplained spike (tests P0!)
    gemU5 += pushGem(w5Start + 100_000, w5Start + 100_000, 'gemini-4-hydrogen', 300_000, 2_000_000, 30_000);
    gemU5 += pushGem(w5Start + 200_000, w5Start + 200_000, 'gemini-4-carbon', 200_000, 1_000_000, 20_000);
    gemU5 += 0.30; // +0.30% unmodeled spike in boot long window!
    gemU7 += gemU5 / 4.0;

    const snap = (tsMs) => ({
      available: true,
      planName: 'Pro',
      tierName: 'Google AI Ultra',
      teamsTier: 'TEAMS_TIER_PRO',
      reqStartedAtMs: tsMs - 100,
      fetchedAtMs: tsMs,
      pools: [
        {
          label: 'Gemini',
          remainingPct: 100 - gemU5,
          resetAtMs: reset5h,
          windows: [
            { spanKey: '5h', label: '5h', remainingPct: Number((100 - gemU5).toFixed(6)), resetTime: '', resetAtMs: reset5h },
            { spanKey: '7d', label: '7d', remainingPct: Number((100 - gemU7).toFixed(6)), resetTime: '', resetAtMs: reset7d },
          ],
        },
        {
          label: 'Claude & GPT',
          remainingPct: 100 - claudeU5,
          resetAtMs: reset5h,
          windows: [
            { spanKey: '5h', label: '5h', remainingPct: Number((100 - claudeU5).toFixed(6)), resetTime: '', resetAtMs: reset5h },
            { spanKey: '7d', label: '7d', remainingPct: Number((100 - claudeU7).toFixed(6)), resetTime: '', resetAtMs: reset7d },
          ],
        },
      ],
    });

    let curMs = t0;
    attachQuotaBudgetEstimates(snap(curMs), { summaries: [{ latestTsMs: curMs, recentCalls: [...calls] }] }, { calibrationPath: calPath, fitPath, nowMs: curMs });

    // 1 boundary-straddling tool-stall window (P2): genEndTs = curMs + 25_000, step completed endTs = curMs + 35_000, snap at curMs + 30_000!
    const stallD5 = pushGem(curMs + 25_000, curMs + 35_000, 'gemini-4-carbon', 30_000, 100_000, 3_000);
    gemU5 += stallD5;
    gemU7 += stallD5 / 4.0;
    curMs += 30_000; // right inside [genEndTs, endTs] tool stall!
    attachQuotaBudgetEstimates(snap(curMs), { summaries: [{ latestTsMs: curMs, recentCalls: [...calls] }] }, { calibrationPath: calPath, fitPath, nowMs: curMs });

    // 8 clean Carbon-only short windows + 8 heterogeneous Claude Opus short windows (cache-miss + cache-hit + high-out)
    const opusMix = [
      [110_000, 100_000, 800],
      [15_000, 220_000, 2_000],
      [40_000, 240_000, 4_200],
      [6_000, 150_000, 2_400],
      [9_000, 145_000, 4_500],
      [8_000, 310_000, 3_200],
      [160_000, 10_000, 1_300],
      [3_000, 170_000, 600],
    ];
    let finalRes;
    curMs += 20_000; // clear previous stall endTs
    attachQuotaBudgetEstimates(snap(curMs), { summaries: [{ latestTsMs: curMs, recentCalls: [...calls] }] }, { calibrationPath: calPath, fitPath, nowMs: curMs });

    for (let i = 0; i < opusMix.length; i++) {
      const callTs = curMs + 15_000;
      const dG = pushGem(callTs, callTs + 500, 'gemini-4-carbon', 15_000 + i * 5_000, 80_000, 2_000 + i * 300);
      gemU5 += dG;
      gemU7 += dG / 4.0;
      const [ni, ca, ou] = opusMix[i];
      const dC = pushClaudeOpus(callTs, ni, ca, ou);
      claudeU5 += dC;
      claudeU7 += dC / 2.0;
      curMs += 35_000;
      finalRes = attachQuotaBudgetEstimates(
        snap(curMs),
        { summaries: [{ latestTsMs: curMs, recentCalls: [...calls] }] },
        { calibrationPath: calPath, fitPath, nowMs: curMs },
      );
    }

    // Verify P0: Gemini F_5h = $150 (NOT $102.6), Carbon k = 3.0, Hydrogen uses prior (beta = 0.6667, k = 1.0)
    const gemFit = finalRes.pools[0].fitSummary;
    assert.equal(gemFit.quality, 'high');
    assert.ok(Math.abs(gemFit.full5hUSD - 150) < 0.5, `expected F_5h ~150, got ${gemFit.full5hUSD}`);
    const carbonM = gemFit.models.find((m) => m.family === 'gemini-4-carbon');
    const hydroM = gemFit.models.find((m) => m.family === 'gemini-4-hydrogen');
    assert.ok(Math.abs(carbonM.k - 3.0) < 0.02);
    assert.ok(Math.abs(carbonM.beta - 2.0) < 0.01);
    assert.equal(hydroM.source, 'prior');
    assert.ok(Math.abs(hydroM.beta - 2 / 3) < 0.01);
    assert.ok(Math.abs(hydroM.k - 1.0) < 0.01);

    // Verify P2: tool-stall straddling sample was flagged boundaryClean === false
    const rawFitFile = JSON.parse(readFileSync(fitPath, 'utf-8'));
    const gemSamples = rawFitFile.pools['pro:google ai ultra:teams_tier_pro|gemini'].samples;
    assert.equal(gemSamples[1].boundaryClean, false);

    // Verify P1: Claude fits 3-param tokenWeights [~40, ~1.6, ~160] with OOS < 2.5%, AND stays 'provisional' (<12 short wins)
    const claudeFit = finalRes.pools[1].fitSummary;
    assert.equal(claudeFit.quality, 'provisional');
    assert.ok(claudeFit.oosRelErrPct !== null && claudeFit.oosRelErrPct < 2.5, `expected Claude OOS < 2.5%, got ${claudeFit.oosRelErrPct}`);
    const opusM = claudeFit.models.find((m) => m.family === 'claude-opus-5-5');
    assert.equal(opusM.mode, 'per_token');
    assert.ok(Array.isArray(opusM.tokenWeights) && opusM.tokenWeights.length === 3);
    assert.ok(Math.abs(opusM.tokenWeights[0] - 40) < 3.0);
    assert.ok(Math.abs(opusM.tokenWeights[1] - 1.6) < 0.25);
    assert.ok(Math.abs(opusM.tokenWeights[2] - 160) < 12.0);

    // Verify P3: Gemini 7d window still estimates external residual (~$6.00 + $1.80 boot = ~$6.45 on 7d) despite unmodeled gemini-3.8-flash!
    const gemWin7d = finalRes.pools[0].windows.find((w) => w.spanKey === '7d');
    assert.ok(gemWin7d.estRemoteUSD > 5.0 && gemWin7d.estRemoteUSD < 8.0, `expected 7d ext ~$6.45, got ${gemWin7d.estRemoteUSD}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('discordant 2-sample startup rejects high-weight spike and locks onto clean sample', () => {
  const poolState = {
    gamma: 4.0,
    samples: [
      {
        t0: 1_000_000,
        t1: 1_020_000,
        dtSec: 20,
        du5: 0.208095,
        du7: 0.05202,
        source: '5h_delta',
        boundaryClean: true,
        isShort: true,
        tsMode: 'completed_v2',
        byModel: { 'gemini-4-neon': 0.0513123 },
        byModelTokens: { 'gemini-4-neon': [0.0057, 0.202, 0.00025] },
        callCount: 1, // highest weight (1/sqrt(1) = 1.0)
        totalBaseUSD: 0.0513123,
        nominalFamilies: [],
      },
      {
        t0: 1_020_000,
        t1: 1_060_000,
        dtSec: 40,
        du5: 0.06667,
        du7: 0.01667,
        source: '5h_delta',
        boundaryClean: true,
        isShort: true,
        tsMode: 'completed_v2',
        byModel: { 'gemini-4-neon': 0.10 },
        byModelTokens: { 'gemini-4-neon': [0.02, 0.1, 0.0017] },
        callCount: 9, // lower weight (1/sqrt(9) = 0.333)
        totalBaseUSD: 0.10,
        nominalFamilies: [],
      },
    ],
  };

  const fit = solvePoolFitModel(poolState, 'gemini');
  assert.ok(fit && fit.full5hUSD !== null);
  assert.ok(Math.abs(fit.full5hUSD - 150) < 2.0, `expected F_5h ~150 despite high-weight spike, got ${fit.full5hUSD}`);
  assert.equal(fit.anomalySpikeCount, 1);
});

test('drift guardrails & pricing invariants: Hydrogen 0.6667 prior check, +20% >3σ & OOS >0.5% auto-downgrade, pricingSig invalidation, and GA cutoff invariance', () => {
  // 1) Hydrogen short clean windows: exact beta_H = 0.6667 recovery vs +20% (0.800) >3σ drift downgrade
  const makeHydroState = (trueBetaH, oosJitter = 0) => ({
    gamma: 4.0,
    samples: Array.from({ length: 8 }, (_, i) => {
      const usd = 0.05 + i * 0.015;
      const mult = (i % 4 === 3 && oosJitter > 0) ? (1 + oosJitter) : 1;
      return {
        t0: 1_000_000 + i * 60_000,
        t1: 1_000_000 + (i + 1) * 60_000,
        dtSec: 60,
        du5: usd * trueBetaH * mult,
        du7: (usd * trueBetaH * mult) / 4.0,
        source: '5h_delta',
        boundaryClean: true,
        isShort: true,
        tsMode: 'completed_v2',
        byModel: { 'gemini-4-hydrogen': usd },
        byModelTokens: { 'gemini-4-hydrogen': [usd / 3, 0, usd / 15] },
        callCount: 1,
        totalBaseUSD: usd,
        nominalFamilies: [],
      };
    }),
  });

  const cleanHydro = makeHydroState(2 / 3);
  const fitOk = solvePoolFitModel(cleanHydro, 'gemini')!;
  assert.equal(fitOk.quality, 'high');
  assert.equal(fitOk.driftWarning, false);
  const hmOk = fitOk.models['gemini-4-hydrogen'];
  assert.ok(Math.abs(hmOk.beta - 2 / 3) < 0.002);
  assert.ok(Math.abs((hmOk.priorBeta ?? 0) - 2 / 3) < 1e-6);
  assert.ok(Math.abs(hmOk.priorRelDiffPct ?? 999) < 0.3);
  assert.ok((hmOk.priorZScore ?? 999) < 0.5);

  // +20% shift in beta_H (0.800 vs prior 0.6667 -> >3σ) must downgrade to provisional and flag driftWarning!
  const driftedHydro = makeHydroState(0.8);
  const fitDrift = solvePoolFitModel(driftedHydro, 'gemini')!;
  assert.equal(fitDrift.quality, 'provisional');
  assert.equal(fitDrift.driftWarning, true);
  assert.ok((fitDrift.driftReasons ?? []).some((r) => r.includes('gemini-4-hydrogen:prior_3sigma')));
  assert.ok(Math.abs((fitDrift.models['gemini-4-hydrogen'].priorRelDiffPct ?? 0) - 20) < 0.5);
  assert.ok((fitDrift.models['gemini-4-hydrogen'].priorZScore ?? 0) > 3.0);

  // Rolling OOS median error > 0.5% on Gemini must also downgrade to provisional!
  const noisyOosState = makeHydroState(2 / 3, 0.012); // 1.2% OOS error (> 0.5%)
  const fitOosWarn = solvePoolFitModel(noisyOosState, 'gemini')!;
  assert.equal(fitOosWarn.quality, 'provisional');
  assert.equal(fitOosWarn.driftWarning, true);
  assert.ok((fitOosWarn.driftReasons ?? []).some((r) => r.includes('oos_exceeded')));

  // 2) (a) pricingSig change recomputes token-backed samples and discards token-less stale samples
  const psStale = {
    pricingSig: 'old_sig_v0',
    samples: [
      {
        t0: 100,
        t1: 200,
        dtSec: 100,
        du5: 0.2,
        isShort: true,
        boundaryClean: true,
        tsMode: 'completed_v2',
        pricingSig: 'old_sig_v0',
        byModel: { 'gemini-4-carbon': 0.10 },
        byModelTokens: { 'gemini-4-carbon': [0.05, 0, 0] }, // 50k newIn
        callCount: 1,
        totalBaseUSD: 0.10,
      },
      {
        // Legacy sample with stale pricingSig and NO byModelTokens + outside DB coverage -> must be discarded!
        t0: 10,
        t1: 50,
        dtSec: 40,
        du5: 0.1,
        isShort: true,
        boundaryClean: true,
        tsMode: 'completed_v2',
        pricingSig: 'old_sig_v0',
        byModel: { 'gemini-4-carbon': 0.05 },
        callCount: 1,
        totalBaseUSD: 0.05,
      },
    ],
  };
  const changed = reconcilePoolSamplesPricing(psStale, {
    currentSig: 'new_sig_v1',
    rateFn: () => [4.0, 0.2, 20.0], // doubled input rate: 0.05M * $4.0 = $0.20
    allCalls: [],
    earliestCallTs: Infinity,
    poolKey: 'gemini',
  });
  assert.equal(changed, true);
  assert.equal(psStale.samples.length, 1); // stale token-less sample dropped
  assert.equal(psStale.samples[0].pricingSig, 'new_sig_v1');
  assert.ok(Math.abs(psStale.samples[0].totalBaseUSD - 0.20) < 1e-9); // recomputed from byModelTokens!

  // 3) (b) Post-2026-12-01 GA cutoff: display API cost switches 2x to GA, while fitter reference vector stays invariant!
  const preGaMs = Date.parse('2026-11-20T00:00:00Z');
  const postGaMs = Date.parse('2026-12-15T00:00:00Z');
  const costPre = computeCallCost('gemini-4-carbon', 'Gemini Carbon', 'gemini-4-carbon', 100_000, 500_000, 10_000, preGaMs);
  const costPost = computeCallCost('gemini-4-carbon', 'Gemini Carbon', 'gemini-4-carbon', 100_000, 500_000, 10_000, postGaMs);
  assert.equal(costPre.pricingKey, 'gemini-4-pro-preview');
  assert.equal(costPost.pricingKey, 'gemini-4-pro-ga');
  assert.ok(Math.abs(costPost.costUSD - costPre.costUSD * 2) < 1e-9);

  const baseRef = computeBaseReferenceUSD('gemini-4-carbon', 'Gemini Carbon', 'gemini-4-carbon', 100_000, 500_000, 10_000);
  assert.ok(Math.abs(baseRef.baseUSD - costPre.costUSD) < 1e-9); // always preview reference ($0.35), never $0.70!

  // 4) loadQuotaFitStore auto-reconciles token-backed v2 pools on disk when pricingSig changes
  const autoDir = mkdtempSync(join(tmpdir(), 'agy-hud-autofit-'));
  try {
    const autoFitPath = join(autoDir, 'quota-model-fit.json');
    const tokVec = [0.1, 0.2, 0.01]; // 0.1*1.5 + 0.2*0.075 + 0.01*7.5 = $0.24 under Hydrogen ($150 pool -> du5 = 0.16%)
    const staleWrongUSD = 0.1 * 0.75 + 0.2 * 0.075 + 0.01 * 3.75; // $0.1275 under old Flash mismatch
    const seededSamples = Array.from({ length: 6 }, (_, i) => ({
      t0: 2_000_000 + i * 30_000,
      t1: 2_000_000 + (i + 1) * 30_000,
      dtSec: 30,
      du5: 0.16,
      du7: 0.04,
      source: '5h_delta',
      boundaryClean: true,
      isShort: true,
      tsMode: 'completed_v2',
      pricingSig: 'stale_sig_before_fix',
      byModel: { 'gemini-4-hydrogen': staleWrongUSD },
      byModelTokens: { 'gemini-4-hydrogen': tokVec },
      callCount: 1,
      totalBaseUSD: staleWrongUSD,
      nominalFamilies: [],
    }));
    writeFileSync(
      autoFitPath,
      JSON.stringify({
        version: 1,
        pools: {
          'pro:google ai ultra:teams_tier_pro|gemini': {
            gamma: 4.0,
            pricingSig: 'stale_sig_before_fix',
            samples: seededSamples,
            fit: { schemaVersion: 3, quality: 'provisional', driftWarning: true, full5hUSD: 79.7 },
          },
        },
      }),
      'utf8',
    );
    const healedStore = loadQuotaFitStore(autoFitPath);
    const healedPool = healedStore.pools['pro:google ai ultra:teams_tier_pro|gemini'];
    assert.equal(healedPool.pricingSig, getCurrentPricingSig());
    assert.ok(Math.abs(healedPool.samples[0].totalBaseUSD - 0.24) < 1e-9);
    assert.equal(healedPool.fit?.quality, 'high');
    assert.equal(healedPool.fit?.driftWarning, false);
    assert.ok(Math.abs((healedPool.fit?.full5hUSD ?? 0) - 150) < 0.5);
    const persisted = JSON.parse(readFileSync(autoFitPath, 'utf8'));
    assert.equal(persisted.pools['pro:google ai ultra:teams_tier_pro|gemini'].fit.quality, 'high');
  } finally {
    rmSync(autoDir, { recursive: true, force: true });
  }
});

test('adaptive MAD 6σ outlier rejection (<0.01% bias on 30+1 +54% spike) and GetUserStatus stale-cache rewind guard', () => {
  // 1) 30 exact Carbon short windows + 1 (+54%) window + 1 (+310%) spike -> beta bias < 0.01%!
  const samples: any[] = [];
  for (let i = 0; i < 30; i++) {
    const usd = 0.04 + (i % 7) * 0.025;
    samples.push({
      t0: 1_000_000 + i * 40_000,
      t1: 1_000_000 + (i + 1) * 40_000,
      dtSec: 40,
      du5: Number((usd * 2.0).toFixed(6)),
      du7: Number((usd * 0.5).toFixed(6)),
      source: '5h_delta',
      boundaryClean: true,
      isShort: true,
      tsMode: 'completed_v2',
      byModel: { 'gemini-4-carbon': usd },
      byModelTokens: { 'gemini-4-carbon': [usd / 4, 0, usd / 20] },
      callCount: 1,
      totalBaseUSD: usd,
      nominalFamilies: [],
    });
  }
  // Insert +54% window into trainSet (index 10, 10 % 4 !== 3) and +310% window (index 14, 14 % 4 !== 3)
  samples.splice(10, 0, {
    t0: 2_500_000,
    t1: 2_621_000,
    dtSec: 121,
    du5: 0.59858,
    du7: 0.14965,
    source: '5h_delta',
    boundaryClean: true,
    isShort: true,
    tsMode: 'completed_v2',
    byModel: { 'gemini-4-carbon': 0.194494 }, // true pred = 0.388988 -> +53.9%
    byModelTokens: { 'gemini-4-carbon': [0.05, 0.5, 0.0044494] },
    callCount: 4,
    totalBaseUSD: 0.194494,
    nominalFamilies: [],
  });
  samples.splice(14, 0, {
    t0: 2_700_000,
    t1: 2_738_000,
    dtSec: 38,
    du5: 0.566834,
    du7: 0.141709,
    source: '5h_delta',
    boundaryClean: true,
    isShort: true,
    tsMode: 'completed_v2',
    byModel: { 'gemini-4-carbon': 0.0551935 }, // true pred = 0.110387 -> +413%
    byModelTokens: { 'gemini-4-carbon': [0.01, 0.2, 0.00151935] },
    callCount: 1,
    totalBaseUSD: 0.0551935,
    nominalFamilies: [],
  });

  const ps = { gamma: 4.0, samples };
  const fit = solvePoolFitModel(ps, 'gemini')!;
  const relBias = Math.abs(fit.models['gemini-4-carbon'].beta - 2.0) / 2.0;
  assert.ok(relBias < 0.0001, `expected beta relative bias < 0.01% (0.0001), got ${relBias}`);
  assert.ok(Math.abs((fit.full5hUSD ?? 0) - 150) < 0.015);
  assert.equal(fit.quality, 'high');
  assert.equal(fit.anomalySpikeCount, 1);

  // 2) Stale GetUserStatus ('user_status' 5h-only backward jump) must NEVER rewind lastSnap or create a rebound spike!
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-stale-rewind-'));
  const fitPath = join(dir, 'quota-model-fit.json');
  try {
    const baseTs = 1_830_000_000_000;
    const reset5h = baseTs + 3 * 3_600_000;
    const reset7d = baseTs + 4 * 24 * 3_600_000;

    // Step 1: live RetrieveUserQuotaSummary at 15.592708% used
    ingestQuotaObservation(
      {
        available: true,
        source: 'summary',
        planName: 'Pro',
        tierName: 'Google AI Ultra',
        teamsTier: 'TEAMS_TIER_PRO',
        fetchedAtMs: baseTs,
        pools: [{
          label: 'Gemini',
          remainingPct: 100 - 15.592708,
          resetAtMs: reset5h,
          windows: [
            { spanKey: '5h', label: '5h', remainingPct: 100 - 15.592708, resetAtMs: reset5h },
            { spanKey: '7d', label: '7d', remainingPct: 75.0, resetAtMs: reset7d },
          ],
        }],
      },
      { summaries: [] },
      { fitPath, nowMs: baseTs },
    );

    // Step 2: 30s later, RetrieveUserQuotaSummary times out -> degraded 'user_status' returns frozen 15.308041% (-0.284667% rewind!)
    ingestQuotaObservation(
      {
        available: true,
        source: 'user_status',
        planName: 'Pro',
        tierName: 'Google AI Ultra',
        teamsTier: 'TEAMS_TIER_PRO',
        fetchedAtMs: baseTs + 30_000,
        pools: [{
          label: 'Gemini',
          remainingPct: 100 - 15.308041,
          resetAtMs: reset5h,
          windows: [
            { spanKey: '5h', label: '5h', remainingPct: 100 - 15.308041, resetAtMs: reset5h },
          ],
        }],
      },
      { summaries: [] },
      { fitPath, nowMs: baseTs + 30_000 },
    );

    // Step 3: 42s later, 1 Carbon call ($0.0486455 -> +0.097291%) finishes and RetrieveUserQuotaSummary succeeds at 15.689999%
    const call = {
      ts: baseTs + 66_000,
      genUncertainStartTs: baseTs + 66_000,
      poolKey: 'gemini',
      family: 'gemini-4-carbon',
      modelId: 'gemini-4-carbon',
      newInput: 3722,
      cachedInput: 264913,
      outputTokens: 1471,
      baseUSD: 0.0486453,
      costUSD: 0.0486453,
      priced: true,
    };
    const storeAfter = ingestQuotaObservation(
      {
        available: true,
        source: 'summary',
        planName: 'Pro',
        tierName: 'Google AI Ultra',
        teamsTier: 'TEAMS_TIER_PRO',
        fetchedAtMs: baseTs + 72_000,
        pools: [{
          label: 'Gemini',
          remainingPct: 100 - 15.689999,
          resetAtMs: reset5h,
          windows: [
            { spanKey: '5h', label: '5h', remainingPct: 100 - 15.689999, resetAtMs: reset5h },
            { spanKey: '7d', label: '7d', remainingPct: 74.975677, resetAtMs: reset7d },
          ],
        }],
      },
      { summaries: [{ latestTsMs: baseTs + 66_000, recentCalls: [call] }] },
      { fitPath, nowMs: baseTs + 72_000 },
    );

    const gemPs = storeAfter.pools['pro:google ai ultra:teams_tier_pro|gemini'];
    const lastDelta = gemPs.samples[gemPs.samples.length - 1];
    // Recorded du5 is exact 0.097291% (NOT 0.381958%!)
    assert.ok(Math.abs(lastDelta.du5 - 0.097291) < 1e-5, `expected exact 0.097291%, got ${lastDelta.du5}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reconcilePoolSamplesPricing and FAMILY_CLASSIFIER_VERSION heal misfiled Orchestrator (Neon) samples and Neon nominal flags', () => {
  const sigNow = getCurrentPricingSig();
  const baseTs = 1_840_000_000_000;
  const allCalls: any[] = [];
  const samples: any[] = [];

  for (let i = 0; i < 6; i++) {
    const t0 = baseTs + i * 60_000;
    const t1 = t0 + 40_000;
    const callTs = t0 + 20_000;
    const orchIn = 40_000 + i * 5_000;
    const orchCa = 100_000;
    const orchOut = 2_000;
    const neonIn = 20_000 + i * 3_000;
    const neonCa = 50_000;
    const neonOut = 1_000;

    // True Neon cost: ($3*in + $0.15*cache + $15*out)/1e6, 1x on $150 pool
    const trueOrchUSD = (orchIn * 3 + orchCa * 0.15 + orchOut * 15) / 1e6;
    const trueNeonUSD = (neonIn * 3 + neonCa * 0.15 + neonOut * 15) / 1e6;
    const du5 = ((trueOrchUSD + trueNeonUSD) / 150) * 100;

    allCalls.push(
      {
        ts: callTs,
        genUncertainStartTs: callTs,
        poolKey: 'gemini',
        modelId: 'gemini-pro-orchestrator-neon',
        modelDisplay: 'Orchestrator (Neon)',
        model: 'gemini-pro-orchestrator-neon',
        newInput: orchIn,
        cachedInput: orchCa,
        outputTokens: orchOut,
        costUSD: trueOrchUSD,
        priced: true,
      },
      {
        ts: callTs + 5000,
        genUncertainStartTs: callTs + 5000,
        poolKey: 'gemini',
        modelId: 'gemini-4-neon',
        modelDisplay: 'Gemini 4 Neon (High)',
        model: 'gemini-4-neon',
        newInput: neonIn,
        cachedInput: neonCa,
        outputTokens: neonOut,
        costUSD: trueNeonUSD,
        priced: true,
      },
    );

    // Seed pre-fix buggy sample: Orchestrator (Neon) was misfiled as gemini-4-carbon (2/0.1/10)
    // and Gemini 4 Neon (High) fell back to nominal [1.5, 0.1, 7.5] with 'gemini-4-neon' in nominalFamilies!
    const oldCarbonUSD = (orchIn * 2 + orchCa * 0.1 + orchOut * 10) / 1e6;
    const oldNomNeonUSD = (neonIn * 1.5 + neonCa * 0.1 + neonOut * 7.5) / 1e6;
    samples.push({
      t0,
      t1,
      dtSec: 40,
      du5,
      du7: du5 / 4,
      source: '5h_delta',
      boundaryClean: true,
      isShort: true,
      tsMode: 'completed_v2',
      pricingSig: 'old_sig_before_neon',
      byModel: { 'gemini-4-carbon': oldCarbonUSD, 'gemini-4-neon': oldNomNeonUSD },
      byModelTokens: {
        'gemini-4-carbon': [orchIn / 1e6, orchCa / 1e6, orchOut / 1e6],
        'gemini-4-neon': [neonIn / 1e6, neonCa / 1e6, neonOut / 1e6],
      },
      callCount: 2,
      totalBaseUSD: oldCarbonUSD + oldNomNeonUSD,
      nominalFamilies: ['gemini-4-neon'],
    });
  }

  // Also include a clean empty external-burn sample (must be preserved, not dropped!)
  samples.push({
    t0: baseTs + 6 * 60_000,
    t1: baseTs + 6 * 60_000 + 30_000,
    dtSec: 30,
    du5: 1.0,
    du7: 0.25,
    source: '7d_scaled',
    boundaryClean: true,
    isShort: true,
    tsMode: 'completed_v2',
    pricingSig: 'old_sig_before_neon',
    byModel: {},
    byModelTokens: {},
    callCount: 0,
    totalBaseUSD: 0,
    nominalFamilies: [],
  });

  const ps = { gamma: 4.0, pricingSig: 'old_sig_before_neon', samples };

  // 1) Token-only reconcile (cold loadQuotaFitStore, allCalls: []): updates pricingSig and clears nominalFamilies,
  //    preserves empty external-burn sample, and leaves familyVersion unbumped so DB re-agg runs next!
  const changedCold = reconcilePoolSamplesPricing(ps, {
    currentSig: sigNow,
    allCalls: [],
    earliestCallTs: Infinity,
    poolKey: 'gemini',
  });
  assert.equal(changedCold, true);
  assert.equal(ps.samples.length, 7);
  assert.equal(ps.pricingSig, sigNow);
  assert.equal(ps.samples[0].pricingSig, sigNow);
  assert.deepEqual(ps.samples[0].nominalFamilies, []);
  assert.equal(ps.samples[0].familyVersion, undefined);
  assert.equal(ps.samples[6].pricingSig, sigNow);

  // Calling token-only reconcile again when pricingSig matches and allCalls is empty must be a no-op!
  assert.equal(
    reconcilePoolSamplesPricing(ps, { currentSig: sigNow, allCalls: [], earliestCallTs: Infinity, poolKey: 'gemini' }),
    false,
  );

  // 2) Full reconcile with raw allCalls: moves Orchestrator (Neon) tokens out of gemini-4-carbon into gemini-4-neon!
  const changedDb = reconcilePoolSamplesPricing(ps, {
    currentSig: sigNow,
    allCalls,
    earliestCallTs: baseTs,
    poolKey: 'gemini',
  });
  assert.equal(changedDb, true);
  assert.equal(ps.samples.length, 7);
  for (let i = 0; i < 6; i++) {
    assert.equal(ps.samples[i].familyVersion, FAMILY_CLASSIFIER_VERSION);
    assert.equal(ps.samples[i].byModel['gemini-4-carbon'], undefined);
    assert.equal(ps.samples[i].byModelTokens['gemini-4-carbon'], undefined);
    assert.ok(ps.samples[i].byModel['gemini-4-neon'] > 0);
    assert.deepEqual(ps.samples[i].nominalFamilies, []);
  }
  assert.equal(ps.samples[6].familyVersion, FAMILY_CLASSIFIER_VERSION);
  assert.equal(ps.samples[6].callCount, 0);

  // Second DB reconcile must be strictly idempotent
  assert.equal(
    reconcilePoolSamplesPricing(ps, { currentSig: sigNow, allCalls, earliestCallTs: baseTs, poolKey: 'gemini' }),
    false,
  );

  const fit = solvePoolFitModel(ps, 'gemini')!;
  assert.equal(fit.quality, 'high');
  assert.equal(fit.driftWarning, false);
  assert.ok(Math.abs((fit.full5hUSD ?? 0) - 150) < 0.5, `expected full5hUSD ~150, got ${fit.full5hUSD}`);
  assert.ok(Math.abs(fit.models['gemini-4-neon'].k - 1.0) < 0.01);
  assert.equal(fit.models['gemini-4-carbon'], undefined);
});

test('regime-shift detection adapts 5x Ultra ($150) -> 20x Ultra ($600) despite spikes, handles multi-shift, and rejects random/reverting spikes', () => {
  const makeSample = (idx: number, cap5h: number, gamma = 4.0, fam = 'gemini-4-neon', spikeMult = 1.0) => {
    const usd = 0.06 + (idx % 5) * 0.03;
    const du5 = (usd / cap5h) * 100 * spikeMult;
    return {
      t0: 1_900_000_000_000 + idx * 30_000,
      t1: 1_900_000_000_000 + idx * 30_000 + 20_000,
      dtSec: 20,
      du5,
      du7: du5 / gamma,
      source: '5h_delta',
      boundaryClean: true,
      isShort: true,
      tsMode: 'completed_v2',
      pricingSig: getCurrentPricingSig(),
      byModel: { [fam]: usd },
      byModelTokens: { [fam]: [usd / 6, 0, usd / 30] },
      callCount: 1,
      totalBaseUSD: usd,
      nominalFamilies: [],
    };
  };

  // 1) 40 samples at $150 (5x Ultra) followed by 6 clean $600 (20x Ultra) samples + 1 mid-tail external-burn spike
  const shiftSamples = [
    ...Array.from({ length: 40 }, (_, i) => makeSample(i, 150, 4.0)),
    makeSample(40, 600, 4.0),
    makeSample(41, 600, 4.0),
    makeSample(42, 600, 4.0),
    makeSample(43, 600, 4.0),
    makeSample(44, 600, 4.0, 'gemini-4-neon', 80.0), // huge external-burn spike in the middle of the new regime
    makeSample(45, 600, 4.0),
    makeSample(46, 600, 4.0),
  ];
  const shiftFit = solvePoolFitModel({ gamma: 4.0, samples: shiftSamples }, 'gemini')!;
  assert.ok(Math.abs((shiftFit.full5hUSD ?? 0) - 600) < 1.0, `expected ~$600 after 5x->20x shift, got ${shiftFit.full5hUSD}`);
  assert.ok(Math.abs((shiftFit.full7dUSD ?? 0) - 2400) < 4.0, `expected ~$2400 7d cap, got ${shiftFit.full7dUSD}`);
  assert.equal(shiftFit.quality, 'high');
  assert.equal(shiftFit.driftWarning, false);
  assert.equal(shiftFit.regimeStartMs, shiftSamples[40].t0);

  // 2) Multi-regime shift ($30 Pro -> $150 Ultra 5x -> $600 Ultra 20x) must lock onto $600, not $150
  const multiSamples = [
    ...Array.from({ length: 12 }, (_, i) => makeSample(i, 30, 3.5)),
    ...Array.from({ length: 12 }, (_, i) => makeSample(12 + i, 150, 4.0)),
    ...Array.from({ length: 6 }, (_, i) => makeSample(24 + i, 600, 4.0)),
  ];
  const multiFit = solvePoolFitModel({ gamma: 3.5, samples: multiSamples }, 'gemini')!;
  assert.ok(Math.abs((multiFit.full5hUSD ?? 0) - 600) < 1.0, `expected ~$600 on multi-shift, got ${multiFit.full5hUSD}`);
  assert.ok(Math.abs((multiFit.gamma ?? 0) - 4.0) < 0.05, `expected gamma ~4.0 from active regime, got ${multiFit.gamma}`);
  assert.equal(multiFit.regimeStartMs, multiSamples[24].t0);

  // 3) Random external-burn spikes or spikes that revert to $150 must NOT trigger a false regime shift
  const noisySpikes = [
    ...Array.from({ length: 20 }, (_, i) => makeSample(i, 150, 4.0)),
    makeSample(20, 150, 4.0, 'gemini-4-neon', 2.2),
    makeSample(21, 150, 4.0, 'gemini-4-neon', 4.7),
    makeSample(22, 150, 4.0, 'gemini-4-neon', 1.6),
  ];
  const noisyFit = solvePoolFitModel({ gamma: 4.0, samples: noisySpikes }, 'gemini')!;
  assert.ok(Math.abs((noisyFit.full5hUSD ?? 0) - 150) < 1.0, `random spikes must keep $150, got ${noisyFit.full5hUSD}`);
  assert.equal(noisyFit.regimeStartMs, undefined);

  const reverting = [
    ...Array.from({ length: 20 }, (_, i) => makeSample(i, 150, 4.0)),
    makeSample(20, 600, 4.0),
    makeSample(21, 600, 4.0),
    makeSample(22, 600, 4.0),
    makeSample(23, 150, 4.0), // reverts to old regime
  ];
  const revertFit = solvePoolFitModel({ gamma: 4.0, samples: reverting }, 'gemini')!;
  assert.ok(Math.abs((revertFit.full5hUSD ?? 0) - 150) < 1.0, `reverting tail must keep $150, got ${revertFit.full5hUSD}`);
  assert.equal(revertFit.regimeStartMs, undefined);
});

test('buildAccountTierKey isolates distinct accounts on identical tier names without storing raw email PII', () => {
  const baseQuota = { planName: 'Pro', tierName: 'Google AI Ultra', teamsTier: 'TEAMS_TIER_PRO' };
  const legacyKey = buildAccountTierKey(baseQuota);
  assert.equal(legacyKey, 'pro:google ai ultra:teams_tier_pro');

  const keyA = buildAccountTierKey({ ...baseQuota, email: 'alice@example.com' });
  const keyB = buildAccountTierKey({ ...baseQuota, email: 'bob@example.com' });
  const keyAUpper = buildAccountTierKey({ ...baseQuota, email: '  ALICE@EXAMPLE.COM ' });

  assert.notEqual(keyA, keyB);
  assert.equal(keyA, keyAUpper);
  assert.ok(keyA.startsWith('acct:'));
  assert.ok(!keyA.includes('alice'));
  assert.ok(keyA.endsWith(':pro:google ai ultra:teams_tier_pro'));
});

test('retroactive t0 boundary check flags concurrent in-flight calls straddling prev.fetchedAtMs as boundaryClean=false', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-t0-straddle-'));
  const fitPath = join(dir, 'quota-model-fit.json');
  try {
    const t0 = 1_910_000_000_000;
    const t1 = t0 + 18_000;
    const reset5h = t0 + 4 * 3_600_000;
    const reset7d = t0 + 6 * 24 * 3_600_000;
    const makeQ = (ts: number, u5: number, u7: number) => ({
      available: true,
      planName: 'Pro',
      tierName: 'Google AI Ultra',
      teamsTier: 'TEAMS_TIER_PRO',
      email: 'swarm@example.com',
      source: 'summary',
      reqStartedAtMs: ts - 200,
      fetchedAtMs: ts,
      pools: [
        {
          label: 'Gemini',
          remainingPct: 100 - u5,
          resetAtMs: reset5h,
          windows: [
            { spanKey: '5h', label: '5h', remainingPct: 100 - u5, resetAtMs: reset5h },
            { spanKey: '7d', label: '7d', remainingPct: 100 - u7, resetAtMs: reset7d },
          ],
        },
      ],
    });

    // At t0, the straddling swarm worker call has started (t0 - 11s) but has NOT completed yet,
    // so it is not in recentCalls at t0 and prev.boundaryClean is initially true.
    ingestQuotaObservation(makeQ(t0, 1.0, 0.25), { summaries: [{ latestTsMs: t0, recentCalls: [] }] }, { fitPath, nowMs: t0 });

    // At t1, two calls have completed in (t0, t1]:
    // 1) A clean call (t0 + 4s -> t0 + 12s) whose cost ($0.0622) matches du5 (0.01037% on $600 cap)
    // 2) A straddling swarm worker call (started t0 - 11s -> finished t0 + 3s) whose quota was already deducted before t0!
    const cleanCall = {
      ...makeGeminiCall(t0 + 12_000, 'gemini-4-neon', 10_000, 100_000, 1_000),
      genUncertainStartTs: t0 + 4_000,
    };
    const straddlingCall = {
      ...makeGeminiCall(t0 + 3_000, 'gemini-4-neon', 10_000, 100_000, 1_000),
      genUncertainStartTs: t0 - 11_000,
    };
    const du5 = (cleanCall.costUSD / 600) * 100;
    const store = ingestQuotaObservation(
      makeQ(t1, 1.0 + du5, 0.25 + du5 / 4),
      { summaries: [{ latestTsMs: t1, recentCalls: [straddlingCall, cleanCall] }] },
      { fitPath, nowMs: t1 },
    );

    const poolKey = `${buildAccountTierKey({ planName: 'Pro', tierName: 'Google AI Ultra', teamsTier: 'TEAMS_TIER_PRO', email: 'swarm@example.com' })}|gemini`;
    const samples = store.pools[poolKey]?.samples || [];
    const deltaSample = samples.find((s) => s.source === '5h_delta');
    assert.ok(deltaSample, 'expected a 5h_delta sample');
    assert.equal(deltaSample.boundaryClean, false, 'call straddling t0 must retroactively mark boundaryClean=false');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('source isolation (app vs cli) and inFlightCount gate protect IDE quota calibration', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-source-inflight-'));
  const fitPath = join(dir, 'quota-model-fit.json');
  try {
    const t0 = 1_920_000_000_000;
    const reset5h = t0 + 4 * 3_600_000;
    const reset7d = t0 + 6 * 24 * 3_600_000;
    const makeQ = (ts: number, u5: number, u7: number) => ({
      available: true,
      planName: 'Pro',
      tierName: 'Google AI Ultra',
      teamsTier: 'TEAMS_TIER_PRO',
      email: 'source-test@example.com',
      source: 'summary',
      reqStartedAtMs: ts - 100,
      fetchedAtMs: ts,
      pools: [
        {
          label: 'Gemini',
          remainingPct: 100 - u5,
          resetAtMs: reset5h,
          windows: [
            { spanKey: '5h', label: '5h', remainingPct: 100 - u5, resetAtMs: reset5h },
            { spanKey: '7d', label: '7d', remainingPct: 100 - u7, resetAtMs: reset7d },
          ],
        },
      ],
    });
    const poolKey = `${buildAccountTierKey({ planName: 'Pro', tierName: 'Google AI Ultra', teamsTier: 'TEAMS_TIER_PRO', email: 'source-test@example.com' })}|gemini`;

    // 1) Baseline snapshot at t0
    ingestQuotaObservation(makeQ(t0, 2.0, 0.5), { summaries: [], inFlightCount: 0 }, { fitPath, nowMs: t0 });

    // 2) CLI-only call (e.g., gcloud ADC) completes with du5 = 0: must NOT hold lastSnap open or push a sample
    const cliCall = { ...makeGeminiCall(t0 + 10_000, 'gemini-4-neon', 20_000, 100_000, 2_000), source: 'cli' };
    const sAfterCli = ingestQuotaObservation(
      makeQ(t0 + 20_000, 2.0, 0.5),
      { summaries: [{ latestTsMs: t0 + 10_000, recentCalls: [cliCall] }], inFlightCount: 0 },
      { fitPath, nowMs: t0 + 20_000 },
    );
    assert.equal(sAfterCli.pools[poolKey].lastSnap?.fetchedAtMs, t0 + 20_000, 'CLI-only unbilled call must advance lastSnap');
    assert.equal(sAfterCli.pools[poolKey].samples.length, 0, 'CLI-only du5=0 must not create a sample');

    // 3) Mixed app + cli interval with positive du5: must mark boundaryClean = false so CLI cannot bias IDE fit
    const appCall = { ...makeGeminiCall(t0 + 30_000, 'gemini-4-neon', 20_000, 100_000, 2_000), source: 'app' };
    const cliCall2 = { ...makeGeminiCall(t0 + 32_000, 'gemini-4-neon', 20_000, 100_000, 2_000), source: 'cli' };
    const du5Mixed = (appCall.costUSD / 600) * 100;
    const sAfterMixed = ingestQuotaObservation(
      makeQ(t0 + 40_000, 2.0 + du5Mixed, 0.5 + du5Mixed / 4),
      { summaries: [{ latestTsMs: t0 + 32_000, recentCalls: [cliCall, appCall, cliCall2] }], inFlightCount: 0 },
      { fitPath, nowMs: t0 + 40_000 },
    );
    const mixedSample = sAfterMixed.pools[poolKey].samples[sAfterMixed.pools[poolKey].samples.length - 1];
    assert.ok(mixedSample, 'mixed interval should be recorded for auditability');
    assert.equal(mixedSample.boundaryClean, false, 'mixed app+cli interval must be marked boundaryClean=false');
    assert.equal((mixedSample as any).appCallCount, undefined, 'internal appCallCount must not be persisted');
    assert.equal((mixedSample as any).cliCallCount, undefined, 'internal cliCallCount must not be persisted');

    // 4) Pure app interval while another call is in-flight (inFlightCount > 0): must mark boundaryClean = false
    const appCall2 = { ...makeGeminiCall(t0 + 50_000, 'gemini-4-neon', 20_000, 100_000, 2_000), source: 'app' };
    const du5InFlight = (appCall2.costUSD / 600) * 100;
    const sAfterInFlight = ingestQuotaObservation(
      makeQ(t0 + 60_000, 2.0 + du5Mixed + du5InFlight, 0.5 + (du5Mixed + du5InFlight) / 4),
      { summaries: [{ latestTsMs: t0 + 50_000, recentCalls: [cliCall, appCall, cliCall2, appCall2] }], inFlightCount: 1 },
      { fitPath, nowMs: t0 + 60_000 },
    );
    const inFlightSample = sAfterInFlight.pools[poolKey].samples[sAfterInFlight.pools[poolKey].samples.length - 1];
    assert.equal(inFlightSample.boundaryClean, false, 'inFlightCount > 0 must mark boundaryClean=false');
    assert.equal(sAfterInFlight.pools[poolKey].lastSnap?.boundaryClean, false, 'lastSnap captured while in-flight must have boundaryClean=false');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('accountTimeline isolates prior account calls from new account local spend and 5h_boot', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-acct-timeline-'));
  const fitPath = join(dir, 'quota-model-fit.json');
  const calPath = join(dir, 'quota-calibration.json');
  try {
    const t0 = 1_930_000_000_000;
    const reset5h = t0 + 4 * 3_600_000;
    const reset7d = t0 + 6 * 24 * 3_600_000;

    // Account A runs from t0 to t0 + 120s and spends ~$1.00 across 2 calls
    const makeAcctQ = (email: string, ts: number, u5: number, u7: number) => ({
      available: true,
      planName: 'Pro',
      tierName: 'Google AI Ultra',
      teamsTier: 'TEAMS_TIER_PRO',
      email,
      source: 'summary',
      reqStartedAtMs: ts - 100,
      fetchedAtMs: ts,
      pools: [
        {
          label: 'Gemini',
          remainingPct: 100 - u5,
          resetAtMs: reset5h,
          windows: [
            { spanKey: '5h', label: '5h', remainingPct: 100 - u5, resetAtMs: reset5h },
            { spanKey: '7d', label: '7d', remainingPct: 100 - u7, resetAtMs: reset7d },
          ],
        },
      ],
    });

    const callA1 = { ...makeGeminiCall(t0 + 20_000, 'gemini-4-neon', 100_000, 0, 10_000), source: 'app' };
    const callA2 = { ...makeGeminiCall(t0 + 60_000, 'gemini-4-neon', 100_000, 0, 10_000), source: 'app' };
    ingestQuotaObservation(makeAcctQ('acctA@example.com', t0, 1.0, 0.25), { summaries: [] }, { fitPath, nowMs: t0 });
    ingestQuotaObservation(
      makeAcctQ('acctA@example.com', t0 + 120_000, 1.6, 0.4),
      { summaries: [{ latestTsMs: t0 + 60_000, recentCalls: [callA1, callA2] }] },
      { fitPath, nowMs: t0 + 120_000 },
    );

    // User switches IDE login to Account B (20x Ultra, $600 cap) at t0 + 300s and makes 1 small call
    const callB1 = { ...makeGeminiCall(t0 + 360_000, 'gemini-4-neon', 50_000, 0, 5_000), source: 'app' };
    const qB = makeAcctQ('acctB@example.com', t0 + 400_000, (callB1.costUSD / 600) * 100, (callB1.costUSD / 2400) * 100);
    const graphB = { summaries: [{ latestTsMs: t0 + 360_000, recentCalls: [callA1, callA2, callB1] }] };

    const storeB = ingestQuotaObservation(qB, graphB, { fitPath, nowMs: t0 + 400_000 });
    const acctBId = resolveAccountId(qB);
    assert.equal(isCallOwnedByOtherAccount(storeB, acctBId, callA1.ts, 'app'), true);
    assert.equal(isCallOwnedByOtherAccount(storeB, acctBId, callB1.ts, 'app'), false);

    // Account B's 5h_boot sample must contain ONLY callB1, NOT Account A's calls!
    const poolKeyB = `${buildAccountTierKey(qB)}|gemini`;
    const bootB = storeB.pools[poolKeyB]?.samples?.[0];
    assert.ok(bootB, 'expected 5h_boot for Account B');
    assert.equal(bootB.callCount, 1, 'Account B 5h_boot must exclude Account A calls');
    assert.ok(Math.abs(bootB.totalBaseUSD - callB1.costUSD) < 1e-6);

    // Budget estimator local spend for Account B must also exclude Account A's calls,
    // and must NOT write into legacy quota-calibration.json when ps.fit exists!
    const outB = attachQuotaBudgetEstimates(qB, graphB, { fitPath, calibrationPath: calPath, nowMs: t0 + 400_000 });
    const w5B = outB.pools[0].windows.find((w: any) => w.spanKey === '5h') as any;
    assert.ok(Math.abs((w5B.estSpentUSD ?? 0) - callB1.costUSD) < 1e-6, `expected estSpentUSD=${callB1.costUSD}, got ${w5B.estSpentUSD}`);
    assert.equal(existsSync(calPath), false, 'legacy quota-calibration.json must not be written when quota-model-fit.json tracks the pool');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('consensus-cluster solver and symmetric holdout filter recover $600 despite 35% bidirectional early contamination', () => {
  const sig = getCurrentPricingSig();
  const baseTs = 1_940_000_000_000;
  const makeS = (idx: number, usd: number, rateMult: number) => {
    const du5 = ((usd / 600) * 100) * rateMult;
    return {
      t0: baseTs + idx * 30_000,
      t1: baseTs + idx * 30_000 + 20_000,
      dtSec: 20,
      du5,
      du7: du5 / 4,
      source: '5h_delta',
      boundaryClean: true,
      isShort: true,
      tsMode: 'completed_v2',
      pricingSig: sig,
      byModel: { 'gemini-4-neon': usd },
      byModelTokens: { 'gemini-4-neon': [usd / 6, 0, usd / 30] },
      callCount: 1,
      totalBaseUSD: usd,
      nominalFamilies: [],
    };
  };

  // 14 samples: 9 clean at $600 (rateMult=1.0), 3 external-burn spikes (3x..6x), 2 low-du5 straddle anomalies (0.35x, 0.45x)
  // One low-du5 straddle is intentionally placed in the tail holdout slice to verify symmetric holdout rejection.
  const samples = [
    makeS(0, 0.20, 1.0),
    makeS(1, 0.35, 5.2),   // external burn spike
    makeS(2, 0.22, 0.42),  // low-du5 straddle anomaly (would pull cap to ~$1428 if unfiltered)
    makeS(3, 0.18, 1.0),
    makeS(4, 0.40, 3.8),   // external burn spike
    makeS(5, 0.25, 1.0),
    makeS(6, 0.30, 1.0),
    makeS(7, 0.28, 1.0),
    makeS(8, 0.32, 4.4),   // external burn spike
    makeS(9, 0.24, 1.0),
    makeS(10, 0.26, 1.0),
    makeS(11, 0.29, 0.38), // tail holdout low-du5 straddle anomaly
    makeS(12, 0.21, 1.0),
    makeS(13, 0.27, 1.0),
  ];

  const fit = solvePoolFitModel({ gamma: 4.0, samples }, 'gemini')!;
  assert.ok(Math.abs((fit.full5hUSD ?? 0) - 600) < 1.0, `expected consensus ~$600 despite 35% mixed contamination, got ${fit.full5hUSD}`);
  assert.ok(Math.abs((fit.full7dUSD ?? 0) - 2400) < 4.0, `expected ~$2400 7d cap, got ${fit.full7dUSD}`);
  assert.equal(fit.quality, 'high', `expected high quality (symmetric holdout ignores 0.38x straddle), got ${fit.quality} (${(fit.driftReasons || []).join(',')})`);
  assert.equal(fit.driftWarning, false);
});

test('log-space IRLS and dirty-regime guard recover Ultra 20x ($600/$2400) under >80% concurrent multi-agent contamination', () => {
  const sig = getCurrentPricingSig();
  const baseTs = 1_950_000_000_000;
  const makeDirty = (idx: number, neonUsd: number, hydroUsd: number, rateMult: number, calls = 4) => {
    const totalUsd = neonUsd + hydroUsd;
    const du5 = ((totalUsd / 600) * 100) * rateMult;
    const byModel: Record<string, number> = {};
    const byModelTokens: Record<string, [number, number, number]> = {};
    if (neonUsd > 0) {
      byModel['gemini-4-neon'] = neonUsd;
      byModelTokens['gemini-4-neon'] = [neonUsd / 6, 0, neonUsd / 30];
    }
    if (hydroUsd > 0) {
      byModel['gemini-4-hydrogen'] = hydroUsd;
      byModelTokens['gemini-4-hydrogen'] = [hydroUsd / 3, 0, hydroUsd / 15];
    }
    return {
      t0: baseTs + idx * 30_000,
      t1: baseTs + idx * 30_000 + 25_000,
      dtSec: 25,
      du5,
      du7: du5 / 4,
      source: '5h_delta' as const,
      boundaryClean: false,
      isShort: true,
      tsMode: 'completed_v2' as const,
      pricingSig: sig,
      byModel,
      byModelTokens,
      callCount: calls,
      totalBaseUSD: totalUsd,
      nominalFamilies: [],
    };
  };

  // Build 120 dirty (boundaryClean=false) samples mimicking heavy multi-tab/swarm Ultra 20x usage:
  // - 20 exact $600 samples scattered across the series (17% clean signal, 83% contaminated!)
  // - Heavy downward-lagged high-spend straddles (huge x=$2.60 with tiny du5=0.008%, 0.02x..0.5x)
  // - Heavy upward external-burn spikes (2x..20x)
  // - Dirty concurrent browser-subagent hydrogen bursts (~0.5x)
  // - 6 consecutive dirty tail straddles at ~0.26x ($2300 implied) that must NOT trigger a false regime shift
  const samples: any[] = [];
  const exactIndices = new Set([1, 5, 9, 13, 18, 22, 27, 33, 39, 44, 51, 57, 63, 69, 75, 81, 88, 95, 102, 109]);
  for (let i = 0; i < 114; i++) {
    if (exactIndices.has(i)) {
      samples.push(makeDirty(i, 0.05 + (i % 5) * 0.04, 0, 1.0, 2));
    } else if (i % 7 === 0) {
      // Extreme high-leverage downward straddle ($2.62 local spend, tiny du5)
      samples.push(makeDirty(i, 2.62, 0, 0.018, 20));
    } else if (i % 5 === 0) {
      // External burn spike
      samples.push(makeDirty(i, 0.15, 0, 6.5, 4));
    } else if (i % 6 === 0) {
      // Dirty concurrent browser-subagent hydrogen bursts (scattered straddle lags & late flushes)
      const hydroMults = [0.28, 0.49, 0.53, 0.15, 9.8, 0.41, 0.77, 14.5];
      samples.push(makeDirty(i, 0, 0.16, hydroMults[(i / 6) % hydroMults.length], 6));
    } else if (i % 3 === 0) {
      // Moderate concurrent lag (dispersed across 0.28x..0.85x)
      const lagMult = 0.28 + ((i * 37) % 58) / 100;
      samples.push(makeDirty(i, 0.75, 0.15, lagMult, 14));
    } else {
      // Dispersed bidirectional noise (external burn 1.18x..5.2x and straddle lag 0.22x..0.86x)
      const noiseMult = i % 2 === 0
        ? 1.18 + ((i * 53) % 400) / 100
        : 0.22 + ((i * 41) % 65) / 100;
      samples.push(makeDirty(i, 0.42, 0, noiseMult, 8));
    }
  }
  // 6 consecutive dirty tail straddles at ~0.26x (~$2,300 implied)
  for (let k = 0; k < 6; k++) {
    samples.push(makeDirty(114 + k, 0.55, 0.12, 0.26, 12));
  }

  // Must be phase-invariant across all 4 holdout modulo alignments!
  for (let shift = 0; shift < 4; shift++) {
    const fit = solvePoolFitModel({ gamma: 4.0, samples: samples.slice(shift) }, 'gemini')!;
    assert.ok(
      Math.abs((fit.full5hUSD ?? 0) - 600) < 1.5,
      `shift=${shift}: expected full5hUSD ~$600 despite 83% contamination, got ${fit.full5hUSD}`,
    );
    assert.ok(
      Math.abs((fit.full7dUSD ?? 0) - 2400) < 6.0,
      `shift=${shift}: expected full7dUSD ~$2400, got ${fit.full7dUSD}`,
    );
    assert.equal(
      fit.quality,
      'high',
      `shift=${shift}: expected high quality via consensus inliers, got ${fit.quality} (${(fit.driftReasons || []).join(',')})`,
    );
    assert.equal(fit.driftWarning, false, `shift=${shift}: unexpected driftWarning ${(fit.driftReasons || []).join(',')}`);
    assert.equal(fit.regimeStartMs, undefined, `shift=${shift}: dirty tail straddles must not trigger regime shift`);
    assert.equal(fit.models['gemini-4-hydrogen'].source, 'prior', `shift=${shift}: outlier-only hydrogen must stay prior-anchored`);
    assert.ok(Math.abs(fit.models['gemini-4-hydrogen'].k - 1.0) < 0.02);
  }

  // Verify attachQuotaBudgetEstimates uses $600/$2400 (high confidence) and isolates remote burn
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-ultra20x-noisy-'));
  const fitPath = join(dir, 'quota-model-fit.json');
  const calPath = join(dir, 'quota-calibration.json');
  try {
    const nowMs = baseTs + 125 * 30_000;
    const reset5h = nowMs + 3 * 3_600_000;
    const reset7d = nowMs + 6 * 24 * 3_600_000;
    const acctQuota = {
      available: true,
      planName: 'Pro',
      tierName: 'Google AI Ultra',
      teamsTier: 'TEAMS_TIER_PRO',
      email: 'ultra20x@example.com',
      source: 'summary',
      reqStartedAtMs: nowMs - 100,
      fetchedAtMs: nowMs,
      pools: [{
        label: 'Gemini',
        remainingPct: 91.0, // 9% used = $54 at $600/5h
        resetAtMs: reset5h,
        windows: [
          { spanKey: '5h', label: '5h', remainingPct: 91.0, resetAtMs: reset5h },
          { spanKey: '7d', label: '7d', remainingPct: 96.5, resetAtMs: reset7d }, // 3.5% used = $84 at $2400/7d
        ],
      }],
    };
    const poolKey = `${buildAccountTierKey(acctQuota)}|gemini`;
    const seededPs: any = { gamma: 4.0, gammaHistory: [4.0, 4.0, 4.0], lastSnap: null, samples, fit: null, pricingSig: sig };
    solvePoolFitModel(seededPs, 'gemini');
    writeFileSync(fitPath, JSON.stringify({ version: 1, pools: { [poolKey]: seededPs } }), 'utf8');

    // Local spend in current 5h window = $20 -> remote burn should be ~$34 on 5h and ~$64 on 7d
    const localCall = { ...makeGeminiCall(nowMs - 60_000, 'gemini-4-neon', 5_000_000, 0, 333_333), source: 'app' };
    const out = attachQuotaBudgetEstimates(
      acctQuota,
      { summaries: [{ latestTsMs: nowMs - 60_000, recentCalls: [localCall] }] },
      { fitPath, calibrationPath: calPath, nowMs },
    );
    const w5 = out.pools[0].windows.find((w: any) => w.spanKey === '5h') as any;
    const w7 = out.pools[0].windows.find((w: any) => w.spanKey === '7d') as any;
    assert.ok(Math.abs((w5.estFullUSD ?? 0) - 600) < 2.0, `expected 5h estFullUSD ~$600, got ${w5.estFullUSD}`);
    assert.ok(Math.abs((w7.estFullUSD ?? 0) - 2400) < 8.0, `expected 7d estFullUSD ~$2400, got ${w7.estFullUSD}`);
    assert.equal(w5.estConfidence, 'high');
    assert.ok((w5.estRemoteUSD ?? 0) > 25 && (w5.estRemoteUSD ?? 0) < 42, `expected 5h remote burn ~$34, got ${w5.estRemoteUSD}`);
    assert.ok((w7.estRemoteUSD ?? 0) > 55 && (w7.estRemoteUSD ?? 0) < 75, `expected 7d remote burn ~$64, got ${w7.estRemoteUSD}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('selectConsensusGamma, 5h/7d desync boundaryClean guard, and unified hasTrustedPoolFit gate', () => {
  // 1) selectConsensusGamma recovers 4.0 despite heavy out-of-sync 5h/7d ratio noise
  const gammas = [4.0, 4.01, 3.99, 4.0, 1.31, 1.85, 11.4, 4.0, 1.42];
  const gEst = selectConsensusGamma(gammas)!;
  assert.ok(Math.abs(gEst - 4.0) < 0.02, `expected consensus gamma ~4.0, got ${gEst}`);

  // 2) hasTrustedPoolFit unifies high-quality, shortClean, and clean-consensus checks
  assert.equal(hasTrustedPoolFit(null), false);
  assert.equal(hasTrustedPoolFit({ refBeta: 0.167, quality: 'high', driftWarning: false, shortCleanCount: 0, inlierCount: 12, relErrPct: 0.02 } as any), true);
  assert.equal(hasTrustedPoolFit({ refBeta: 0.167, quality: 'provisional', driftWarning: true, shortCleanCount: 0, inlierCount: 12, relErrPct: 0.5 } as any), false);
  assert.equal(hasTrustedPoolFit({ refBeta: 0.167, quality: 'provisional', driftWarning: false, shortCleanCount: 0, inlierCount: 8, relErrPct: 0.8 } as any), true);

  // 3) Server-side 5h/7d desync (du5=+0.95% while du7=0%) must be flagged boundaryClean=false
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-desync-guard-'));
  const fitPath = join(dir, 'quota-model-fit.json');
  try {
    const t0 = 1_960_000_000_000;
    const reset5h = t0 + 4 * 3_600_000;
    const reset7d = t0 + 6 * 24 * 3_600_000;
    const makeQ = (ts: number, u5: number, u7: number) => ({
      available: true,
      planName: 'Pro',
      tierName: 'Google AI Ultra',
      teamsTier: 'TEAMS_TIER_PRO',
      email: 'desync@example.com',
      source: 'summary',
      reqStartedAtMs: ts - 80,
      fetchedAtMs: ts,
      pools: [{
        label: 'Gemini',
        remainingPct: 100 - u5,
        resetAtMs: reset5h,
        windows: [
          { spanKey: '5h', label: '5h', remainingPct: 100 - u5, resetAtMs: reset5h },
          { spanKey: '7d', label: '7d', remainingPct: 100 - u7, resetAtMs: reset7d },
        ],
      }],
    });
    const call1 = { ...makeGeminiCall(t0 + 20_000, 'gemini-4-neon', 50_000, 0, 5_000), source: 'app' };
    const call2 = { ...makeGeminiCall(t0 + 60_000, 'gemini-4-neon', 50_000, 0, 5_000), source: 'app' };
    const du1 = (call1.costUSD / 600) * 100;

    ingestQuotaObservation(makeQ(t0, 1.0, 0.25), { summaries: [] }, { fitPath, nowMs: t0 });
    // Clean synced step establishes gamma = 4.0
    const s1 = ingestQuotaObservation(
      makeQ(t0 + 35_000, 1.0 + du1, 0.25 + du1 / 4),
      { summaries: [{ latestTsMs: t0 + 20_000, recentCalls: [call1] }] },
      { fitPath, nowMs: t0 + 35_000 },
    );
    const poolKey = `${buildAccountTierKey(makeQ(t0, 1.0, 0.25))}|gemini`;
    assert.equal(s1.pools[poolKey].samples[0].boundaryClean, true);

    // Next step: 5h jumps +0.95% while 7d stays +0.00% (server desync!) -> must mark boundaryClean=false
    const s2 = ingestQuotaObservation(
      makeQ(t0 + 80_000, 1.0 + du1 + 0.95, 0.25 + du1 / 4),
      { summaries: [{ latestTsMs: t0 + 60_000, recentCalls: [call1, call2] }] },
      { fitPath, nowMs: t0 + 80_000 },
    );
    const desyncSample = s2.pools[poolKey].samples[s2.pools[poolKey].samples.length - 1];
    assert.equal(desyncSample.boundaryClean, false, '5h/7d desync sample must be marked boundaryClean=false');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('claude_gpt contiguous dirty concurrent burst conserves total burn and merges trailing delayed settlement', () => {
  const sig = getCurrentPricingSig();
  const baseTs = 1_960_000_000_000;

  // 1) Contiguous 7-sample concurrent Opus burst (all boundaryClean=false due to parallel subagents)
  const rawTuples: Array<[number, number, number, number]> = [
    // [dtSec, du5, usd, calls]
    [5.4, 1.0080, 0.1575, 1],
    [15.4, 0.7758, 0.0394, 1],
    [45.0, 1.4755, 0.4010, 6],
    [64.1, 5.2920, 1.0534, 21],
    [52.8, 2.7464, 0.7129, 12],
    [66.6, 3.1813, 0.5352, 8],
    [53.6, 1.0000, 0.1815, 2], // includes +0.5895% trailing delayed settlement
  ];
  let cursor = baseTs;
  const samples = rawTuples.map(([dtSec, du5, usd, calls], idx) => {
    const t0 = cursor;
    const t1 = cursor + Math.round(dtSec * 1000);
    cursor = t1;
    return {
      t0,
      t1,
      dtSec,
      du5,
      du7: du5 / 2,
      source: (idx === 0 ? '5h_anchor' : '5h_delta') as '5h_anchor' | '5h_delta',
      boundaryClean: false,
      isShort: true,
      tsMode: 'completed_v2' as const,
      pricingSig: sig,
      byModel: { 'claude-opus-5-5': usd },
      byModelTokens: { 'claude-opus-5-5': [usd * 0.12, usd * 1.1, usd * 0.015] as [number, number, number] },
      callCount: calls,
      totalBaseUSD: usd,
      nominalFamilies: [],
    };
  });

  const fit = solvePoolFitModel({ gamma: 2.0, samples }, 'claude_gpt')!;
  assert.ok(fit);
  assert.equal(fit.schemaVersion, FIT_SCHEMA_VERSION);
  assert.equal(fit.models['claude-opus-5-5'].mode, 'scalar', 'must not overfit 3-param per_token with 0 clean windows');
  assert.ok(Math.abs((fit.full5hUSD ?? 0) - 19.90) < 0.25, `expected conserved full5hUSD ~$19.90, got ${fit.full5hUSD}`);
  const predTree5h = fit.refBeta * 3.0809;
  assert.ok(Math.abs(predTree5h - 15.48) < 0.15, `expected tree prediction ~15.48%, got ${predTree5h.toFixed(2)}%`);
  assert.ok(Math.abs(fit.models['claude-opus-5-5'].priorRelDiffPct ?? 99) < 2.0, 'Ultra $20 tier should match known claude_gpt cap');
  assert.ok((fit.models['claude-opus-5-5'].betaPlusMinus ?? 99) < 1.5, 'scaled se should shrink betaPlusMinus proportionally');

  // Verify loadQuotaFitStore automatically re-solves stale schemaVersion=5 persisted claude_gpt fits
  const migDir = mkdtempSync(join(tmpdir(), 'agy-hud-schema-v6-'));
  try {
    const migPath = join(migDir, 'quota-model-fit.json');
    const pk = 'acct:test:pro:google ai ultra:teams_tier_pro|claude_gpt';
    writeFileSync(
      migPath,
      JSON.stringify({
        version: 1,
        pools: {
          [pk]: {
            gamma: 2.0,
            gammaHistory: [2.0],
            pricingSig: sig,
            samples,
            fit: { schemaVersion: 5, pricingSig: sig, quality: 'provisional', refBeta: 5.9, full5hUSD: 16.95, models: {} },
          },
        },
      }),
      'utf8',
    );
    const loaded = loadQuotaFitStore(migPath);
    assert.equal(loaded.pools[pk].fit?.schemaVersion, FIT_SCHEMA_VERSION);
    assert.ok(Math.abs((loaded.pools[pk].fit?.full5hUSD ?? 0) - 19.90) < 0.25);
  } finally {
    rmSync(migDir, { recursive: true, force: true });
  }

  // 2) Trailing delayed settlement (callCount=0, dtSec<=120) merges into contiguous under-settled dirty sample
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-delayed-settle-'));
  try {
    const fitPath = join(dir, 'fit.json');
    const t0 = 1_960_100_000_000;
    const reset5h = t0 + 4 * 3_600_000;
    const reset7d = t0 + 6 * 86_400_000;
    const makeClaudeQ = (tsMs: number, u5: number, u7: number) => ({
      available: true,
      planName: 'Pro',
      tierName: 'Google AI Ultra',
      teamsTier: 'TEAMS_TIER_PRO',
      reqStartedAtMs: tsMs - 50,
      fetchedAtMs: tsMs,
      pools: [{
        label: 'Claude / GPT',
        remainingPct: 100 - u5,
        resetAtMs: reset5h,
        windows: [
          { spanKey: '5h', label: '5h', remainingPct: 100 - u5, resetAtMs: reset5h },
          { spanKey: '7d', label: '7d', remainingPct: 100 - u7, resetAtMs: reset7d },
        ],
      }],
    });

    const c1 = computeCallCost('claude-opus-5-5', 'Claude Opus 5.5 (High)', 'claude-opus-5-5', 20_000, 140_000, 3_675, 0);
    // Straddling call (genUncertainStartTs < reqStartedAtMs < ts) makes the sample dirty & under-settled (0.41% for $0.1815)
    const callObj = {
      ts: t0 + 25_000,
      genUncertainStartTs: t0 + 20_000,
      poolKey: 'claude_gpt',
      modelId: 'claude-opus-5-5',
      modelDisplay: 'Claude Opus 5.5 (High)',
      model: 'claude-opus-5-5',
      newInput: 20_000,
      cachedInput: 140_000,
      outputTokens: 3_675,
      costUSD: c1.costUSD,
      priced: true,
      source: 'app',
    };
    ingestQuotaObservation(makeClaudeQ(t0, 14.48, 8.16), { summaries: [] }, { fitPath, nowMs: t0 });
    const afterCall = ingestQuotaObservation(
      makeClaudeQ(t0 + 50_000, 14.89, 8.36),
      { summaries: [{ latestTsMs: t0 + 25_000, recentCalls: [callObj] }] },
      { fitPath, nowMs: t0 + 50_000 },
    );
    const poolKey = `${buildAccountTierKey(makeClaudeQ(t0, 14.48, 8.16))}|claude_gpt`;
    const beforeMerge = afterCall.pools[poolKey].samples[0];
    assert.ok(Math.abs(beforeMerge.du5 - 0.41) < 0.01);

    // 45s later with 0 new calls, server settles trailing +0.59% -> merges into previous contiguous sample
    const afterSettle = ingestQuotaObservation(
      makeClaudeQ(t0 + 95_000, 15.48, 8.65),
      { summaries: [{ latestTsMs: t0 + 25_000, recentCalls: [callObj] }] },
      { fitPath, nowMs: t0 + 95_000 },
    );
    assert.equal(afterSettle.pools[poolKey].samples.length, 1);
    const merged = afterSettle.pools[poolKey].samples[0];
    assert.ok(Math.abs(merged.du5 - 1.00) < 0.01, `expected merged du5 ~1.00%, got ${merged.du5}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sparse or stale boundaryClean samples never hijack a large dirty consensus pool, hasTrustedPoolFit requires agreeing inliers, and summaryFresh=false gates boundaryClean', () => {
  const sig = getCurrentPricingSig();
  const baseTs = 1_970_000_000_000;
  const makeS = (idx: number, usd: number, impliedFull5h: number, boundaryClean: boolean, calls = 5) => {
    const du5 = (usd / impliedFull5h) * 100;
    return {
      t0: baseTs + idx * 60_000,
      t1: baseTs + idx * 60_000 + 50_000,
      dtSec: 50,
      du5,
      du7: du5 / 4,
      source: '5h_delta' as const,
      boundaryClean,
      isShort: true,
      tsMode: 'completed_v2' as const,
      pricingSig: sig,
      byModel: { 'gemini-4-neon': usd },
      byModelTokens: { 'gemini-4-neon': [usd / 6, 0, usd / 30] },
      callCount: calls,
      totalBaseUSD: usd,
      nominalFamilies: [],
    };
  };

  // 1) Real-world regression: 40 dirty short windows (30 exact $600 + 10 concurrent noise)
  //    plus 2 discordant boundaryClean=true stale TTL samples ($967.8 and $177.7).
  const samplesWith2BadClean: any[] = [];
  for (let i = 0; i < 40; i++) {
    const usd = 0.2 + (i % 5) * 0.12;
    const cap = i % 4 === 0 ? 410 + (i % 3) * 45 : 600;
    samplesWith2BadClean.push(makeS(i, usd, cap, false, 6));
  }
  samplesWith2BadClean.splice(15, 0, makeS(100, 0.2245, 967.8, true, 5));
  samplesWith2BadClean.splice(16, 0, makeS(101, 0.0665, 177.7, true, 4));

  for (let shift = 0; shift < 4; shift++) {
    const fit = solvePoolFitModel({ gamma: 4.0, samples: samplesWith2BadClean.slice(shift) }, 'gemini')!;
    assert.ok(
      Math.abs((fit.full5hUSD ?? 0) - 600) < 1.5,
      `shift=${shift}: expected ~$600 despite 2 stale clean samples, got ${fit.full5hUSD}`,
    );
    assert.ok(
      Math.abs((fit.full7dUSD ?? 0) - 2400) < 6.0,
      `shift=${shift}: expected ~$2400 7d cap, got ${fit.full7dUSD}`,
    );
    assert.equal(fit.quality, 'high', `shift=${shift}: expected high quality, got ${fit.quality} (${(fit.driftReasons || []).join(',')})`);
    assert.equal(fit.driftWarning, false, `shift=${shift}: unexpected driftWarning ${(fit.driftReasons || []).join(',')}`);
  }

  // 2) Even 2 agreeing bad clean samples ($178 and $195) amidst 40 dirty $600 consensus samples
  //    must NOT hijack initializeFamilyBetas or IRLS!
  const samplesWith2AgreeingBadClean = samplesWith2BadClean.map((s, idx) => (
    idx === 15 ? makeS(100, 0.12, 178, true, 3) : idx === 16 ? makeS(101, 0.11, 195, true, 3) : s
  ));
  const fit2 = solvePoolFitModel({ gamma: 4.0, samples: samplesWith2AgreeingBadClean }, 'gemini')!;
  assert.ok(Math.abs((fit2.full5hUSD ?? 0) - 600) < 1.5, `expected ~$600 despite 2 agreeing bad clean samples, got ${fit2.full5hUSD}`);
  assert.equal(fit2.quality, 'high');
  assert.equal(fit2.driftWarning, false);

  // 3) 6 scattered discordant legacy clean samples (inlierCount < 4) amidst 40 dirty $600 samples
  //    triggers the secondary consensus fallback to shortAny!
  const samplesWith6DiscordantClean = [...samplesWith2BadClean.filter((s) => !s.boundaryClean)];
  const badCaps = [968, 178, 4700, 38, 1250, 95];
  badCaps.forEach((cap, k) => {
    samplesWith6DiscordantClean.splice(5 + k * 4, 0, makeS(200 + k, 0.15, cap, true, 3));
  });
  const fit6 = solvePoolFitModel({ gamma: 4.0, samples: samplesWith6DiscordantClean }, 'gemini')!;
  assert.ok(Math.abs((fit6.full5hUSD ?? 0) - 600) < 1.5, `expected ~$600 despite 6 scattered stale clean samples, got ${fit6.full5hUSD}`);
  assert.equal(fit6.quality, 'high');
  assert.equal(fit6.driftWarning, false);

  // 4) hasTrustedPoolFit must reject a 2-clean / 1-inlier discordant provisional fit
  assert.equal(
    hasTrustedPoolFit({ refBeta: 0.563, quality: 'provisional', driftWarning: false, shortCleanCount: 2, inlierCount: 1, relErrPct: 8 } as any, 2),
    false,
  );
  assert.equal(
    hasTrustedPoolFit({ refBeta: 0.167, quality: 'provisional', driftWarning: false, shortCleanCount: 2, inlierCount: 2, relErrPct: 1.5 } as any, 2),
    true,
  );

  // 5) Non-forced LS-cached summary (summaryFresh: false) must NEVER be marked boundaryClean=true
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-summary-fresh-'));
  const fitPath = join(dir, 'quota-model-fit.json');
  try {
    const t0 = 1_975_000_000_000;
    const reset5h = t0 + 4 * 3_600_000;
    const reset7d = t0 + 6 * 24 * 3_600_000;
    const makeQ = (ts: number, u5: number, u7: number, summaryFresh: boolean) => ({
      available: true,
      planName: 'Pro',
      tierName: 'Google AI Ultra',
      teamsTier: 'TEAMS_TIER_PRO',
      email: 'fresh@example.com',
      source: 'summary',
      summaryFresh,
      reqStartedAtMs: ts - 80,
      fetchedAtMs: ts,
      pools: [{
        label: 'Gemini',
        remainingPct: 100 - u5,
        resetAtMs: reset5h,
        windows: [
          { spanKey: '5h', label: '5h', remainingPct: 100 - u5, resetAtMs: reset5h },
          { spanKey: '7d', label: '7d', remainingPct: 100 - u7, resetAtMs: reset7d },
        ],
      }],
    });
    const call1 = { ...makeGeminiCall(t0 + 20_000, 'gemini-4-neon', 50_000, 0, 5_000), source: 'app' };
    const du1 = (call1.costUSD / 600) * 100;
    ingestQuotaObservation(makeQ(t0, 1.0, 0.25, true), { summaries: [] }, { fitPath, nowMs: t0 });
    const store = ingestQuotaObservation(
      makeQ(t0 + 40_000, 1.0 + du1, 0.25 + du1 / 4, false),
      { summaries: [{ latestTsMs: t0 + 20_000, recentCalls: [call1] }] },
      { fitPath, nowMs: t0 + 40_000 },
    );
    const poolKey = `${buildAccountTierKey(makeQ(t0, 1.0, 0.25, true))}|gemini`;
    const sample = store.pools[poolKey].samples[0];
    assert.ok(sample);
    assert.equal(sample.boundaryClean, false, 'summaryFresh=false must mark sample boundaryClean=false');
    assert.equal(store.pools[poolKey].lastSnap?.boundaryClean, false, 'summaryFresh=false must mark lastSnap.boundaryClean=false');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sharp-core consensus, asymmetric regime guard, and dual-candidate selection resist >80% remote burn while preserving genuine upward shifts', () => {
  const sig = getCurrentPricingSig();
  const baseTs = 1_980_000_000_000;
  const makeS = (idx: number, usd: number, beta: number, boundaryClean: boolean, calls = 1) => {
    const du5 = usd * beta;
    return {
      t0: baseTs + idx * 20_000,
      t1: baseTs + idx * 20_000 + 16_000,
      dtSec: 16,
      du5,
      du7: du5 / 4,
      source: '5h_delta' as const,
      boundaryClean,
      isShort: true,
      tsMode: 'completed_v2' as const,
      pricingSig: sig,
      byModel: { 'gemini-4-neon': usd },
      byModelTokens: { 'gemini-4-neon': [usd / 6, 0, usd / 30] },
      callCount: calls,
      totalBaseUSD: usd,
      nominalFamilies: [],
    };
  };

  // 1) Pure boundaryClean pool with >80% remote burn including a 6-sample smeared coincidence around beta~0.54 ($741.4 7d)
  //    plus 5 consecutive scattered remote-burn tail spikes (0.62..1.58). Sharp-core consensus + asymmetric upward regime guard
  //    + one-sided clean OOS guard must recover $600/$2400 (high, no drift, no false regime shift).
  const smeared54 = [0.509, 0.518, 0.531, 0.539, 0.552, 0.566];
  const scatteredRemote = [
    0.22, 0.28, 0.34, 0.39, 0.41, 0.45, 0.68, 0.75, 0.88, 0.96,
    1.15, 1.32, 1.75, 2.1, 2.8, 0.25, 0.31, 0.42, 0.61, 0.79,
    0.92, 1.08, 1.45, 0.26, 0.37, 0.48, 0.72, 0.85, 1.19, 0.29,
    0.36, 0.44, 0.65, 0.82,
  ];
  const cleanContam: any[] = [];
  let seq = 0;
  for (let i = 0; i < 45; i++) {
    const usd = 0.05 + (i % 5) * 0.03;
    if (i % 5 === 0) {
      cleanContam.push(makeS(seq++, usd, 100 / 600 + ((i % 3) - 1) * 0.0001, true, 2));
    } else if (i % 6 === 1 && smeared54.length > 0) {
      cleanContam.push(makeS(seq++, usd, smeared54.shift()!, true, 1));
    } else {
      cleanContam.push(makeS(seq++, usd, scatteredRemote[i % scatteredRemote.length], true, 1));
    }
  }
  for (const b of smeared54) cleanContam.push(makeS(seq++, 0.06, b, true, 1));
  cleanContam.push(makeS(seq++, 0.08, 100 / 600, true, 1));
  cleanContam.push(makeS(seq++, 0.07, 100 / 600, true, 1));
  for (const tailB of [1.04, 1.105, 1.586, 0.626, 0.866]) {
    cleanContam.push(makeS(seq++, 0.04, tailB, true, 1));
  }

  const fitCleanOnly = solvePoolFitModel({ gamma: 4.0, pricingSig: sig, samples: cleanContam }, 'gemini')!;
  assert.ok(Math.abs((fitCleanOnly.full5hUSD ?? 0) - 600) < 2.0, `expected ~$600 despite 80% remote burn, got ${fitCleanOnly.full5hUSD}`);
  assert.ok(Math.abs((fitCleanOnly.full7dUSD ?? 0) - 2400) < 8.0, `expected ~$2400 7d cap, got ${fitCleanOnly.full7dUSD}`);
  assert.equal(fitCleanOnly.quality, 'high', `expected high quality, got ${fitCleanOnly.quality} (${(fitCleanOnly.driftReasons || []).join(',')})`);
  assert.equal(fitCleanOnly.driftWarning, false);
  assert.equal(fitCleanOnly.regimeStartMs, undefined);

  // 2) Mixed pool where shortClean has 85% remote burn and fails high quality, while shortAny has 36 exact $600 samples:
  //    dual-candidate selection must promote shortAny even when shortClean has >=6 samples and noisy inlierCount >= 4.
  const mixedSamples: any[] = [];
  for (let i = 0; i < 60; i++) {
    const usd = 0.06 + (i % 4) * 0.04;
    if (i < 12) {
      const beta = i < 2 ? 100 / 600 : 0.51 + (i % 5) * 0.015;
      mixedSamples.push(makeS(i, usd, beta, true, 1));
    } else {
      const beta = i % 4 === 0 ? 0.75 + (i % 3) * 0.3 : 100 / 600;
      mixedSamples.push(makeS(i, usd, beta, false, 2));
    }
  }
  const fitMixed = solvePoolFitModel({ gamma: 4.0, pricingSig: sig, samples: mixedSamples }, 'gemini')!;
  assert.ok(Math.abs((fitMixed.full5hUSD ?? 0) - 600) < 2.0, `expected ~$600 via shortAny promotion, got ${fitMixed.full5hUSD}`);
  assert.equal(fitMixed.quality, 'high');
  assert.equal(fitMixed.driftWarning, false);

  // 3) Genuine upward regime shift ($600 20x -> $150 5x tier downgrade) with tight new tail MUST still trigger
  //    and supersede a prior lastVerifiedFit at $600!
  const downgradeSamples = [
    ...Array.from({ length: 24 }, (_, i) => makeS(i, 0.08 + (i % 3) * 0.02, 100 / 600, true, 1)),
    ...Array.from({ length: 8 }, (_, i) => makeS(24 + i, 0.08 + (i % 3) * 0.02, 100 / 150, true, 1)),
  ];
  const psDowngrade: any = { gamma: 4.0, pricingSig: sig, samples: downgradeSamples.slice(0, 24) };
  const beforeDown = solvePoolFitModel(psDowngrade, 'gemini')!;
  assert.ok(Math.abs((beforeDown.full5hUSD ?? 0) - 600) < 1.0);
  assert.ok(psDowngrade.lastVerifiedFit && Math.abs((psDowngrade.lastVerifiedFit.full5hUSD ?? 0) - 600) < 1.0);

  psDowngrade.samples = downgradeSamples;
  const afterDown = solvePoolFitModel(psDowngrade, 'gemini')!;
  assert.ok(Math.abs((afterDown.full5hUSD ?? 0) - 150) < 1.0, `expected genuine $600->$150 downgrade, got ${afterDown.full5hUSD}`);
  assert.equal(afterDown.quality, 'high');
  assert.equal(afterDown.driftWarning, false);
  assert.equal(afterDown.regimeStartMs, downgradeSamples[24].t0);
});

test('tier-aware priors, lastVerifiedFit preservation under prolonged remote burn, non-suppression of tight empirical drift, and outlier-first eviction', () => {
  const sig = getCurrentPricingSig();
  const baseTs = 1_985_000_000_000;
  const makeS = (idx: number, usd: number, beta: number, boundaryClean = true, calls = 1) => {
    const du5 = usd * beta;
    return {
      t0: baseTs + idx * 20_000,
      t1: baseTs + idx * 20_000 + 16_000,
      dtSec: 16,
      du5,
      du7: du5 / 4,
      source: '5h_delta' as const,
      boundaryClean,
      isShort: true,
      tsMode: 'completed_v2' as const,
      pricingSig: sig,
      byModel: { 'gemini-4-neon': usd },
      byModelTokens: { 'gemini-4-neon': [usd / 6, 0, usd / 30] },
      callCount: calls,
      totalBaseUSD: usd,
      nominalFamilies: [],
    };
  };

  // 1) Tier-aware cold-start prior: g1-ultra-tier starts at $600/$2400, g1-pro-tier starts at $30/$120
  const ultraCold = solvePoolFitModel({
    tierId: 'g1-ultra-tier',
    gamma: 4.0,
    pricingSig: sig,
    samples: [{ ...makeS(0, 0.5, 100 / 600, false, 1), isShort: false, dtSec: 1800 }],
  }, 'gemini')!;
  assert.ok(Math.abs((ultraCold.full5hUSD ?? 0) - 600) < 0.5, `expected $600 cold prior for g1-ultra-tier, got ${ultraCold.full5hUSD}`);
  assert.ok(Math.abs((ultraCold.full7dUSD ?? 0) - 2400) < 2.0);

  const proCold = solvePoolFitModel({
    tierId: 'g1-pro-tier',
    gamma: 4.0,
    pricingSig: sig,
    samples: [{ ...makeS(0, 0.5, 100 / 30, false, 1), isShort: false, dtSec: 1800 }],
  }, 'gemini')!;
  assert.ok(Math.abs((proCold.full5hUSD ?? 0) - 30) < 0.5, `expected $30 cold prior for g1-pro-tier, got ${proCold.full5hUSD}`);

  // 2) Prolonged remote burn flooding all samples preserves lastVerifiedFit ($600/$2400)
  const psVerified: any = {
    tierId: 'g1-ultra-tier',
    gamma: 4.0,
    pricingSig: sig,
    samples: Array.from({ length: 24 }, (_, i) => makeS(i, 0.08 + (i % 4) * 0.02, 100 / 600, true, 1)),
  };
  const verifiedFit = solvePoolFitModel(psVerified, 'gemini')!;
  assert.equal(verifiedFit.quality, 'high');
  assert.ok(Math.abs((verifiedFit.full5hUSD ?? 0) - 600) < 0.5);
  assert.ok(psVerified.lastVerifiedFit);

  psVerified.samples = Array.from({ length: 30 }, (_, i) => makeS(100 + i, 0.05, 0.35 + (i % 11) * 0.27, true, 1));
  const preservedFit = solvePoolFitModel(psVerified, 'gemini')!;
  assert.equal(preservedFit.quality, 'high');
  assert.equal(preservedFit.driftWarning, false);
  assert.ok(Math.abs((preservedFit.full5hUSD ?? 0) - 600) < 0.5, `expected preserved $600 fit, got ${preservedFit.full5hUSD}`);

  // 3) Tight empirical drift (+20% off prior, OOS < 0.5%) must NOT be masked by lastVerifiedFit
  const psDrift: any = {
    gamma: 4.0,
    pricingSig: sig,
    samples: Array.from({ length: 24 }, (_, i) => makeS(i, 0.08 + (i % 4) * 0.02, 2 / 3, true, 1)),
  };
  solvePoolFitModel(psDrift, 'gemini');
  assert.ok(psDrift.lastVerifiedFit);
  psDrift.samples = Array.from({ length: 24 }, (_, i) => makeS(100 + i, 0.08 + (i % 4) * 0.02, 0.80, true, 1));
  const realDriftFit = solvePoolFitModel(psDrift, 'gemini')!;
  assert.equal(realDriftFit.driftWarning, true, 'tight +20% empirical drift must not be masked by lastVerifiedFit');
  assert.equal(realDriftFit.quality, 'provisional');

  // 4) Outlier-first eviction via ingestQuotaObservation keeps verified anchors alive past 200-sample overflow
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-outlier-evict-'));
  const fitPath = join(dir, 'quota-model-fit.json');
  try {
    const t0 = 1_990_000_000_000;
    const reset5h = t0 + 4 * 3_600_000;
    const reset7d = t0 + 6 * 24 * 3_600_000;
    const makeQ = (ts: number, u5: number, u7: number, tierId = 'g1-ultra-tier') => ({
      available: true,
      planName: 'Pro',
      tierName: 'Google AI Ultra',
      tierId,
      teamsTier: 'TEAMS_TIER_PRO',
      email: 'evict@example.com',
      source: 'summary',
      summaryFresh: true,
      reqStartedAtMs: ts - 80,
      fetchedAtMs: ts,
      pools: [{
        label: 'Gemini',
        remainingPct: 100 - u5,
        resetAtMs: reset5h,
        windows: [
          { spanKey: '5h', label: '5h', remainingPct: 100 - u5, resetAtMs: reset5h },
          { spanKey: '7d', label: '7d', remainingPct: 100 - u7, resetAtMs: reset7d },
        ],
      }],
    });
    const poolKey = `${buildAccountTierKey(makeQ(t0, 0, 0))}|gemini`;
    const seededSamples = [
      ...Array.from({ length: 35 }, (_, i) => makeS(i, 0.10, 100 / 600, true, 1)),
      ...Array.from({ length: 165 }, (_, i) => makeS(35 + i, 0.05, 0.55 + (i % 7) * 0.25, true, 1)),
    ];
    const seededPs: any = {
      tierId: 'g1-ultra-tier',
      gamma: 4.0,
      pricingSig: sig,
      samples: seededSamples,
      lastSnap: {
        fetchedAtMs: t0,
        reqStartedAtMs: t0 - 80,
        boundaryClean: true,
        w5ResetAtMs: reset5h,
        w5UsedPct: 10.0,
        w7ResetAtMs: reset7d,
        w7UsedPct: 2.5,
      },
    };
    solvePoolFitModel(seededPs, 'gemini');
    assert.equal(seededPs.fit.quality, 'high');
    writeFileSync(fitPath, JSON.stringify({ version: 1, pools: { [poolKey]: seededPs } }));

    let u5 = 10.0;
    let u7 = 2.5;
    let latestStore: any = null;
    for (let k = 1; k <= 25; k++) {
      const ts = t0 + k * 25_000;
      const call = { ...makeGeminiCall(ts - 10_000, 'gemini-4-neon', 20_000, 0, 1_000), source: 'app' };
      const remoteDu5 = call.costUSD * (0.7 + (k % 5) * 0.3);
      u5 += remoteDu5;
      u7 += remoteDu5 / 4;
      latestStore = ingestQuotaObservation(
        makeQ(ts, u5, u7),
        { summaries: [{ latestTsMs: ts - 10_000, recentCalls: [call] }] },
        { fitPath, nowMs: ts },
      );
    }
    const finalPs = latestStore.pools[poolKey];
    assert.equal(finalPs.samples.length, 200);
    assert.equal(finalPs.tierId, 'g1-ultra-tier');
    const survivingExact = finalPs.samples.filter(
      (s: any) => s.totalBaseUSD > 0 && Math.abs(s.du5 / s.totalBaseUSD - 100 / 600) / (100 / 600) <= 0.02,
    ).length;
    assert.equal(survivingExact, 35, `expected all 35 scarce verified anchors preserved via outlier-first eviction, got ${survivingExact}`);
    assert.ok(Math.abs((finalPs.fit?.full5hUSD ?? 0) - 600) < 1.5, `expected ~$600 after 25 overflow remote-burn polls, got ${finalPs.fit?.full5hUSD}`);
    assert.equal(finalPs.fit?.quality, 'high');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
