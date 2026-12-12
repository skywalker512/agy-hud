/**
 * Unified backend Flight Advisory engine for AGY-HUD.
 * Consumed by `/api/stats` (HUD single-slot advisory bar), CLI `--inspect`, and `/agy-hud` skill.
 *
 * Strictly 3 high-signal rules at v1.3:
 *   1. `quota_wall`       — 5h quota hits wall within <=45m (trusted fit) + model-switch runway math
 *   2. `ttft_attribution` — latest turn TTFT slow-call verdict (replaces standalone Hero banner)
 *   3. `cold_compact`     — context >=65% (or <=6t headroom) AND cache already cold (S < 0.5)
 */

import { computePreFlightQuote, type CacheTtlOverview } from './cache-ttl.ts';
import { resolveModelPricing } from './pricing.ts';
import { resolveModelFamily } from './quota-fitter.ts';

export type AdvisoryKind = 'safety_retry' | 'api_retry' | 'quota_wall' | 'ttft_attribution' | 'cold_compact';
export type AdvisorySeverity = 'info' | 'warn' | 'bad';

export interface AdvisoryAction {
  kind: 'copy';
  labelEn: string;
  labelZh: string;
  text: string;
}

export interface HudAdvisory {
  id: AdvisoryKind;
  severity: AdvisorySeverity;
  /** Stable signature for per-session dismiss memory */
  sig: string;
  titleEn: string;
  titleZh: string;
  evidenceEn: string;
  evidenceZh: string;
  tipEn: string;
  tipZh: string;
  action?: AdvisoryAction;
  meta?: Record<string, string | number | boolean | null>;
}

export interface EvaluateAdvisoriesInput {
  nowMs?: number;
  telemetry: any;
  accountQuota?: any;
  cacheTtl?: CacheTtlOverview | null;
  geminiPulse?: any;
  headroomTurns?: number | null;
}

const FRIENDLY_FAMILY_NAMES: Record<string, string> = {
  'gemini-4-neon': 'Gemini 4 Neon',
  'gemini-4-hydrogen': 'Gemini 4 Hydrogen',
  'gemini-3.8-flash': 'Gemini 3.8 Flash',
  'gemini-3-pro': 'Gemini 3 Pro',
  'gemini-3-flash': 'Gemini 3 Flash',
  'gemini-2.5-pro': 'Gemini 2.5 Pro',
  'gemini-2.5-flash': 'Gemini 2.5 Flash',
  'claude-opus-5.5': 'Claude Opus 5.5',
  'claude-opus-4.6': 'Claude Opus 4.6',
  'claude-sonnet-4.6': 'Claude Sonnet 4.6',
  'claude-sonnet-4.5': 'Claude Sonnet 4.5',
  'claude-haiku-4.5': 'Claude Haiku 4.5',
  'gpt-5.4': 'GPT-5.4',
  'gpt-5.3': 'GPT-5.3',
};

function friendlyFamily(family: string): string {
  if (!family) return 'Model';
  return FRIENDLY_FAMILY_NAMES[family] || family;
}

function fmtDurShort(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m}m`;
  const h = s / 3600;
  return h < 10 ? `${h.toFixed(1)}h` : `${Math.round(h)}h`;
}

function fmtUsdShort(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '$0.00';
  if (v < 0.01) return `$${v.toFixed(4)}`;
  if (v < 10) return `$${v.toFixed(2)}`;
  return `$${v.toFixed(1)}`;
}

function fmtTokShort(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return `${Math.round(n)}`;
}

function fmtSecShort(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec < 0) return '--';
  return sec >= 10 ? `${sec.toFixed(1)}s` : `${sec.toFixed(2)}s`;
}

function estimateModelUnitQuotaPct(mf: any): number | null {
  if (!mf) return null;
  // Standard representative coding turn: 5k new input + 100k cached input + 2k output
  const newIn = 5_000;
  const cachedIn = 100_000;
  const outTok = 2_000;
  if (Array.isArray(mf.tokenWeights) && mf.tokenWeights.length >= 3) {
    const w0 = Math.max(0, Number(mf.tokenWeights[0] || 0));
    const w1 = Math.max(0, Number(mf.tokenWeights[1] || 0));
    const w2 = Math.max(0, Number(mf.tokenWeights[2] || 0));
    const pct = (newIn * w0 + cachedIn * w1 + outTok * w2) / 1e6;
    return pct > 1e-6 ? pct : null;
  }
  const beta = Number(mf.beta || 0);
  if (!(beta > 0)) return null;
  if (Array.isArray(mf.baseRates) && mf.baseRates.length >= 3) {
    const r0 = Math.max(0, Number(mf.baseRates[0] || 0));
    const r1 = Math.max(0, Number(mf.baseRates[1] || 0));
    const r2 = Math.max(0, Number(mf.baseRates[2] || 0));
    const baseUsd = (newIn * r0 + cachedIn * r1 + outTok * r2) / 1e6;
    const pct = beta * baseUsd;
    return pct > 1e-6 ? pct : null;
  }
  const rates = resolveModelPricing(mf.family || '', mf.family || '', mf.family || '');
  if (rates) {
    const baseUsd = (newIn * rates.input + cachedIn * rates.cached + outTok * rates.output) / 1e6;
    const pct = beta * baseUsd;
    return pct > 1e-6 ? pct : null;
  }
  return null;
}

function evaluateQuotaWallAdvisory(
  telemetry: any,
  accountQuota: any,
  nowMs: number,
): HudAdvisory | null {
  if (!accountQuota?.available || !Array.isArray(accountQuota.pools) || !accountQuota.pools.length) {
    return null;
  }
  const srcModel = telemetry?.currentModel || telemetry?.latest || null;
  const curFamily = srcModel
    ? resolveModelFamily(srcModel.modelId || '', srcModel.modelDisplay || '', srcModel.model || '')
    : '';

  // Prefer the pool matching the active model family; fallback to most urgent pool
  let bestCandidate: {
    pool: any;
    w5: any;
    exhaustInSec: number;
    remPct: number;
    remResetSec: number;
    isCurrentPool: boolean;
  } | null = null;

  for (const pool of accountQuota.pools) {
    const wins: any[] = Array.isArray(pool.windows) ? pool.windows : [];
    const w5 = wins.find((w) => w?.spanKey === '5h');
    if (!w5 || w5.disabled) continue;
    const rw = w5.runway;
    if (!rw || rw.status === 'exhausted' || !rw.willExhaustBeforeReset) continue;

    // Require trusted fit quality so we don't emit false switch math on uncalibrated priors
    const fitTrusted =
      (pool.fitSummary?.quality === 'high' && !pool.fitSummary?.driftWarning) ||
      w5.estConfidence === 'high';
    if (!fitTrusted) continue;

    const remResetSec = w5.resetAtMs > nowMs ? Math.max(0, (w5.resetAtMs - nowMs) / 1000) : 0;
    const exhaustInSec =
      typeof rw.exhaustAtMs === 'number' && rw.exhaustAtMs > nowMs
        ? Math.max(0, (rw.exhaustAtMs - nowMs) / 1000)
        : Math.max(0, Number(rw.exhaustInSec || 0));
    if (!(exhaustInSec > 0 && exhaustInSec <= 45 * 60)) continue;
    if (remResetSec > 0 && exhaustInSec >= remResetSec) continue;

    const models: any[] = Array.isArray(pool.fitSummary?.models) ? pool.fitSummary.models : [];
    const isCurrentPool = Boolean(curFamily && models.some((m) => m?.family === curFamily));
    const remPct = Math.max(0, Math.min(100, Number(w5.remainingPct ?? pool.remainingPct ?? 0)));

    if (
      !bestCandidate ||
      (isCurrentPool && !bestCandidate.isCurrentPool) ||
      (isCurrentPool === bestCandidate.isCurrentPool && exhaustInSec < bestCandidate.exhaustInSec)
    ) {
      bestCandidate = { pool, w5, exhaustInSec, remPct, remResetSec, isCurrentPool };
    }
  }

  if (!bestCandidate) return null;
  const { pool, exhaustInSec, remPct, remResetSec } = bestCandidate;
  const models: any[] = Array.isArray(pool.fitSummary?.models) ? pool.fitSummary.models : [];
  const curModelFit = curFamily ? models.find((m) => m?.family === curFamily) : null;
  const curUnitPct = curModelFit ? estimateModelUnitQuotaPct(curModelFit) : null;

  let bestAlt: { family: string; ratio: number; extendedSec: number } | null = null;
  if (curUnitPct && curUnitPct > 0) {
    for (const m of models) {
      if (!m?.family || m.family === curFamily) continue;
      const altUnitPct = estimateModelUnitQuotaPct(m);
      if (!altUnitPct || altUnitPct <= 0) continue;
      const ratio = curUnitPct / altUnitPct;
      if (ratio < 1.6) continue;
      const extendedSec = Math.round(exhaustInSec * ratio);
      if (!bestAlt || ratio > bestAlt.ratio) {
        bestAlt = { family: m.family, ratio, extendedSec };
      }
    }
  }

  const poolLabel = String(pool.label || '5h');
  const wallStr = fmtDurShort(exhaustInSec);
  const resetStr = remResetSec > 0 ? fmtDurShort(remResetSec) : '';
  const severity: AdvisorySeverity = exhaustInSec <= 15 * 60 ? 'bad' : 'warn';

  if (bestAlt) {
    const altName = friendlyFamily(bestAlt.family);
    const extStr = fmtDurShort(Math.min(bestAlt.extendedSec, remResetSec > 0 ? remResetSec : bestAlt.extendedSec));
    const survivesReset = remResetSec > 0 && bestAlt.extendedSec >= remResetSec;
    const ratioStr = bestAlt.ratio >= 10 ? bestAlt.ratio.toFixed(0) : bestAlt.ratio.toFixed(1);
    return {
      id: 'quota_wall',
      severity,
      sig: `${poolLabel}:${Math.floor(remPct / 5)}:${bestAlt.family}`,
      titleEn: survivesReset
        ? `${poolLabel} hits wall in ~${wallStr} · ${altName} stretches to reset`
        : `${poolLabel} hits wall in ~${wallStr} · ${altName} extends to ~${extStr}`,
      titleZh: survivesReset
        ? `${poolLabel} 约 ${wallStr} 耗尽 · 切 ${altName} 可撑到重置`
        : `${poolLabel} 约 ${wallStr} 耗尽 · 切 ${altName} 可延至 ~${extStr}`,
      evidenceEn: `${Math.round(remPct)}% left · ×${ratioStr} lighter`,
      evidenceZh: `余 ${Math.round(remPct)}% · 省 ×${ratioStr}`,
      tipEn: [
        `At your current burn rate, ${poolLabel} 5h quota (${Math.round(remPct)}% left) runs out in ~${wallStr}${resetStr ? ` (${resetStr} until reset)` : ''}.`,
        `Based on your calibrated local fit, switching from ${friendlyFamily(curFamily)} to ${altName} reduces 5h burn by ~${ratioStr}×.`,
      ].join('\n'),
      tipZh: [
        `按当前消耗速率，${poolLabel} 5h 额度（余 ${Math.round(remPct)}%）预计在约 ${wallStr} 后耗尽${resetStr ? `（距重置还有 ${resetStr}）` : ''}。`,
        `基于本机已校准的模型系数，从 ${friendlyFamily(curFamily)} 切到 ${altName} 可将 5h 消耗降至约 1/${ratioStr}。`,
      ].join('\n'),
      meta: {
        poolLabel,
        remainingPct: Number(remPct.toFixed(1)),
        exhaustInSec: Math.round(exhaustInSec),
        altFamily: bestAlt.family,
        ratio: Number(bestAlt.ratio.toFixed(2)),
      },
    };
  }

  return {
    id: 'quota_wall',
    severity,
    sig: `${poolLabel}:${Math.floor(remPct / 5)}:none`,
    titleEn: `${poolLabel} 5h quota hits wall in ~${wallStr}`,
    titleZh: `${poolLabel} 5h 额度预计约 ${wallStr} 后耗尽`,
    evidenceEn: `${Math.round(remPct)}% left${resetStr ? ` · resets in ${resetStr}` : ''}`,
    evidenceZh: `余 ${Math.round(remPct)}%${resetStr ? ` · ${resetStr} 后重置` : ''}`,
    tipEn: `${poolLabel} 5h quota has ${Math.round(remPct)}% left and is projected to exhaust in ~${wallStr}${resetStr ? ` before the ${resetStr} reset` : ''}.`,
    tipZh: `${poolLabel} 5h 额度剩余 ${Math.round(remPct)}%，按当前速率约 ${wallStr} 后触顶${resetStr ? `（距重置 ${resetStr}）` : ''}。`,
    meta: {
      poolLabel,
      remainingPct: Number(remPct.toFixed(1)),
      exhaustInSec: Math.round(exhaustInSec),
      altFamily: null,
      ratio: null,
    },
  };
}

function evaluateSafetyRetryAdvisory(
  telemetry: any,
  nowMs: number,
): HudAdvisory | null {
  const activeStep = telemetry?.activeStep;
  const retryInfo = activeStep?.stepType === 15 ? activeStep?.retryInfo : null;

  // 1. Actively retrying after a content safety filter block (highest priority — explains why user is waiting!)
  if (retryInfo && retryInfo.kind === 'safety_filter') {
    const blocked = Math.max(1, Number(retryInfo.blockedCount || 1));
    const attempt = Math.max(blocked + 1, Number(retryInfo.attemptNumber || blocked + 1));
    const rem = typeof retryInfo.retriesRemaining === 'number' ? retryInfo.retriesRemaining : null;
    const wastedSec = Math.max(0, Number(retryInfo.wastedSec || 0));
    const wastedCost = Math.max(0, Number(retryInfo.wastedCostUSD || 0));
    const liveStepWaitSec = activeStep?.createdAtMs > 0
      ? Math.max(0, (nowMs - activeStep.createdAtMs) / 1000)
      : 0;
    const totalWaitSec = retryInfo.firstBlockedAtMs > 0
      ? Math.max(wastedSec + liveStepWaitSec, (nowMs - retryInfo.firstBlockedAtMs) / 1000)
      : wastedSec + liveStepWaitSec;

    const severity: AdvisorySeverity = (rem === 0 || blocked >= 2) ? 'bad' : 'warn';
    const titleEn = rem === 0
      ? `Safety filter blocked ${blocked}× · final retry running`
      : rem !== null
        ? `Safety filter blocked · auto-retrying (${blocked}× blocked, ${rem} left)`
        : `Safety filter blocked · auto-retrying (attempt #${attempt})`;
    const titleZh = rem === 0
      ? `安全分类器已连续拦截 ${blocked} 次 · 正在进行最后一次重试`
      : rem !== null
        ? `安全分类器拦截 · 后台自动重试中（已拦 ${blocked} 次，余 ${rem} 次）`
        : `安全分类器拦截 · 后台自动重试中（第 ${attempt} 次尝试）`;

    const evEnBits: string[] = [];
    const evZhBits: string[] = [];
    if (totalWaitSec >= 1) {
      evEnBits.push(`waiting ${fmtSecShort(totalWaitSec)}`);
      evZhBits.push(`已等 ${fmtSecShort(totalWaitSec)}`);
    }
    if (wastedCost >= 0.005) {
      evEnBits.push(`${fmtUsdShort(wastedCost)} burned`);
      evZhBits.push(`已白耗 ${fmtUsdShort(wastedCost)}`);
    }

    const tipEn = [
      `Why it is taking long: the model output was blocked by content safety filters (${blocked}×) and Antigravity is silently retrying in the background.`,
      rem !== null ? `Retries remaining: ${rem} (running attempt #${attempt}).` : `Running attempt #${attempt}.`,
      wastedSec > 0 ? `Prior blocked attempts burned ${fmtSecShort(wastedSec)}${wastedCost >= 0.005 ? ` (${fmtUsdShort(wastedCost)})` : ''}.` : '',
      retryInfo.shortMessage ? `Filter reason: ${retryInfo.shortMessage}` : '',
    ].filter(Boolean).join('\n');

    const tipZh = [
      `正在等什么：模型前序输出被内容安全分类器拦截（已连续拦截 ${blocked} 次），Antigravity 正在后台静默重新生成。`,
      rem !== null ? `剩余重试次数：${rem}（当前为第 ${attempt} 次尝试）。` : `当前为第 ${attempt} 次尝试。`,
      wastedSec > 0 ? `前序被拦截请求已白耗 ${fmtSecShort(wastedSec)}${wastedCost >= 0.005 ? `（${fmtUsdShort(wastedCost)}）` : ''}。` : '',
      retryInfo.shortMessage ? `拦截原文：${retryInfo.shortMessage}` : '',
    ].filter(Boolean).join('\n');

    return {
      id: 'safety_retry',
      severity,
      sig: `live:${blocked}:${rem ?? 'u'}`,
      titleEn,
      titleZh,
      evidenceEn: evEnBits.join(' · '),
      evidenceZh: evZhBits.join(' · '),
      tipEn,
      tipZh,
      meta: {
        active: true,
        blockedCount: blocked,
        attemptNumber: attempt,
        retriesRemaining: rem,
        maxRetries: retryInfo.maxRetries ?? null,
        wastedSec: Number(wastedSec.toFixed(1)),
        wastedCostUSD: Number(wastedCost.toFixed(4)),
      },
    };
  }

  // 2. Idle / finished turn that suffered safety blocks
  const latestSafety = telemetry?.latestTurnSafety;
  if (!latestSafety || !(latestSafety.blockedCount > 0)) return null;

  const blocked = Number(latestSafety.blockedCount || 0);
  const wastedSec = Math.max(0, Number(latestSafety.wastedSec || 0));
  const wastedCost = Math.max(0, Number(latestSafety.wastedCostUSD || 0));
  const turnKey = latestSafety.turnIndex ?? 'last';

  if (!latestSafety.recovered) {
    const exhausted = Boolean(latestSafety.retriesExhausted);
    return {
      id: 'safety_retry',
      severity: 'bad',
      sig: `ended:${turnKey}:${blocked}:${exhausted ? 1 : 0}`,
      titleEn: exhausted
        ? `Blocked by safety filter (${blocked}×) · retries exhausted`
        : `Latest response blocked by safety filter (${blocked}×)`,
      titleZh: exhausted
        ? `响应被安全分类器拦截（共 ${blocked} 次）· 自动重试已耗尽`
        : `最新响应被安全分类器拦截（${blocked} 次）`,
      evidenceEn: [
        wastedSec >= 1 ? `${fmtSecShort(wastedSec)} burned` : '',
        wastedCost >= 0.005 ? fmtUsdShort(wastedCost) : '',
      ].filter(Boolean).join(' · '),
      evidenceZh: [
        wastedSec >= 1 ? `白耗 ${fmtSecShort(wastedSec)}` : '',
        wastedCost >= 0.005 ? fmtUsdShort(wastedCost) : '',
      ].filter(Boolean).join(' · '),
      tipEn: [
        `The latest turn hit Google's content safety filter ${blocked} time(s)${exhausted ? ' and exhausted automatic retries' : ''}.`,
        wastedSec > 0 ? `Time & cost burned on blocked attempts: ${fmtSecShort(wastedSec)}${wastedCost >= 0.005 ? ` / ${fmtUsdShort(wastedCost)}` : ''}.` : '',
        latestSafety.shortMessage ? `Reason: ${latestSafety.shortMessage}` : '',
      ].filter(Boolean).join('\n'),
      tipZh: [
        `本轮触发了 ${blocked} 次内容安全分类器拦截${exhausted ? '，且自动重试次数已耗尽' : ''}。`,
        wastedSec > 0 ? `被拦截调用累计白耗：${fmtSecShort(wastedSec)}${wastedCost >= 0.005 ? ` / ${fmtUsdShort(wastedCost)}` : ''}。` : '',
        latestSafety.shortMessage ? `拦截原因：${latestSafety.shortMessage}` : '',
      ].filter(Boolean).join('\n'),
      meta: {
        active: false,
        recovered: false,
        retriesExhausted: exhausted,
        blockedCount: blocked,
        wastedSec: Number(wastedSec.toFixed(1)),
        wastedCostUSD: Number(wastedCost.toFixed(4)),
      },
    };
  }

  // Recovered after multiple retries or significant delay (>= 2 blocks or >= 20s burned)
  if (blocked >= 2 || wastedSec >= 20) {
    return {
      id: 'safety_retry',
      severity: 'warn',
      sig: `rec:${turnKey}:${blocked}`,
      titleEn: `Recovered after ${blocked} safety-filter retries this turn`,
      titleZh: `本轮触发 ${blocked} 次安全拦截重试后恢复`,
      evidenceEn: [
        wastedSec >= 1 ? `+${fmtSecShort(wastedSec)} extra wait` : '',
        wastedCost >= 0.005 ? `${fmtUsdShort(wastedCost)} burned` : '',
      ].filter(Boolean).join(' · '),
      evidenceZh: [
        wastedSec >= 1 ? `多等 ${fmtSecShort(wastedSec)}` : '',
        wastedCost >= 0.005 ? `多耗 ${fmtUsdShort(wastedCost)}` : '',
      ].filter(Boolean).join(' · '),
      tipEn: [
        `This turn succeeded after ${blocked} blocked attempt(s) were silently retried by Antigravity.`,
        `Extra latency & cost from retries: ${fmtSecShort(wastedSec)}${wastedCost >= 0.005 ? ` / ${fmtUsdShort(wastedCost)}` : ''}.`,
      ].join('\n'),
      tipZh: [
        `本轮在后台静默经历了 ${blocked} 次内容安全分类器拦截重试后最终生成成功。`,
        `因重试额外增加的等待与费用：${fmtSecShort(wastedSec)}${wastedCost >= 0.005 ? ` / ${fmtUsdShort(wastedCost)}` : ''}。`,
      ].join('\n'),
      meta: {
        active: false,
        recovered: true,
        blockedCount: blocked,
        wastedSec: Number(wastedSec.toFixed(1)),
        wastedCostUSD: Number(wastedCost.toFixed(4)),
      },
    };
  }

  return null;
}

function retryCategoryLabelZh(cat: string | null | undefined, httpStatus: number | null | undefined, summary: string): string {
  const code = httpStatus ? `${httpStatus} ` : '';
  if (cat === 'capacity') return `${code}容量不足`;
  if (cat === 'rate_limit') return `${code}触发限流`;
  if (cat === 'network') return summary.includes('reset') ? '连接被重置' : summary.includes('EOF') ? '流意外中断' : '网络传输波动';
  if (cat === 'canceled') return '请求已取消';
  if (cat === 'auth') return `${code}权限校验失败`;
  if (cat === 'bad_request') return `${code}请求参数异常`;
  if (cat === 'server') return `${code}服务端异常`;
  return summary || '接口异常';
}

function evaluateApiRetryAdvisory(
  telemetry: any,
  nowMs: number,
): { advisory: HudAdvisory; isLive: boolean } | null {
  const activeStep = telemetry?.activeStep;
  const s = telemetry?.summary || {};
  const sessionRetries = Number(s.totalRetries || 0);
  const sessionRetryWait = Number(s.totalRetryWaitSec || 0);

  // 1) Live active retry backoff right now
  if (activeStep && activeStep.stepType === 17 && (activeStep.retryAttempt || 0) > 0) {
    const attempt = Number(activeStep.retryAttempt || 1);
    const cat = String(activeStep.retryCategory || 'other');
    const httpStatus = typeof activeStep.retryHttpStatus === 'number' ? activeStep.retryHttpStatus : null;
    const summaryEn = String(activeStep.retrySummary || 'API error');
    const summaryZh = retryCategoryLabelZh(cat, httpStatus, summaryEn);
    const firstMs = Number(activeStep.firstRetryAtMs || activeStep.createdAtMs || 0);
    const elapsedSec = firstMs > 0 && nowMs >= firstMs ? Math.max(0, (nowMs - firstMs) / 1000) : 0;
    const modelDisp = String(activeStep.modelDisplay || activeStep.model || '');
    const severity: AdvisorySeverity =
      attempt >= 3 || cat === 'capacity' || cat === 'rate_limit' ? 'bad' : 'warn';

    const capacityTipEn = cat === 'capacity'
      ? 'Antigravity routes through Google internal capacity pools (daily-cloudcode-pa), which can return 503 even when public Gemini Pulse is green. Switching model or effort tier often avoids the queue.'
      : cat === 'rate_limit'
        ? 'Upstream returned HTTP 429 rate limit. Pause concurrent Swarm/subagent bursts or switch model family temporarily.'
        : 'Antigravity is automatically backing off and retrying this request.';
    const capacityTipZh = cat === 'capacity'
      ? 'Antigravity 走的是 Google 内部容量池（daily-cloudcode-pa），即使公开 Gemini 大盘全绿也可能报 503 容量不足；持续重试时可尝试切换模型或思考档位绕开拥堵池。'
      : cat === 'rate_limit'
        ? '上游返回 429 限流，建议暂缓并行 Swarm/子代理突发请求或临时切换模型。'
        : 'Antigravity 正在按指数退避自动重试该请求。';

    return {
      isLive: true,
      advisory: {
        id: 'api_retry',
        severity,
        sig: `live:${activeStep.idx}:${attempt}:${cat}`,
        titleEn: `API retrying #${attempt} (${summaryEn})`,
        titleZh: `接口重试第 ${attempt} 次（${summaryZh}）`,
        evidenceEn: [
          elapsedSec >= 1 ? `waited ${fmtSecShort(elapsedSec)}` : '',
          modelDisp,
        ].filter(Boolean).join(' · '),
        evidenceZh: [
          elapsedSec >= 1 ? `已等待 ${fmtSecShort(elapsedSec)}` : '',
          modelDisp,
        ].filter(Boolean).join(' · '),
        tipEn: [
          `Attempt #${attempt} failed: ${activeStep.retryError || summaryEn}`,
          capacityTipEn,
        ].join('\n'),
        tipZh: [
          `第 ${attempt} 次尝试失败：${activeStep.retryError || summaryEn}`,
          capacityTipZh,
        ].join('\n'),
        meta: {
          live: true,
          attempt,
          category: cat,
          httpStatus,
        },
      },
    };
  }

  // 2) Latest completed invocation suffered noticeable retries or failed
  const latest = telemetry?.latest;
  if (!latest) return null;
  const retryCount = Number(latest.retryCount || 0);
  const retryWaitSec = Number(latest.retryWaitSec || 0);
  const callFailed = Boolean(latest.callFailed && !latest.callCanceled);
  if (!callFailed && !(retryCount >= 2 || (retryCount >= 1 && retryWaitSec >= 4))) {
    return null;
  }

  const cat = String(latest.retryErrorCategory || 'other');
  const httpStatus = typeof latest.retryHttpStatus === 'number' ? latest.retryHttpStatus : null;
  const summaryEn = String(latest.retryErrorSummary || 'API error');
  const summaryZh = retryCategoryLabelZh(cat, httpStatus, summaryEn);
  const waitStr = retryWaitSec > 0 ? fmtSecShort(retryWaitSec) : '';
  const severity: AdvisorySeverity =
    callFailed || retryCount >= 3 || retryWaitSec >= 15 ? 'bad' : 'warn';

  const attemptsList: any[] = Array.isArray(latest.retryAttempts) ? latest.retryAttempts : [];
  const attemptDetailLines = attemptsList.slice(0, 5).map(
    (a) => `#${a.attempt}: ${a.summary}${a.waitSec > 0 ? ` (+${fmtSecShort(a.waitSec)} backoff)` : ''}`,
  );
  const sessionNoteEn = sessionRetries > retryCount
    ? `Session total: ${sessionRetries} retries (+${fmtSecShort(sessionRetryWait)} backoff).`
    : '';
  const sessionNoteZh = sessionRetries > retryCount
    ? `本会话累计重试 ${sessionRetries} 次（退避共 +${fmtSecShort(sessionRetryWait)}）。`
    : '';

  return {
    isLive: false,
    advisory: {
      id: 'api_retry',
      severity,
      sig: `inv:${latest.idx}:${retryCount}:${Math.round(retryWaitSec)}:${callFailed ? 1 : 0}`,
      titleEn: callFailed
        ? `Last call failed (${summaryEn}${retryCount > 0 ? ` after ${retryCount}× retry` : ''})`
        : `Last call hit ${retryCount}× ${retryCount === 1 ? 'retry' : 'retries'}${waitStr ? ` (+${waitStr})` : ''} · ${summaryEn}`,
      titleZh: callFailed
        ? `上轮调用失败（${summaryZh}${retryCount > 0 ? ` · 重试 ${retryCount} 次后中止` : ''}）`
        : `上轮触发 ${retryCount} 次重试${waitStr ? `（退避 +${waitStr}）` : ''} · ${summaryZh}`,
      evidenceEn: [
        !callFailed && latest.ttftSec > 0 ? `model TTFT ${fmtSecShort(latest.ttftSec)}` : '',
        sessionRetries > retryCount ? `session ${sessionRetries}×` : '',
      ].filter(Boolean).join(' · '),
      evidenceZh: [
        !callFailed && latest.ttftSec > 0 ? `模型首字 ${fmtSecShort(latest.ttftSec)}` : '',
        sessionRetries > retryCount ? `会话累计 ${sessionRetries} 次` : '',
      ].filter(Boolean).join(' · '),
      tipEn: [
        callFailed
          ? `Call #${latest.idx + 1} terminated without output: ${summaryEn}.`
          : `Call #${latest.idx + 1} succeeded after ${retryCount} retries (+${waitStr || '0s'} backoff before the ${fmtSecShort(latest.ttftSec)} model TTFT).`,
        ...attemptDetailLines,
        sessionNoteEn,
      ].filter(Boolean).join('\n'),
      tipZh: [
        callFailed
          ? `调用 #${latest.idx + 1} 失败终止：${summaryZh}。`
          : `调用 #${latest.idx + 1} 在经历 ${retryCount} 次重试（退避等待 +${waitStr || '0s'}，不含模型自身 ${fmtSecShort(latest.ttftSec)} 首字耗时）后成功。`,
        ...attemptDetailLines,
        sessionNoteZh,
      ].filter(Boolean).join('\n'),
      meta: {
        live: false,
        invIdx: latest.idx,
        retryCount,
        retryWaitSec: Number(retryWaitSec.toFixed(2)),
        category: cat,
        httpStatus,
        callFailed,
      },
    },
  };
}

function evaluateTtftAttributionAdvisory(
  telemetry: any,
  geminiPulse: any,
): HudAdvisory | null {
  const attr = geminiPulse?.attribution;
  if (!attr || attr.verdict === 'normal') return null;
  if (telemetry?.latest?.isSafetyBlocked) return null;

  // Suppress while actively waiting for the very first token of a new call or retrying
  const activeStep = telemetry?.activeStep;
  if (activeStep?.stepType === 17 || (activeStep?.stepType === 15 && !(activeStep.streamStartMs > 0))) {
    return null;
  }

  const gP50 = attr.globalP50TtftSec !== null && attr.globalP50TtftSec !== undefined ? fmtSecShort(attr.globalP50TtftSec) : '';
  const vP50 = attr.vercelP50TtftSec !== null && attr.vercelP50TtftSec !== undefined ? fmtSecShort(attr.vercelP50TtftSec) : '';
  const evEnBits: string[] = [];
  const evZhBits: string[] = [];
  if (attr.localP50TtftSec !== null && attr.localP50TtftSec !== undefined) {
    evEnBits.push(`Mine ${fmtSecShort(attr.localP50TtftSec)}`);
    evZhBits.push(`本机 ${fmtSecShort(attr.localP50TtftSec)}`);
  }
  if (gP50) {
    evEnBits.push(`OR ${gP50}`);
    evZhBits.push(`OR ${gP50}`);
  }
  if (vP50) {
    evEnBits.push(`Vercel ${vP50}`);
    evZhBits.push(`Vercel ${vP50}`);
  }
  const evEn = evEnBits.join(' · ');
  const evZh = evZhBits.join(' · ');

  const tipEn = [
    `TTFT attribution: ${attr.verdict}`,
    `This turn: ${fmtSecShort(attr.currentTtftSec)} (new input ${fmtTokShort(attr.currentNewInput)})`,
    evEn ? `Baselines: ${evEn}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const tipZh = [
    `首字延迟归因：${attr.verdict}`,
    `本轮首字：${fmtSecShort(attr.currentTtftSec)}（新输入 ${fmtTokShort(attr.currentNewInput)} tok）`,
    evZh ? `基线对比：${evZh}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const sig = `${attr.verdict}:${Math.round(Number(attr.currentTtftSec || 0))}`;

  if (attr.verdict === 'upstream_degraded') {
    return {
      id: 'ttft_attribution',
      severity: 'bad',
      sig,
      titleEn: `Upstream Gemini slow right now${gP50 ? ` (Global P50 ${gP50})` : ''}`,
      titleZh: `上游 Gemini 当前整体偏慢${gP50 ? `（大盘 P50 ${gP50}）` : ''}`,
      evidenceEn: evEn,
      evidenceZh: evZh,
      tipEn,
      tipZh,
      meta: { verdict: attr.verdict, currentTtftSec: attr.currentTtftSec },
    };
  }
  if (attr.verdict === 'cache_miss') {
    return {
      id: 'ttft_attribution',
      severity: 'warn',
      sig,
      titleEn: `Slow TTFT from cache miss (${fmtTokShort(attr.currentNewInput)} re-prefill)`,
      titleZh: `缓存失效触发重算（重算 ${fmtTokShort(attr.currentNewInput)} tok）`,
      evidenceEn: evEn,
      evidenceZh: evZh,
      tipEn,
      tipZh,
      meta: { verdict: attr.verdict, currentTtftSec: attr.currentTtftSec },
    };
  }
  if (attr.verdict === 'large_context') {
    const ctxStr = fmtTokShort(attr.currentCtxTokens || attr.currentNewInput);
    const avgStr = attr.globalAvgCtxTokens ? fmtTokShort(attr.globalAvgCtxTokens) : '';
    return {
      id: 'ttft_attribution',
      severity: 'info',
      sig,
      titleEn: `Slow TTFT from large context (${ctxStr} tok)`,
      titleZh: `大上下文拉长首字等待（${ctxStr} tok）`,
      evidenceEn: avgStr ? `avg ${avgStr}${evEn ? ` · ${evEn}` : ''}` : evEn,
      evidenceZh: avgStr ? `均 ${avgStr}${evZh ? ` · ${evZh}` : ''}` : evZh,
      tipEn,
      tipZh,
      meta: { verdict: attr.verdict, currentTtftSec: attr.currentTtftSec },
    };
  }
  return null;
}

function resolveCompactionKeepRatio(compactions: any[]): number {
  const ratios: number[] = [];
  for (const c of compactions) {
    const before = Number(c?.beforeCtx ?? c?.beforeTokens ?? 0);
    const after = Number(c?.afterCtx ?? c?.afterTokens ?? 0);
    if (before >= 20_000 && after > 0 && after < before) {
      ratios.push(after / before);
    }
  }
  if (!ratios.length) return 0.28;
  ratios.sort((a, b) => a - b);
  const med = ratios[Math.floor(ratios.length / 2)];
  return Math.max(0.15, Math.min(0.55, med));
}

function buildFocusedCompactCommand(contextBreakdown: any): string {
  const topToolResults: { name: string; tokens: number }[] = Array.isArray(contextBreakdown?.toolResultsByTool)
    ? contextBreakdown.toolResultsByTool
        .filter((x: any) => x?.name && Number(x?.tokens || 0) >= 4_000)
        .slice(0, 2)
    : [];
  if (topToolResults.length > 0) {
    const names = topToolResults.map((x) => x.name).join(' and ');
    return `/compact keep active edits, key decisions, and next steps; drop verbose ${names} outputs`;
  }
  return '/compact keep current goal, modified files, and pending next steps';
}

function evaluateColdCompactAdvisory(
  telemetry: any,
  cacheTtl: CacheTtlOverview | null | undefined,
  headroomTurns: number | null | undefined,
  nowMs: number,
): HudAdvisory | null {
  const activeStep = telemetry?.activeStep;
  if (activeStep?.stepType === 23 || telemetry?.pendingCompact) return null;

  const pred = cacheTtl?.currentSession;
  if (!pred || !(pred.lastCallMs > 0)) return null;

  const latest = telemetry?.latest || null;
  const ctxUsed = Math.max(
    0,
    Number(latest?.totalPromptTokens || latest?.totalContext || pred.cachedContextTokens || 0),
  );
  const ctxLimit = Math.max(0, Number(latest?.contextLimit || telemetry?.summary?.contextLimit || 0));
  if (ctxUsed < 40_000 || !(ctxLimit > 0)) return null;

  const ctxPct = (ctxUsed / ctxLimit) * 100;
  const highContext = ctxPct >= 65 || (typeof headroomTurns === 'number' && headroomTurns <= 6);
  if (!highContext) return null;

  const ageSec = Math.max(0, Math.floor((nowMs - pred.lastCallMs) / 1000));
  const quote = computePreFlightQuote(pred, ageSec);
  // Only trigger once prompt cache is already cold (S < 0.5), so /compact wastes zero warm cache
  if (!quote.isCold) return null;

  const compactions = Array.isArray(telemetry?.compactions) ? telemetry.compactions : [];
  const keepRatio = resolveCompactionKeepRatio(compactions);
  const savedFrac = Math.max(0.2, Math.min(0.85, 1 - keepRatio));
  const savedTokens = Math.round(ctxUsed * savedFrac);
  const savedNextTurnUSD = Number((quote.coldStartUSD * savedFrac).toFixed(4));
  const savedWarmTurnUSD = Number((quote.warmStartUSD * savedFrac).toFixed(4));
  const compactCmd = buildFocusedCompactCommand(telemetry?.contextBreakdown);
  const survPct = Math.round(quote.survivalProb * 100);

  return {
    id: 'cold_compact',
    severity: ctxPct >= 82 ? 'warn' : 'info',
    sig: `${Math.floor(ctxPct / 10)}:${compactions.length}`,
    titleEn: `Cache cold (${survPct}%) at ${Math.round(ctxPct)}% ctx · sweet spot to /compact`,
    titleZh: `缓存已冷（~${survPct}%）且上下文 ${Math.round(ctxPct)}% · 现在 /compact 最划算`,
    evidenceEn:
      savedNextTurnUSD >= 0.005
        ? `saves ~${fmtUsdShort(savedNextTurnUSD)} next turn · -${fmtTokShort(savedTokens)}`
        : `frees ~${fmtTokShort(savedTokens)} tok`,
    evidenceZh:
      savedNextTurnUSD >= 0.005
        ? `下轮立省 ~${fmtUsdShort(savedNextTurnUSD)} · 释 ~${fmtTokShort(savedTokens)}`
        : `约释放 ${fmtTokShort(savedTokens)} tok`,
    tipEn: [
      `Prompt cache survival is already ~${survPct}%, so your next turn will likely pay cold re-prefill anyway (~${fmtUsdShort(quote.coldStartUSD)}).`,
      `Compacting now wastes zero warm cache, trims ~${fmtTokShort(savedTokens)} tok (${Math.round(savedFrac * 100)}%), saves ~${fmtUsdShort(savedNextTurnUSD)} immediately and ~${fmtUsdShort(savedWarmTurnUSD)}/turn after.`,
      `Suggested command: ${compactCmd}`,
    ].join('\n'),
    tipZh: [
      `当前缓存存活概率已降至 ~${survPct}%，下一轮大概率要付冷启动全量重算（约 ${fmtUsdShort(quote.coldStartUSD)}）。`,
      `此时 /compact 不浪费任何热缓存，预计释放 ~${fmtTokShort(savedTokens)} tok（-${Math.round(savedFrac * 100)}%），下轮立省 ~${fmtUsdShort(savedNextTurnUSD)}，后续每轮省 ~${fmtUsdShort(savedWarmTurnUSD)}。`,
      `建议命令：${compactCmd}`,
    ].join('\n'),
    action: {
      kind: 'copy',
      labelEn: 'Copy /compact',
      labelZh: '复制 /compact',
      text: compactCmd,
    },
    meta: {
      contextPct: Number(ctxPct.toFixed(1)),
      survivalProbPct: survPct,
      savedTokens,
      savedNextTurnUSD,
      savedWarmTurnUSD,
    },
  };
}

export function evaluateHudAdvisories(input: EvaluateAdvisoriesInput): HudAdvisory[] {
  const nowMs = input.nowMs ?? Date.now();
  const out: HudAdvisory[] = [];

  const safety = evaluateSafetyRetryAdvisory(input.telemetry, nowMs);
  if (safety) out.push(safety);

  const apiRetry = evaluateApiRetryAdvisory(input.telemetry, nowMs);
  if (apiRetry?.isLive) out.push(apiRetry.advisory);

  const qWall = evaluateQuotaWallAdvisory(input.telemetry, input.accountQuota, nowMs);
  if (qWall) out.push(qWall);

  if (apiRetry && !apiRetry.isLive) out.push(apiRetry.advisory);

  const ttft = evaluateTtftAttributionAdvisory(input.telemetry, input.geminiPulse);
  if (ttft) out.push(ttft);

  const compact = evaluateColdCompactAdvisory(
    input.telemetry,
    input.cacheTtl,
    input.headroomTurns,
    nowMs,
  );
  if (compact) out.push(compact);

  return out;
}
