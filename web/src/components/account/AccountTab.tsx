import { useEffect, useRef, useState } from 'preact/hooks';
import pluginManifest from '../../../../plugin/plugin.json';
import type { Translations } from '../../i18n';
import type {
  PulseSubTab,
  RuntimeSnapshot,
  StatsSnapshot,
  UpdateApplyResponse,
  UpdateStatusResponse,
} from '../../types/telemetry';
import { copyText } from '../../utils/clipboard';
import { fmtClock, fmtNum, fmtUsd, fmtUsdWithBand } from '../../utils/format';
import { IconArrowRight, IconCheck, IconCopy, IconDownload, IconExternalLink, IconRefresh } from '../common/Icons';
import { RuntimePanel } from '../runtime/RuntimePanel';
import { ActivityHeatmapCard } from './ActivityHeatmapCard';
import { CacheTtlCard } from './CacheTtlCard';
import { GeminiPulseCard } from './GeminiPulseCard';
import { QuotaPoolsList } from './QuotaPoolsList';
import { QuotaRulesCard } from './QuotaRulesCard';
import { SpendGrid } from './SpendGrid';

interface AccountTabProps {
  view: 'quota' | 'pulse';
  snap: StatsSnapshot | null;
  t: Translations;
  updateStatus: UpdateStatusResponse | null;
  updateChecking: boolean;
  updateApplying: boolean;
  updateApplyResult: UpdateApplyResponse | null;
  updateError: string | null;
  highlightUpdates?: boolean;
  quotaRefreshing: boolean;
  quotaRefreshStatus?: 'idle' | 'ok' | 'error';
  pulseRefreshing: boolean;
  pulseSubTab: PulseSubTab;
  runtimeSnap: RuntimeSnapshot | null;
  runtimeLoading: boolean;
  runtimePaused: boolean;
  runtimeDiagnosing: boolean;
  onSelectPulseSubTab: (next: PulseSubTab) => void;
  onRefreshRuntime: () => void;
  onToggleRuntimePaused: () => void;
  onRunRuntimeDiagnostics: () => void;
  onJumpConversation: (convId: string) => void;
  onRefreshQuota: () => void;
  onRefreshPulse: () => void;
  onTogglePulse: (enabled: boolean) => void;
  onCheckUpdates: (force?: boolean) => Promise<UpdateStatusResponse | null>;
  onApplyUpdate: (force?: boolean) => Promise<UpdateApplyResponse | null>;
  onToggleAutoUpdate: (enabled: boolean) => Promise<UpdateStatusResponse | null>;
}

const INSTALL_CMD_UNIX = 'curl -fsSL https://raw.githubusercontent.com/skywalker512/agy-hud/main/scripts/install.sh | sh';
const INSTALL_CMD_WIN = 'irm https://raw.githubusercontent.com/skywalker512/agy-hud/main/scripts/install.ps1 | iex';
const DEV_UPDATE_CMD = 'git pull && node plugin/install.mjs --update';

function detectWindowsClient(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = `${navigator.userAgent || ''} ${navigator.platform || ''}`;
  return /\bwin(?:dows|32|64|ce)\b/i.test(ua);
}

export function AccountTab({
  view,
  snap,
  t,
  updateStatus,
  updateChecking,
  updateApplying,
  updateApplyResult,
  updateError,
  highlightUpdates = false,
  quotaRefreshing,
  quotaRefreshStatus = 'idle',
  pulseRefreshing,
  pulseSubTab,
  runtimeSnap,
  runtimeLoading,
  runtimePaused,
  runtimeDiagnosing,
  onSelectPulseSubTab,
  onRefreshRuntime,
  onToggleRuntimePaused,
  onRunRuntimeDiagnostics,
  onJumpConversation,
  onRefreshQuota,
  onRefreshPulse,
  onTogglePulse,
  onCheckUpdates,
  onApplyUpdate,
  onToggleAutoUpdate,
}: AccountTabProps) {
  const [copiedCli, setCopiedCli] = useState(false);
  const [copyCliErr, setCopyCliErr] = useState(false);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const [quotaFeedback, setQuotaFeedback] = useState<'none' | 'ok' | 'error'>('none');
  const [dismissedVer, setDismissedVer] = useState<string>(() => {
    try {
      return sessionStorage.getItem('agy-hud:dismissed-update-ver') || '';
    } catch {
      return '';
    }
  });
  const cliTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const quotaSyncedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevQuotaRefreshingRef = useRef<boolean>(false);

  useEffect(() => {
    const wasRefreshing = prevQuotaRefreshingRef.current;
    prevQuotaRefreshingRef.current = quotaRefreshing;
    if (quotaRefreshing) {
      setQuotaFeedback('none');
      if (quotaSyncedTimerRef.current) {
        clearTimeout(quotaSyncedTimerRef.current);
        quotaSyncedTimerRef.current = null;
      }
    } else if (wasRefreshing && quotaRefreshStatus !== 'idle') {
      setQuotaFeedback(quotaRefreshStatus);
      if (quotaSyncedTimerRef.current) clearTimeout(quotaSyncedTimerRef.current);
      quotaSyncedTimerRef.current = setTimeout(() => {
        quotaSyncedTimerRef.current = null;
        setQuotaFeedback('none');
      }, quotaRefreshStatus === 'error' ? 2000 : 950);
    }
  }, [quotaRefreshing, quotaRefreshStatus]);

  useEffect(() => {
    return () => {
      if (cliTimerRef.current) clearTimeout(cliTimerRef.current);
      if (quotaSyncedTimerRef.current) clearTimeout(quotaSyncedTimerRef.current);
    };
  }, []);

  const q = snap?.accountQuota;
  const s = snap?.summary;
  const h = snap?.accountHistory;

  const tierMeta = q?.available ? q.tierMeta : undefined;
  const tierLabel = q?.available ? tierMeta?.displayLabel || q.tierName || q.planName || '' : '';
  const tierTip =
    q?.available && tierMeta && (tierMeta.tierId || tierMeta.multiplier || tierMeta.fittedGemini5hUSD)
      ? t.tierBadgeTip({
          tierId: tierMeta.tierId || q.tierId || '',
          multiplier: tierMeta.multiplier,
          source: tierMeta.multiplierSource,
          fitted5hStr: tierMeta.fittedGemini5hUSD ? fmtUsd(tierMeta.fittedGemini5hUSD) : '',
        })
      : '';

  const creditsStr =
    q?.available && typeof q.availableCredits === 'number' && q.availableCredits > 0
      ? fmtNum(q.availableCredits, t.lang)
      : '';

  const totalUnpriced = h?.unpricedCount || s?.unpricedCount || 0;
  const footnote = totalUnpriced > 0 ? t.unpricedNote(totalUnpriced) : t.pricedAllNote;
  const remoteActiveUsd = q?.available && q.remoteEstimate?.activeWindowUSD ? q.remoteEstimate.activeWindowUSD : 0;

  const curVer = updateStatus?.currentVersion || pluginManifest.version;
  const latestVer = updateStatus?.latestVersion || null;
  const isLinked = Boolean(updateStatus?.isLinked || updateStatus?.blockReason === 'dev_symlink');
  const isApplied = Boolean(updateApplyResult?.ok);
  const autoUpdateEnabled = updateStatus?.autoUpdateEnabled !== false;
  const autoUpdateLocked = Boolean(updateStatus?.autoUpdateLockedByEnv);
  const isBgUpdating = Boolean(updateStatus?.updating && !updateApplying);
  const isUpdatingNow = updateApplying || isBgUpdating;
  const isAvailable = Boolean(updateStatus?.updateAvailable && latestVer && !isLinked && !isApplied);
  const recentAutoUpdated =
    updateStatus?.lastAutoUpdated &&
    updateStatus.lastAutoUpdated.toVersion === curVer &&
    Date.now() - updateStatus.lastAutoUpdated.atMs <= 48 * 60 * 60 * 1000
      ? updateStatus.lastAutoUpdated
      : null;
  const checkedClock = updateStatus?.checkedAtMs ? fmtClock(updateStatus.checkedAtMs) : '';
  const effectiveError =
    updateError ||
    (updateApplyResult && !updateApplyResult.ok ? updateApplyResult.message : null) ||
    (updateStatus?.status === 'error' ? updateStatus.error || null : null);
  const autoError = !isApplied && updateStatus?.lastAutoError ? updateStatus.lastAutoError : null;
  const showCliFallback = Boolean(
    effectiveError ||
      autoError ||
      updateStatus?.status === 'offline' ||
      updateStatus?.status === 'rate_limited' ||
      (isAvailable && !updateStatus?.canSelfUpdate),
  );

  const manualUpdateCmd = isLinked
    ? DEV_UPDATE_CMD
    : detectWindowsClient()
      ? INSTALL_CMD_WIN
      : INSTALL_CMD_UNIX;

  const handleCopyCli = async () => {
    const ok = await copyText(manualUpdateCmd);
    if (cliTimerRef.current) clearTimeout(cliTimerRef.current);
    if (!ok) {
      setCopiedCli(false);
      setCopyCliErr(true);
      cliTimerRef.current = setTimeout(() => setCopyCliErr(false), 1800);
      return;
    }
    setCopyCliErr(false);
    setCopiedCli(true);
    cliTimerRef.current = setTimeout(() => setCopiedCli(false), 1100);
  };

  const showUpdateDetails = Boolean(
    updatesOpen || highlightUpdates || isAvailable || isUpdatingNow || isApplied || effectiveError || autoError,
  );

  if (view === 'pulse') {
    const rtAlertBad = runtimeSnap?.alerts?.some((a) => a.severity === 'bad');
    const rtAlertWarn = runtimeSnap?.alerts?.some((a) => a.severity === 'warn');
    const rtRamBadge =
      runtimeSnap?.available && runtimeSnap.totals.totalRssBytes > 0
        ? runtimeSnap.totals.totalRssBytes >= 1024 * 1024 * 1024
          ? `${(runtimeSnap.totals.totalRssBytes / (1024 * 1024 * 1024)).toFixed(1)}G`
          : `${Math.round(runtimeSnap.totals.totalRssBytes / (1024 * 1024))}M`
        : '';
    return (
      <section id="tab-pulse" role="tabpanel" className="flex flex-col gap-2.5 min-w-0">
        <div className="pulse-sub-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={pulseSubTab === 'cloud'}
            className={`pulse-sub-btn${pulseSubTab === 'cloud' ? ' is-active' : ''}`}
            onClick={() => onSelectPulseSubTab('cloud')}
          >
            <span>{t.pulseSubCloud}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={pulseSubTab === 'runtime'}
            className={`pulse-sub-btn${pulseSubTab === 'runtime' ? ' is-active' : ''}`}
            onClick={() => onSelectPulseSubTab('runtime')}
          >
            <span>{t.pulseSubRuntime}</span>
            {rtRamBadge && <span className="micro-badge">{rtRamBadge}</span>}
            {(rtAlertBad || rtAlertWarn) && (
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${rtAlertBad ? 'bg-hud-bad' : 'bg-hud-warn'}`} />
            )}
          </button>
        </div>

        {pulseSubTab === 'cloud' ? (
          <GeminiPulseCard
            pulse={snap?.geminiPulse}
            refreshing={pulseRefreshing}
            onRefresh={onRefreshPulse}
            onToggleEnabled={onTogglePulse}
            t={t}
          />
        ) : (
          <RuntimePanel
            snap={runtimeSnap}
            loading={runtimeLoading}
            paused={runtimePaused}
            diagnosing={runtimeDiagnosing}
            onRefresh={onRefreshRuntime}
            onTogglePaused={onToggleRuntimePaused}
            onRunDiagnostics={onRunRuntimeDiagnostics}
            onJumpConversation={onJumpConversation}
            t={t}
          />
        )}
      </section>
    );
  }

  return (
    <section id="tab-quota" role="tabpanel" className="flex flex-col gap-2.5 min-w-0">
      {isAvailable && latestVer && dismissedVer !== latestVer && (
        <div className="hud-card !py-2 !px-2.5 flex items-center justify-between gap-2 border-hud-accent/40 bg-tint-accent">
          <button
            type="button"
            className="flex items-center gap-1.5 min-w-0 text-left bg-transparent border-0 p-0 cursor-pointer font-hud text-[11px] font-semibold text-hud-accent-ink truncate"
            onClick={() => {
              setUpdatesOpen(true);
              document.getElementById('plugin-updates-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }}
          >
            <IconDownload size={12} className="shrink-0" />
            <span className="truncate">{t.updateStatusAvailable(curVer, latestVer)}</span>
          </button>
          <button
            type="button"
            className="collapse-btn shrink-0"
            aria-label={t.lang === 'zh' ? '关闭更新提示' : 'Dismiss update notice'}
            onClick={() => {
              setDismissedVer(latestVer);
              try {
                sessionStorage.setItem('agy-hud:dismissed-update-ver', latestVer);
              } catch {
                /* ignore */
              }
            }}
          >
            ×
          </button>
        </div>
      )}

      <section className="hud-card">
        <div className="card-head flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 min-w-0">
            <span className="card-k">{t.accountTitle}</span>
            {tierLabel && (
              <span
                className={`inline-flex items-center px-1.5 py-[1px] rounded-full font-hud text-[10px] font-medium text-hud-muted bg-hud-fill whitespace-nowrap max-w-full truncate${tierTip ? ' cursor-help' : ''}`}
                {...(tierTip ? { 'data-tip': tierTip } : {})}
              >
                {tierLabel}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 min-w-0">
            {creditsStr && (
              <span className="font-hud-mono text-[10.5px] text-hud-muted tabular-nums">
                {t.creditsRealMini(creditsStr)}
              </span>
            )}
            <button
              type="button"
              disabled={quotaRefreshing}
              className={`collapse-btn${quotaRefreshing ? ' opacity-75 cursor-wait' : ''}`}
              aria-label={t.lang === 'zh' ? '刷新配额' : 'Refresh Quota'}
              data-tip={
                quotaFeedback === 'error'
                  ? (t.lang === 'zh' ? '配额刷新失败或返回过期数据，请稍后重试' : 'Quota refresh failed or returned stale data')
                  : t.quotaRefreshTip(q?.fetchedAtMs ? fmtClock(q.fetchedAtMs) : '')
              }
              onClick={onRefreshQuota}
            >
              {quotaFeedback === 'ok' && !quotaRefreshing ? (
                <IconCheck size={12} className="text-hud-ok" />
              ) : quotaFeedback === 'error' && !quotaRefreshing ? (
                <IconRefresh size={12} className="text-hud-bad" />
              ) : (
                <IconRefresh
                  size={12}
                  className={quotaRefreshing ? 'animate-spin text-hud-accent-ink' : ''}
                />
              )}
            </button>
          </div>
        </div>

        <div className="mt-2.5 flex flex-col gap-2.5 min-w-0">
          <QuotaPoolsList quota={q} t={t} />
          <SpendGrid summary={s} history={h} sessionInfo={snap?.sessionInfo} accountLedger={q?.accountLedger} t={t} />
          {remoteActiveUsd > 0 && (
            <div
              className="l2-well flex items-center justify-between gap-2 px-2.5 py-1.5 font-hud text-[10px] text-hud-muted cursor-help"
              data-tip={t.remoteWinBannerTip}
            >
              <span className="truncate">
                {t.remoteWinBanner(fmtUsdWithBand(remoteActiveUsd, q?.remoteEstimate?.activeWindowPlusMinusUSD))}
              </span>
            </div>
          )}
          <div className="text-[10px] font-hud text-hud-muted leading-[1.38] break-words">{footnote}</div>
        </div>
      </section>

      <QuotaRulesCard quota={q} t={t} />
      <ActivityHeatmapCard history={h} tierLabel={tierLabel} t={t} />
      <CacheTtlCard cacheTtl={snap?.cacheTtl} t={t} />

      {/* Compact Collapsible Plugin & Updates Bar (expands on demand or when update/error is active) */}
      <section
        id="plugin-updates-card"
        className={`hud-card !py-2${highlightUpdates ? ' is-jump-highlight' : ''}`}
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 cursor-pointer select-none"
          onClick={() => setUpdatesOpen((v) => !v)}
        >
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span className="card-k">{t.updateCardTitle}</span>
            <span className="inline-flex items-center px-1.5 py-[1px] rounded-full font-hud-mono text-[10px] font-semibold text-hud-fg bg-hud-surface-2 tabular-nums">
              v{curVer}
            </span>
            <span
              className={`inline-flex items-center px-1.5 py-[1px] rounded-full font-hud text-[9.5px] font-medium ${
                isLinked ? 'text-hud-warn bg-tint-warn' : 'text-hud-muted bg-hud-fill'
              }`}
            >
              {isLinked ? t.updateModeDev : t.updateModeInstalled}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
            {!isLinked && (
              <button
                type="button"
                disabled={autoUpdateLocked || isUpdatingNow}
                aria-pressed={autoUpdateEnabled}
                data-tip={
                  autoUpdateLocked
                    ? t.updateAutoEnvLockedTip
                    : autoUpdateEnabled
                      ? t.updateAutoOnTip
                      : t.updateAutoOffTip
                }
                className={`hud-btn !py-[2px] !px-2 !text-[10px] inline-flex items-center gap-1 ${
                  autoUpdateEnabled ? 'text-hud-ok border-hud-ok/40 bg-tint-ok/30' : 'text-hud-muted opacity-80'
                }`}
                onClick={() => void onToggleAutoUpdate(!autoUpdateEnabled)}
              >
                <span
                  className={`inline-block w-1.5 h-1.5 rounded-full ${
                    autoUpdateEnabled ? 'bg-hud-ok' : 'bg-hud-muted/50'
                  }`}
                />
                <span>
                  {t.updateAutoLabel}{' '}
                  {autoUpdateEnabled
                    ? t.lang === 'zh'
                      ? '开'
                      : 'ON'
                    : t.lang === 'zh'
                      ? '关'
                      : 'OFF'}
                </span>
              </button>
            )}
            {checkedClock && (
              <span className="font-hud-mono text-[9.5px] text-hud-muted tabular-nums">
                {t.updateLastChecked(checkedClock)}
              </span>
            )}
            <button
              type="button"
              disabled={updateChecking || isUpdatingNow}
              className="hud-btn !py-[2px] !px-2 !text-[10px]"
              onClick={() => {
                setUpdatesOpen(true);
                void onCheckUpdates(true);
              }}
            >
              {updateChecking ? t.updateBtnChecking : t.updateBtnCheck}
            </button>
          </div>
        </div>

        {showUpdateDetails && (
        <div className="l2-well mt-2 px-2.5 py-2 flex flex-col gap-1.5 min-w-0">
          {isUpdatingNow ? (
            <div className="flex items-center gap-2 font-hud text-[11px] text-hud-accent-ink">
              <span className="inline-block w-2 h-2 rounded-full bg-hud-accent animate-pulse" />
              <span>
                {isBgUpdating && latestVer ? t.updateAutoUpdatingMsg(latestVer) : t.updateBtnUpdating}
              </span>
            </div>
          ) : isApplied ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 font-hud text-[11px] text-hud-ok font-semibold">
                <IconCheck size={12} />
                <span>{t.updateAppliedMsg(updateApplyResult?.newVersion || latestVer || curVer)}</span>
              </span>
              <button
                type="button"
                className="update-action-btn"
                onClick={() => location.reload()}
              >
                {t.updateBtnReload}
              </button>
            </div>
          ) : effectiveError ? (
            <div className="font-hud text-[11px] text-hud-bad break-words">
              {updateApplyResult && !updateApplyResult.ok
                ? t.updateApplyFailed(effectiveError)
                : t.updateStatusError(effectiveError)}
            </div>
          ) : isLinked ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-hud text-[10.5px] text-hud-muted">
                {t.updateDevHint}
              </span>
              {updateStatus?.updateAvailable && latestVer && (
                <span className="inline-flex items-center gap-1 font-hud-mono text-[10px] text-hud-accent-ink tabular-nums">
                  <span>v{curVer}</span>
                  <IconArrowRight size={10} />
                  <span>v{latestVer}</span>
                </span>
              )}
            </div>
          ) : isAvailable && latestVer ? (
            <div className="flex flex-col gap-1.5 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="font-hud text-[11px] font-semibold text-hud-fg tabular-nums">
                    {t.updateStatusAvailable(curVer, latestVer)}
                  </span>
                  {updateStatus?.releaseUrl && (
                    <a
                      href={updateStatus.releaseUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 font-hud text-[10.5px] text-hud-accent-ink no-underline hover:underline"
                    >
                      <span>{t.updateReleaseNotes}</span>
                      <IconExternalLink size={10} />
                    </a>
                  )}
                </div>
                {updateStatus?.canSelfUpdate && (
                  <button
                    type="button"
                    disabled={isUpdatingNow}
                    className="update-action-btn"
                    onClick={() => void onApplyUpdate(false)}
                  >
                    {t.updateBtnNow}
                  </button>
                )}
              </div>
              {autoError && (
                <div className="font-hud text-[10px] text-hud-warn break-words">
                  {t.updateAutoFailedNote(autoError.version, autoError.error)}
                </div>
              )}
            </div>
          ) : updateStatus?.status === 'offline' ? (
            <div className="font-hud text-[10.5px] text-hud-warn">{t.updateStatusOffline}</div>
          ) : updateStatus?.status === 'rate_limited' ? (
            <div className="font-hud text-[10.5px] text-hud-warn">{t.updateStatusRateLimited}</div>
          ) : updateStatus?.status === 'ahead' ? (
            <div className="inline-flex items-center gap-1.5 font-hud text-[10.5px] text-hud-fg-2">
              <IconCheck size={11} className="text-hud-ok" />
              <span>{t.updateStatusAhead}</span>
            </div>
          ) : (
            <div className="inline-flex items-center gap-1.5 font-hud text-[10.5px] text-hud-fg-2">
              <IconCheck size={11} className="text-hud-ok" />
              <span>
                {recentAutoUpdated
                  ? t.updateAutoUpdatedMsg(recentAutoUpdated.fromVersion, recentAutoUpdated.toVersion)
                  : t.updateStatusUpToDate}
              </span>
            </div>
          )}

          {showCliFallback && (
            <div className="pt-1.5 border-t border-hud-hairline flex flex-wrap items-center justify-between gap-1.5 font-hud text-[10px] text-hud-muted">
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                <span className="shrink-0">{t.updateCliFallback}</span>
                <code className="px-1.5 py-[1.5px] rounded bg-hud-card font-hud-mono text-[9.5px] text-hud-fg truncate">
                  {manualUpdateCmd}
                </code>
              </div>
              <button
                type="button"
                className={`insp-copy-btn shrink-0${copiedCli ? ' is-copied' : copyCliErr ? ' text-hud-bad' : ''}`}
                onClick={() => void handleCopyCli()}
              >
                {copiedCli ? <IconCheck size={10} /> : <IconCopy size={10} />}
                <span>{copyCliErr ? (t.lang === 'zh' ? '复制受限' : 'Blocked') : copiedCli ? t.copied : t.inspCopy}</span>
              </button>
            </div>
          )}

        </div>
        )}
      </section>
    </section>
  );
}
