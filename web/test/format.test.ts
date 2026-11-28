import assert from 'node:assert/strict';
import test from 'node:test';

import { fmtNum } from '../src/utils/format.ts';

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
