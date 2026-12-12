import type { Translations } from '../../i18n';
import type { SessionInfo, TelemetrySummary } from '../../types/telemetry';
import {
  fmtCachePct,
  fmtDurationShort,
  fmtNum,
  fmtSec,
  fmtTps,
  fmtUsd,
  formatSessionQuotaTiny,
  formatSessionQuotaTip,
} from '../../utils/format';

interface KpiGridProps {
  found: boolean;
  hasLatest: boolean;
  summary: TelemetrySummary | undefined;
  sessionInfo?: SessionInfo | null;
  t: Translations;
}

function fmtKpiDuration(sec: number | undefined): string {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) return '--';
  if (sec >= 120) return fmtDurationShort(sec);
  return fmtSec(sec);
}

export function KpiGrid({ found, hasLatest, summary, sessionInfo, t }: KpiGridProps) {
  const active = Boolean(found && hasLatest && summary);
  const tree = found ? sessionInfo?.treeTotals : null;
  const rootTree = found ? sessionInfo?.rootTreeTotals || null : null;
  const childOut = tree?.childOutputTokens || 0;
  const childCount = tree?.descendantCount || 0;
  const childCost = tree?.childCostUSD || 0;
  const childSaved = tree?.childSavedUSD || 0;
  const childPriced = tree?.childPricedCount || 0;
  const childCalls = tree?.childCalls || 0;
  const hasChildOut = childCount > 0 && childOut > 0;
  const hasChildRollup = childCount > 0 && (childCost > 0 || childCalls > 0);
  const isZh = t.lang === 'zh';

  const avgGenNum = active ? fmtTps(summary?.avgGenTps) : '--';
  const avgE2eNum = active ? fmtTps(summary?.avgE2eTps) : '--';
  const peakNum = active ? fmtTps(summary?.peakGenTps) : '--';
  const avgCache = active ? fmtCachePct(summary?.avgCacheHitPct) : '--';
  const rootOut = summary?.totalOutput || 0;
  const effTotalOut = rootOut + childOut;
  const totalOutNum = active ? fmtNum(effTotalOut) : '--';
  const modelTimeDisp = active ? fmtKpiDuration(summary?.totalModelSec) : '--';
  const toolTimeDisp = active ? fmtKpiDuration(summary?.totalToolSec) : '--';
  const modelTimeExact = active ? fmtSec(summary?.totalModelSec) : '--';
  const toolTimeExact = active ? fmtSec(summary?.totalToolSec) : '--';

  const rootCost = summary?.totalCostUSD || 0;
  const rootSaved = summary?.totalSavedUSD || 0;
  const effCost = rootCost + childCost;
  const effSaved = rootSaved + childSaved;
  const effPriced = (summary?.pricedCount || 0) + childPriced;
  const effUnpriced = (summary?.unpricedCount || 0) + (tree?.childUnpricedCount || 0);
  const hasRootTree = Boolean(rootTree && rootTree.costUSD > effCost);
  const hasPricedCost = Boolean(found && (effPriced > 0 || effCost > 0));
  const costStr = hasPricedCost ? fmtUsd(effCost) : '--';
  const savedStr = hasPricedCost && effSaved > 0 ? fmtUsd(effSaved) : '';

  const rosterName = sessionInfo?.swarm?.selfMember?.rosterName;
  const spendLabel = hasRootTree
    ? (rosterName ? `@${rosterName}` : (isZh ? '本子会话' : 'Subsession'))
    : `${t.ctxMicroSession}${hasChildRollup ? ` · +${childCount}` : ''}`;
  const rootTreeSub = hasRootTree && rootTree
    ? `${rootTree.isSwarm ? (isZh ? '蜂群' : 'Swarm') : (isZh ? '主树' : 'Tree')} ${fmtUsd(rootTree.costUSD)}`
    : '';
  const rawSessionQuota = found
    ? (hasChildRollup && tree?.quotaUsage ? tree.quotaUsage : summary?.sessionQuota || sessionInfo?.quotaUsage || null)
    : null;
  const sessionQuotaStr = formatSessionQuotaTiny(rawSessionQuota);
  const sessionQuotaTip = sessionQuotaStr ? formatSessionQuotaTip(rawSessionQuota, t) : '';
  const spendTip = [
    hasPricedCost ? t.sessionCostTip(costStr, savedStr || '$0.00', effPriced, effUnpriced) : '',
    sessionQuotaTip,
  ].filter(Boolean).join('\n\n') || undefined;

  const baseOutTip = t.kpiOutputCacheTip(active ? effTotalOut.toLocaleString() : '--', avgCache);
  const outTip =
    active && hasChildOut
      ? `${baseOutTip}\n${
          isZh
            ? `主会话 ${rootOut.toLocaleString()} tok + ${childCount} 个 Swarm/子会话 ${childOut.toLocaleString()} tok`
            : `Main ${rootOut.toLocaleString()} tok + ${childCount} Swarm/subagents ${childOut.toLocaleString()} tok`
        }`
      : baseOutTip;

  const retryCountTotal = summary?.totalRetries || 0;
  const retryWaitExact = retryCountTotal > 0 && (summary?.totalRetryWaitSec || 0) > 0
    ? fmtKpiDuration(summary?.totalRetryWaitSec)
    : '';
  const timeTip =
    t.kpiTimeTip(modelTimeExact, toolTimeExact, summary?.toolStepCount || 0) +
    (active && retryCountTotal > 0 ? t.kpiTimeRetryNote(retryCountTotal, retryWaitExact) : '');

  return (
    <section className="kpi-strip">
      <div
        className="kpi-strip-cell cursor-help"
        data-tip={t.kpiAvgSpeedTip(avgGenNum, avgE2eNum, peakNum)}
      >
        <div className="text-[10px] font-hud font-medium text-hud-muted truncate">{t.kpiAvgSpeedLabel}</div>
        <div className="mt-0.5 flex items-baseline gap-1 font-hud-mono text-[13px] font-bold text-hud-fg tabular-nums min-w-0">
          <span className="truncate">{avgGenNum}</span>
          {active && <span className="hud-unit text-[9px] shrink-0">tok/s</span>}
        </div>
        <div className="mt-0.5 flex items-baseline gap-1 text-[10px] text-hud-muted tabular-nums min-w-0">
          <span className="font-hud shrink-0">E2E</span>
          <span className="font-hud-mono text-hud-fg-2 font-semibold truncate">{avgE2eNum}</span>
        </div>
      </div>

      <div
        className="kpi-strip-cell cursor-help"
        data-tip={outTip}
      >
        <div className="text-[10px] font-hud font-medium text-hud-muted truncate">
          {t.kpiOutputLabel}
          {active && hasChildOut ? ` · +${childCount}` : ''}
        </div>
        <div className="mt-0.5 flex items-baseline gap-1 font-hud-mono text-[13px] font-bold text-hud-fg tabular-nums min-w-0">
          <span className="truncate">{totalOutNum}</span>
          {active && <span className="hud-unit text-[9px] shrink-0">tok</span>}
        </div>
        <div className="mt-0.5 flex items-baseline gap-1 text-[10px] text-hud-muted tabular-nums min-w-0">
          <span className="font-hud shrink-0">{t.avgCache.trim()}</span>
          <span className="font-hud-mono text-hud-fg-2 font-semibold truncate">{avgCache}</span>
        </div>
      </div>

      <div
        className="kpi-strip-cell cursor-help"
        data-tip={timeTip}
      >
        <div className="text-[10px] font-hud font-medium text-hud-muted truncate">{t.kpiTimeLabel}</div>
        <div className="mt-0.5 font-hud-mono text-[13px] font-bold text-hud-fg tabular-nums truncate">
          {modelTimeDisp}
        </div>
        <div className="mt-0.5 flex items-baseline gap-1 text-[10px] text-hud-muted tabular-nums min-w-0">
          <span className="font-hud shrink-0">{t.toolTime.trim()}</span>
          <span className="font-hud-mono text-hud-fg-2 font-semibold truncate">{toolTimeDisp}</span>
        </div>
      </div>

      <div
        className={`kpi-strip-cell${spendTip ? ' cursor-help' : ''}`}
        data-tip={spendTip}
      >
        <div className="text-[10px] font-hud font-medium text-hud-muted truncate">{spendLabel}</div>
        <div className="mt-0.5 font-hud-mono text-[13px] font-bold text-hud-fg tabular-nums truncate">
          {costStr}
        </div>
        <div className="mt-0.5 text-[10px] font-hud-mono tabular-nums truncate">
          {rootTreeSub ? (
            <span className="text-hud-accent-ink">{rootTreeSub}</span>
          ) : savedStr ? (
            <span className="text-hud-ok">{t.ctxMicroSaved(savedStr)}</span>
          ) : (
            <span className="text-hud-muted">--</span>
          )}
        </div>
      </div>
    </section>
  );
}
