import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { AccountTab } from './components/account/AccountTab';
import { CallsTab } from './components/calls/CallsTab';
import { TooltipPortal } from './components/common/TooltipPortal';
import { PulseBar } from './components/layout/PulseBar';
import { TabNav } from './components/layout/TabNav';
import { TopBar } from './components/layout/TopBar';
import { LiveTab } from './components/live/LiveTab';
import { useHudStore } from './hooks/useHudStore';
import { NowProvider } from './hooks/useNow';
import { useThemeSync } from './hooks/useThemeSync';
import type { HudTab } from './types/telemetry';

function isEditableTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return false;
}

export function App() {
  useThemeSync();
  const store = useHudStore();
  const { snap, t } = store;

  const [highlightUpdates, setHighlightUpdates] = useState(false);
  const [dockStuck, setDockStuck] = useState(false);
  const [heroPassed, setHeroPassed] = useState(false);
  const updateHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stickyDockRef = useRef<HTMLDivElement>(null);
  const stickySentinelRef = useRef<HTMLDivElement>(null);
  const heroSentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return () => {
      if (updateHighlightTimerRef.current) clearTimeout(updateHighlightTimerRef.current);
    };
  }, []);

  const shellRef = useRef<HTMLDivElement>(null);

  // Keep --hud-sticky-h synced to the unified PulseBar + TabNav dock height
  // Set on `.hud-shell` (not `document.documentElement`) to avoid triggering `useThemeSync` root style observer.
  useEffect(() => {
    const el = stickyDockRef.current;
    const shell = shellRef.current;
    if (!el || !shell) return;
    let lastH = 0;
    const syncHeight = () => {
      const h = Math.floor(el.getBoundingClientRect().height);
      if (h > 0 && h !== lastH) {
        lastH = h;
        shell.style.setProperty('--hud-sticky-h', `${h}px`);
      }
    };
    syncHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Track when the sticky dock is pinned at viewport top for subtle elevation
  useEffect(() => {
    const sentinel = stickySentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setDockStuck(!entry.isIntersecting);
      },
      { threshold: 0 },
    );
    io.observe(sentinel);
    return () => io.disconnect();
  }, []);

  // Smart PulseBar with hysteresis: show when scrolled past HeroSpeedCards (< 46px),
  // hide only when scrolled clearly back above (> 104px) to eliminate sticky-height oscillation.
  useEffect(() => {
    if (store.tab !== 'live') {
      setHeroPassed(false);
      return;
    }
    let rafId = 0;
    const check = () => {
      rafId = 0;
      const sentinel = heroSentinelRef.current;
      if (!sentinel) {
        setHeroPassed(false);
        return;
      }
      const top = sentinel.getBoundingClientRect().top;
      setHeroPassed((prev) => {
        if (!prev && top < 46) return true;
        if (prev && top > 104) return false;
        return prev;
      });
    };
    const onScroll = () => {
      if (!rafId) rafId = requestAnimationFrame(check);
    };
    check();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [store.tab]);

  const handleSwitchTab = useCallback(
    (next: HudTab) => {
      const changed = next !== store.tab;
      store.switchTab(next);
      if (changed) {
        setHeroPassed(false);
        if (window.scrollY > 0) {
          window.scrollTo(0, 0);
        }
      }
    },
    [store.switchTab, store.tab],
  );

  const handleInspectChildren = useCallback(() => {
    store.switchTab('live');
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        document.getElementById('child-sessions-card')?.scrollIntoView({
          behavior: 'smooth',
          block: 'nearest',
        });
      });
    });
  }, [store.switchTab]);

  const handleOpenUpdates = useCallback(() => {
    store.switchTab('quota');
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        document.getElementById('plugin-updates-card')?.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
        });
        setHighlightUpdates(true);
        if (updateHighlightTimerRef.current) clearTimeout(updateHighlightTimerRef.current);
        updateHighlightTimerRef.current = setTimeout(() => setHighlightUpdates(false), 1250);
      });
    });
  }, [store.switchTab]);

  // Global keyboard shortcuts: 1/2/3/4 tabs, / call search, Esc clear/close
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;

      if (e.key === 'Escape') {
        window.dispatchEvent(new CustomEvent('agy-hud-esc'));
        return;
      }

      if (isEditableTarget(e.target)) return;
      if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return;

      if (e.key === '1') {
        handleSwitchTab('live');
      } else if (e.key === '2') {
        handleSwitchTab('calls');
      } else if (e.key === '3') {
        handleSwitchTab('quota');
      } else if (e.key === '4') {
        handleSwitchTab('pulse');
      } else if (e.key === '5') {
        store.setPulseSubTab('runtime');
        handleSwitchTab('pulse');
      } else if (e.key === '/') {
        e.preventDefault();
        if (store.tab !== 'calls') {
          store.switchTab('calls');
        }
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            const input = (
              document.getElementById('global-call-search') ||
              document.getElementById('call-log-search')
            ) as HTMLInputElement | null;
            input?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            input?.focus();
            input?.select();
          });
        });
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [handleSwitchTab, store.switchTab, store.tab]);

  const totalCalls = snap?.found ? snap.invocations?.length || 0 : 0;
  const showEmptyBox = Boolean(
    snap &&
      !snap.found &&
      store.tab !== 'quota' &&
      store.tab !== 'pulse' &&
      !(store.tab === 'calls' && store.callsScope === 'global'),
  );
  const showPulseBar = store.tab !== 'live' || heroPassed;
  // Tab alert dot only reflects active GCP incidents or the model you are actually using right now
  const pulseTabStatus = snap?.geminiPulse?.enabled
    ? (snap.geminiPulse.incidents?.some((i) => i.severity === 'high' || /OUTAGE/i.test(i.impact))
        ? 'outage'
        : snap.geminiPulse.incidents?.length
          ? 'degraded'
          : snap.geminiPulse.activeModel?.status)
    : undefined;

  return (
    <NowProvider isActiveStep={Boolean(snap?.activeStep)} clockSkewMs={store.clockSkewMs}>
    <div ref={shellRef} className="hud-shell">
      <TopBar
        snap={snap}
        retrying={store.retrying}
        mode={store.mode}
        selectedConv={store.selectedConv}
        lang={store.lang}
        t={t}
        updateStatus={store.updateStatus}
        updateChecking={store.updateChecking}
        onSelectConversation={store.selectConversationOption}
        onJumpConversation={store.jumpToConversation}
        onInspectChildren={handleInspectChildren}
        onToggleLang={store.toggleLang}
        onOpenUpdates={handleOpenUpdates}
        onCheckUpdates={store.checkForUpdates}
      />

      <div ref={stickySentinelRef} className="h-0 -my-[5px] pointer-events-none" aria-hidden="true" />
      <div
        ref={stickyDockRef}
        className={`hud-sticky-dock${dockStuck ? ' is-stuck' : ''}`}
      >
        <PulseBar snap={snap} t={t} visible={showPulseBar} />
        <TabNav
          tab={store.tab}
          totalCalls={totalCalls}
          pulseStatus={pulseTabStatus}
          t={t}
          onSwitchTab={handleSwitchTab}
        />
      </div>

      {store.tab === 'live' && (
        <LiveTab
          snap={snap}
          lang={store.lang}
          recentOpen={store.recentOpen}
          expandedRows={store.expandedRows}
          expandedCompacts={store.expandedCompacts}
          collapsedTurns={store.collapsedTurns}
          compactOnly={store.compactOnly}
          detailCache={store.detailCache}
          detailLoading={store.detailLoading}
          t={t}
          heroSentinelRef={heroSentinelRef}
          onToggleRecentOpen={store.toggleRecentOpen}
          onViewAll={() => handleSwitchTab('calls')}
          onOpenAccount={() => handleSwitchTab('quota')}
          onJumpConversation={store.jumpToConversation}
          onToggleCompactOnly={store.toggleCompactOnly}
          onToggleFoldAllTurns={store.toggleFoldAllTurns}
          onToggleTurnCollapsed={store.toggleTurnCollapsed}
          onToggleInvocation={store.toggleInvocationExpanded}
          onToggleCompact={store.toggleCompactExpanded}
        />
      )}

      {store.tab === 'calls' && (
        <CallsTab
          snap={snap}
          lang={store.lang}
          invocations={snap?.found ? snap.invocations || [] : []}
          compactions={snap?.found ? snap.compactions || [] : []}
          turns={snap?.found ? snap.turns || [] : []}
          activeStep={snap?.found ? snap.activeStep : null}
          serverTimeMs={snap?.serverTimeMs}
          latestContext={snap?.found ? snap.latest?.totalContext || 0 : 0}
          convId={snap?.conversationId || ''}
          metric={store.metric}
          expandedRows={store.expandedRows}
          expandedCompacts={store.expandedCompacts}
          collapsedTurns={store.collapsedTurns}
          compactOnly={store.compactOnly}
          showAllHistory={store.showAllHistory}
          detailCache={store.detailCache}
          detailLoading={store.detailLoading}
          callsScope={store.callsScope}
          globalCallsWindow={store.globalCallsWindow}
          globalCallsFamily={store.globalCallsFamily}
          globalCallsSnap={store.globalCallsSnap}
          globalCallsLoading={store.globalCallsLoading}
          t={t}
          onSelectCallsScope={store.setCallsScope}
          onSelectGlobalWindow={store.setGlobalCallsWindow}
          onSelectGlobalFamily={store.setGlobalCallsFamily}
          onRefreshGlobalCalls={() => void store.refreshGlobalCalls(true)}
          onJumpConversation={store.jumpToConversation}
          onSelectMetric={store.setMetric}
          onToggleCompactOnly={store.toggleCompactOnly}
          onSetCompactOnly={store.setCompactOnlyValue}
          onToggleFoldAllTurns={store.toggleFoldAllTurns}
          onToggleShowAllHistory={store.toggleShowAllHistory}
          onEnsureShowAllHistory={store.ensureShowAllHistory}
          onToggleTurnCollapsed={store.toggleTurnCollapsed}
          onUnfoldTurn={store.unfoldTurn}
          onToggleInvocation={store.toggleInvocationExpanded}
          onEnsureInvocationExpanded={store.ensureInvocationExpanded}
          onToggleCompact={store.toggleCompactExpanded}
        />
      )}

      {(store.tab === 'quota' || store.tab === 'pulse') && (
        <AccountTab
          view={store.tab}
          snap={snap}
          t={t}
          updateStatus={store.updateStatus}
          updateChecking={store.updateChecking}
          updateApplying={store.updateApplying}
          updateApplyResult={store.updateApplyResult}
          updateError={store.updateError}
          highlightUpdates={highlightUpdates}
          quotaRefreshing={store.quotaRefreshing}
          quotaRefreshStatus={store.quotaRefreshStatus}
          pulseRefreshing={store.pulseRefreshing}
          pulseSubTab={store.pulseSubTab}
          runtimeSnap={store.runtimeSnap}
          runtimeLoading={store.runtimeLoading}
          runtimePaused={store.runtimePaused}
          runtimeDiagnosing={store.runtimeDiagnosing}
          onSelectPulseSubTab={store.setPulseSubTab}
          onRefreshRuntime={() => void store.refreshRuntime(true)}
          onToggleRuntimePaused={store.toggleRuntimePaused}
          onRunRuntimeDiagnostics={() => void store.runRuntimeDiagnostics()}
          onJumpConversation={store.openConversationInHost}
          onRefreshQuota={store.refreshQuota}
          onRefreshPulse={store.refreshGeminiPulse}
          onTogglePulse={store.toggleGeminiPulse}
          onCheckUpdates={store.checkForUpdates}
          onApplyUpdate={store.applyUpdate}
          onToggleAutoUpdate={store.toggleAutoUpdate}
        />
      )}

      {showEmptyBox && (
        <div className="px-3 py-[18px] text-center text-[12px] text-hud-muted hud-card">
          {snap?.error ? `${t.noDbEmpty} (${snap.error})` : t.noDbEmpty}
        </div>
      )}

      <TooltipPortal snap={snap} t={t} loadCallDetail={store.loadCallDetail} />
    </div>
    </NowProvider>
  );
}
