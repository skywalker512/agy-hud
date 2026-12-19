import assert from 'node:assert/strict';
import test from 'node:test';

import { en } from '../src/i18n/en.ts';
import { zh } from '../src/i18n/zh.ts';
import type { Invocation, StatsSnapshot } from '../src/types/telemetry.ts';
import { computeHeadroomTurns, fmtNum, getEffectiveContextState } from '../src/utils/format.ts';

test('fmtNum default / English formatting stays k / M / B', () => {
  assert.equal(fmtNum(null), '--');
  assert.equal(fmtNum(undefined), '--');
  assert.equal(fmtNum(Number.NaN), '--');
  assert.equal(fmtNum(0), '0');
  assert.equal(fmtNum(850), '850');
  assert.equal(fmtNum(12_500), '12.5k');
  assert.equal(fmtNum(999_999, 'en'), '1.00M');
  assert.equal(fmtNum(999_999_999, 'en'), '1.00B');
  assert.equal(fmtNum(-12_500, 'en'), '-12.5k');
  assert.equal(fmtNum(-12_500, 'zh'), '-1.25万');
  assert.equal(fmtNum(175_130_000), '175.13M');
  assert.equal(fmtNum(369_010_000, 'en'), '369.01M');
  assert.equal(fmtNum(1_240_000_000, 'en'), '1.24B');
});

test('fmtNum Chinese formatting uses 万 / 亿 / 万亿 with clean boundaries', () => {
  assert.equal(fmtNum(null, 'zh'), '--');
  assert.equal(fmtNum(0, 'zh'), '0');
  assert.equal(fmtNum(850, 'zh'), '850');
  assert.equal(fmtNum(4_200, 'zh'), '4200');
  assert.equal(fmtNum(9_994, 'zh'), '9994');

  // 万 tier
  assert.equal(fmtNum(9_995, 'zh'), '1.00万');
  assert.equal(fmtNum(12_500, 'zh'), '1.25万');
  assert.equal(fmtNum(99_949, 'zh'), '9.99万');
  assert.equal(fmtNum(99_950, 'zh'), '10.0万');
  assert.equal(fmtNum(523_000, 'zh'), '52.3万');
  assert.equal(fmtNum(999_499, 'zh'), '99.9万');
  assert.equal(fmtNum(999_500, 'zh'), '100万');
  assert.equal(fmtNum(8_650_000, 'zh'), '865万');
  assert.equal(fmtNum(52_300_000, 'zh'), '5230万');
  assert.equal(fmtNum(99_994_999, 'zh'), '9999万');

  // 亿 tier
  assert.equal(fmtNum(99_995_000, 'zh'), '1.00亿');
  assert.equal(fmtNum(175_130_000, 'zh'), '1.75亿');
  assert.equal(fmtNum(369_010_000, 'zh'), '3.69亿');
  assert.equal(fmtNum(999_499_999, 'zh'), '9.99亿');
  assert.equal(fmtNum(999_500_000, 'zh'), '10.0亿');
  assert.equal(fmtNum(1_240_000_000, 'zh'), '12.4亿');
  assert.equal(fmtNum(28_730_000_000, 'zh'), '287.3亿');
  assert.equal(fmtNum(99_994_999_999, 'zh'), '999.9亿');
  assert.equal(fmtNum(99_995_000_000, 'zh'), '1000亿');

  // 万亿 tier
  assert.equal(fmtNum(999_950_000_000, 'zh'), '1.00万亿');
  assert.equal(fmtNum(1_240_000_000_000, 'zh'), '1.24万亿');
  assert.equal(fmtNum(12_400_000_000_000, 'zh'), '12.4万亿');
});

test('computeHeadroomTurns distinguishes over-limit estimate vs API prompt and preserves medianDelta', () => {
  const mkInv = (idx: number, turnIndex: number, totalContext: number, totalPromptTokens: number): Invocation => ({
    idx,
    stepIdx: idx * 2,
    turnIndex,
    lastStepIndex: idx * 2 - 1,
    botId: '',
    modelEnum: 1535,
    model: 'gemini-4-neon',
    modelId: 'gemini-4-neon',
    modelDisplay: 'Gemini 4 Neon (XHigh)',
    parentCascadeId: '',
    subagentType: '',
    newInput: 5_000,
    cachedInput: totalPromptTokens - 5_000,
    totalPromptTokens,
    cacheHitPct: 98,
    outputTokens: 1_000,
    thinkingTokens: 500,
    candidateTokens: 500,
    ttftSec: 5,
    genSec: 5,
    totalSec: 10,
    isBuffered: false,
    genTps: 200,
    e2eTps: 100,
    totalContext,
    contextLimit: 512_000,
    contextPct: Math.min(100, (totalContext / 512_000) * 100),
    timestampMs: 1_797_435_000_000 + idx * 10_000,
    priced: true,
    pricingKey: 'gemini-4-neon',
    costUSD: 0.1,
    cacheSavedUSD: 1.0,
    thinkSec: 2,
    toolGenSec: 1,
    stepToolCount: 1,
    isToolStall: false,
  });

  const invs = [
    mkInv(0, 1, 460_000, 430_000),
    mkInv(1, 2, 480_000, 450_000),
    mkInv(2, 3, 500_000, 470_000),
    mkInv(3, 4, 542_715, 509_291),
  ];
  const snapOver = {
    found: true,
    latest: invs[invs.length - 1],
    invocations: invs,
    compactions: [],
  } as unknown as StatsSnapshot;

  const eff = getEffectiveContextState(snapOver);
  assert.equal(eff.isOverLimit, true);
  assert.equal(eff.promptTokens, 509_291);

  const hr = computeHeadroomTurns(snapOver);
  assert.ok(hr);
  assert.equal(hr.turns, 0);
  assert.equal(hr.atLimit, true);
  assert.equal(hr.medianDelta, 20_000);
  assert.equal(hr.apiPromptTokens, 509_291);
  assert.equal(hr.apiRemaining, 2_709);

  assert.equal(zh.headroomLabel(hr.turns, hr.atLimit), '即将压缩');
  assert.equal(en.headroomLabel(hr.turns, hr.atLimit), 'Compact soon');
  assert.equal(zh.headroomAtLimitSub(fmtNum(hr.apiPromptTokens), fmtNum(hr.apiRemaining), fmtNum(hr.limit)), '实测 509.3k · 余 2.7k');
  assert.match(
    zh.headroomTip(hr.turns, hr.medianDelta, {
      atLimit: hr.atLimit,
      totalUsed: hr.totalUsed,
      limit: hr.limit,
      apiPromptTokens: hr.apiPromptTokens,
      apiRemaining: hr.apiRemaining,
    }),
    /509,291.*20,000/s,
  );

  // Under limit with <1 turn remaining shows "<1 轮" / "<1t left" instead of "0"
  const snapNear = {
    found: true,
    latest: invs[2],
    invocations: invs.slice(0, 3),
    compactions: [],
  } as unknown as StatsSnapshot;
  const hrNear = computeHeadroomTurns(snapNear);
  assert.ok(hrNear);
  assert.equal(hrNear.atLimit, false);
  assert.equal(hrNear.turns, 0);
  assert.equal(zh.headroomLabel(hrNear.turns, hrNear.atLimit), '<1 轮');
  assert.equal(en.headroomLabel(hrNear.turns, hrNear.atLimit), '<1t left');
});
