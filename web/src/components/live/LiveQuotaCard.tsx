import { useNowMs } from '../../hooks/useNow';
import type { Translations } from '../../i18n';
import type { AccountQuota, CurrentModelInfo, QuotaPool, SessionInfo, TelemetrySummary } from '../../types/telemetry';
import {
  buildWinTokCapTip,
  computeQuotaWindowBarState,
  fmtClockHm,
  fmtDurationShort,
  fmtNum,
  fmtQuotaPct,
  resolvePoolWindows,
} from '../../utils/format';
import { IconArrowRight } from '../common/Icons';

interface LiveQuotaCardProps {
  quota: AccountQuota | undefined;
  summary: TelemetrySummary | undefined;
  sessionInfo?: SessionInfo | null;
  currentModel?: CurrentModelInfo | null;
  t: Translations;
  onOpenAccount: () => void;
}

function selectActivePools(
  pools: QuotaPool[],
  summary: TelemetrySummary | undefined,
  sessionInfo?: SessionInfo | null,
  currentModel?: CurrentModelInfo | null,
): QuotaPool[] {
  if (!pools.length) return [];
  const sq = sessionInfo?.treeTotals?.quotaUsage || summary?.sessionQuota || sessionInfo?.quotaUsage;
  const usedGemini = Boolean(sq?.gemini && (sq.gemini.pct5h > 0 || (sq.gemini.pct7d || 0) > 0));
  const usedClaude = Boolean(sq?.claude_gpt && (sq.claude_gpt.pct5h > 0 || (sq.claude_gpt.pct7d || 0) > 0));
  if (usedGemini || usedClaude) {
    const matched = pools.filter((p) => {
      const lbl = (p.label || '').toLowerCase();
      if (usedGemini && lbl.includes('gemini')) return true;
      if (usedClaude && (lbl.includes('claude') || lbl.includes('gpt'))) return true;
      return false;
    });
    if (matched.length > 0) return matched;
  }
  const curName = `${currentModel?.modelDisplay || ''} ${currentModel?.modelId || ''} ${currentModel?.model || ''}`.toLowerCase();
  if (curName.trim()) {
    const wantsClaude = /\b(?:claude|opus|sonnet|haiku|gpt|o1|o3|o4)\b/.test(curName);
    const wantsGemini = /\b(?:gemini|carbon|neon|hydrogen|argon)\b/.test(curName);
    const matched = pools.filter((p) => {
      const lbl = (p.label || '').toLowerCase();
      if (wantsClaude && (lbl.includes('claude') || lbl.includes('gpt'))) return true;
      if (wantsGemini && lbl.includes('gemini')) return true;
      return false;
    });
    if (matched.length > 0) return matched;
  }
  return pools.slice(0, 1);
}

export function LiveQuotaCard({ quota, summary, sessionInfo, currentModel, t, onOpenAccount }: LiveQuotaCardProps) {
  const nowMs = useNowMs();
  if (!quota?.available || !quota.pools?.length) return null;

  const activePools = selectActivePools(quota.pools, summary, sessionInfo, currentModel);
  if (!activePools.length) return null;

  return (
    <section id="live-quota-card" className="hud-card flex flex-col gap-2 min-w-0">
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="card-k">{t.liveQuotaTitle}</span>
          {activePools.length === 1 && (
            <span className="font-hud text-[10.5px] font-medium text-hud-fg-2 truncate">
              {activePools[0].label}
            </span>
          )}
        </div>
        <button
          type="button"
          className="link-btn inline-flex items-center gap-0.5 shrink-0"
          onClick={onOpenAccount}
        >
          <span>{t.liveQuotaAll}</span>
          <IconArrowRight size={10} />
        </button>
      </div>

      <div className="flex flex-col gap-2 min-w-0">
        {activePools.map((pool, pIdx) => {
          const wins = resolvePoolWindows(pool);

          return (
            <div
              key={`${pool.label}:${pIdx}`}
              className={`${pIdx > 0 ? 'pt-1.5 border-t border-hud-hairline ' : ''}flex flex-col gap-1.5 min-w-0`}
            >
              {activePools.length > 1 && (
                <span className="font-hud text-[10px] font-semibold text-hud-fg-2 truncate">
                  {pool.label}
                </span>
              )}

              {wins.map((w, wIdx) => {
                const bar = computeQuotaWindowBarState(w, nowMs);
                const { pct, remSec, isExhausted, willExhaust, liveSec, isUrgent, solidPct, hatchPct, solidBg, hatchCls } = bar;
                const resetStr = remSec > 0 ? fmtDurationShort(remSec) : '';
                const metaStr = t.winMeta(pct, resetStr);
                const rw = w.runway;

                const tc = w.estTokenCapacity || null;
                const spanLbl = w.spanKey || w.label || '5h';
                const tokLine = tc
                  ? t.winTokCapCompact(
                      fmtNum(tc.remainingTotalTokens, t.lang),
                      fmtNum(tc.fullTotalTokens, t.lang),
                      `${tc.cacheHitPct.toFixed(0)}%`,
                    )
                  : '';
                const tokTip = tc ? buildWinTokCapTip(spanLbl, tc, t) : '';

                let rwTip = '';
                if (rw && remSec > 0 && !isExhausted) {
                  const durStr = fmtDurationShort(liveSec);
                  const clockStr = fmtClockHm(rw.exhaustAtMs, nowMs);
                  const remAtResetStr = `${Math.round(rw.projectedRemAtResetPct)}%`;
                  const burnStr = fmtQuotaPct(rw.burnPctPerHour) || `${rw.burnPctPerHour.toFixed(2)}%`;
                  rwTip = t.winRunwayTip(
                    burnStr,
                    durStr,
                    clockStr,
                    remAtResetStr,
                    rw.willExhaustBeforeReset,
                    rw.basis === 'active_blend',
                    Boolean(rw.habitBlended),
                    rw.activeHoursPerDay,
                  );
                }
                const tip = [rwTip, tokTip].filter(Boolean).join('\n\n') || undefined;

                return (
                  <div
                    key={`${w.spanKey || w.label || wIdx}`}
                    className={`grid grid-cols-[minmax(22px,auto)_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-[2px] min-w-0${tip ? ' cursor-help' : ''}`}
                    data-tip={tip}
                  >
                    <span className="font-hud-mono text-[10px] font-semibold text-hud-muted">
                      {spanLbl}
                    </span>
                    <div className="h-[7px] rounded-full bg-hud-fill overflow-hidden flex">
                      {solidPct > 0 && (
                        <div
                          className={`h-full transition-[width] duration-250 ${solidBg} ${
                            hatchPct > 0 ? 'rounded-l-full' : 'rounded-full'
                          }`}
                          style={{ width: `${solidPct.toFixed(1)}%` }}
                        />
                      )}
                      {hatchPct > 0 && (
                        <div
                          className={`h-full transition-[width] duration-250 ${hatchCls} ${
                            solidPct > 0 ? 'rounded-r-full' : 'rounded-full'
                          }`}
                          style={{ width: `${hatchPct.toFixed(1)}%` }}
                        />
                      )}
                    </div>
                    <span
                      className={`font-hud-mono text-[10px] tabular-nums text-right whitespace-nowrap ${
                        isUrgent ? 'text-hud-bad font-semibold' : willExhaust ? 'text-hud-warn font-semibold' : 'text-hud-muted'
                      }`}
                    >
                      {metaStr}
                    </span>
                    {tokLine && (
                      <span className="col-span-full pl-[30px] font-hud-mono text-[9.5px] text-hud-muted/85 tabular-nums truncate leading-tight">
                        {tokLine}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </section>
  );
}
