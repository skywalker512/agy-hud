import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Translations } from '../../i18n';
import type {
  ActiveStep,
  CallDetailPayload,
  CallsScope,
  ChartMetric,
  Compaction,
  GlobalCallsReport,
  GlobalCallsWindow,
  Invocation,
  Lang,
  RevertEvent,
  StatsSnapshot,
  TurnSummary,
} from '../../types/telemetry';
import { CallLogCard, type JumpRequest } from './CallLogCard';
import { GlobalCallsView } from './GlobalCallsView';
import { TrendChartCard } from './TrendChartCard';

const EMPTY_REVERTS: RevertEvent[] = [];

interface CallsTabProps {
  snap: StatsSnapshot | null;
  lang: Lang;
  invocations: Invocation[];
  compactions: Compaction[];
  turns: TurnSummary[];
  activeStep: ActiveStep | null | undefined;
  serverTimeMs: number | undefined;
  latestContext: number;
  convId: string;
  metric: ChartMetric;
  expandedRows: Set<number>;
  expandedCompacts: Set<number>;
  collapsedTurns: Set<number>;
  compactOnly: boolean;
  showAllHistory: boolean;
  detailCache: Map<string, CallDetailPayload>;
  detailLoading: Set<string>;
  callsScope: CallsScope;
  globalCallsWindow: GlobalCallsWindow;
  globalCallsFamily: string;
  globalCallsSnap: GlobalCallsReport | null;
  globalCallsLoading: boolean;
  t: Translations;
  onSelectCallsScope: (next: CallsScope) => void;
  onSelectGlobalWindow: (next: GlobalCallsWindow) => void;
  onSelectGlobalFamily: (next: string) => void;
  onRefreshGlobalCalls: () => void;
  onJumpConversation: (convId: string) => void;
  onSelectMetric: (m: ChartMetric) => void;
  onToggleCompactOnly: () => void;
  onSetCompactOnly: (val: boolean) => void;
  onToggleFoldAllTurns: () => void;
  onToggleShowAllHistory: () => void;
  onEnsureShowAllHistory: () => void;
  onToggleTurnCollapsed: (turnIdx: number) => void;
  onUnfoldTurn: (turnIdx: number) => void;
  onToggleInvocation: (idx: number, hasDetail: boolean) => void;
  onEnsureInvocationExpanded: (idx: number, hasDetail: boolean) => void;
  onToggleCompact: (stepIdx: number, hasDetail: boolean) => void;
}

export function CallsTab({
  snap,
  lang,
  invocations,
  compactions,
  turns,
  activeStep,
  serverTimeMs,
  latestContext,
  convId,
  metric,
  expandedRows,
  expandedCompacts,
  collapsedTurns,
  compactOnly,
  showAllHistory,
  detailCache,
  detailLoading,
  callsScope,
  globalCallsWindow,
  globalCallsFamily,
  globalCallsSnap,
  globalCallsLoading,
  t,
  onSelectCallsScope,
  onSelectGlobalWindow,
  onSelectGlobalFamily,
  onRefreshGlobalCalls,
  onJumpConversation,
  onSelectMetric,
  onToggleCompactOnly,
  onSetCompactOnly,
  onToggleFoldAllTurns,
  onToggleShowAllHistory,
  onEnsureShowAllHistory,
  onToggleTurnCollapsed,
  onUnfoldTurn,
  onToggleInvocation,
  onEnsureInvocationExpanded,
  onToggleCompact,
}: CallsTabProps) {
  const [selectedModel, setSelectedModel] = useState<string>('all');
  const [jumpRequest, setJumpRequest] = useState<JumpRequest | null>(null);
  const jumpNonceRef = useRef(0);

  useEffect(() => {
    setSelectedModel('all');
    setJumpRequest(null);
  }, [convId]);

  const handleSelectModel = useCallback((modelKey: string) => {
    setSelectedModel(modelKey || 'all');
  }, []);

  const handleInspectCall = useCallback((invIdx: number) => {
    jumpNonceRef.current += 1;
    setJumpRequest({ invIdx, nonce: jumpNonceRef.current });
  }, []);

  const handleClearModel = useCallback(() => {
    setSelectedModel('all');
  }, []);

  const handleOpenGlobalConv = useCallback(
    (targetConvId: string) => {
      onJumpConversation(targetConvId);
      onSelectCallsScope('session');
    },
    [onJumpConversation, onSelectCallsScope],
  );

  const forkInfo = snap?.forkInfo || null;
  const reverts = snap?.reverts || EMPTY_REVERTS;
  const chartInvocations = useMemo(
    () => (forkInfo && forkInfo.ownCalls > 0 ? invocations.filter((r) => !r.isInherited) : invocations),
    [forkInfo, invocations],
  );
  const chartCompactions = useMemo(
    () => (forkInfo && forkInfo.ownCalls > 0 ? compactions.filter((c) => c.stepIdx > forkInfo.forkStepIndex) : compactions),
    [forkInfo, compactions],
  );

  const globalBadge = globalCallsSnap?.summary?.calls
    ? globalCallsSnap.summary.calls >= 1000
      ? `${(globalCallsSnap.summary.calls / 1000).toFixed(1)}k`
      : String(globalCallsSnap.summary.calls)
    : '';

  return (
    <section id="tab-calls" role="tabpanel" className="flex flex-col gap-2.5 min-w-0">
      <div className="pulse-sub-tabs" role="tablist" aria-label={lang === 'zh' ? '调用范围' : 'Calls scope'}>
        <button
          type="button"
          role="tab"
          aria-selected={callsScope === 'session'}
          className={`pulse-sub-btn${callsScope === 'session' ? ' is-active' : ''}`}
          onClick={() => onSelectCallsScope('session')}
        >
          <span>{t.callsScopeSession}</span>
          {invocations.length > 0 && <span className="micro-badge">{invocations.length}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={callsScope === 'global'}
          className={`pulse-sub-btn${callsScope === 'global' ? ' is-active' : ''}`}
          onClick={() => onSelectCallsScope('global')}
        >
          <span>{t.callsScopeGlobal}</span>
          <span className="micro-badge">{globalBadge || globalCallsWindow}</span>
        </button>
      </div>

      {callsScope === 'global' ? (
        <GlobalCallsView
          report={globalCallsSnap}
          loading={globalCallsLoading}
          windowRange={globalCallsWindow}
          selectedFamily={globalCallsFamily}
          sessionMetric={metric}
          lang={lang}
          t={t}
          onSelectWindow={onSelectGlobalWindow}
          onSelectFamily={onSelectGlobalFamily}
          onSelectSessionMetric={onSelectMetric}
          onRefresh={onRefreshGlobalCalls}
          onOpenConversation={handleOpenGlobalConv}
        />
      ) : (
        <>
          <TrendChartCard
            invocations={chartInvocations}
            compactions={chartCompactions}
            activeStep={activeStep}
            serverTimeMs={serverTimeMs}
            convId={convId}
            metric={metric}
            lang={lang}
            t={t}
            onSelectMetric={onSelectMetric}
            onInspectCall={handleInspectCall}
            selectedModel={selectedModel}
            onSelectModel={handleSelectModel}
            geminiPulse={snap?.geminiPulse}
          />
          <CallLogCard
            snap={snap}
            lang={lang}
            invocations={invocations}
            compactions={compactions}
            reverts={reverts}
            forkInfo={forkInfo}
            turns={turns}
            activeStep={activeStep}
            serverTimeMs={serverTimeMs}
            latestContext={latestContext}
            convId={convId}
            expandedRows={expandedRows}
            expandedCompacts={expandedCompacts}
            collapsedTurns={collapsedTurns}
            compactOnly={compactOnly}
            showAllHistory={showAllHistory}
            detailCache={detailCache}
            detailLoading={detailLoading}
            t={t}
            selectedModel={selectedModel}
            onClearModel={handleClearModel}
            jumpRequest={jumpRequest}
            onToggleCompactOnly={onToggleCompactOnly}
            onSetCompactOnly={onSetCompactOnly}
            onToggleFoldAllTurns={onToggleFoldAllTurns}
            onToggleShowAllHistory={onToggleShowAllHistory}
            onEnsureShowAllHistory={onEnsureShowAllHistory}
            onToggleTurnCollapsed={onToggleTurnCollapsed}
            onUnfoldTurn={onUnfoldTurn}
            onToggleInvocation={onToggleInvocation}
            onEnsureInvocationExpanded={onEnsureInvocationExpanded}
            onToggleCompact={onToggleCompact}
          />
        </>
      )}
    </section>
  );
}
