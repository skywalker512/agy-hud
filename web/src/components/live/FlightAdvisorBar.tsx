import { useEffect, useMemo, useState } from 'preact/hooks';
import { useNowMs, useStopwatchMs } from '../../hooks/useNow';
import type { Translations } from '../../i18n';
import type { HudAdvisory, StatsSnapshot } from '../../types/telemetry';
import {
  computeHeadroomTurns,
  computeNextCallQuote,
  fmtNum,
  fmtSec,
  fmtUsd,
  getEffectiveContextState,
} from '../../utils/format';

interface FlightAdvisorBarProps {
  snap: StatsSnapshot | null;
  t: Translations;
  onJumpConversation?: (convId: string) => void;
}

const DISMISS_PREFIX = 'agy-hud:adv-dismiss:';

function isDismissedKey(key: string): boolean {
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(DISMISS_PREFIX + key) === '1';
  } catch {
    return false;
  }
}

function saveDismissedKey(key: string): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(DISMISS_PREFIX + key, '1');
    }
  } catch {
    // ignore storage errors in restricted webviews
  }
}

function copyTextSafe(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => fallbackCopy(text),
    );
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text: string): boolean {
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    el.style.pointerEvents = 'none';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Live client-side fallback for Rule 3 (`cold_compact`) so if the user sits idle
 * and prompt cache crosses S(t) < 0.5 while /api/stats etag stays unchanged,
 * the advisory still surfaces seamlessly on the live clock tick.
 */
function buildLiveColdCompactFallback(snap: StatsSnapshot, nowMs: number): HudAdvisory | null {
  if (!snap.found || snap.pendingCompact || snap.activeStep?.stepType === 23) return null;
  const pred = snap.cacheTtl?.currentSession;
  if (!pred || !(pred.lastCallMs > 0)) return null;

  const effCtx = getEffectiveContextState(snap);
  if (effCtx.totalUsed < 40_000 || !(effCtx.limit > 0)) return null;
  const headroom = computeHeadroomTurns(snap);
  const highContext = effCtx.pct >= 65 || (headroom !== null && headroom.turns <= 6);
  if (!highContext) return null;

  const ageSec = Math.max(0, Math.floor((nowMs - pred.lastCallMs) / 1000));
  const quote = computeNextCallQuote(pred, ageSec);
  if (!quote.isCold) return null;

  const compactions = snap.compactions || [];
  const ratios = compactions
    .filter((c) => c.beforeCtx >= 20_000 && c.afterCtx > 0 && c.afterCtx < c.beforeCtx)
    .map((c) => c.afterCtx / c.beforeCtx)
    .sort((a, b) => a - b);
  const keepRatio = ratios.length
    ? Math.max(0.15, Math.min(0.55, ratios[Math.floor(ratios.length / 2)]))
    : 0.28;
  const savedFrac = Math.max(0.2, Math.min(0.85, 1 - keepRatio));
  const savedTokens = Math.round(effCtx.totalUsed * savedFrac);
  const savedNextTurnUSD = quote.coldStartUSD * savedFrac;
  const savedWarmTurnUSD = quote.warmStartUSD * savedFrac;
  const topTools = (snap.contextBreakdown?.toolResultsByTool || [])
    .filter((x) => x.name && x.tokens >= 4_000)
    .slice(0, 2);
  const compactCmd = topTools.length
    ? `/compact keep active edits, key decisions, and next steps; drop verbose ${topTools.map((x) => x.name).join(' and ')} outputs`
    : '/compact keep current goal, modified files, and pending next steps';
  const survPct = Math.round(quote.survivalProb * 100);

  return {
    id: 'cold_compact',
    severity: effCtx.pct >= 82 ? 'warn' : 'info',
    sig: `${Math.floor(effCtx.pct / 10)}:${compactions.length}`,
    titleEn: `Cache cold (${survPct}%) at ${Math.round(effCtx.pct)}% ctx · sweet spot to /compact`,
    titleZh: `缓存已冷（~${survPct}%）且上下文 ${Math.round(effCtx.pct)}% · 现在 /compact 最划算`,
    evidenceEn:
      savedNextTurnUSD >= 0.005
        ? `saves ~${fmtUsd(savedNextTurnUSD)} next turn · -${fmtNum(savedTokens)}`
        : `frees ~${fmtNum(savedTokens)} tok`,
    evidenceZh:
      savedNextTurnUSD >= 0.005
        ? `下轮立省 ~${fmtUsd(savedNextTurnUSD)} · 释 ~${fmtNum(savedTokens)}`
        : `约释放 ${fmtNum(savedTokens)} tok`,
    tipEn: [
      `Prompt cache survival is already ~${survPct}%, so your next turn will likely pay cold re-prefill anyway (~${fmtUsd(quote.coldStartUSD)}).`,
      `Compacting now wastes zero warm cache, trims ~${fmtNum(savedTokens)} tok, saves ~${fmtUsd(savedNextTurnUSD)} immediately and ~${fmtUsd(savedWarmTurnUSD)}/turn after.`,
      `Suggested command: ${compactCmd}`,
    ].join('\n'),
    tipZh: [
      `当前缓存存活概率已降至 ~${survPct}%，下一轮大概率要付冷启动全量重算（约 ${fmtUsd(quote.coldStartUSD)}）。`,
      `此时 /compact 不浪费任何热缓存，预计释放 ~${fmtNum(savedTokens)} tok，下轮立省 ~${fmtUsd(savedNextTurnUSD)}，后续每轮省 ~${fmtUsd(savedWarmTurnUSD)}。`,
      `建议命令：${compactCmd}`,
    ].join('\n'),
    action: {
      kind: 'copy',
      labelEn: 'Copy /compact',
      labelZh: '复制 /compact',
      text: compactCmd,
    },
  };
}

export function FlightAdvisorBar({ snap, t, onJumpConversation }: FlightAdvisorBarProps) {
  const nowMs = useNowMs();
  const stopwatchMs = useStopwatchMs();
  const [dismissTick, setDismissTick] = useState(0);
  const [copiedKey, setCopiedKey] = useState('');

  useEffect(() => {
    if (!copiedKey) return;
    const id = setTimeout(() => setCopiedKey(''), 1800);
    return () => clearTimeout(id);
  }, [copiedKey]);

  const convId = snap?.conversationId || 'global';

  const activeAdvisory = useMemo(() => {
    if (!snap?.found) return null;
    const serverList = Array.isArray(snap.advisories) ? snap.advisories : [];
    const list: HudAdvisory[] = [...serverList];
    if (!list.some((a) => a.id === 'cold_compact')) {
      const liveCompact = buildLiveColdCompactFallback(snap, nowMs);
      if (liveCompact) list.push(liveCompact);
    }
    for (const adv of list) {
      const key = `${convId}:${adv.id}:${adv.sig}`;
      if (!isDismissedKey(key)) {
        return { adv, key };
      }
    }
    return null;
  }, [snap, nowMs, convId, dismissTick]);

  // Zero-height when calm or dismissed
  if (!activeAdvisory) return null;

  const { adv, key } = activeAdvisory;
  const isZh = t.lang === 'zh';
  const title = isZh ? adv.titleZh : adv.titleEn;
  const liveSafetyRetry =
    adv.id === 'safety_retry' && adv.meta?.active && snap?.activeStep?.retryInfo?.kind === 'safety_filter'
      ? snap.activeStep.retryInfo
      : null;

  let evidence = isZh ? adv.evidenceZh : adv.evidenceEn;
  if (liveSafetyRetry) {
    const stepStartMs = snap?.activeStep?.createdAtMs || snap?.serverTimeMs || stopwatchMs;
    const curSec = Math.max(0, (stopwatchMs - stepStartMs) / 1000);
    const totalWaitSec = liveSafetyRetry.firstBlockedAtMs > 0
      ? Math.max((liveSafetyRetry.wastedSec || 0) + curSec, (stopwatchMs - liveSafetyRetry.firstBlockedAtMs) / 1000)
      : (liveSafetyRetry.wastedSec || 0) + curSec;
    const bits: string[] = [
      isZh ? `累计已等 ${fmtSec(totalWaitSec)}` : `waiting ${fmtSec(totalWaitSec)}`,
    ];
    if (liveSafetyRetry.wastedCostUSD >= 0.005) {
      bits.push(isZh ? `已白耗 ${fmtUsd(liveSafetyRetry.wastedCostUSD)}` : `${fmtUsd(liveSafetyRetry.wastedCostUSD)} burned`);
    }
    evidence = bits.join(' · ');
  }

  const retryPipsTotal =
    liveSafetyRetry && liveSafetyRetry.maxRetries && liveSafetyRetry.maxRetries > 0
      ? Math.min(6, liveSafetyRetry.maxRetries)
      : 0;
  const retryPipsBlocked = liveSafetyRetry ? Math.min(retryPipsTotal, liveSafetyRetry.blockedCount) : 0;

  const tip = isZh ? adv.tipZh : adv.tipEn;
  const isCopied = copiedKey === key;

  const tone =
    adv.severity === 'bad'
      ? {
          dotCls: 'bg-hud-bad',
          boxCls: 'border-hud-bad/30 bg-tint-bad text-hud-bad',
          btnCls: 'border-hud-bad/35 text-hud-bad hover:bg-hud-bad/15',
        }
      : adv.severity === 'warn'
        ? {
            dotCls: 'bg-hud-warn',
            boxCls: 'border-hud-warn/30 bg-tint-warn text-hud-warn',
            btnCls: 'border-hud-warn/35 text-hud-warn hover:bg-hud-warn/15',
          }
        : {
            dotCls: 'bg-seg-input',
            boxCls: 'border-seg-input/30 bg-tint-accent text-seg-input',
            btnCls: 'border-seg-input/35 text-seg-input hover:bg-seg-input/15',
          };

  return (
    <div
      id="flight-advisor-bar"
      className={`flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-lg border px-2.5 py-1.5 min-w-0 ${tone.boxCls}`}
    >
      <div
        className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0 flex-1 cursor-help"
        data-tip={tip}
      >
        <span className={`inline-flex items-center gap-1.5 min-w-0 font-hud text-[10.5px] font-semibold${liveSafetyRetry ? ' leading-snug' : ''}`}>
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${tone.dotCls}${liveSafetyRetry ? ' animate-pulse' : ''}`} />
          <span className={liveSafetyRetry ? 'break-words' : 'truncate'}>{title}</span>
        </span>
        {retryPipsTotal > 0 && (
          <span
            className="inline-flex items-center gap-[3px] shrink-0"
            aria-label={`Safety retries ${retryPipsBlocked}/${retryPipsTotal}`}
          >
            {Array.from({ length: retryPipsTotal }).map((_, i) => (
              <span
                key={i}
                className={`w-[6px] h-[6px] rounded-full ${
                  i < retryPipsBlocked ? 'bg-hud-bad' : 'border border-current opacity-45'
                }`}
              />
            ))}
          </span>
        )}
        {evidence && (
          <span className="font-hud-mono text-[9.5px] opacity-85 tabular-nums truncate">
            {evidence}
          </span>
        )}
      </div>
      <div className="inline-flex items-center gap-1 shrink-0">
        {adv.action?.kind === 'copy' && (
          <button
            type="button"
            className={`px-1.5 py-[2px] rounded border font-hud text-[9.5px] font-semibold leading-tight transition-colors cursor-pointer ${tone.btnCls}`}
            onClick={(e) => {
              e.stopPropagation();
              const copyAction = adv.action;
              if (copyAction?.kind !== 'copy') return;
              void copyTextSafe(copyAction.text).then((ok) => {
                if (ok) setCopiedKey(key);
              });
            }}
          >
            {isCopied ? (isZh ? '已复制' : 'Copied') : isZh ? adv.action.labelZh : adv.action.labelEn}
          </button>
        )}
        {adv.action?.kind === 'switch_conversation' && onJumpConversation && (
          <button
            type="button"
            className={`px-1.5 py-[2px] rounded border font-hud text-[9.5px] font-semibold leading-tight transition-colors cursor-pointer ${tone.btnCls}`}
            onClick={(e) => {
              e.stopPropagation();
              const swAction = adv.action;
              if (swAction?.kind !== 'switch_conversation') return;
              onJumpConversation(swAction.conversationId);
            }}
          >
            {isZh ? adv.action.labelZh : adv.action.labelEn}
          </button>
        )}
        <button
          type="button"
          className="px-1 py-[1px] rounded font-hud-mono text-[11px] leading-none opacity-60 hover:opacity-100 transition-opacity cursor-pointer"
          aria-label={isZh ? '本会话忽略此提示' : 'Dismiss for this session'}
          onClick={(e) => {
            e.stopPropagation();
            saveDismissedKey(key);
            setDismissTick((n) => n + 1);
          }}
        >
          ×
        </button>
      </div>
    </div>
  );
}
