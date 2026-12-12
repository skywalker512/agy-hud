import { useStopwatchMs } from '../../hooks/useNow';
import type { Translations } from '../../i18n';
import type { ActiveStep } from '../../types/telemetry';
import { fmtSec, fmtUsd, formatLiveStage, formatModelTag, ttftTier } from '../../utils/format';
import { ContentBlocks } from './ContentBlocks';

interface LiveCallRowProps {
  invCount: number;
  activeStep: ActiveStep | null | undefined;
  serverTimeMs: number | undefined;
  latestContext?: number;
  t: Translations;
}

export function LiveCallRow({
  invCount,
  activeStep,
  serverTimeMs,
  latestContext = 0,
  t,
}: LiveCallRowProps) {
  const nowMs = useStopwatchMs();
  if (!activeStep || (activeStep.stepType !== 15 && activeStep.stepType !== 17 && activeStep.stepType !== 23)) {
    return null;
  }

  const isCompact = activeStep.stepType === 23;
  const isRetrying = activeStep.stepType === 17;
  const safetyRetry = !isCompact && !isRetrying && activeStep.retryInfo?.kind === 'safety_filter' ? activeStep.retryInfo : null;
  const idxLabel = isCompact ? t.compactBadge : `#${invCount + 1}`;
  const modelTag = formatModelTag(activeStep.modelId, activeStep.modelDisplay, activeStep.model) || 'Pending';
  const st = formatLiveStage(activeStep, serverTimeMs, nowMs, t, latestContext);
  const pillCls = isRetrying ? 'retry' : safetyRetry ? 'safety' : st.isCompact ? 'compact' : st.isStreaming ? 'stream' : 'wait';
  const badgeText = safetyRetry
    ? t.safetyRetryBadge(safetyRetry.retriesRemaining, safetyRetry.attemptNumber)
    : st.badge;

  const startMs = (isRetrying ? activeStep.firstRetryAtMs : 0) || activeStep.createdAtMs || serverTimeMs || nowMs;
  const liveTtftSec = !isCompact && !isRetrying
    ? st.isStreaming && activeStep.createdAtMs > 0 && activeStep.streamStartMs >= activeStep.createdAtMs
      ? (activeStep.streamStartMs - activeStep.createdAtMs) / 1000
      : Math.max(0, (nowMs - startMs) / 1000)
    : null;
  const liveRetrySec = isRetrying ? Math.max(0, (nowMs - startMs) / 1000) : null;
  const liveGenSec = !isCompact && !isRetrying && st.isStreaming && activeStep.streamStartMs > 0
    ? Math.max(0, (nowMs - activeStep.streamStartMs) / 1000)
    : null;
  const liveTtftTier = liveTtftSec !== null ? ttftTier(liveTtftSec) : 'fast';

  const detailText = safetyRetry
    ? t.safetyRetryLiveDetail(
        safetyRetry.blockedCount,
        safetyRetry.attemptNumber,
        safetyRetry.retriesRemaining,
        safetyRetry.wastedSec > 0 ? fmtSec(safetyRetry.wastedSec) : '',
        safetyRetry.wastedCostUSD >= 0.005 ? fmtUsd(safetyRetry.wastedCostUSD) : '',
        st.isStreaming,
      )
    : st.detail;

  const retryPipsTotal =
    safetyRetry && safetyRetry.maxRetries && safetyRetry.maxRetries > 0
      ? Math.min(6, safetyRetry.maxRetries)
      : 0;
  const retryPipsBlocked = safetyRetry ? Math.min(retryPipsTotal, safetyRetry.blockedCount) : 0;

  const hasLiveBody =
    !isCompact &&
    !isRetrying &&
    Boolean(
      activeStep.thinkingPreview ||
        activeStep.replyPreview ||
        (activeStep.toolCalls && activeStep.toolCalls.length > 0),
    );

  const liveWaitCls = isRetrying
    ? ' is-retrying is-waiting-stalled'
    : !isCompact && !st.isStreaming && liveTtftSec !== null && !safetyRetry
      ? liveTtftTier === 'slow'
        ? ' is-waiting-stalled'
        : liveTtftTier === 'mid'
          ? ' is-waiting-ttft'
          : ' is-waiting-calm'
      : '';

  return (
    <div className={`history-row is-live-call relative${isCompact ? ' is-compact' : ''}${safetyRetry ? ' is-safety-retry' : ''}${liveWaitCls}`}>
      <div className="flex items-center justify-between gap-1.5 min-w-0">
        <div className="flex items-center gap-[5px] min-w-0 flex-1 flex-wrap">
          {isCompact ? (
            <span className="compact-pill">{idxLabel}</span>
          ) : (
            <span className="font-hud-mono text-[11px] text-hud-muted shrink-0">{idxLabel}</span>
          )}
          <span className="history-model">{modelTag}</span>
          <span className={`live-stage-pill ${pillCls}`}>
            {safetyRetry && <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />}
            <span>{badgeText}</span>
          </span>
          {retryPipsTotal > 0 && (
            <span className="inline-flex items-center gap-[3px] shrink-0 text-hud-bad" aria-hidden="true">
              {Array.from({ length: retryPipsTotal }).map((_, i) => (
                <span
                  key={i}
                  className={`w-[5.5px] h-[5.5px] rounded-full ${
                    i < retryPipsBlocked ? 'bg-hud-bad' : 'border border-current opacity-40'
                  }`}
                />
              ))}
            </span>
          )}
          {!isRetrying && (activeStep.retryAttempt || 0) > 0 && (
            <span
              className="row-micro-pill is-retry cursor-help"
              data-tip={activeStep.retryError || activeStep.retrySummary || ''}
            >
              ↻ {activeStep.retryAttempt}×
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {isRetrying && liveRetrySec !== null ? (
            <span className="ttft-pill slow">
              <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />
              <span>WAIT {liveRetrySec.toFixed(1)}s…</span>
            </span>
          ) : !isCompact && liveTtftSec !== null ? (
            <>
              <span className={`ttft-pill ${safetyRetry ? 'slow' : liveTtftTier}`}>
                {!st.isStreaming && <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />}
                <span>TTFT {st.isStreaming ? fmtSec(liveTtftSec) : `${liveTtftSec.toFixed(1)}s…`}</span>
              </span>
              {liveGenSec !== null && (
                <span className="font-hud-mono text-[11px] font-semibold text-hud-ok tabular-nums whitespace-nowrap">
                  +{liveGenSec.toFixed(1)}s
                </span>
              )}
            </>
          ) : (
            <span className="font-hud-mono text-[12px] font-semibold tabular-nums whitespace-nowrap">
              {st.rightText}
            </span>
          )}
        </div>
      </div>

      <div className={`font-hud-mono text-[10.5px] leading-[1.4] break-words ${safetyRetry ? 'text-hud-bad' : 'text-hud-muted'}`}>
        {detailText}
      </div>

      {hasLiveBody && (
        <div className="mt-0.5 pt-[5px] border-t border-dashed border-hud-border">
          <ContentBlocks item={activeStep} isLive={true} t={t} />
        </div>
      )}
    </div>
  );
}
