import type { Translations } from '../../i18n';
import type {
  AccountHistory,
  AccountLedgerPoolRow,
  AccountQuotaLedger,
  SessionInfo,
  TelemetrySummary,
} from '../../types/telemetry';
import { fmtClock, fmtUsd } from '../../utils/format';

interface SpendGridProps {
  summary: TelemetrySummary | undefined;
  history: AccountHistory | undefined;
  sessionInfo?: SessionInfo | null;
  accountLedger?: AccountQuotaLedger | null;
  t: Translations;
}

function fmtPoolPctCompact(pct: number, spanLabel: string): string {
  if (!(pct > 0.05)) return `${spanLabel} 0%`;
  if (pct >= 100) return `${(pct / 100).toFixed(pct >= 1000 ? 0 : 1)}×${spanLabel}`;
  return `${spanLabel} ${pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)}%`;
}

function fmtResetDateTime(ts: number): string {
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}-${dd} ${fmtClock(ts)}`;
}

function effCostOrZero(v: number): number {
  return Number.isFinite(v) && v > 0 ? v : 0;
}

export function SpendGrid({ summary, history, sessionInfo, accountLedger, t }: SpendGridProps) {
  const s = summary;
  const h = history;
  const tree = sessionInfo?.treeTotals;
  const rootTree = sessionInfo?.rootTreeTotals || null;
  const isZh = t.lang === 'zh';

  const rootCost = s?.totalCostUSD || 0;
  const rootSaved = s?.totalSavedUSD || 0;
  const rootPriced = s?.pricedCount || 0;
  const rootCalls = s?.count || 0;

  const childCount = tree?.descendantCount || 0;
  const childCost = tree?.childCostUSD || 0;
  const childSaved = tree?.childSavedUSD || 0;
  const childPriced = tree?.childPricedCount || 0;
  const childCalls = tree?.childCalls || 0;
  const hasChildRollup = childCount > 0 && (childCost > 0 || childCalls > 0);
  const hasRootTree = Boolean(rootTree && rootTree.costUSD > effCostOrZero(rootCost + childCost));

  const effCost = rootCost + childCost;
  const effSaved = rootSaved + childSaved;
  const effPriced = rootPriced + childPriced;
  const effCalls = rootCalls + childCalls;

  const rosterName = sessionInfo?.swarm?.selfMember?.rosterName;
  const selfTag = rosterName ? `@${rosterName}` : (isZh ? '当前子会话' : 'Subsession');
  const rootTreeShortLabel = rootTree?.isSwarm ? (isZh ? '蜂群' : 'Swarm') : (isZh ? '主树' : 'Tree');

  const sessionLabel = hasRootTree ? (isZh ? '当前子会话' : 'Subsession') : t.spendSession;
  const sessionSub = hasChildRollup
    ? isZh
      ? `含${childCount}子 · 省${fmtUsd(effSaved)}`
      : `+${childCount} sub · -${fmtUsd(effSaved)}`
    : hasRootTree && rootTree
      ? `${rootTreeShortLabel} ${fmtUsd(rootTree.costUSD)}`
      : effPriced
        ? t.spendSavedSub(fmtUsd(effSaved))
        : t.spendCallsSub(effCalls);

  const rootTreeTipSection = hasRootTree && rootTree
    ? isZh
      ? `• 所属${rootTree.isSwarm ? '蜂群' : '主会话树'}总计（含 ${rootTree.descendantCount} 个子会话）：${fmtUsd(rootTree.costUSD)}（省 ${fmtUsd(rootTree.savedUSD)}，${rootTree.calls} 次调用）\n` +
        `• 当前子会话（${selfTag}）：${fmtUsd(effCost)}（省 ${fmtUsd(effSaved)}，${effCalls} 次调用）\n\n`
      : `• Parent ${rootTree.isSwarm ? 'Swarm' : 'session tree'} total (${rootTree.descendantCount} subagents): ${fmtUsd(rootTree.costUSD)} (saved ${fmtUsd(rootTree.savedUSD)}, ${rootTree.calls} calls)\n` +
        `• This subsession (${selfTag}): ${fmtUsd(effCost)} (saved ${fmtUsd(effSaved)}, ${effCalls} calls)\n\n`
    : '';

  const sessionBreakdownTip = hasChildRollup
    ? isZh
      ? `本会话总计（含 Swarm / 子会话）：${fmtUsd(effCost)}（省 ${fmtUsd(effSaved)}，${effCalls} 次）\n` +
        `• 主会话：${fmtUsd(rootCost)}（${rootCalls} 次）\n` +
        `• 子会话（${childCount} 个）：${fmtUsd(childCost)}（${childCalls} 次）\n` +
        `${rootTreeTipSection}${t.spendSessionTip}`
      : `Session total (incl. Swarm / subagents): ${fmtUsd(effCost)} (saved ${fmtUsd(effSaved)}, ${effCalls} calls)\n` +
        `• Main: ${fmtUsd(rootCost)} (${rootCalls} calls)\n` +
        `• Subagents (${childCount}): ${fmtUsd(childCost)} (${childCalls} calls)\n` +
        `${rootTreeTipSection}${t.spendSessionTip}`
    : `${rootTreeTipSection}${t.spendSessionTip}`;

  // Sum last 7 days from local heatmap for apples-to-apples Today / 7d / Month / Total columns
  const local7dDays = (h?.dailyHeatmap?.days || []).slice(-7);
  const local7dUsd = local7dDays.reduce((acc, d) => acc + (d.costUSD || 0), 0);
  const local7dCalls = local7dDays.reduce((acc, d) => acc + (d.calls || 0), 0);

  const cliDbs = h?.dbCountBySource?.cli || 0;
  const cliCalls = h?.callsBySource?.cli || 0;
  const allSourceDetail =
    cliDbs > 0 || cliCalls > 0
      ? t.spendAllSourceTip(
          fmtUsd(h?.costBySource?.app || 0),
          h?.callsBySource?.app || 0,
          h?.dbCountBySource?.app || 0,
          fmtUsd(h?.costBySource?.cli || 0),
          cliCalls,
          cliDbs,
        )
      : '';

  const ledger = accountLedger && (
    accountLedger.all.pct5hSum > 0.05
    || accountLedger.all.pct7dSum > 0.05
    || accountLedger.recentResets.length > 0
  )
    ? accountLedger
    : null;

  const fmtLedgerUsd = (usd: number) => {
    if (!(usd > 0.005)) return '--';
    return `${ledger?.hasProvisionalCap ? '~' : ''}${fmtUsd(usd)}`;
  };

  const buildLedgerTip = (
    periodName: string,
    getRow: (r: AccountLedgerPoolRow) => { pct7d: number; pct5h?: number; usd: number },
  ) => {
    if (!ledger) return '';
    const lines = ledger.pools.map((r) => {
      const m = getRow(r);
      const qTag = r.estQuality === 'high' ? '' : isZh ? ' (初估)' : ' (est.)';
      const pctPart = m.pct5h !== undefined && m.pct5h > 0.05
        ? `${fmtPoolPctCompact(m.pct5h, '5h')} · ${fmtPoolPctCompact(m.pct7d, '7d')}`
        : fmtPoolPctCompact(m.pct7d, '7d');
      return `• ${r.label}: ${pctPart} (${m.usd > 0.005 ? fmtUsd(m.usd) : '--'}${qTag})`;
    });
    return `${periodName}\n${lines.join('\n')}\n\n${t.accountSpendScopeTip}`;
  };

  const latestReset = ledger?.recentResets?.[0] || null;
  const resetBannerTip = ledger && ledger.recentResets.length > 0
    ? `${t.accountResetTipTitle}\n${ledger.recentResets
        .map((ev) => {
          const kindLbl = ev.kind === 'in_window_rewind' ? t.accountResetKindInWindow : t.accountResetKindEarlyShift;
          return `• ${fmtResetDateTime(ev.ts)} · ${ev.poolLabel} ${ev.spanKey} (${kindLbl}): ${ev.beforeUsedPct.toFixed(1)}% → ${ev.afterUsedPct.toFixed(1)}% (+${ev.reclaimedPct.toFixed(1)}%)`;
        })
        .join('\n')}`
    : '';

  return (
    <div className="flex flex-col gap-2 min-w-0">
      {/* Compact Current Session Spend Bar */}
      <div
        className="l2-well flex items-center justify-between gap-2 px-2.5 py-1.5 cursor-help"
        data-tip={sessionBreakdownTip}
      >
        <span className="font-hud text-[10px] font-medium text-hud-muted truncate">{sessionLabel}</span>
        <div className="flex items-baseline gap-1.5 font-hud-mono tabular-nums shrink-0">
          <span className="text-[12px] font-bold text-hud-fg">
            {effPriced > 0 || effCost > 0 ? fmtUsd(effCost) : '--'}
          </span>
          <span className="text-[9.5px] text-hud-muted">{sessionSub}</span>
        </div>
      </div>

      {/* Transposed 4-Row × 2-Column Spend Table (Local vs Account — never truncates on 260-340px sidebars) */}
      <div className="l2-well px-2.5 py-2 min-w-0">
        <div
          className={`grid items-center gap-2 pb-1 border-b border-hud-hairline font-hud text-[9.5px] font-semibold uppercase tracking-[0.03em] text-hud-muted ${
            ledger ? 'grid-cols-[minmax(52px,0.75fr)_minmax(0,1fr)_minmax(0,1fr)]' : 'grid-cols-[minmax(56px,0.85fr)_minmax(0,1fr)]'
          }`}
        >
          <span>{isZh ? '周期' : 'Period'}</span>
          <span
            className="text-right cursor-help"
            data-tip={allSourceDetail ? `${allSourceDetail}\n\n${t.spendLocalScopeTip}` : t.spendLocalScopeTip}
          >
            {isZh ? '本机实测' : 'Local'}
          </span>
          {ledger && (
            <span
              className="text-right text-hud-accent-ink cursor-help"
              data-tip={t.accountSpendScopeTip}
            >
              {isZh ? '账号总账' : 'Account'}
            </span>
          )}
        </div>

        {(
          [
            {
              key: 'today',
              label: t.spendToday,
              localVal: fmtUsd(h?.todayCostUSD || 0),
              localSub: t.spendCallsSub(h?.todayCalls || 0),
              acctVal: ledger ? fmtLedgerUsd(ledger.today.usd) : '',
              acctSub: ledger
                ? (ledger.today.pct5hSum > 0.05
                    ? fmtPoolPctCompact(ledger.today.pct5hSum, '5h')
                    : fmtPoolPctCompact(ledger.today.pct7dSum, '7d'))
                : '',
              acctTip: ledger
                ? buildLedgerTip(t.spendToday, (r) => ({ pct5h: r.todayPct5h, pct7d: r.todayPct7d, usd: r.todayUsd }))
                : '',
            },
            {
              key: '7d',
              label: t.accountSpendWeek,
              localVal: h ? fmtUsd(local7dUsd) : '--',
              localSub: h ? t.spendCallsSub(local7dCalls) : '--',
              acctVal: ledger ? fmtLedgerUsd(ledger.week7d.usd) : '',
              acctSub: ledger ? fmtPoolPctCompact(ledger.week7d.pct7dSum, '7d') : '',
              acctTip: ledger
                ? buildLedgerTip(t.accountSpendWeek, (r) => ({ pct7d: r.weekPct7d, usd: r.weekUsd }))
                : '',
            },
            {
              key: 'month',
              label: t.spendMonth,
              localVal: fmtUsd(h?.monthCostUSD || 0),
              localSub: t.spendCallsSub(h?.monthCalls || 0),
              acctVal: ledger ? fmtLedgerUsd(ledger.month.usd) : '',
              acctSub: ledger ? fmtPoolPctCompact(ledger.month.pct7dSum, '7d') : '',
              acctTip: ledger
                ? buildLedgerTip(t.spendMonth, (r) => ({ pct7d: r.monthPct7d, usd: r.monthUsd }))
                : '',
            },
            {
              key: 'total',
              label: isZh ? '累计' : 'Total',
              localVal: fmtUsd(h?.totalCostUSD || 0),
              localSub: h?.indexing
                ? t.spendIndexingSub(h.indexedCount || 0, h.dbCount || 0)
                : t.spendCallsSub(h?.totalCalls || 0, h?.dbCount || 0),
              acctVal: ledger ? fmtLedgerUsd(ledger.all.usd) : '',
              acctSub: ledger ? t.accountSpendDaysSub(ledger.trackedDays, ledger.all.resets) : '',
              acctTip: ledger
                ? buildLedgerTip(`${t.accountSpendTracked} (${ledger.firstDay} →)`, (r) => ({ pct7d: r.allPct7d, usd: r.allUsd }))
                : '',
            },
          ] as const
        ).map((row, idx) => (
          <div
            key={row.key}
            className={`grid items-baseline gap-2 py-1.5 font-hud-mono text-[11px] tabular-nums ${
              idx > 0 ? 'border-t border-hud-hairline/60' : ''
            } ${
              ledger ? 'grid-cols-[minmax(52px,0.75fr)_minmax(0,1fr)_minmax(0,1fr)]' : 'grid-cols-[minmax(56px,0.85fr)_minmax(0,1fr)]'
            }`}
          >
            <span className="font-hud text-[10.5px] font-medium text-hud-muted truncate">{row.label}</span>
            <div className="text-right min-w-0">
              <div className="font-bold text-hud-fg truncate">{row.localVal}</div>
              <div className="text-[9.5px] text-hud-muted truncate">{row.localSub}</div>
            </div>
            {ledger && (
              <div className="text-right min-w-0 cursor-help" data-tip={row.acctTip}>
                <div className="font-semibold text-hud-fg truncate">{row.acctVal}</div>
                <div className="text-[9.5px] text-hud-muted truncate">{row.acctSub}</div>
              </div>
            )}
          </div>
        ))}
      </div>

      {latestReset && (
        <div
          className="l2-well flex items-center justify-between gap-2 px-2.5 py-1.5 font-hud text-[10px] text-hud-ok cursor-help"
          data-tip={resetBannerTip}
        >
          <span className="truncate">
            {t.accountResetBanner(
              ledger!.recentResets.length,
              latestReset.poolLabel,
              latestReset.spanKey,
              `${latestReset.reclaimedPct.toFixed(1)}%`,
              fmtResetDateTime(latestReset.ts),
            )}
          </span>
        </div>
      )}
    </div>
  );
}
