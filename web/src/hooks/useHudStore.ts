import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  getTranslations,
  hasUserLangPreference,
  refineLocaleFromServer,
  resolveInitialLang,
  saveUserLangPreference,
  shouldRefineLocaleFromServer,
  type Translations,
} from '../i18n';
import type {
  CallDetailPayload,
  CallDetailResponse,
  CallsScope,
  ChartMetric,
  ConvMode,
  GlobalCallsReport,
  GlobalCallsWindow,
  HudTab,
  Lang,
  NetworkDiagnosticsReport,
  PulseSubTab,
  RuntimeSnapshot,
  StatsSnapshot,
  UpdateApplyResponse,
  UpdateStatusResponse,
} from '../types/telemetry';

const POLL_ACTIVE_MS = 500;
const POLL_PENDING_MS = 750;
const POLL_IDLE_MS = 1500;
const PANE_CONV_WATCH_MS = 180;
const UUID_RE = /^[0-9a-f-]{8,}$/i;
const HOST_CONV_CAP_KEY = 'agy_hud_host_conv_cap';
const SNAP_CACHE_KEY = 'agy_hud_snap_cache_v1';
const SNAP_CACHE_MAX_AGE_MS = 60_000;
const SNAP_CACHE_AUTO_MAX_AGE_MS = 15_000;
const SNAP_CACHE_MAX_BYTES = 250_000;

function readStorage<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key) as T | null;
    return v && allowed.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

interface PaneConvInfo {
  convId: string;
  paneEmpty: boolean;
}

function getPaneConvInfo(messageConvId = '', hasMessageConv = false, sidecarChanged = false): PaneConvInfo {
  const params = new URLSearchParams(location.search);
  const urlHasConvParam = params.has('conversationId');
  const urlConvRaw = (params.get('conversationId') || '').trim();
  const sidecar = window.sidecar;
  const sidecarHasProp = Boolean(sidecar && 'conversationId' in sidecar);
  const sidecarConvRaw = typeof sidecar?.conversationId === 'string' ? sidecar.conversationId.trim() : '';
  const msgConvRaw = messageConvId.trim();

  // If the host sent an explicit postMessage context update (and window.sidecar.conversationId
  // hasn't moved more recently), trust the live message — including an explicit empty string
  // signalling an empty pane instead of falling back to the initial iframe URL query param.
  if (hasMessageConv && !sidecarChanged) {
    if (UUID_RE.test(msgConvRaw)) {
      try {
        localStorage.setItem(HOST_CONV_CAP_KEY, '1');
      } catch {
        /* ignore */
      }
      return { convId: msgConvRaw, paneEmpty: false };
    }
    return { convId: '', paneEmpty: true };
  }

  const validId = [sidecarConvRaw, msgConvRaw, urlConvRaw].find((c) => UUID_RE.test(c)) || '';
  if (validId) {
    if (sidecar || urlHasConvParam) {
      try {
        localStorage.setItem(HOST_CONV_CAP_KEY, '1');
      } catch {
        /* ignore */
      }
    }
    return { convId: validId, paneEmpty: false };
  }

  let hostKnownToProvideConvId = false;
  try {
    hostKnownToProvideConvId = localStorage.getItem(HOST_CONV_CAP_KEY) === '1';
  } catch {
    hostKnownToProvideConvId = false;
  }

  const paneEmpty = Boolean(
    urlHasConvParam ||
    sidecarHasProp ||
    (sidecar && hostKnownToProvideConvId),
  );
  return { convId: '', paneEmpty };
}

function getSidecarFetch(): typeof fetch {
  return window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;
}

function readCachedSnap(): StatsSnapshot | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const paneInfo = getPaneConvInfo();
    if (paneInfo.paneEmpty) return null;
    const raw = sessionStorage.getItem(SNAP_CACHE_KEY);
    if (!raw || raw.length > SNAP_CACHE_MAX_BYTES) return null;
    const parsed = JSON.parse(raw) as { savedAtMs?: number; snap?: StatsSnapshot } | null;
    if (!parsed || typeof parsed.savedAtMs !== 'number' || !parsed.snap?.found || !parsed.snap.conversationId) {
      return null;
    }
    const ageMs = Date.now() - parsed.savedAtMs;
    if (ageMs < 0) return null;
    if (paneInfo.convId) {
      return ageMs <= SNAP_CACHE_MAX_AGE_MS && parsed.snap.conversationId === paneInfo.convId
        ? parsed.snap
        : null;
    }
    return ageMs <= SNAP_CACHE_AUTO_MAX_AGE_MS ? parsed.snap : null;
  } catch {
    return null;
  }
}

function writeCachedSnap(nextSnap: StatsSnapshot): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (!nextSnap?.found || !nextSnap.conversationId || nextSnap.pendingSession) return;
    const raw = JSON.stringify({ savedAtMs: Date.now(), snap: nextSnap });
    if (raw.length <= SNAP_CACHE_MAX_BYTES) {
      sessionStorage.setItem(SNAP_CACHE_KEY, raw);
    }
  } catch {
    /* ignore quota/privacy errors */
  }
}

export interface HudStore {
  lang: Lang;
  t: Translations;
  tab: HudTab;
  metric: ChartMetric;
  mode: ConvMode;
  selectedConv: string;
  snap: StatsSnapshot | null;
  retrying: boolean;
  clockSkewMs: number;
  expandedRows: Set<number>;
  expandedCompacts: Set<number>;
  collapsedTurns: Set<number>;
  compactOnly: boolean;
  showAllHistory: boolean;
  recentOpen: boolean;
  detailCache: Map<string, CallDetailPayload>;
  detailLoading: Set<string>;
  updateStatus: UpdateStatusResponse | null;
  updateChecking: boolean;
  updateApplying: boolean;
  updateApplyResult: UpdateApplyResponse | null;
  updateError: string | null;
  toggleLang: () => void;
  switchTab: (next: HudTab) => void;
  setMetric: (m: ChartMetric) => void;
  selectConversationOption: (val: string) => void;
  jumpToConversation: (convId: string) => void;
  openConversationInHost: (convId: string) => void;
  quotaRefreshing: boolean;
  quotaRefreshStatus: 'idle' | 'ok' | 'error';
  refreshQuota: () => void;
  pulseRefreshing: boolean;
  refreshGeminiPulse: () => Promise<void>;
  toggleGeminiPulse: (enabled: boolean) => Promise<void>;
  pulseSubTab: PulseSubTab;
  setPulseSubTab: (next: PulseSubTab) => void;
  callsScope: CallsScope;
  setCallsScope: (next: CallsScope) => void;
  globalCallsWindow: GlobalCallsWindow;
  setGlobalCallsWindow: (next: GlobalCallsWindow) => void;
  globalCallsFamily: string;
  setGlobalCallsFamily: (next: string) => void;
  globalCallsSnap: GlobalCallsReport | null;
  globalCallsLoading: boolean;
  refreshGlobalCalls: (forceSync?: boolean) => Promise<void>;
  runtimeSnap: RuntimeSnapshot | null;
  runtimeLoading: boolean;
  runtimePaused: boolean;
  runtimeDiagnosing: boolean;
  refreshRuntime: (force?: boolean) => Promise<void>;
  toggleRuntimePaused: () => void;
  runRuntimeDiagnostics: () => Promise<NetworkDiagnosticsReport | null>;
  toggleRecentOpen: () => void;
  toggleCompactOnly: () => void;
  setCompactOnlyValue: (val: boolean) => void;
  toggleShowAllHistory: () => void;
  ensureShowAllHistory: () => void;
  toggleTurnCollapsed: (turnIdx: number) => void;
  unfoldTurn: (turnIdx: number) => void;
  toggleFoldAllTurns: () => void;
  toggleInvocationExpanded: (idx: number, hasDetail: boolean) => void;
  ensureInvocationExpanded: (idx: number, hasDetail: boolean) => void;
  toggleCompactExpanded: (stepIdx: number, hasDetail: boolean) => void;
  loadCallDetail: (convId: string, kind: 'inv' | 'compact' | 'turn', id: number) => Promise<CallDetailPayload | null>;
  checkForUpdates: (force?: boolean) => Promise<UpdateStatusResponse | null>;
  applyUpdate: (force?: boolean) => Promise<UpdateApplyResponse | null>;
  toggleAutoUpdate: (enabled: boolean) => Promise<UpdateStatusResponse | null>;
}

export function useHudStore(): HudStore {
  const [lang, setLang] = useState<Lang>(() => resolveInitialLang());
  const [tab, setTabState] = useState<HudTab>(() => {
    try {
      const raw = localStorage.getItem('agy_hud_tab');
      if (raw === 'account') return 'quota';
      if (raw === 'insights') return 'pulse';
    } catch {
      /* ignore */
    }
    return readStorage('agy_hud_tab', ['live', 'calls', 'quota', 'pulse'] as const, 'live');
  });
  const [metric, setMetricState] = useState<ChartMetric>(() =>
    readStorage('agy_hud_metric', ['tps', 'ttft', 'out', 'cache', 'ctx', 'quota'] as const, 'tps'),
  );
  const [mode, setMode] = useState<ConvMode>('auto');
  const [selectedConv, setSelectedConv] = useState<string>('');
  const [snap, setSnap] = useState<StatsSnapshot | null>(() => readCachedSnap());
  const [firstPollDone, setFirstPollDone] = useState<boolean>(false);
  const [retrying, setRetrying] = useState<boolean>(false);
  const [clockSkewMs, setClockSkewMs] = useState<number>(0);

  const [expandedRows, setExpandedRows] = useState<Set<number>>(() => new Set());
  const [expandedCompacts, setExpandedCompacts] = useState<Set<number>>(() => new Set());
  const [collapsedTurns, setCollapsedTurns] = useState<Set<number>>(() => new Set());
  const [compactOnly, setCompactOnly] = useState<boolean>(false);
  const [showAllHistory, setShowAllHistory] = useState<boolean>(false);
  const [recentOpen, setRecentOpen] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem('agy-hud:card:recent-calls');
      return raw === '1' || raw === 'true';
    } catch {
      return false;
    }
  });

  const [detailCache, setDetailCache] = useState<Map<string, CallDetailPayload>>(() => new Map());
  const [detailLoading, setDetailLoading] = useState<Set<string>>(() => new Set());
  const [updateStatus, setUpdateStatus] = useState<UpdateStatusResponse | null>(null);
  const [updateChecking, setUpdateChecking] = useState<boolean>(false);
  const [updateApplying, setUpdateApplying] = useState<boolean>(false);
  const [updateApplyResult, setUpdateApplyResult] = useState<UpdateApplyResponse | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [quotaRefreshing, setQuotaRefreshing] = useState<boolean>(false);
  const [quotaRefreshStatus, setQuotaRefreshStatus] = useState<'idle' | 'ok' | 'error'>('idle');
  const [pulseRefreshing, setPulseRefreshing] = useState<boolean>(false);
  const [pulseSubTab, setPulseSubTabState] = useState<PulseSubTab>(() =>
    readStorage('agy_hud_pulse_sub', ['cloud', 'runtime'] as const, 'cloud'),
  );
  const [callsScope, setCallsScopeState] = useState<CallsScope>(() =>
    readStorage('agy_hud_calls_scope', ['session', 'global'] as const, 'session'),
  );
  const [globalCallsWindow, setGlobalCallsWindowState] = useState<GlobalCallsWindow>(() =>
    readStorage('agy_hud_global_calls_win_v2', ['1h', '6h', '24h', '7d', '30d'] as const, '1h'),
  );
  const [globalCallsFamily, setGlobalCallsFamilyState] = useState<string>('all');
  const [globalCallsSnap, setGlobalCallsSnap] = useState<GlobalCallsReport | null>(null);
  const [globalCallsLoading, setGlobalCallsLoading] = useState<boolean>(false);
  const globalCallsSeqRef = useRef<number>(0);
  const globalWinPinnedRef = useRef<boolean>((() => {
    try {
      return Boolean(localStorage.getItem('agy_hud_global_calls_win_v2'));
    } catch {
      return false;
    }
  })());
  const globalCallsWinRef = useRef<GlobalCallsWindow>(globalCallsWindow);
  globalCallsWinRef.current = globalCallsWindow;
  const globalCallsFamRef = useRef<string>(globalCallsFamily);
  globalCallsFamRef.current = globalCallsFamily;
  const [runtimeSnap, setRuntimeSnap] = useState<RuntimeSnapshot | null>(null);
  const [runtimeLoading, setRuntimeLoading] = useState<boolean>(false);
  const [runtimePaused, setRuntimePaused] = useState<boolean>(false);
  const [runtimeDiagnosing, setRuntimeDiagnosing] = useState<boolean>(false);
  const runtimeInFlightRef = useRef<boolean>(false);

  const etagRef = useRef<string>('');
  const bootIdRef = useRef<string>('');
  const assetKeyRef = useRef<string>('');
  const activeConvIdRef = useRef<string>(snap?.conversationId || '');
  const firstPollDoneRef = useRef<boolean>(false);
  const lastPaneSigRef = useRef<string>('');
  const messagePaneConvRef = useRef<string>('');
  const hasMsgConvRef = useRef<boolean>(false);
  const lastSidecarConvRef = useRef<string>(
    typeof window !== 'undefined' && typeof window.sidecar?.conversationId === 'string'
      ? window.sidecar.conversationId.trim()
      : '',
  );
  const unmountedRef = useRef<boolean>(false);
  const refreshQuotaOnceRef = useRef<boolean>(false);
  const quotaRefreshStartedAtRef = useRef<number>(0);
  const quotaRefreshClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pulseInFlightRef = useRef<boolean>(false);
  const checkAccountOnceRef = useRef<boolean>(false);
  const pollSeqRef = useRef<number>(0);
  const pollAbortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const detailInFlightRef = useRef<Set<string>>(new Set());
  const updateCheckInFlightRef = useRef<boolean>(false);
  const updateApplyInFlightRef = useRef<boolean>(false);
  const detailCacheRef = useRef<Map<string, CallDetailPayload>>(detailCache);
  detailCacheRef.current = detailCache;

  const modeRef = useRef<ConvMode>(mode);
  modeRef.current = mode;
  const selectedConvRef = useRef<string>(selectedConv);
  selectedConvRef.current = selectedConv;
  const tabRef = useRef<HudTab>(tab);
  tabRef.current = tab;
  const snapRef = useRef<StatsSnapshot | null>(snap);
  snapRef.current = snap;

  const t = useMemo(() => getTranslations(lang), [lang]);

  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  }, [lang]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event?.data?.type === 'agy-demo-locale') {
        const next = event.data.lang;
        if (next === 'en' || next === 'zh') {
          setLang((prev) => (prev === next ? prev : next));
        }
      }
    };
    window.addEventListener?.('message', onMessage);
    return () => window.removeEventListener?.('message', onMessage);
  }, []);

  useEffect(() => {
    if (!firstPollDone || !shouldRefineLocaleFromServer()) return;
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    void refineLocaleFromServer(getSidecarFetch(), ac?.signal).then((refined) => {
      if (refined && !hasUserLangPreference()) {
        setLang((prev) => (prev === refined ? prev : refined));
      }
    });
    return () => {
      ac?.abort();
    };
  }, [firstPollDone]);

  const loadCallDetail = useCallback(
    async (convId: string, kind: 'inv' | 'compact' | 'turn', id: number): Promise<CallDetailPayload | null> => {
      if (!convId || !Number.isFinite(id)) return null;
      const cacheKey = `${convId}:${kind}:${id}`;
      const existing = detailCacheRef.current.get(cacheKey);
      if (existing) return existing;
      if (detailInFlightRef.current.has(cacheKey)) return null;

      detailInFlightRef.current.add(cacheKey);
      setDetailLoading((prev) => {
        const next = new Set(prev);
        next.add(cacheKey);
        return next;
      });

      try {
        const qs = new URLSearchParams({
          conversationId: convId,
          kind,
          id: String(id),
        });
        const fetcher = getSidecarFetch();
        const res = await fetcher(`/api/call-detail?${qs.toString()}`, { method: 'GET' });
        if (!res.ok) return null;
        const json = (await res.json()) as CallDetailResponse;
        const detail = json?.found ? json.detail || null : null;
        if (detail) {
          setDetailCache((prev) => {
            const next = new Map(prev);
            if (next.size >= 200) {
              const oldest = next.keys().next().value;
              if (oldest) next.delete(oldest);
            }
            next.set(cacheKey, detail);
            return next;
          });
        }
        return detail;
      } catch {
        return null;
      } finally {
        detailInFlightRef.current.delete(cacheKey);
        setDetailLoading((prev) => {
          const next = new Set(prev);
          next.delete(cacheKey);
          return next;
        });
      }
    },
    [],
  );

  const poll = useCallback(async () => {
    if (document?.hidden) return;
    const seq = ++pollSeqRef.current;
    if (pollAbortRef.current) {
      try {
        pollAbortRef.current.abort();
      } catch {
        /* ignore */
      }
    }
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    pollAbortRef.current = ac;
    const usedRefreshQuota = refreshQuotaOnceRef.current;
    const usedCheckAccount = checkAccountOnceRef.current;

    try {
      const curMode = modeRef.current;
      const curSidecarRaw =
        typeof window !== 'undefined' && typeof window.sidecar?.conversationId === 'string'
          ? window.sidecar.conversationId.trim()
          : '';
      const sidecarChanged = curSidecarRaw !== lastSidecarConvRef.current;
      if (sidecarChanged) {
        lastSidecarConvRef.current = curSidecarRaw;
        hasMsgConvRef.current = false;
        messagePaneConvRef.current = '';
      }
      const paneInfo = curMode === 'auto'
        ? getPaneConvInfo(messagePaneConvRef.current, hasMsgConvRef.current, sidecarChanged)
        : null;
      if (paneInfo) {
        const nextPaneSig = `${paneInfo.convId}|${paneInfo.paneEmpty ? 1 : 0}`;
        if (lastPaneSigRef.current && lastPaneSigRef.current !== nextPaneSig) {
          etagRef.current = '';
        }
        lastPaneSigRef.current = nextPaneSig;
      }
      const conv = curMode === 'custom'
        ? selectedConvRef.current
        : curMode === 'auto'
          ? (paneInfo?.convId || '')
          : '';
      const apiMode = curMode === 'latest' ? 'latest' : 'auto';
      const includeQuota = Boolean(
        usedRefreshQuota || tabRef.current === 'quota' || tabRef.current === 'live',
      );
      const qs = new URLSearchParams({
        mode: apiMode,
        includeQuota: includeQuota ? '1' : '0',
      });
      if (conv) qs.set('conversationId', conv);
      if (curMode === 'auto' && paneInfo?.paneEmpty && !conv) qs.set('paneEmpty', '1');
      if (etagRef.current) qs.set('etag', etagRef.current);
      if (usedRefreshQuota) qs.set('refreshQuota', '1');
      if (usedCheckAccount) qs.set('checkAccount', '1');

      const fetcher = getSidecarFetch();
      const res = await fetcher(`/api/stats?${qs.toString()}`, ac ? { method: 'GET', signal: ac.signal } : { method: 'GET' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const nextSnap = (await res.json()) as StatsSnapshot;
      if (unmountedRef.current || seq !== pollSeqRef.current) return;
      if (usedRefreshQuota) {
        refreshQuotaOnceRef.current = false;
        const quotaOk = Boolean(nextSnap.accountQuota?.available && !nextSnap.accountQuota?.stale);
        const finishStatus: 'ok' | 'error' = quotaOk ? 'ok' : 'error';
        const elapsed = Date.now() - quotaRefreshStartedAtRef.current;
        const rem = Math.max(0, 350 - elapsed);
        if (quotaRefreshClearTimerRef.current) clearTimeout(quotaRefreshClearTimerRef.current);
        if (rem > 0) {
          quotaRefreshClearTimerRef.current = setTimeout(() => {
            quotaRefreshClearTimerRef.current = null;
            setQuotaRefreshing(false);
            setQuotaRefreshStatus(finishStatus);
          }, rem);
        } else {
          setQuotaRefreshing(false);
          setQuotaRefreshStatus(finishStatus);
        }
      }
      if (usedCheckAccount) checkAccountOnceRef.current = false;

      if (nextSnap.bootId) {
        const bootChanged = Boolean(bootIdRef.current && bootIdRef.current !== nextSnap.bootId);
        bootIdRef.current = nextSnap.bootId;
        if (bootChanged) {
          etagRef.current = '';
          setDetailCache(new Map());
          if (nextSnap.unchanged) {
            void poll();
            return;
          }
        }
      }

      if (nextSnap.assetKey) {
        if (!assetKeyRef.current) {
          assetKeyRef.current = nextSnap.assetKey;
        } else if (assetKeyRef.current !== nextSnap.assetKey) {
          let allowReload = true;
          try {
            const lastReload = Number(sessionStorage.getItem('agy_hud_last_reload') || 0);
            if (Date.now() - lastReload < 3_000) allowReload = false;
            else sessionStorage.setItem('agy_hud_last_reload', String(Date.now()));
          } catch {
            /* ignore */
          }
          if (allowReload) {
            assetKeyRef.current = nextSnap.assetKey;
            location.reload();
            return;
          }
        }
      }

      if (nextSnap.etag) etagRef.current = nextSnap.etag;
      if (nextSnap.serverTimeMs) {
        // Ignore sub-1.5s local sidecar IPC latency so live stopwatches never jitter backwards
        const rawSkew = Date.now() - nextSnap.serverTimeMs;
        setClockSkewMs(Math.abs(rawSkew) > 1500 ? rawSkew : 0);
      }
      setRetrying(false);

      if (!nextSnap.unchanged) {
        const nextConvKey = nextSnap.conversationId || '';
        if (nextConvKey !== activeConvIdRef.current) {
          activeConvIdRef.current = nextConvKey;
          setExpandedRows(new Set());
          setExpandedCompacts(new Set());
          setCollapsedTurns(new Set());
          setCompactOnly(false);
          setShowAllHistory(false);
        }
        snapRef.current = nextSnap;
        setSnap(nextSnap);
        writeCachedSnap(nextSnap);
      }
    } catch (err: unknown) {
      if (unmountedRef.current || seq !== pollSeqRef.current || (err instanceof Error && err.name === 'AbortError')) return;
      if (usedRefreshQuota) {
        refreshQuotaOnceRef.current = false;
        setQuotaRefreshing(false);
        setQuotaRefreshStatus('error');
      }
      setRetrying(true);
    } finally {
      if (!unmountedRef.current && seq === pollSeqRef.current) {
        if (!firstPollDoneRef.current) {
          firstPollDoneRef.current = true;
          setFirstPollDone(true);
        }
        if (pollAbortRef.current === ac) pollAbortRef.current = null;
        if (timerRef.current) clearTimeout(timerRef.current);
        if (!document?.hidden) {
          const curQuota = snapRef.current?.accountQuota;
          const quotaWarming = Boolean(
            (tabRef.current === 'live' || tabRef.current === 'quota')
            && curQuota
            && !curQuota.available
            && (curQuota.reason === 'init' || curQuota.deferred),
          );
          const delay = snapRef.current?.activeStep
            ? POLL_ACTIVE_MS
            : (snapRef.current?.pendingSession || quotaWarming)
              ? POLL_PENDING_MS
              : POLL_IDLE_MS;
          timerRef.current = setTimeout(() => {
            void poll();
          }, delay);
        }
      }
    }
  }, []);

  const triggerImmediatePoll = useCallback((clearEtag = false) => {
    if (clearEtag) etagRef.current = '';
    if (timerRef.current) clearTimeout(timerRef.current);
    return poll();
  }, [poll]);

  useEffect(() => {
    unmountedRef.current = false;
    const stopAll = () => {
      pollSeqRef.current += 1;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (pollAbortRef.current) {
        try {
          pollAbortRef.current.abort();
        } catch {
          /* ignore */
        }
        pollAbortRef.current = null;
      }
      if (quotaRefreshClearTimerRef.current) {
        clearTimeout(quotaRefreshClearTimerRef.current);
        quotaRefreshClearTimerRef.current = null;
      }
      if (refreshQuotaOnceRef.current) {
        refreshQuotaOnceRef.current = false;
        setQuotaRefreshing(false);
      }
    };

    const syncPaneContext = () => {
      if (modeRef.current !== 'auto' || document.hidden) return;
      const curSidecarRaw =
        typeof window !== 'undefined' && typeof window.sidecar?.conversationId === 'string'
          ? window.sidecar.conversationId.trim()
          : '';
      const sidecarChanged = curSidecarRaw !== lastSidecarConvRef.current;
      const info = getPaneConvInfo(messagePaneConvRef.current, hasMsgConvRef.current, sidecarChanged);
      const nextSig = `${info.convId}|${info.paneEmpty ? 1 : 0}`;
      if (nextSig !== lastPaneSigRef.current) {
        triggerImmediatePoll(true);
      }
    };

    const onHostContextMessage = (event: MessageEvent) => {
      // Only trust messages from host parent frame (or self when top-level)
      if (event.source && event.source !== window.parent && event.source !== window) return;
      const msg = event?.data;
      if (!msg || typeof msg !== 'object') return;
      const type = typeof msg.type === 'string' ? msg.type : '';
      if (!/conversation|context|pane/i.test(type)) return;
      const hasDirect = 'conversationId' in msg;
      const hasPayload = Boolean(msg.payload && typeof msg.payload === 'object' && 'conversationId' in msg.payload);
      if (!hasDirect && !hasPayload) return;
      const raw = hasDirect ? msg.conversationId : msg.payload.conversationId;
      // Only accept a valid UUID or explicit empty (`""` / `null`); ignore undefined or malformed noise
      const trimmed = typeof raw === 'string' ? raw.trim() : '';
      const isExplicitEmpty = raw === null || (typeof raw === 'string' && trimmed === '');
      if (!isExplicitEmpty && !UUID_RE.test(trimmed)) return;
      messagePaneConvRef.current = isExplicitEmpty ? '' : trimmed;
      hasMsgConvRef.current = true;
      lastSidecarConvRef.current =
        typeof window !== 'undefined' && typeof window.sidecar?.conversationId === 'string'
          ? window.sidecar.conversationId.trim()
          : '';
      if (modeRef.current === 'auto' && !document.hidden) {
        triggerImmediatePoll(true);
      }
    };

    const onVis = () => {
      if (document.hidden) {
        stopAll();
      } else {
        triggerImmediatePoll(false);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener?.('focus', syncPaneContext);
    window.addEventListener?.('popstate', syncPaneContext);
    window.addEventListener?.('hashchange', syncPaneContext);
    window.addEventListener?.('message', onHostContextMessage);
    // Fast lightweight watch on host-injected window.sidecar.conversationId so switching conversations
    // updates immediately instead of waiting up to POLL_IDLE_MS (1.5s).
    const convWatchId = typeof window !== 'undefined' && window.sidecar
      ? setInterval(syncPaneContext, PANE_CONV_WATCH_MS)
      : null;
    const firstPollFallbackId = setTimeout(() => {
      if (!unmountedRef.current && !firstPollDoneRef.current) {
        firstPollDoneRef.current = true;
        setFirstPollDone(true);
      }
    }, 1500);
    if (!document.hidden) {
      void poll();
    }
    return () => {
      unmountedRef.current = true;
      if (convWatchId) clearInterval(convWatchId);
      clearTimeout(firstPollFallbackId);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener?.('focus', syncPaneContext);
      window.removeEventListener?.('popstate', syncPaneContext);
      window.removeEventListener?.('hashchange', syncPaneContext);
      window.removeEventListener?.('message', onHostContextMessage);
      if (quotaRefreshClearTimerRef.current) {
        clearTimeout(quotaRefreshClearTimerRef.current);
        quotaRefreshClearTimerRef.current = null;
      }
      stopAll();
    };
  }, [poll, triggerImmediatePoll]);


  const toggleLang = useCallback(() => {
    setLang((prev) => {
      const next = prev === 'en' ? 'zh' : 'en';
      saveUserLangPreference(next);
      return next;
    });
  }, []);

  const switchTab = useCallback(
    (nextTab: HudTab) => {
      tabRef.current = nextTab;
      setTabState(nextTab);
      try {
        localStorage.setItem('agy_hud_tab', nextTab);
      } catch {
        /* ignore */
      }
      if (nextTab === 'quota') {
        checkAccountOnceRef.current = true;
        triggerImmediatePoll(true);
      }
    },
    [triggerImmediatePoll],
  );

  const setMetric = useCallback((m: ChartMetric) => {
    setMetricState(m);
    try {
      localStorage.setItem('agy_hud_metric', m);
    } catch {
      /* ignore */
    }
  }, []);

  const selectConversationOption = useCallback(
    (val: string) => {
      if (val === 'auto') {
        modeRef.current = 'auto';
        selectedConvRef.current = '';
        setMode('auto');
        setSelectedConv('');
      } else if (val === 'latest') {
        modeRef.current = 'latest';
        selectedConvRef.current = '';
        setMode('latest');
        setSelectedConv('');
      } else if (val.startsWith('conv:')) {
        const id = val.slice(5);
        modeRef.current = 'custom';
        selectedConvRef.current = id;
        setMode('custom');
        setSelectedConv(id);
      }
      triggerImmediatePoll(true);
    },
    [triggerImmediatePoll],
  );

  const jumpToConversation = useCallback(
    (convId: string) => {
      if (!convId) return;
      modeRef.current = 'custom';
      selectedConvRef.current = convId;
      setMode('custom');
      setSelectedConv(convId);
      triggerImmediatePoll(true);
    },
    [triggerImmediatePoll],
  );

  const openConversationInHost = useCallback(
    (convId: string) => {
      if (!convId) return;
      if (typeof window !== 'undefined' && typeof window.sidecar?.ui?.toggleConversation === 'function') {
        window.sidecar.ui.toggleConversation(convId);
        return;
      }
      jumpToConversation(convId);
    },
    [jumpToConversation],
  );

  const refreshQuota = useCallback(() => {
    if (refreshQuotaOnceRef.current || document.hidden) return;
    if (quotaRefreshClearTimerRef.current) {
      clearTimeout(quotaRefreshClearTimerRef.current);
      quotaRefreshClearTimerRef.current = null;
    }
    quotaRefreshStartedAtRef.current = Date.now();
    refreshQuotaOnceRef.current = true;
    setQuotaRefreshStatus('idle');
    setQuotaRefreshing(true);
    void triggerImmediatePoll(true);
  }, [triggerImmediatePoll]);

  const refreshGeminiPulse = useCallback(async () => {
    if (pulseInFlightRef.current) return;
    pulseInFlightRef.current = true;
    setPulseRefreshing(true);
    try {
      const fetcher = getSidecarFetch();
      const res = await fetcher('/api/gemini-pulse?refresh=1', { method: 'GET' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await triggerImmediatePoll(true);
    } catch {
      /* non-fatal */
    } finally {
      pulseInFlightRef.current = false;
      if (!unmountedRef.current) setPulseRefreshing(false);
    }
  }, [triggerImmediatePoll]);

  const toggleGeminiPulse = useCallback(
    async (enabled: boolean) => {
      if (pulseInFlightRef.current) return;
      pulseInFlightRef.current = true;
      setPulseRefreshing(true);
      try {
        const fetcher = getSidecarFetch();
        const res = await fetcher('/api/gemini-pulse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await triggerImmediatePoll(true);
      } catch {
        /* non-fatal */
      } finally {
        pulseInFlightRef.current = false;
        if (!unmountedRef.current) setPulseRefreshing(false);
      }
    },
    [triggerImmediatePoll],
  );

  const toggleRecentOpen = useCallback(() => {
    setRecentOpen((p) => {
      const next = !p;
      try {
        localStorage.setItem('agy-hud:card:recent-calls', next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const toggleCompactOnly = useCallback(() => {
    setCompactOnly((p) => !p);
  }, []);

  const setCompactOnlyValue = useCallback((val: boolean) => {
    setCompactOnly(val);
  }, []);

  const toggleShowAllHistory = useCallback(() => {
    setShowAllHistory((p) => !p);
  }, []);

  const ensureShowAllHistory = useCallback(() => {
    setShowAllHistory(true);
  }, []);

  const toggleTurnCollapsed = useCallback((turnIdx: number) => {
    setCollapsedTurns((prev) => {
      const next = new Set(prev);
      if (next.has(turnIdx)) next.delete(turnIdx);
      else next.add(turnIdx);
      return next;
    });
  }, []);

  const unfoldTurn = useCallback((turnIdx: number) => {
    setCollapsedTurns((prev) => {
      if (!prev.has(turnIdx)) return prev;
      const next = new Set(prev);
      next.delete(turnIdx);
      return next;
    });
  }, []);

  const toggleFoldAllTurns = useCallback(() => {
    const turns = snapRef.current?.turns || [];
    if (!turns.length) return;
    setCollapsedTurns((prev) => {
      const allFolded = turns.every((u) => prev.has(u.turnIndex));
      if (allFolded) return new Set();
      return new Set(turns.map((u) => u.turnIndex));
    });
  }, []);

  const toggleInvocationExpanded = useCallback(
    (idx: number, hasDetail: boolean) => {
      const convId = snapRef.current?.conversationId || '';
      let shouldFetch = false;
      setExpandedRows((prev) => {
        const next = new Set(prev);
        if (next.has(idx)) {
          next.delete(idx);
        } else {
          next.add(idx);
          shouldFetch = true;
        }
        return next;
      });
      if (shouldFetch && convId && hasDetail && !detailCacheRef.current.has(`${convId}:inv:${idx}`)) {
        void loadCallDetail(convId, 'inv', idx);
      }
    },
    [loadCallDetail],
  );

  const ensureInvocationExpanded = useCallback(
    (idx: number, hasDetail: boolean) => {
      const convId = snapRef.current?.conversationId || '';
      setExpandedRows((prev) => {
        if (prev.has(idx)) return prev;
        const next = new Set(prev);
        next.add(idx);
        return next;
      });
      if (convId && hasDetail && !detailCacheRef.current.has(`${convId}:inv:${idx}`)) {
        void loadCallDetail(convId, 'inv', idx);
      }
    },
    [loadCallDetail],
  );

  const toggleCompactExpanded = useCallback(
    (stepIdx: number, hasDetail: boolean) => {
      const convId = snapRef.current?.conversationId || '';
      let shouldFetch = false;
      setExpandedCompacts((prev) => {
        const next = new Set(prev);
        if (next.has(stepIdx)) {
          next.delete(stepIdx);
        } else {
          next.add(stepIdx);
          shouldFetch = true;
        }
        return next;
      });
      if (shouldFetch && convId && hasDetail && !detailCacheRef.current.has(`${convId}:compact:${stepIdx}`)) {
        void loadCallDetail(convId, 'compact', stepIdx);
      }
    },
    [loadCallDetail],
  );

  const checkForUpdates = useCallback(async (force = false): Promise<UpdateStatusResponse | null> => {
    if (updateCheckInFlightRef.current) return null;
    updateCheckInFlightRef.current = true;
    setUpdateChecking(true);
    setUpdateError(null);
    try {
      const fetcher = getSidecarFetch();
      const url = force ? '/api/update-status?force=1' : '/api/update-status';
      const res = await fetcher(url, { method: 'GET' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as UpdateStatusResponse;
      setUpdateStatus(json);
      return json;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (force) setUpdateError(msg);
      return null;
    } finally {
      updateCheckInFlightRef.current = false;
      setUpdateChecking(false);
    }
  }, []);

  const applyUpdate = useCallback(async (force = false): Promise<UpdateApplyResponse | null> => {
    if (updateApplyInFlightRef.current) return null;
    updateApplyInFlightRef.current = true;
    setUpdateApplying(true);
    setUpdateError(null);
    setUpdateApplyResult(null);
    try {
      const fetcher = getSidecarFetch();
      const res = await fetcher('/api/update-apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const json = (await res.json().catch(() => null)) as UpdateApplyResponse | null;
      if (!json) throw new Error(`HTTP ${res.status}`);
      setUpdateApplyResult(json);
      if (json.ok && json.newVersion) {
        setUpdateStatus((prev) =>
          prev
            ? {
                ...prev,
                currentVersion: json.newVersion || prev.currentVersion,
                updateAvailable: false,
                status: 'up_to_date',
                updating: false,
              }
            : prev,
        );
      } else if (!json.ok && json.message) {
        setUpdateError(json.message);
      }
      return json;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setUpdateError(msg);
      return null;
    } finally {
      updateApplyInFlightRef.current = false;
      setUpdateApplying(false);
    }
  }, []);

  const toggleAutoUpdate = useCallback(async (enabled: boolean): Promise<UpdateStatusResponse | null> => {
    setUpdateStatus((prev) => (prev ? { ...prev, autoUpdateEnabled: Boolean(enabled) } : prev));
    try {
      const fetcher = getSidecarFetch();
      const res = await fetcher('/api/update-prefs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoUpdateEnabled: Boolean(enabled) }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as UpdateStatusResponse;
      setUpdateStatus(json);
      return json;
    } catch {
      return null;
    }
  }, []);

  const setPulseSubTab = useCallback((next: PulseSubTab) => {
    setPulseSubTabState(next);
    try {
      localStorage.setItem('agy_hud_pulse_sub', next);
    } catch {
      /* ignore */
    }
  }, []);

  const setCallsScope = useCallback((next: CallsScope) => {
    setCallsScopeState(next);
    try {
      localStorage.setItem('agy_hud_calls_scope', next);
    } catch {
      /* ignore */
    }
  }, []);

  const setGlobalCallsWindow = useCallback((next: GlobalCallsWindow) => {
    globalWinPinnedRef.current = true;
    globalCallsWinRef.current = next;
    setGlobalCallsWindowState(next);
    try {
      localStorage.setItem('agy_hud_global_calls_win_v2', next);
    } catch {
      /* ignore */
    }
  }, []);

  const setGlobalCallsFamily = useCallback((next: string) => {
    const clean = next && next !== 'all' ? next : 'all';
    globalCallsFamRef.current = clean;
    setGlobalCallsFamilyState(clean);
  }, []);

  const refreshGlobalCalls = useCallback(async (forceSync = false) => {
    const seq = ++globalCallsSeqRef.current;
    setGlobalCallsLoading(true);
    try {
      const fetcher = getSidecarFetch();
      const params = new URLSearchParams();
      params.set('window', globalCallsWinRef.current);
      if (globalCallsFamRef.current && globalCallsFamRef.current !== 'all') {
        params.set('family', globalCallsFamRef.current);
      }
      if (forceSync) params.set('sync', '1');
      const res = await fetcher(`/api/global-calls?${params.toString()}`, { method: 'GET' });
      if (!res.ok) return;
      const json = (await res.json()) as GlobalCallsReport;
      if (!unmountedRef.current && seq === globalCallsSeqRef.current) {
        if (
          !globalWinPinnedRef.current &&
          json.available &&
          !json.indexing &&
          json.summary?.calls === 0 &&
          json.suggestedWindow &&
          json.suggestedWindow !== globalCallsWinRef.current
        ) {
          globalWinPinnedRef.current = true;
          globalCallsWinRef.current = json.suggestedWindow;
          setGlobalCallsWindowState(json.suggestedWindow);
          return;
        }
        setGlobalCallsSnap(json);
      }
    } catch {
      /* ignore transient sidecar read errors */
    } finally {
      if (!unmountedRef.current && seq === globalCallsSeqRef.current) {
        setGlobalCallsLoading(false);
      }
    }
  }, []);

  const refreshRuntime = useCallback(async (force = false) => {
    if (runtimeInFlightRef.current) return;
    runtimeInFlightRef.current = true;
    setRuntimeLoading(true);
    try {
      const fetcher = getSidecarFetch();
      const params = new URLSearchParams();
      if (force) params.set('refresh', '1');
      const cid = activeConvIdRef.current || snapRef.current?.conversationId || '';
      if (cid) params.set('conversationId', cid);
      const qs = params.toString();
      const res = await fetcher(qs ? `/api/runtime?${qs}` : '/api/runtime', { method: 'GET' });
      if (!res.ok) return;
      const json = (await res.json()) as RuntimeSnapshot;
      if (!unmountedRef.current) setRuntimeSnap(json);
    } catch {
      /* ignore transient sidecar read errors */
    } finally {
      runtimeInFlightRef.current = false;
      if (!unmountedRef.current) setRuntimeLoading(false);
    }
  }, []);

  const toggleRuntimePaused = useCallback(() => {
    setRuntimePaused((p) => !p);
  }, []);

  const runRuntimeDiagnostics = useCallback(async (): Promise<NetworkDiagnosticsReport | null> => {
    setRuntimeDiagnosing(true);
    try {
      const fetcher = getSidecarFetch();
      const res = await fetcher('/api/runtime/diagnose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!res.ok) return null;
      const report = (await res.json()) as NetworkDiagnosticsReport;
      if (!unmountedRef.current) {
        setRuntimeSnap((prev) =>
          prev
            ? {
                ...prev,
                network: {
                  ...prev.network,
                  lastDiagnostics: report,
                },
              }
            : prev,
        );
      }
      return report;
    } catch {
      return null;
    } finally {
      if (!unmountedRef.current) setRuntimeDiagnosing(false);
    }
  }, []);

  // Strictly lazy global calls polling: ONLY runs while Calls -> Global is visible.
  const historyTotalCalls = snap?.accountHistory?.totalCalls || 0;
  const globalIndexing = Boolean(globalCallsSnap?.indexing);
  useEffect(() => {
    if (tab !== 'calls' || callsScope !== 'global') return;
    void refreshGlobalCalls(false);
  }, [tab, callsScope, globalCallsWindow, globalCallsFamily, historyTotalCalls, refreshGlobalCalls]);

  useEffect(() => {
    if (tab !== 'calls' || callsScope !== 'global') return;
    const intervalMs = globalIndexing ? 900 : globalCallsWindow === '1h' ? 10_000 : 15_000;
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void refreshGlobalCalls(false);
    }, intervalMs);
    return () => clearInterval(id);
  }, [tab, callsScope, globalIndexing, globalCallsWindow, refreshGlobalCalls]);

  // Strictly lazy runtime polling: ONLY runs while Pulse -> Local Runtime is visible & unpaused.
  useEffect(() => {
    if (tab !== 'pulse' || pulseSubTab !== 'runtime') return;
    void refreshRuntime(false);
    if (runtimePaused) return;
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void refreshRuntime(false);
    }, 4000);
    return () => clearInterval(id);
  }, [tab, pulseSubTab, runtimePaused, refreshRuntime]);

  useEffect(() => {
    if (!firstPollDone) return;
    void checkForUpdates(false);
    // Keep long-lived panes synced with hourly background update checks (server 6h cache avoids network spam).
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void checkForUpdates(false);
    }, 60 * 60 * 1000);
    return () => clearInterval(id);
  }, [firstPollDone, checkForUpdates]);

  useEffect(() => {
    const bgUpdating = Boolean(
      updateStatus?.updating ||
        (updateStatus?.updateAvailable &&
          updateStatus?.autoUpdateEnabled &&
          updateStatus?.canSelfUpdate &&
          !updateStatus?.lastAutoError),
    );
    if (!bgUpdating) return;
    let ticks = 0;
    const id = setInterval(() => {
      ticks += 1;
      if (ticks > 8) {
        clearInterval(id);
        return;
      }
      if (typeof document !== 'undefined' && document.hidden) return;
      void checkForUpdates(false);
    }, 4000);
    return () => clearInterval(id);
  }, [
    updateStatus?.updating,
    updateStatus?.updateAvailable,
    updateStatus?.autoUpdateEnabled,
    updateStatus?.canSelfUpdate,
    updateStatus?.lastAutoError,
    checkForUpdates,
  ]);

  return {
    lang,
    t,
    tab,
    metric,
    mode,
    selectedConv,
    snap,
    retrying,
    clockSkewMs,
    expandedRows,
    expandedCompacts,
    collapsedTurns,
    compactOnly,
    showAllHistory,
    recentOpen,
    detailCache,
    detailLoading,
    updateStatus,
    updateChecking,
    updateApplying,
    updateApplyResult,
    updateError,
    toggleLang,
    switchTab,
    setMetric,
    selectConversationOption,
    jumpToConversation,
    openConversationInHost,
    quotaRefreshing,
    quotaRefreshStatus,
    refreshQuota,
    pulseRefreshing,
    refreshGeminiPulse,
    toggleGeminiPulse,
    pulseSubTab,
    setPulseSubTab,
    callsScope,
    setCallsScope,
    globalCallsWindow,
    setGlobalCallsWindow,
    globalCallsFamily,
    setGlobalCallsFamily,
    globalCallsSnap,
    globalCallsLoading,
    refreshGlobalCalls,
    runtimeSnap,
    runtimeLoading,
    runtimePaused,
    runtimeDiagnosing,
    refreshRuntime,
    toggleRuntimePaused,
    runRuntimeDiagnostics,
    toggleRecentOpen,
    toggleCompactOnly,
    setCompactOnlyValue,
    toggleShowAllHistory,
    ensureShowAllHistory,
    toggleTurnCollapsed,
    unfoldTurn,
    toggleFoldAllTurns,
    toggleInvocationExpanded,
    ensureInvocationExpanded,
    toggleCompactExpanded,
    loadCallDetail,
    checkForUpdates,
    applyUpdate,
    toggleAutoUpdate,
  };
}
