import { useNowMs } from '../../hooks/useNow';
import type { Translations } from '../../i18n';
import type { StatsSnapshot } from '../../types/telemetry';
import {
  computeHeadroomTurns,
  computeNextCallQuote,
  fmtClock,
  fmtDurationShort,
  fmtNum,
  fmtQuotaPct,
  fmtTps,
  fmtTtlDuration,
  fmtUsd,
  formatSessionQuotaTiny,
  formatSessionQuotaTip,
  friendlyFamilyName,
  getEffectiveContextState,
} from '../../utils/format';

interface PulseBarProps {
  snap: StatsSnapshot | null;
  t: Translations;
  visible?: boolean;
}

export function PulseBar({ snap, t, visible = true }: PulseBarProps) {
  const nowMs = useNowMs();
  const found = Boolean(snap?.found);
  const latest = snap?.latest || null;
  const active = snap?.activeStep || null;
  const s = snap?.summary;

  let genText = 'GEN --';
  let genCls = 'pulse-chip';

  const safetyRetry = active?.stepType === 15 && active.retryInfo?.kind === 'safety_filter'
    ? active.retryInfo
    : null;
  if (found && active?.stepType === 17) {
    genText = t.liveRetryBadge(active.retryAttempt || 1);
    genCls = 'pulse-chip is-bad font-semibold';
  } else if (found && active?.stepType === 23) {
    genText = t.compactLiveBadge;
    genCls = 'pulse-chip is-compact';
  } else if (found && safetyRetry) {
    genText = t.safetyRetryPulse(safetyRetry.blockedCount, safetyRetry.retriesRemaining);
    genCls = 'pulse-chip is-bad font-semibold';
  } else if (found && active?.stepType === 15 && !latest) {
    genText = active.streamStartMs > 0 ? t.liveStreamBadge : t.liveWaitBadge;
    genCls = 'pulse-chip is-ok';
  } else if (found && latest) {
    const genVal = latest.isBuffered
      ? fmtTps(snap?.latestSustained?.genTps || latest.e2eTps)
      : fmtTps(latest.genTps);
    if (active?.stepType === 15) {
      genText = active.streamStartMs > 0 ? `LIVE ${genVal} t/s` : t.liveWaitBadge;
      genCls = 'pulse-chip is-ok';
    } else {
      genText = `${genVal} t/s`;
      genCls = 'pulse-chip font-semibold';
    }
  }

  const effCtx = getEffectiveContextState(snap);
  let ctxText = 'CTX --';
  let ctxCls = 'pulse-chip';
  if (found && (latest || effCtx.isPostCompact)) {
    const pct = effCtx.pct;
    const prefix = effCtx.isEstimated ? '~' : '';
    const hr = computeHeadroomTurns(snap);
    const hrTag = hr
      ? hr.atLimit
        ? t.lang === 'zh'
          ? '即将压缩'
          : 'compact'
        : hr.turns === 0
          ? '<1t'
          : `~${hr.turns}t`
      : '';
    ctxText = hrTag ? `CTX ${prefix}${pct.toFixed(0)}% · ${hrTag}` : `CTX ${prefix}${pct.toFixed(1)}%`;
    ctxCls = `pulse-chip${pct >= 88 ? ' is-bad' : pct >= 70 ? ' is-warn' : ''}`;
  }

  const cachePred = found ? snap?.cacheTtl?.currentSession || null : null;
  const latestMs = cachePred?.lastCallMs || s?.latestCallMs || latest?.timestampMs || 0;
  let ageChip: { text: string; cls: string; tip: string } | null = null;
  if (found && latestMs > 0) {
    const ageSec = Math.max(0, Math.floor((nowMs - latestMs) / 1000));
    const ageStr = fmtDurationShort(ageSec);
    if (cachePred) {
      const quote = computeNextCallQuote(cachePred, ageSec);
      const prob = quote.survivalProb;
      const probPct = Math.round(prob * 100);
      const cls =
        prob < 0.4 ? 'pulse-chip is-bad' : prob < 0.75 ? 'pulse-chip is-warn' : 'pulse-chip text-hud-muted';
      const remSafeSec = Math.max(0, cachePred.p80Sec - ageSec);
      const remHalfSec = Math.max(0, cachePred.p50Sec - ageSec);
      const sourceLabel =
        cachePred.confidence === 'fitted'
          ? t.cacheTtlConfFitted(cachePred.longGapCount)
          : cachePred.confidence === 'provisional'
            ? t.cacheTtlConfProv(cachePred.longGapCount)
            : t.cacheTtlConfPrior;
      const missUsdStr = cachePred.missPenaltyUSD >= 0.001 ? fmtUsd(cachePred.missPenaltyUSD) : '';
      const missQuotaStr =
        cachePred.missPenaltyQuota5hPct && cachePred.missPenaltyQuota5hPct >= 0.01
          ? fmtQuotaPct(cachePred.missPenaltyQuota5hPct)
          : '';
      const hasQuotaQuote = quote.expectedQuota5hPct !== null && quote.expectedQuota5hPct >= 0.01;
      const hasUsdQuote = quote.expectedUSD >= 0.001;
      const multStr = quote.coldMultiplier >= 10 ? quote.coldMultiplier.toFixed(0) : quote.coldMultiplier.toFixed(1);
      const coldTag = quote.isCold && quote.coldMultiplier >= 1.6 ? (t.lang === 'zh' ? '冷 ' : 'COLD ') : '';
      const text = hasQuotaQuote
        ? `${coldTag}~${fmtQuotaPct(quote.expectedQuota5hPct)}`
        : hasUsdQuote
          ? `${coldTag}~${fmtUsd(quote.expectedUSD)}`
          : `TTL ~${probPct}%`;
      const quoteLine =
        hasQuotaQuote || hasUsdQuote
          ? t.lang === 'zh'
            ? `下一轮起步期望：~${fmtUsd(quote.expectedUSD)}${hasQuotaQuote ? ` (~${fmtQuotaPct(quote.expectedQuota5hPct)} 5h)` : ''} · 热 ${fmtUsd(quote.warmStartUSD)} → 冷 ${fmtUsd(quote.coldStartUSD)}${quote.coldMultiplier >= 1.2 ? ` (当前 ×${multStr})` : ''}`
            : `Expected next-turn prefill: ~${fmtUsd(quote.expectedUSD)}${hasQuotaQuote ? ` (~${fmtQuotaPct(quote.expectedQuota5hPct)} 5h)` : ''} · warm ${fmtUsd(quote.warmStartUSD)} → cold ${fmtUsd(quote.coldStartUSD)}${quote.coldMultiplier >= 1.2 ? ` (now ×${multStr})` : ''}`
          : undefined;
      ageChip = {
        text,
        cls,
        tip: t.cacheSurvTip({
          ageStr,
          lastClock: fmtClock(latestMs),
          probPct,
          familyName: friendlyFamilyName(cachePred.family),
          p80Str: fmtTtlDuration(cachePred.p80Sec),
          p50Str: fmtTtlDuration(cachePred.p50Sec),
          remSafeStr: remSafeSec >= 15 ? fmtTtlDuration(remSafeSec) : '',
          remHalfStr: remHalfSec >= 15 ? fmtTtlDuration(remHalfSec) : '',
          pastHalf: ageSec >= cachePred.p50Sec,
          sourceLabel,
          ctxTokStr: fmtNum(cachePred.cachedContextTokens),
          missUsdStr,
          missQuotaStr,
          quoteLine,
        }),
      };
    } else {
      const cls = ageSec >= 300 ? 'pulse-chip is-bad' : ageSec >= 120 ? 'pulse-chip is-warn' : 'pulse-chip text-hud-muted';
      ageChip = {
        text: t.cacheAgeLabel(ageStr),
        cls,
        tip: t.cacheAgeTip(ageStr, fmtClock(latestMs)),
      };
    }
  }

  const tree = found ? snap?.sessionInfo?.treeTotals : null;
  const rootTree = found ? snap?.sessionInfo?.rootTreeTotals || null : null;
  const childCount = tree?.descendantCount || 0;
  const childCost = tree?.childCostUSD || 0;
  const childCalls = tree?.childCalls || 0;
  const hasChildRollup = childCount > 0 && (childCost > 0 || childCalls > 0);
  const rootCost = s?.totalCostUSD || 0;
  const effCost = rootCost + childCost;
  const effPriced = (s?.pricedCount || 0) + (tree?.childPricedCount || 0);
  const hasRootTree = Boolean(rootTree && rootTree.costUSD > effCost);

  const showCost = Boolean(found && (effPriced > 0 || effCost > 0));
  const isZh = t.lang === 'zh';
  const rootTreeLine = hasRootTree && rootTree
    ? isZh
      ? `所属${rootTree.isSwarm ? '蜂群' : '主会话树'}总计：${fmtUsd(rootTree.costUSD)}（含 ${rootTree.descendantCount} 个子会话 · ${rootTree.calls} 次）`
      : `Parent ${rootTree.isSwarm ? 'Swarm' : 'tree'} total: ${fmtUsd(rootTree.costUSD)} (${rootTree.descendantCount} subagents · ${rootTree.calls} calls)`
    : '';
  const costTip = hasChildRollup
    ? isZh
      ? `本会话总计（含 ${childCount} 个${tree?.swarmWorkerCount ? ' Swarm/子会话' : '子会话'}）：${fmtUsd(effCost)}\n主会话：${fmtUsd(rootCost)} + 子会话：${fmtUsd(childCost)}${rootTreeLine ? `\n${rootTreeLine}` : ''}`
      : `Session total (incl. ${childCount} ${tree?.swarmWorkerCount ? 'Swarm/subagents' : 'subagents'}): ${fmtUsd(effCost)}\nMain: ${fmtUsd(rootCost)} + Subagents: ${fmtUsd(childCost)}${rootTreeLine ? `\n${rootTreeLine}` : ''}`
    : hasRootTree
      ? isZh
        ? `当前子会话：${fmtUsd(effCost)}\n${rootTreeLine}`
        : `This subsession: ${fmtUsd(effCost)}\n${rootTreeLine}`
      : undefined;
  const sessionQuota = found
    ? (hasChildRollup && tree?.quotaUsage ? tree.quotaUsage : s?.sessionQuota || snap?.sessionInfo?.quotaUsage || null)
    : null;
  const quotaStr = found ? formatSessionQuotaTiny(sessionQuota) : '';
  const quotaTip = quotaStr ? formatSessionQuotaTip(sessionQuota, t) : undefined;

  return (
    <div className={`pulse-bar-wrap${visible ? '' : ' is-hidden'}`} aria-hidden={!visible}>
      <div className="pulse-bar-inner">
        <div className="pulse-bar tabular-nums">
          <span className={genCls}>{genText}</span>
          <span className="text-hud-muted opacity-40" aria-hidden="true">·</span>
          <span className={ctxCls}>{ctxText}</span>
          {ageChip && (
            <>
              <span className="text-hud-muted opacity-40" aria-hidden="true">·</span>
              <span className={ageChip.cls} data-tip={ageChip.tip}>
                {ageChip.text}
              </span>
            </>
          )}
          {showCost && (
            <>
              <span className="text-hud-muted opacity-40" aria-hidden="true">·</span>
              <span className={`pulse-chip text-hud-fg-2${costTip ? ' cursor-help' : ''}`} data-tip={costTip}>
                {fmtUsd(effCost)}
              </span>
            </>
          )}
          {quotaStr && (
            <>
              <span className="text-hud-muted opacity-40" aria-hidden="true">·</span>
              <span className="pulse-chip text-hud-accent-ink font-semibold cursor-help" data-tip={quotaTip}>
                {quotaStr}
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
