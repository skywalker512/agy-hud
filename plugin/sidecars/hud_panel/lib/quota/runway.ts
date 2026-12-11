/**
 * Historical pace estimation, quota window runway forecasting, and token capacity projection.
 */
import { localDayKey } from '../constants.ts';
import { hasTrustedPoolFit, predictFamilyAggregateQuota } from '../quota-fitter.ts';
import type { QuotaFitStore, QuotaPoolState } from '../quota-fitter.ts';

export const HIST_LOOKBACK_DAYS = 30;
const HIST_MIN_ACTIVE_DAYS = 2;
const HIST_MIN_ACTIVE_HOURS = 2;
const ACCOUNT_HIST_MIN_5H_COVERED_HR = 1.0;
const ACCOUNT_HIST_MIN_7D_COVERED_HR = 24.0;
const HIST_EWMA_HALF_LIFE_5H_DAYS = 4.0;
const HIST_EWMA_HALF_LIFE_7D_DAYS = 14.0;
const REMOTE_ACTIVITY_LOOKBACK_MS = 14 * 86_400_000;
const RUNWAY_SHRINKAGE_TAU_7D_HR = 24.0;
const RUNWAY_SHRINKAGE_TAU_5H_HR = 1.0;
const CIRCADIAN_MIN_DAYS = 2;
const CIRCADIAN_DIRICHLET_PRIOR_DAYS = 2.0;
const CIRCADIAN_MIN_BURN_PCT = 0.5;
const TOKEN_CAP_7D_MIN_CALLS = 5;
const TOKEN_CAP_7D_MIN_TOKENS = 50_000;

export interface QuotaWindowTokenCapacity {
  remainingTotalTokens: number;
  fullTotalTokens: number;
  remainingNewInputTokens: number;
  fullNewInputTokens: number;
  remainingCachedTokens: number;
  fullCachedTokens: number;
  remainingOutputTokens: number;
  fullOutputTokens: number;
  cacheHitPct: number;
  outSharePct: number;
  sampleCalls: number;
  basisWindow: '7d' | '30d';
  isProvisional: boolean;
}

export interface HistoricalPace {
  histRatePerHr: number;
  activeHoursPerDay: number;
  activeDays: number;
  activeHours: number;
  source: 'account' | 'local';
}

function computeAccountActiveHoursPerDay(ps: QuotaPoolState | undefined, startMs: number): number {
  const burnLog = ps?.burnLog;
  if (!Array.isArray(burnLog) || !burnLog.length) return 0;
  const minTs = startMs - HIST_LOOKBACK_DAYS * 86_400_000;
  const hoursByDay = new Map<string, Set<number>>();
  for (const e of burnLog) {
    if (!(e?.t1 > e?.t0) || e.t0 >= startMs || e.t1 < minTs) continue;
    // Skip coarse sleep/anchor spans (>2h) so offline gaps never inflate active hours/day.
    if (e.t1 - e.t0 > 2 * 3_600_000) continue;
    if (!(e.du5 > 0) && !((e.du7 ?? 0) > 0)) continue;
    const midTs = Math.min(startMs - 1, Math.floor((e.t0 + e.t1) / 2));
    const hourBucket = Math.floor(midTs / 3_600_000);
    const dk = localDayKey(midTs);
    if (!dk) continue;
    let daySet = hoursByDay.get(dk);
    if (!daySet) {
      daySet = new Set<number>();
      hoursByDay.set(dk, daySet);
    }
    daySet.add(hourBucket);
  }
  if (hoursByDay.size < HIST_MIN_ACTIVE_DAYS) return 0;
  let sumDailyHours = 0;
  for (const daySet of hoursByDay.values()) sumDailyHours += daySet.size;
  return Number((sumDailyHours / hoursByDay.size).toFixed(2));
}

function buildCircadianProfile({
  ps,
  histCalls,
  nowMs,
  callPct,
  allowLocalFallback,
}: {
  ps: QuotaPoolState | undefined;
  histCalls: any[];
  nowMs: number;
  callPct: (c: any) => number;
  allowLocalFallback: boolean;
}): number[] | null {
  const minTs = nowMs - HIST_LOOKBACK_DAYS * 86_400_000;
  const gamma = ps?.fit?.gamma || ps?.gamma || 4.0;

  const finalize = (hourly: number[], daysCount: number, minMass: number): number[] | null => {
    const total = hourly.reduce((acc, v) => acc + v, 0);
    if (daysCount < CIRCADIAN_MIN_DAYS || !(total >= minMass)) return null;
    // Dirichlet-smoothed 24h intensity phi(h) with sum(phi) === 24 (mean 1.0 / hr).
    const empWeight = daysCount / (daysCount + CIRCADIAN_DIRICHLET_PRIOR_DAYS);
    const phi = new Array<number>(24);
    for (let h = 0; h < 24; h++) {
      const emp = (hourly[h] / total) * 24;
      phi[h] = empWeight * emp + (1 - empWeight) * 1.0;
    }
    return phi;
  };

  // 1) Prefer account-wide burnLog intervals (<= 2h so offline/sleep gaps never smear into sleep hours).
  const burnLog = ps?.burnLog;
  if (Array.isArray(burnLog) && burnLog.length > 0) {
    const hourly = new Array<number>(24).fill(0);
    const days = new Set<string>();
    for (const e of burnLog) {
      if (!(e?.t1 > e?.t0) || e.t1 > nowMs || e.t1 < minTs) continue;
      if (e.t1 - e.t0 > 2 * 3_600_000) continue;
      const du = typeof e.du7 === 'number' && e.du7 > 0
        ? e.du7
        : (e.du5 > 0 && gamma > 0 ? e.du5 / gamma : 0);
      if (!(du > 0)) continue;
      const mid = Math.floor((e.t0 + e.t1) / 2);
      const d = new Date(mid);
      hourly[d.getHours()] += du;
      const dk = localDayKey(mid);
      if (dk) days.add(dk);
    }
    const acctPhi = finalize(hourly, days.size, CIRCADIAN_MIN_BURN_PCT);
    if (acctPhi) return acctPhi;
  }

  // 2) Fall back to local call timestamps only on single-device accounts.
  if (!allowLocalFallback || !Array.isArray(histCalls) || !histCalls.length) return null;
  const hourly = new Array<number>(24).fill(0);
  const days = new Set<string>();
  for (const c of histCalls) {
    if (!(c?.ts > 0) || c.ts > nowMs || c.ts < minTs) continue;
    const pct = callPct(c);
    if (!(pct > 0)) continue;
    const d = new Date(c.ts);
    hourly[d.getHours()] += pct;
    const dk = localDayKey(c.ts);
    if (dk) days.add(dk);
  }
  return finalize(hourly, days.size, CIRCADIAN_MIN_BURN_PCT);
}

/**
 * Exact integral of piecewise-constant 24h intensity phi(h) over [t0, t1] in effective hours.
 * Since sum(phi) === 24, every full 24h calendar day contributes exactly 24 effective hours.
 */
function integrateCircadianHours(t0: number, t1: number, phi: number[] | null): number {
  if (!(t1 > t0)) return 0;
  if (!phi) return (t1 - t0) / 3_600_000;
  const fullDays = Math.floor((t1 - t0) / 86_400_000);
  let effHr = fullDays * 24;
  let cur = t0 + fullDays * 86_400_000;
  let guard = 0;
  while (cur < t1 && guard++ < 30) {
    const d = new Date(cur);
    const h = d.getHours();
    const nextHour = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h + 1, 0, 0, 0).getTime();
    const segEnd = Math.min(t1, nextHour > cur ? nextHour : cur + 3_600_000);
    effHr += ((segEnd - cur) / 3_600_000) * phi[h];
    cur = segEnd;
  }
  return effHr;
}

/**
 * Inverse of integrateCircadianHours: find wall-clock timestamp t >= startMs such that
 * integrateCircadianHours(startMs, t, phi) === targetEffHr.
 */
function advanceCircadianHours(startMs: number, targetEffHr: number, phi: number[] | null): number {
  if (!(targetEffHr > 0)) return startMs;
  if (!phi) return Math.round(startMs + targetEffHr * 3_600_000);
  const fullDays = Math.floor(targetEffHr / 24);
  let remEff = targetEffHr - fullDays * 24;
  let cur = startMs + fullDays * 86_400_000;
  let guard = 0;
  while (remEff > 1e-6 && guard++ < 48) {
    const d = new Date(cur);
    const h = d.getHours();
    const nextHour = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h + 1, 0, 0, 0).getTime();
    const segEnd = nextHour > cur ? nextHour : cur + 3_600_000;
    const segWallHr = (segEnd - cur) / 3_600_000;
    const rate = Math.max(1e-6, phi[h]);
    const segEff = segWallHr * rate;
    if (remEff <= segEff + 1e-9) {
      return Math.round(cur + (remEff / rate) * 3_600_000);
    }
    remEff -= segEff;
    cur = segEnd;
  }
  return Math.round(cur + remEff * 3_600_000);
}

function computeDailyBurnFallbackPace(ps: QuotaPoolState | undefined, startMs: number): HistoricalPace | null {
  const daily = ps?.dailyBurn;
  if (!daily || typeof daily !== 'object') return null;
  const startDayKey = localDayKey(startMs);
  const minDayKey = localDayKey(startMs - HIST_LOOKBACK_DAYS * 86_400_000);
  if (!startDayKey || !minDayKey) return null;
  const gamma = ps?.fit?.gamma || ps?.gamma || 0;

  const priorDays: Array<{ dk: string; dayMs: number; pct7d: number }> = [];
  for (const [dk, entry] of Object.entries(daily)) {
    if (!entry || dk >= startDayKey || dk < minDayKey) continue;
    const pct7 = entry.pct7d > 0 ? entry.pct7d : (entry.pct5h > 0 && gamma > 0 ? entry.pct5h / gamma : 0);
    if (!(pct7 > 0)) continue;
    const [y, m, d] = dk.split('-').map(Number);
    const dayMs = new Date(y, m - 1, d, 0, 0, 0).getTime();
    if (!Number.isFinite(dayMs)) continue;
    priorDays.push({ dk, dayMs, pct7d: pct7 });
  }
  if (priorDays.length < HIST_MIN_ACTIVE_DAYS) return null;
  priorDays.sort((a, b) => a.dayMs - b.dayMs);

  const [sy, sm, sd] = startDayKey.split('-').map(Number);
  const startDayMs = new Date(sy, sm - 1, sd, 0, 0, 0).getTime();
  const earliestDayMs = priorDays[0].dayMs;
  const byDay = new Map(priorDays.map((d) => [d.dk, d.pct7d]));
  let weightedPct = 0;
  let weightedDays = 0;
  let cursorMs = earliestDayMs;
  let guard = 0;
  while (cursorMs < startDayMs && guard++ < HIST_LOOKBACK_DAYS + 2) {
    const dk = localDayKey(cursorMs);
    const ageDays = Math.max(0, (startDayMs - cursorMs) / 86_400_000 - 0.5);
    const decay = Math.pow(0.5, ageDays / HIST_EWMA_HALF_LIFE_7D_DAYS);
    weightedPct += decay * (byDay.get(dk) || 0);
    weightedDays += decay;
    const nextD = new Date(cursorMs);
    cursorMs = new Date(nextD.getFullYear(), nextD.getMonth(), nextD.getDate() + 1, 0, 0, 0).getTime();
  }
  if (!(weightedDays >= HIST_MIN_ACTIVE_DAYS) || !(weightedPct > 0)) return null;
  const histRatePerHr = (weightedPct / weightedDays) / 24;
  if (!Number.isFinite(histRatePerHr) || !(histRatePerHr > 0.005)) return null;
  return {
    histRatePerHr,
    activeHoursPerDay: computeAccountActiveHoursPerDay(ps, startMs),
    activeDays: priorDays.length,
    activeHours: Math.round(weightedDays * 24),
    source: 'account',
  };
}

function computeAccountHistoricalPace({
  ps,
  spanKey,
  startMs,
  resetAtMs,
}: {
  ps: QuotaPoolState | undefined;
  spanKey: string;
  startMs: number;
  resetAtMs: number;
}): HistoricalPace | null {
  if (!ps) return null;
  const lookbackStartMs = startMs - HIST_LOOKBACK_DAYS * 86_400_000;

  if (spanKey === '7d') {
    const peaks = ps.winPeaks7d;
    if (Array.isArray(peaks) && peaks.length > 0) {
      let weightedPct = 0;
      let weightedHr = 0;
      let totalCoveredHr = 0;
      let windowCount = 0;
      for (const p of peaks) {
        if (!(p?.resetAtMs > 0) || !(p.maxUsedPct > 0)) continue;
        if (Math.abs(p.resetAtMs - resetAtMs) <= 60_000) continue;
        const wStart = p.resetAtMs - 7 * 24 * 3_600_000;
        // Support early_window_shift: a prior window may have an original planned resetAtMs > startMs,
        // so identify strictly prior windows by planned reset < current reset and window start < current start.
        if (p.resetAtMs >= resetAtMs - 60_000 || wStart >= startMs - 60_000) continue;
        const endObs = p.maxUsedPct >= 99.5 && p.peakReachedAtMs ? p.peakReachedAtMs : p.lastSeenMs;
        const refEndMs = Math.min(p.resetAtMs, endObs);
        if (refEndMs < lookbackStartMs) continue;
        const coveredHr = Math.min(168, Math.max(1, (endObs - wStart) / 3_600_000));
        const ageDays = Math.max(0, (startMs - refEndMs) / 86_400_000);
        const decay = Math.pow(0.5, ageDays / HIST_EWMA_HALF_LIFE_7D_DAYS);
        weightedPct += decay * p.maxUsedPct;
        weightedHr += decay * coveredHr;
        totalCoveredHr += coveredHr;
        windowCount++;
      }
      if (windowCount >= 1 && totalCoveredHr >= ACCOUNT_HIST_MIN_7D_COVERED_HR && weightedPct > 0 && weightedHr > 0) {
        const histRatePerHr = weightedPct / weightedHr;
        if (Number.isFinite(histRatePerHr) && histRatePerHr > 0.005) {
          return {
            histRatePerHr,
            activeHoursPerDay: computeAccountActiveHoursPerDay(ps, startMs),
            activeDays: Math.max(1, Math.round(totalCoveredHr / 24)),
            activeHours: Math.round(totalCoveredHr),
            source: 'account',
          };
        }
      }
    }
    return computeDailyBurnFallbackPace(ps, startMs);
  }

  const peaks = ps.winPeaks5h;
  if (!Array.isArray(peaks) || !peaks.length) return null;
  let weightedPct = 0;
  let weightedHr = 0;
  let totalCoveredHr = 0;
  let windowCount = 0;
  for (const p of peaks) {
    if (!(p?.resetAtMs > 0) || !(p.maxUsedPct > 0)) continue;
    if (Math.abs(p.resetAtMs - resetAtMs) <= 60_000) continue;
    const wStart = p.resetAtMs - 5 * 3_600_000;
    if (p.resetAtMs >= resetAtMs - 60_000 || wStart >= startMs - 60_000) continue;
    const rawElapsedMs = p.lastSeenMs - wStart;
    if (rawElapsedMs < 15 * 60_000 && p.maxUsedPct < 1.0) continue;
    const endObs = p.maxUsedPct >= 99.5 && p.peakReachedAtMs ? p.peakReachedAtMs : p.lastSeenMs;
    const refEndMs = Math.min(p.resetAtMs, endObs);
    if (refEndMs < lookbackStartMs) continue;
    const coveredHr = Math.min(5, Math.max(0.5, (endObs - wStart) / 3_600_000));
    const ageDays = Math.max(0, (startMs - refEndMs) / 86_400_000);
    const decay = Math.pow(0.5, ageDays / HIST_EWMA_HALF_LIFE_5H_DAYS);
    weightedPct += decay * p.maxUsedPct;
    weightedHr += decay * coveredHr;
    totalCoveredHr += coveredHr;
    windowCount++;
  }
  if (windowCount < 1 || totalCoveredHr < ACCOUNT_HIST_MIN_5H_COVERED_HR || !(weightedPct > 0) || !(weightedHr > 0)) {
    return null;
  }
  const histRatePerHr = weightedPct / weightedHr;
  if (!Number.isFinite(histRatePerHr) || !(histRatePerHr > 0.005)) return null;
  return {
    histRatePerHr,
    activeHoursPerDay: computeAccountActiveHoursPerDay(ps, startMs),
    activeDays: windowCount,
    activeHours: Math.round(totalCoveredHr),
    source: 'account',
  };
}

function computeLocalHistoricalPace({
  histCalls,
  spanKey,
  startMs,
  callPct,
}: {
  histCalls: any[];
  spanKey: string;
  startMs: number;
  callPct: (c: any) => number;
}): HistoricalPace | null {
  if (!Array.isArray(histCalls) || !histCalls.length) return null;

  let totalHistPct = 0;
  let earliestTs = Infinity;
  const allActiveHours = new Set<number>();
  const hoursByDay = new Map<string, Set<number>>();

  for (const c of histCalls) {
    if (!(c?.ts > 0) || c.ts >= startMs) continue;
    const pct = callPct(c);
    if (!(pct > 0)) continue;
    totalHistPct += pct;
    if (c.ts < earliestTs) earliestTs = c.ts;
    const hourBucket = Math.floor(c.ts / 3_600_000);
    allActiveHours.add(hourBucket);
    const dk = localDayKey(c.ts);
    if (dk) {
      let daySet = hoursByDay.get(dk);
      if (!daySet) {
        daySet = new Set<number>();
        hoursByDay.set(dk, daySet);
      }
      daySet.add(hourBucket);
    }
  }

  const activeDays = hoursByDay.size;
  const activeHours = allActiveHours.size;
  if (activeDays < HIST_MIN_ACTIVE_DAYS || activeHours < HIST_MIN_ACTIVE_HOURS || !(totalHistPct > 0)) {
    return null;
  }

  let sumDailyHours = 0;
  for (const daySet of hoursByDay.values()) sumDailyHours += daySet.size;
  const activeHoursPerDay = Number((sumDailyHours / activeDays).toFixed(2));

  let histRatePerHr = 0;
  if (spanKey === '7d') {
    const earliestKey = localDayKey(earliestTs);
    let spanFromEarliest = (startMs - earliestTs) / 86_400_000;
    if (earliestKey) {
      const [ey, em, ed] = earliestKey.split('-').map(Number);
      const earliestDayStartMs = new Date(ey, em - 1, ed, 0, 0, 0).getTime();
      if (Number.isFinite(earliestDayStartMs) && startMs > earliestDayStartMs) {
        spanFromEarliest = (startMs - earliestDayStartMs) / 86_400_000;
      }
    }
    const spanDays = Math.min(HIST_LOOKBACK_DAYS, Math.max(activeDays, spanFromEarliest));
    const histDailyPct = totalHistPct / spanDays;
    histRatePerHr = histDailyPct / 24;
  } else {
    histRatePerHr = totalHistPct / activeHours;
  }

  if (!Number.isFinite(histRatePerHr) || !(histRatePerHr > 0.005)) {
    return null;
  }

  return {
    histRatePerHr,
    activeHoursPerDay,
    activeDays,
    activeHours,
    source: 'local',
  };
}

function computeHistoricalPace({
  ps,
  histCalls,
  spanKey,
  startMs,
  resetAtMs,
  callPct,
  allowLocalFallback = true,
}: {
  ps: QuotaPoolState | undefined;
  histCalls: any[];
  spanKey: string;
  startMs: number;
  resetAtMs: number;
  callPct: (c: any) => number;
  allowLocalFallback?: boolean;
}): HistoricalPace | null {
  const accountPace = computeAccountHistoricalPace({ ps, spanKey, startMs, resetAtMs });
  if (accountPace) {
    const localActiveHours = accountPace.activeHoursPerDay > 0
      ? accountPace.activeHoursPerDay
      : (computeLocalHistoricalPace({ histCalls, spanKey, startMs, callPct })?.activeHoursPerDay || 0);
    return {
      ...accountPace,
      activeHoursPerDay: localActiveHours,
    };
  }
  if (!allowLocalFallback) return null;
  return computeLocalHistoricalPace({ histCalls, spanKey, startMs, callPct });
}

export function computeWindowRunway({
  w,
  heldByWeekly,
  startMs,
  usedPct,
  callsInNow,
  histCalls = [] as any[],
  ps,
  nowMs,
  quotaSnapMs,
  fitStore,
  tierKey,
  remoteUSD = 0,
}) {
  if (w.disabled || !w.resetAtMs || w.resetAtMs <= nowMs) return null;
  if (heldByWeekly && w.spanKey === '5h') return null;

  const remainingPct = Math.max(0, Math.min(100, w.remainingPct ?? 0));
  const remToResetMs = Math.max(0, w.resetAtMs - nowMs);
  if (remToResetMs <= 0) return null;
  if (remainingPct <= 0.05) {
    return {
      status: 'exhausted',
      burnPctPerHour: 0,
      exhaustInSec: 0,
      exhaustAtMs: nowMs,
      willExhaustBeforeReset: true,
      projectedRemAtResetPct: 0,
      basis: 'exhausted',
    };
  }

  const tierPrefix = `${tierKey}|`;
  const callPct = (c) => {
    const baseUSD = typeof c.baseUSD === 'number' ? c.baseUSD : 0;
    if (baseUSD > 0) {
      const pred = predictFamilyAggregateQuota(
        {
          poolKey: c.poolKey,
          family: c.family || '',
          baseUSD,
          inM: (c.newInput || 0) / 1e6,
          caM: (c.cachedInput || 0) / 1e6,
          outM: (c.outputTokens || 0) / 1e6,
        },
        fitStore,
        tierPrefix,
      );
      if (pred) {
        return w.spanKey === '7d' ? (pred.quotaPct7d ?? 0) : pred.quotaPct5h;
      }
    }
    if ((c.costUSD || 0) > 0 && (w.estFullUSD || 0) > 0) {
      return (c.costUSD / w.estFullUSD) * 100;
    }
    return 0;
  };
  const sumCallsPct = (subset) => {
    let sum = 0;
    for (const c of subset) sum += callPct(c);
    return sum;
  };

  const postSnapPct = quotaSnapMs < nowMs
    ? sumCallsPct(callsInNow.filter((c) => c.ts > quotaSnapMs && c.ts <= nowMs))
    : 0;
  const effectiveUsedPct = Math.min(100, Math.max(0, usedPct) + postSnapPct);
  const minUsedForRunway = w.spanKey === '7d' ? 0.5 : 0.25;
  if (effectiveUsedPct < minUsedForRunway) return null;

  const elapsedHr = Math.max(1 / 60, (nowMs - startMs) / 3_600_000);
  const lookbackMs = w.spanKey === '7d' ? 24 * 3_600_000 : 45 * 60_000;
  const tRecent0 = Math.max(startMs, nowMs - lookbackMs);
  const recentLocalPct = sumCallsPct(callsInNow.filter((c) => c.ts >= tRecent0 && c.ts <= nowMs));

  let recentObsPct = 0;
  const gamma = ps?.fit?.gamma || ps?.gamma || null;
  const burnLog = Array.isArray(ps?.burnLog) ? ps.burnLog : [];
  let firstBurnLogT0 = Infinity;

  if (burnLog.length > 0) {
    const has7dBurnEntries = burnLog.some((e) => typeof e.du7 === 'number' && e.du7 > 0);
    for (const e of burnLog) {
      if (!(e.t1 > e.t0)) continue;
      let entryDu = 0;
      if (w.spanKey === '5h') {
        if (!(e.du5 > 0)) continue;
        if (e.w5ResetAtMs && Math.abs(e.w5ResetAtMs - w.resetAtMs) >= 60_000) continue;
        if (!e.w5ResetAtMs && e.t0 < startMs - 60_000) continue;
        entryDu = e.du5;
      } else {
        if (e.w7ResetAtMs && Math.abs(e.w7ResetAtMs - w.resetAtMs) >= 60_000) continue;
        if (!e.w7ResetAtMs && e.t0 < startMs - 60_000) continue;
        entryDu = typeof e.du7 === 'number'
          ? e.du7
          : (!has7dBurnEntries && gamma > 0 ? (e.du5 || 0) / gamma : 0);
      }
      if (!(entryDu > 0)) continue;
      if (e.t0 < firstBurnLogT0) firstBurnLogT0 = e.t0;
      if (!(e.t1 > tRecent0) || !(e.t0 < nowMs)) continue;
      const overlapMs = Math.max(0, Math.min(nowMs, e.t1) - Math.max(tRecent0, e.t0));
      const frac = Math.min(1, overlapMs / Math.max(1000, e.t1 - e.t0));
      recentObsPct += entryDu * frac;
    }
  }

  // Seamless upgrade fallback: stitch pre-burnLog ps.samples strictly before firstBurnLogT0.
  const sampleEndCap = Math.min(nowMs, firstBurnLogT0);
  if (sampleEndCap > tRecent0) {
    for (const s of ps?.samples || []) {
      if (!(s.t1 > tRecent0) || !(s.t0 < sampleEndCap)) continue;
      if (w.spanKey === '5h' && (s.source === '7d_scaled' || s.t0 < startMs - 60_000)) continue;
      const sampleDu = w.spanKey === '7d'
        ? (typeof s.du7 === 'number' ? s.du7 : (gamma > 0 ? (s.du5 || 0) / gamma : 0))
        : (s.du5 || 0);
      if (!(sampleDu > 0)) continue;
      const overlapMs = Math.max(0, Math.min(sampleEndCap, s.t1) - Math.max(tRecent0, s.t0));
      const frac = Math.min(1, overlapMs / Math.max(1000, s.t1 - s.t0));
      recentObsPct += sampleDu * frac;
    }
  }

  const hasRemoteActivity = remoteUSD > 0
    || burnLog.some((e) => (
      e.remoteOnly === true
      && e.t1 >= nowMs - REMOTE_ACTIVITY_LOOKBACK_MS
      && (w.spanKey === '5h' ? e.du5 > 0 : (e.du7 ?? 0) > 0)
    ));
  const localWindowPct = sumCallsPct(callsInNow);
  const isProvisionalLocalInflated = !hasTrustedPoolFit(ps?.fit, 2)
    && localWindowPct > Math.max(effectiveUsedPct * 1.35, effectiveUsedPct + 1.0);
  const allowLocalFallback = !hasRemoteActivity && !isProvisionalLocalInflated;

  const histPace = computeHistoricalPace({
    ps,
    histCalls,
    spanKey: w.spanKey,
    startMs,
    resetAtMs: w.resetAtMs,
    callPct,
    allowLocalFallback,
  });

  // For 7d windows, model diurnal (24h) intensity via NHPP effective-hour integration so active
  // afternoon/evening hours are not extrapolated as 24/7 continuous burn across sleep hours.
  const circadianPhi = w.spanKey === '7d'
    ? buildCircadianProfile({
        ps,
        histCalls,
        nowMs,
        callPct,
        allowLocalFallback: allowLocalFallback && histPace?.source !== 'account',
      })
    : null;

  const minAvgHr = w.spanKey === '7d' ? 12.0 : 0.25;
  const minRecentHr = w.spanKey === '7d' ? 12.0 : 0.25;
  const effElapsedHr = w.spanKey === '7d' ? integrateCircadianHours(startMs, nowMs, circadianPhi) : elapsedHr;
  const effRecentHr = w.spanKey === '7d'
    ? integrateCircadianHours(tRecent0, nowMs, circadianPhi)
    : (nowMs - tRecent0) / 3_600_000;
  const avgRatePerHr = effectiveUsedPct / Math.max(minAvgHr, effElapsedHr);
  const recentSpanHr = Math.max(minRecentHr, effRecentHr);

  const recentBurnPct = Math.min(effectiveUsedPct, Math.max(recentLocalPct, recentObsPct));
  const recentRatePerHr = recentBurnPct / recentSpanHr;
  const isRecentActive = recentBurnPct >= (w.spanKey === '7d' ? 0.15 : 0.05);
  // 5h is intra-session (60/40 reactive); 7d spans a week so anchor 70% on cumulative window pace
  // to avoid single-day busy/quiet whipsaws.
  const recentWeight = w.spanKey === '7d' ? 0.3 : 0.6;
  const curRate = isRecentActive
    ? (recentWeight * recentRatePerHr + (1 - recentWeight) * avgRatePerHr)
    : avgRatePerHr;

  let burnPctPerHour = curRate;
  let habitBlended = false;
  let habitWeight = 0;
  if (histPace) {
    const tauHr = w.spanKey === '7d' ? RUNWAY_SHRINKAGE_TAU_7D_HR : RUNWAY_SHRINKAGE_TAU_5H_HR;
    const wCur = elapsedHr / (elapsedHr + tauHr);
    habitWeight = 1 - wCur;
    burnPctPerHour = wCur * curRate + habitWeight * histPace.histRatePerHr;
    habitBlended = true;
  }

  if (!(burnPctPerHour > 0.005)) return null;

  const effHoursToExhaust = remainingPct / burnPctPerHour;
  const exhaustAtMs = w.spanKey === '7d'
    ? advanceCircadianHours(nowMs, effHoursToExhaust, circadianPhi)
    : Math.round(nowMs + effHoursToExhaust * 3_600_000);
  const exhaustInSec = Math.max(1, Math.round((exhaustAtMs - nowMs) / 1000));
  const effRemToResetHr = w.spanKey === '7d'
    ? integrateCircadianHours(nowMs, w.resetAtMs, circadianPhi)
    : remToResetMs / 3_600_000;
  const willExhaustBeforeReset = exhaustAtMs < w.resetAtMs;
  const projectedRemAtResetPct = Math.max(0, Math.min(100, remainingPct - burnPctPerHour * effRemToResetHr));

  return {
    status: willExhaustBeforeReset ? 'warning' : 'safe',
    burnPctPerHour,
    exhaustInSec,
    exhaustAtMs,
    willExhaustBeforeReset,
    projectedRemAtResetPct,
    basis: isRecentActive ? 'active_blend' : 'window_avg',
    ...(habitBlended && histPace
      ? {
          habitBlended: true,
          habitSource: histPace.source,
          habitWeight,
          histBurnPctPerHour: histPace.histRatePerHr,
          activeHoursPerDay: histPace.activeHoursPerDay,
        }
      : {}),
  };
}

export function computeWindowTokenCapacity({
  w,
  poolHistCalls,
  ps,
  fitStore,
  tierKey,
  nowMs,
}: {
  w: any;
  poolHistCalls: any[];
  ps: QuotaPoolState | undefined;
  fitStore: QuotaFitStore | null | undefined;
  tierKey: string;
  nowMs: number;
}): QuotaWindowTokenCapacity | null {
  if (!Array.isArray(poolHistCalls) || !poolHistCalls.length) return null;

  const cutoff7d = nowMs - 7 * 86_400_000;
  const calls7d: any[] = [];
  let tok7d = 0;
  const calls30d: any[] = [];
  for (const c of poolHistCalls) {
    const tot = Math.max(0, c?.newInput || 0) + Math.max(0, c?.cachedInput || 0) + Math.max(0, c?.outputTokens || 0);
    if (!(tot > 0)) continue;
    calls30d.push(c);
    if ((c.ts || 0) >= cutoff7d) {
      calls7d.push(c);
      tok7d += tot;
    }
  }
  if (!calls30d.length) return null;

  const use7d = calls7d.length >= TOKEN_CAP_7D_MIN_CALLS && tok7d >= TOKEN_CAP_7D_MIN_TOKENS;
  const basisCalls = use7d ? calls7d : calls30d;
  const basisWindow: '7d' | '30d' = use7d ? '7d' : '30d';

  const fit = ps?.fit;
  const gamma = fit?.gamma || ps?.gamma || null;
  const fitFullForSpan = w.spanKey === '7d' ? (fit?.full7dUSD || 0) : (fit?.full5hUSD || 0);
  const winFullUSD = typeof w.estFullUSD === 'number' && w.estFullUSD > 0 ? w.estFullUSD : 0;
  const canUseFitterPred = Boolean(
    fit
    && fitFullForSpan > 0
    && (hasTrustedPoolFit(fit, 2) || !(winFullUSD > 0) || Math.abs(winFullUSD - fitFullForSpan) / fitFullForSpan <= 0.05),
  );
  const tierPrefix = `${tierKey}|`;

  let sumPct = 0;
  let sumNewIn = 0;
  let sumCachedIn = 0;
  let sumOut = 0;
  let sampleCalls = 0;

  for (const c of basisCalls) {
    const newIn = Math.max(0, c.newInput || 0);
    const cachedIn = Math.max(0, c.cachedInput || 0);
    const outTok = Math.max(0, c.outputTokens || 0);
    const totTok = newIn + cachedIn + outTok;
    if (!(totTok > 0)) continue;

    let pct = 0;
    if (canUseFitterPred) {
      const baseUSD = typeof c.baseUSD === 'number' ? c.baseUSD : 0;
      if (baseUSD > 0) {
        const pred = predictFamilyAggregateQuota(
          {
            poolKey: c.poolKey,
            family: c.family || '',
            baseUSD,
            inM: newIn / 1e6,
            caM: cachedIn / 1e6,
            outM: outTok / 1e6,
          },
          fitStore ?? null,
          tierPrefix,
        );
        if (pred && pred.quotaPct5h > 0) {
          pct = w.spanKey === '7d'
            ? (pred.quotaPct7d && pred.quotaPct7d > 0
                ? pred.quotaPct7d
                : (gamma && gamma > 0 ? pred.quotaPct5h / gamma : 0))
            : pred.quotaPct5h;
        }
      }
    }
    if (!(pct > 0) && c.priced && (c.costUSD || 0) > 0 && winFullUSD > 0) {
      pct = (c.costUSD / winFullUSD) * 100;
    }
    if (!(pct > 0)) continue;

    sumPct += pct;
    sumNewIn += newIn;
    sumCachedIn += cachedIn;
    sumOut += outTok;
    sampleCalls += 1;
  }

  const sumTotal = sumNewIn + sumCachedIn + sumOut;
  if (sampleCalls === 0 || !(sumPct > 0) || !(sumTotal > 0)) return null;

  const sumPrompt = sumNewIn + sumCachedIn;
  const cacheHitPct = sumPrompt > 0 ? (sumCachedIn / sumPrompt) * 100 : 0;
  const outSharePct = (sumOut / sumTotal) * 100;
  const scaleFull = 100 / sumPct;
  const remFrac = Math.max(0, Math.min(100, w.remainingPct ?? 0)) / 100;

  const fullTotalTokens = Math.round(sumTotal * scaleFull);
  const fullNewInputTokens = Math.round(sumNewIn * scaleFull);
  const fullCachedTokens = Math.round(sumCachedIn * scaleFull);
  const fullOutputTokens = Math.round(sumOut * scaleFull);
  const isProvisional = !(w.estConfidence === 'high' || (hasTrustedPoolFit(fit, 2) && fit?.quality === 'high'));

  return {
    remainingTotalTokens: Math.round(fullTotalTokens * remFrac),
    fullTotalTokens,
    remainingNewInputTokens: Math.round(fullNewInputTokens * remFrac),
    fullNewInputTokens,
    remainingCachedTokens: Math.round(fullCachedTokens * remFrac),
    fullCachedTokens,
    remainingOutputTokens: Math.round(fullOutputTokens * remFrac),
    fullOutputTokens,
    cacheHitPct: Number(cacheHitPct.toFixed(1)),
    outSharePct: Number(outSharePct.toFixed(2)),
    sampleCalls,
    basisWindow,
    isProvisional,
  };
}
