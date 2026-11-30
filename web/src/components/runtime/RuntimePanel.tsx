import { useMemo, useState } from 'preact/hooks';
import type { Translations } from '../../i18n';
import type {
  DiagnosticCheckStatus,
  EndpointCategory,
  RuntimeHistoryPoint,
  RuntimeProcess,
  RuntimeProcessCategory,
  RuntimeSnapshot,
} from '../../types/telemetry';
import { copyText } from '../../utils/clipboard';
import { fmtClock, fmtNum } from '../../utils/format';
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconRefresh,
  IconSearch,
  IconX,
} from '../common/Icons';

interface RuntimePanelProps {
  snap: RuntimeSnapshot | null;
  loading: boolean;
  paused: boolean;
  diagnosing: boolean;
  onRefresh: () => void;
  onTogglePaused: () => void;
  onRunDiagnostics: () => void;
  onJumpConversation: (convId: string) => void;
  t: Translations;
}

type RuntimeInnerTab = 'processes' | 'network' | 'commands';

const CAT_COLORS: Record<RuntimeProcessCategory, string> = {
  ui: 'var(--seg-input)',
  ls: 'var(--seg-think)',
  mcp: 'var(--seg-out)',
  subcmd: 'var(--seg-cache)',
  sidecar: 'var(--hud-accent)',
  browser: 'var(--hud-bad)',
  other: 'var(--seg-other)',
};

function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 10 * 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function fmtRate(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '';
  if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  if (bytesPerSec >= 1024) return `${Math.round(bytesPerSec / 1024)} KB/s`;
  return `${Math.round(bytesPerSec)} B/s`;
}

function fmtElapsed(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0s';
  if (sec < 60) return `${Math.round(sec)}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
  return `${Math.floor(sec / 86400)}d ${Math.floor((sec % 86400) / 3600)}h`;
}

function safeKillCmd(pid: number, platform: string): string {
  return platform === 'win32' ? `Stop-Process -Id ${pid}` : `kill -TERM ${pid}`;
}

function shortConvLabel(title?: string, id?: string): string {
  const clean = String(title || '').trim();
  if (clean) return clean.length > 18 ? `${clean.slice(0, 17)}…` : clean;
  return id ? id.slice(0, 8) : '';
}

function endpointTagClass(cat: EndpointCategory): string {
  if (cat === 'google_ai' || cat === 'ai_provider') return 'is-accent';
  if (cat === 'local_proxy') return 'is-warn';
  if (cat === 'local_ipc' || cat === 'lan') return 'is-muted';
  if (cat === 'cloudflare' || cat === 'github') return 'is-ok';
  return 'is-muted';
}

function diagTagClass(status: DiagnosticCheckStatus): string {
  if (status === 'ok') return 'is-ok';
  if (status === 'warn') return 'is-warn';
  if (status === 'fail') return 'is-bad';
  return 'is-muted';
}

type RuntimeTrendMetric = 'ram' | 'cpu' | 'net' | 'procs';

function MiniSparkline({ vals, color }: { vals: number[]; color: string }) {
  if (!vals || vals.length < 2) return null;
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = Math.max(max - min, 1);
  const w = 54;
  const h = 16;
  const pts = vals
    .map((v, i) => {
      const x = (i / (vals.length - 1)) * w;
      const y = h - 2 - ((v - min) / span) * (h - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="shrink-0 opacity-85" aria-hidden="true">
      <polyline
        fill="none"
        stroke={color}
        stroke-width="1.4"
        stroke-linecap="round"
        stroke-linejoin="round"
        points={pts}
      />
    </svg>
  );
}

function RuntimeTrendChart({
  history,
  metric,
  onSelectMetric,
  cpuCores,
  trafficAvailable,
  lang,
}: {
  history: RuntimeHistoryPoint[];
  metric: RuntimeTrendMetric;
  onSelectMetric: (m: RuntimeTrendMetric) => void;
  cpuCores: number;
  trafficAvailable: boolean;
  lang: 'zh' | 'en';
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const isZh = lang === 'zh';

  const tabs: Array<{ id: RuntimeTrendMetric; label: string }> = [
    { id: 'ram', label: isZh ? '内存' : 'RAM' },
    { id: 'cpu', label: 'CPU' },
    ...(trafficAvailable ? [{ id: 'net' as const, label: isZh ? '网络 I/O' : 'Net I/O' }] : []),
    { id: 'procs', label: isZh ? '进程/连接' : 'Procs' },
  ];

  const activeMetric: RuntimeTrendMetric =
    metric === 'net' && !trafficAvailable ? 'ram' : metric;

  const primaryVals = history.map((h) => {
    if (activeMetric === 'ram') return h.totalRssBytes;
    if (activeMetric === 'cpu') return h.cpuPct;
    if (activeMetric === 'net') return h.rxBytesPerSec || 0;
    return h.processCount;
  });
  const secondaryVals =
    activeMetric === 'net'
      ? history.map((h) => h.txBytesPerSec || 0)
      : activeMetric === 'procs'
        ? history.map((h) => h.activeSocketCount ?? 0)
        : null;

  const allVals = secondaryVals ? [...primaryVals, ...secondaryVals] : primaryVals;
  const maxVal = Math.max(...allVals, activeMetric === 'cpu' ? 10 : 1);
  const minVal = activeMetric === 'ram' ? Math.min(...primaryVals) * 0.96 : 0;
  const span = Math.max(maxVal - minVal, 1);

  const fmtVal = (v: number): string => {
    if (activeMetric === 'ram') return fmtBytes(v);
    if (activeMetric === 'cpu') return `${v.toFixed(1)}%`;
    if (activeMetric === 'net') return fmtRate(v) || '0 B/s';
    return String(Math.round(v));
  };

  const strokePrimary =
    activeMetric === 'cpu'
      ? 'var(--seg-think)'
      : activeMetric === 'net'
        ? 'var(--hud-accent)'
        : activeMetric === 'procs'
          ? 'var(--seg-out)'
          : 'var(--hud-accent)';
  const strokeSecondary = activeMetric === 'net' ? 'var(--hud-ok)' : 'var(--hud-accent)';

  const w = 300;
  const h = 64;
  const padX = 3;
  const padTop = 5;
  const padBot = 5;
  const innerW = w - padX * 2;
  const innerH = h - padTop - padBot;

  const toCoords = (arr: number[]) =>
    arr.map((v, i) => {
      const x = arr.length > 1 ? padX + (i / (arr.length - 1)) * innerW : padX + innerW / 2;
      const y = padTop + innerH - ((v - minVal) / span) * innerH;
      return { x, y, v };
    });

  const pCoords = toCoords(primaryVals);
  const sCoords = secondaryVals ? toCoords(secondaryVals) : null;
  const pLine = pCoords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const pArea =
    pCoords.length >= 2
      ? `${pCoords[0].x.toFixed(1)},${(padTop + innerH).toFixed(1)} ${pLine} ${pCoords[pCoords.length - 1].x.toFixed(1)},${(padTop + innerH).toFixed(1)}`
      : '';
  const sLine = sCoords ? sCoords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ') : '';

  const peakPrimary = primaryVals.length ? Math.max(...primaryVals) : 0;
  const avgPrimary = primaryVals.length
    ? primaryVals.reduce((a, b) => a + b, 0) / primaryVals.length
    : 0;
  const hi = hoverIdx !== null && hoverIdx >= 0 && hoverIdx < history.length ? hoverIdx : null;
  const hoveredPt = hi !== null ? history[hi] : null;

  return (
    <div className="rt-trend-box">
      <div className="flex items-center justify-between gap-1.5 flex-wrap">
        <div className="rt-trend-tabs" role="tablist">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeMetric === tab.id}
              className={`rt-trend-tab${activeMetric === tab.id ? ' is-active' : ''}`}
              onClick={() => onSelectMetric(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div className="font-hud-mono text-[9.5px] text-hud-muted tabular-nums truncate">
          {hoveredPt ? (
            activeMetric === 'net' ? (
              <span>
                {fmtClock(hoveredPt.tsMs)} · ↓{fmtRate(hoveredPt.rxBytesPerSec || 0) || '0'} ↑
                {fmtRate(hoveredPt.txBytesPerSec || 0) || '0'}
              </span>
            ) : activeMetric === 'procs' ? (
              <span>
                {fmtClock(hoveredPt.tsMs)} · {hoveredPt.processCount} proc ·{' '}
                {hoveredPt.activeSocketCount ?? 0} sock
              </span>
            ) : activeMetric === 'cpu' ? (
              <span>
                {fmtClock(hoveredPt.tsMs)} · {hoveredPt.cpuPct.toFixed(1)}% (
                {(hoveredPt.cpuPct / Math.max(1, cpuCores)).toFixed(1)}%/{cpuCores}c)
              </span>
            ) : (
              <span>
                {fmtClock(hoveredPt.tsMs)} · {fmtBytes(hoveredPt.totalRssBytes)}
              </span>
            )
          ) : activeMetric === 'net' ? (
            <span>
              <span style={{ color: strokePrimary }}>●</span> ↓RX{' '}
              <span style={{ color: strokeSecondary }}>●</span> ↑TX ·{' '}
              {isZh ? '峰值' : 'Peak'} {fmtVal(Math.max(...allVals, 0))}
            </span>
          ) : activeMetric === 'procs' ? (
            <span>
              <span style={{ color: strokePrimary }}>●</span> {isZh ? '进程' : 'Procs'}{' '}
              <span style={{ color: strokeSecondary }}>●</span> Socket
            </span>
          ) : (
            <span>
              {isZh ? '均值' : 'Avg'} {fmtVal(avgPrimary)} · {isZh ? '峰值' : 'Peak'}{' '}
              {fmtVal(peakPrimary)}
            </span>
          )}
        </div>
      </div>

      {history.length < 2 ? (
        <div className="py-2 text-center font-hud text-[10px] text-hud-faint">
          {isZh ? '每 4 秒自动采样，下一次采样后绘制趋势曲线…' : 'Sampling every 4s — trend chart appears after 2nd sample…'}
        </div>
      ) : (
        <div className="flex flex-col gap-0.5">
          <svg
            viewBox={`0 0 ${w} ${h}`}
            className="w-full h-[64px] block select-none"
            onMouseMove={(e) => {
              const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
              if (!rect.width) return;
              const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
              setHoverIdx(Math.round(ratio * (history.length - 1)));
            }}
            onMouseLeave={() => setHoverIdx(null)}
          >
            <line
              x1={padX}
              y1={padTop}
              x2={w - padX}
              y2={padTop}
              stroke="var(--hud-hairline)"
              stroke-dasharray="2,3"
            />
            <line
              x1={padX}
              y1={padTop + innerH / 2}
              x2={w - padX}
              y2={padTop + innerH / 2}
              stroke="var(--hud-hairline)"
              stroke-dasharray="2,3"
            />
            {pArea && <polygon points={pArea} fill={strokePrimary} fill-opacity="0.12" />}
            {pLine && (
              <polyline
                fill="none"
                stroke={strokePrimary}
                stroke-width="1.6"
                stroke-linecap="round"
                stroke-linejoin="round"
                points={pLine}
              />
            )}
            {sLine && (
              <polyline
                fill="none"
                stroke={strokeSecondary}
                stroke-width="1.35"
                stroke-dasharray={activeMetric === 'procs' ? '3,2' : undefined}
                stroke-linecap="round"
                stroke-linejoin="round"
                points={sLine}
              />
            )}
            {hi !== null && pCoords[hi] && (
              <>
                <line
                  x1={pCoords[hi].x}
                  y1={padTop}
                  x2={pCoords[hi].x}
                  y2={padTop + innerH}
                  stroke="var(--hud-border)"
                  stroke-width="1"
                  stroke-dasharray="2,2"
                />
                <circle cx={pCoords[hi].x} cy={pCoords[hi].y} r="2.8" fill={strokePrimary} />
                {sCoords && sCoords[hi] && (
                  <circle cx={sCoords[hi].x} cy={sCoords[hi].y} r="2.4" fill={strokeSecondary} />
                )}
              </>
            )}
          </svg>
          <div className="flex items-center justify-between text-[9px] font-hud-mono text-hud-faint tabular-nums">
            <span>{fmtClock(history[0].tsMs)}</span>
            <span>
              {history.length} {isZh ? '个采样点' : 'samples'}
            </span>
            <span>{fmtClock(history[history.length - 1].tsMs)}</span>
          </div>
        </div>
      )}
    </div>
  );
}

export function RuntimePanel({
  snap,
  loading,
  paused,
  diagnosing,
  onRefresh,
  onTogglePaused,
  onRunDiagnostics,
  onJumpConversation,
  t,
}: RuntimePanelProps) {
  const [innerTab, setInnerTab] = useState<RuntimeInnerTab>('processes');
  const [viewMode, setViewMode] = useState<'grouped' | 'tree'>('grouped');
  const [sortBy, setSortBy] = useState<'mem' | 'cpu'>('mem');
  const [trendMetric, setTrendMetric] = useState<RuntimeTrendMetric>('ram');
  const [distMode, setDistMode] = useState<'mem' | 'cpu'>('mem');
  const [scope, setScope] = useState<'all' | 'chat'>('all');
  const [query, setQuery] = useState<string>('');
  const [catFilter, setCatFilter] = useState<RuntimeProcessCategory | 'all'>('all');
  const [expandedPids, setExpandedPids] = useState<Set<number>>(() => new Set());
  const [collapsedTreePids, setCollapsedTreePids] = useState<Set<number>>(() => new Set());
  const [expandedHosts, setExpandedHosts] = useState<Set<string>>(() => new Set());
  const [exitedOpen, setExitedOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string>('');

  const targetConvId = snap?.targetConversation?.id || '';
  const qNorm = query.trim().toLowerCase();

  const togglePid = (pid: number) => {
    setExpandedPids((prev) => {
      const next = new Set(prev);
      if (next.has(pid)) next.delete(pid);
      else next.add(pid);
      return next;
    });
  };

  const toggleTreeBranch = (pid: number) => {
    setCollapsedTreePids((prev) => {
      const next = new Set(prev);
      if (next.has(pid)) next.delete(pid);
      else next.add(pid);
      return next;
    });
  };

  const toggleHost = (host: string) => {
    setExpandedHosts((prev) => {
      const next = new Set(prev);
      if (next.has(host)) next.delete(host);
      else next.add(host);
      return next;
    });
  };

  const handleCopy = async (key: string, text: string) => {
    if (!text) return;
    const ok = await copyText(text);
    if (!ok) return;
    setCopiedKey(key);
    setTimeout(() => {
      setCopiedKey((cur) => (cur === key ? '' : cur));
    }, 1000);
  };

  const visibleProcesses = useMemo(() => {
    let list = snap?.processes || [];
    if (scope === 'chat' && targetConvId) {
      list = list.filter((p) => p.conversationId === targetConvId);
    }
    if (catFilter !== 'all') {
      list = list.filter((p) => p.category === catFilter);
    }
    if (qNorm) {
      list = list.filter(
        (p) =>
          p.label.toLowerCase().includes(qNorm) ||
          p.commandRedacted.toLowerCase().includes(qNorm) ||
          String(p.pid).includes(qNorm) ||
          (p.cwd || '').toLowerCase().includes(qNorm) ||
          (p.conversationTitle || '').toLowerCase().includes(qNorm),
      );
    }
    if (viewMode === 'tree') return list;
    if (sortBy === 'cpu') {
      return [...list].sort(
        (a, b) => b.cpuPct - a.cpuPct || (b.memBytes || b.rssBytes) - (a.memBytes || a.rssBytes),
      );
    }
    return [...list].sort((a, b) => (b.memBytes || b.rssBytes) - (a.memBytes || a.rssBytes));
  }, [snap?.processes, scope, targetConvId, catFilter, qNorm, viewMode, sortBy]);

  const treeRenderMeta = useMemo(() => {
    if (viewMode !== 'tree') return null;
    const byPid = new Map<number, RuntimeProcess>();
    const childrenByPid = new Map<number, number[]>();
    for (const p of visibleProcesses) byPid.set(p.pid, p);
    for (const p of visibleProcesses) {
      if (byPid.has(p.ppid)) {
        const arr = childrenByPid.get(p.ppid);
        if (arr) arr.push(p.pid);
        else childrenByPid.set(p.ppid, [p.pid]);
      }
    }

    const descCount = new Map<number, number>();
    const descMem = new Map<number, number>();
    const calcSubtree = (pid: number, seen: Set<number>): { count: number; mem: number } => {
      if (descCount.has(pid)) return { count: descCount.get(pid)!, mem: descMem.get(pid)! };
      if (seen.has(pid)) return { count: 0, mem: 0 };
      seen.add(pid);
      let count = 0;
      let mem = 0;
      for (const kid of childrenByPid.get(pid) || []) {
        const kp = byPid.get(kid);
        if (!kp) continue;
        const sub = calcSubtree(kid, seen);
        count += 1 + sub.count;
        mem += (kp.memBytes || kp.rssBytes) + sub.mem;
      }
      descCount.set(pid, count);
      descMem.set(pid, mem);
      return { count, mem };
    };
    for (const p of visibleProcesses) calcSubtree(p.pid, new Set());

    const rows: Array<{
      proc: RuntimeProcess;
      depth: number;
      hasChildren: boolean;
      collapsed: boolean;
      descendantCount: number;
      descendantMem: number;
      ancestorContinues: boolean[];
      isLastSibling: boolean;
    }> = [];

    const roots = visibleProcesses.filter((p) => !byPid.has(p.ppid));
    const visited = new Set<number>();

    const walk = (pid: number, depth: number, ancestorContinues: boolean[], isLastSibling: boolean) => {
      if (visited.has(pid)) return;
      const p = byPid.get(pid);
      if (!p) return;
      visited.add(pid);
      const kids = childrenByPid.get(pid) || [];
      const dCount = descCount.get(pid) || 0;
      const collapsed = collapsedTreePids.has(pid);
      rows.push({
        proc: p,
        depth,
        hasChildren: dCount > 0,
        collapsed,
        descendantCount: dCount,
        descendantMem: descMem.get(pid) || 0,
        ancestorContinues,
        isLastSibling,
      });
      if (!collapsed && kids.length > 0) {
        const nextAncestors = depth === 0 ? [] : [...ancestorContinues.slice(0, 4), !isLastSibling];
        kids.forEach((kidPid, idx) => {
          walk(kidPid, depth + 1, nextAncestors, idx === kids.length - 1);
        });
      }
    };

    roots.forEach((r, idx) => walk(r.pid, 0, [], idx === roots.length - 1));
    // Defensive catch-all if any cycle existed
    for (const p of visibleProcesses) {
      if (!visited.has(p.pid)) walk(p.pid, 0, [], true);
    }

    const parentPids = [...childrenByPid.keys()];
    return { rows, parentPids };
  }, [viewMode, visibleProcesses, collapsedTreePids]);

  const visibleMcpGroups = useMemo(() => {
    let list = snap?.mcpGroups || [];
    if (scope === 'chat' && targetConvId) {
      list = list.filter((g) => g.usedInTargetConv);
    }
    if (qNorm) {
      list = list.filter((g) => g.server.toLowerCase().includes(qNorm));
    }
    return list;
  }, [snap?.mcpGroups, scope, targetConvId, qNorm]);

  const visibleEndpoints = useMemo(() => {
    let list = snap?.network?.endpoints || [];
    if (scope === 'chat' && targetConvId) {
      const chatPids = new Set(
        (snap?.processes || []).filter((p) => p.conversationId === targetConvId).map((p) => p.pid),
      );
      list = list.filter((ep) => ep.processes.some((pr) => chatPids.has(pr.pid)));
    }
    if (qNorm) {
      list = list.filter(
        (ep) =>
          ep.host.toLowerCase().includes(qNorm) ||
          ep.ip.toLowerCase().includes(qNorm) ||
          ep.ports.some((pt) => String(pt).includes(qNorm)) ||
          ep.processes.some((pr) => pr.label.toLowerCase().includes(qNorm)),
      );
    }
    return list;
  }, [snap?.network?.endpoints, snap?.processes, scope, targetConvId, qNorm]);

  const visibleListenPorts = useMemo(() => {
    let list = snap?.network?.listenPorts || [];
    if (scope === 'chat' && targetConvId) {
      list = list.filter((lp) => lp.conversationId === targetConvId);
    }
    if (qNorm) {
      list = list.filter(
        (lp) =>
          String(lp.port).includes(qNorm) ||
          lp.label.toLowerCase().includes(qNorm) ||
          String(lp.pid).includes(qNorm),
      );
    }
    return list;
  }, [snap?.network?.listenPorts, scope, targetConvId, qNorm]);

  const visibleLiveCmds = useMemo(() => {
    let list = snap?.commands?.live || [];
    if (scope === 'chat' && targetConvId) {
      list = list.filter((c) => c.conversationId === targetConvId);
    }
    if (qNorm) {
      list = list.filter(
        (c) =>
          c.label.toLowerCase().includes(qNorm) ||
          c.commandRedacted.toLowerCase().includes(qNorm) ||
          c.cwd.toLowerCase().includes(qNorm),
      );
    }
    return list;
  }, [snap?.commands?.live, scope, targetConvId, qNorm]);

  const visibleRecentCmds = useMemo(() => {
    let list = snap?.commands?.recent || [];
    if (scope === 'chat' && targetConvId) {
      list = list.filter((c) => c.conversationId === targetConvId);
    }
    if (qNorm) {
      list = list.filter(
        (c) =>
          c.commandRedacted.toLowerCase().includes(qNorm) ||
          c.toolName.toLowerCase().includes(qNorm) ||
          c.conversationTitle.toLowerCase().includes(qNorm),
      );
    }
    return list;
  }, [snap?.commands?.recent, scope, targetConvId, qNorm]);

  if (!snap) {
    return (
      <section className="hud-card flex items-center justify-between gap-2 py-5">
        <span className="font-hud text-[11.5px] text-hud-muted">{t.rtLoading}</span>
        <button type="button" className="hud-btn" onClick={onRefresh} disabled={loading}>
          <IconRefresh size={11} className={loading ? 'animate-spin' : ''} />
          <span>{t.rtRefresh}</span>
        </button>
      </section>
    );
  }

  if (!snap.available) {
    return (
      <section className="hud-card flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="card-k">{t.rtTitle}</span>
          <button type="button" className="hud-btn" onClick={onRefresh}>
            <IconRefresh size={11} />
            <span>{t.rtRefresh}</span>
          </button>
        </div>
        <div className="font-hud text-[11px] text-hud-bad">{snap.error || t.rtNoProcesses}</div>
      </section>
    );
  }

  const totals = snap.totals;
  const metricLabel = t.rtMemMetricLabel(snap.memoryMetric || 'rss');
  const memTip =
    snap.memoryMetric && snap.memoryMetric !== 'rss' && totals.totalRawRssBytes > 0
      ? `${metricLabel}: ${fmtBytes(totals.totalRssBytes)}\nRaw RSS: ${fmtBytes(totals.totalRawRssBytes)}\n${totals.pctOfSystemMem.toFixed(1)}% of ${fmtBytes(totals.systemTotalMemBytes)}`
      : `${metricLabel}: ${fmtBytes(totals.totalRssBytes)} (${totals.pctOfSystemMem.toFixed(1)}%)`;

  const sysProxy = snap.network.proxyAudit.systemProxy;
  const envProxy = snap.network.proxyAudit.envProxy;
  const sysProxySummary = sysProxy.httpsEnabled
    ? `${sysProxy.httpsHost}:${sysProxy.httpsPort}`
    : sysProxy.httpEnabled
      ? `${sysProxy.httpHost}:${sysProxy.httpPort}`
      : sysProxy.socksEnabled
        ? `socks://${sysProxy.socksHost}:${sysProxy.socksPort}`
        : sysProxy.pacEnabled
          ? 'PAC'
          : t.rtProxyDirect;
  const envProxySummary =
    envProxy.httpsProxy || envProxy.httpProxy || envProxy.allProxy || t.rtProxyDirect;

  const liveRxStr = fmtRate(totals.totalRxBytesPerSec);
  const liveTxStr = fmtRate(totals.totalTxBytesPerSec);

  const cpuCores = Math.max(1, totals.cpuCores || 1);
  const cpuNormPct =
    typeof totals.cpuNormalizedPct === 'number'
      ? totals.cpuNormalizedPct
      : Math.round((totals.totalCpuPct / cpuCores) * 10) / 10;
  const cpuTip =
    totals.cpuMetricSource === 'none'
      ? t.lang === 'zh'
        ? 'Windows Win32_Process 暂不提供瞬时 CPU%'
        : 'Windows Win32_Process does not expose instant %CPU'
      : t.lang === 'zh'
        ? `统计口径：单核 100% 制（来自 ps %CPU，与 macOS 活动监视器一致）\n• 进程合计 ${totals.totalCpuPct.toFixed(1)}% ≈ ${(totals.totalCpuPct / 100).toFixed(2)} 个满载核心\n• 折合整机 ${cpuCores} 核总算力：${cpuNormPct.toFixed(1)}%（上限 ${cpuCores * 100}%）`
        : `Per-core %CPU sum (from ps %CPU, matches Activity Monitor; 100% = 1 full core)\n• Sum ${totals.totalCpuPct.toFixed(1)}% ≈ ${(totals.totalCpuPct / 100).toFixed(2)} busy cores\n• Host share across ${cpuCores} cores: ${cpuNormPct.toFixed(1)}% (max ${cpuCores * 100}%)`;

  const distCats =
    distMode === 'cpu'
      ? [...snap.categories]
          .filter((c) => c.cpuPct > 0)
          .sort((a, b) => b.cpuPct - a.cpuPct)
      : snap.categories;
  const distCpuSum = Math.max(
    distCats.reduce((s, c) => s + c.cpuPct, 0),
    0.1,
  );

  return (
    <div className="flex flex-col gap-2.5 min-w-0">
      {/* ── Top Summary & Memory X-Ray Card ── */}
      <section className="hud-card flex flex-col gap-2">
        <div className="flex items-center justify-between gap-1.5 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="card-k truncate">{t.rtTitle}</span>
            <span className="micro-badge">{metricLabel}</span>
            {snap.collectDurationMs > 0 && (
              <span className="font-hud-mono text-[9.5px] text-hud-faint tabular-nums">
                {snap.collectDurationMs}ms
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {snap.markdownReport && (
              <button
                type="button"
                className="hud-btn !py-[2.5px] !px-1.5"
                title={t.rtCopyReport}
                onClick={() => void handleCopy('report', snap.markdownReport || '')}
              >
                {copiedKey === 'report' ? <IconCheck size={10} /> : <IconCopy size={10} />}
                <span>{copiedKey === 'report' ? t.copied : t.rtCopyReport}</span>
              </button>
            )}
            <button type="button" className="hud-btn !py-[2.5px] !px-1.5" onClick={onTogglePaused}>
              <span>{paused ? t.rtResume : t.rtPause}</span>
            </button>
            <button
              type="button"
              className="hud-btn !py-[2.5px] !px-1.5"
              onClick={onRefresh}
              disabled={loading}
              aria-label={t.rtRefresh}
            >
              <IconRefresh size={11} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>

        {/* 4-cell interactive KPI strip (click cell to focus trend chart) */}
        <div className="kpi-strip">
          <div
            className={`kpi-strip-cell rt-kpi-btn${trendMetric === 'ram' ? ' is-active' : ''}`}
            data-tip={memTip}
            onClick={() => setTrendMetric('ram')}
          >
            <span className="card-k">{t.rtMemTotal}</span>
            <div className="flex items-center justify-between gap-1">
              <span className="font-hud-mono text-[14px] font-bold text-hud-fg tabular-nums">
                {fmtBytes(totals.totalRssBytes)}
              </span>
              <MiniSparkline vals={snap.history.map((h) => h.totalRssBytes)} color="var(--hud-accent)" />
            </div>
            <span className="card-sub !mt-0">{totals.pctOfSystemMem.toFixed(1)}% RAM</span>
          </div>
          <div
            className={`kpi-strip-cell rt-kpi-btn${trendMetric === 'procs' ? ' is-active' : ''}`}
            onClick={() => setTrendMetric('procs')}
          >
            <span className="card-k">{t.rtProcs}</span>
            <span className="font-hud-mono text-[14px] font-bold text-hud-fg tabular-nums">
              {totals.processCount}
            </span>
            <span className="card-sub !mt-0">
              {snap.mcpGroups.length} MCP · {totals.liveSubcommandCount} cmd
            </span>
          </div>
          <div
            className={`kpi-strip-cell rt-kpi-btn${trendMetric === 'cpu' ? ' is-active' : ''}`}
            data-tip={cpuTip}
            onClick={() => setTrendMetric('cpu')}
          >
            <span className="card-k">{t.rtCpu}</span>
            <div className="flex items-center justify-between gap-1">
              <span className="font-hud-mono text-[14px] font-bold text-hud-fg tabular-nums">
                {totals.totalCpuPct.toFixed(1)}%
              </span>
              <MiniSparkline vals={snap.history.map((h) => h.cpuPct)} color="var(--seg-think)" />
            </div>
            <span className="card-sub !mt-0 truncate">
              {totals.cpuMetricSource === 'none'
                ? fmtClock(snap.collectedAtMs)
                : t.lang === 'zh'
                  ? `整机 ${cpuNormPct.toFixed(1)}% · ${cpuCores}核`
                  : `${cpuNormPct.toFixed(1)}% / ${cpuCores}c`}
            </span>
          </div>
          <div
            className={`kpi-strip-cell rt-kpi-btn${trendMetric === 'net' ? ' is-active' : ''}`}
            onClick={() => setTrendMetric(totals.trafficAvailable ? 'net' : 'procs')}
          >
            <span className="card-k">{t.rtExtHosts}</span>
            <span className="font-hud-mono text-[14px] font-bold text-hud-fg tabular-nums">
              {totals.externalHostCount}
            </span>
            <span className="card-sub !mt-0 truncate">
              {totals.trafficAvailable && (liveRxStr || liveTxStr)
                ? `↓${liveRxStr || '0'} ↑${liveTxStr || '0'}`
                : `${totals.activeSocketCount} sock · ${totals.listenPortCount} port`}
            </span>
          </div>
        </div>

        {/* Multi-Metric Runtime Trend Chart (RAM / CPU / Net I/O / Procs & Sockets) */}
        <RuntimeTrendChart
          history={snap.history}
          metric={trendMetric}
          onSelectMetric={setTrendMetric}
          cpuCores={cpuCores}
          trafficAvailable={totals.trafficAvailable}
          lang={t.lang}
        />

        {/* Resource X-Ray Segmented Bar (switchable between RAM & CPU share) */}
        {snap.categories.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-hud text-[9.5px] font-semibold uppercase tracking-[0.04em] text-hud-muted">
                {distMode === 'cpu'
                  ? t.lang === 'zh'
                    ? '角色 CPU 分布（单核制）'
                    : 'CPU Share by Role'
                  : t.lang === 'zh'
                    ? '角色内存分布'
                    : 'RAM Share by Role'}
              </span>
              <div className="rt-trend-tabs">
                <button
                  type="button"
                  className={`rt-trend-tab${distMode === 'mem' ? ' is-active' : ''}`}
                  onClick={() => setDistMode('mem')}
                >
                  {t.lang === 'zh' ? '内存' : 'RAM'}
                </button>
                <button
                  type="button"
                  className={`rt-trend-tab${distMode === 'cpu' ? ' is-active' : ''}`}
                  onClick={() => setDistMode('cpu')}
                >
                  CPU
                </button>
              </div>
            </div>
            <div className="rt-mem-bar" role="img" aria-label={distMode === 'cpu' ? t.rtCpu : t.rtMemTotal}>
              {(distCats.length > 0 ? distCats : snap.categories).map((cat) => {
                const pct = distMode === 'cpu' ? (cat.cpuPct / distCpuSum) * 100 : cat.pctOfRss;
                return (
                  <div
                    key={cat.category}
                    className="rt-mem-seg"
                    style={{
                      width: `${Math.max(pct, 2)}%`,
                      background: CAT_COLORS[cat.category] || 'var(--seg-other)',
                      opacity: catFilter === 'all' || catFilter === cat.category ? 1 : 0.28,
                    }}
                    data-tip={`${t.rtCatLabel(cat.category)}\n${fmtBytes(cat.rssBytes)} (${cat.pctOfRss.toFixed(1)}%) · ${cat.count} procs · ${cat.cpuPct.toFixed(1)}% CPU`}
                    onClick={() => {
                      setInnerTab('processes');
                      if (distMode === 'cpu') setSortBy('cpu');
                      setCatFilter((cur) => (cur === cat.category ? 'all' : cat.category));
                    }}
                  />
                );
              })}
            </div>
            <div className="flex flex-wrap gap-1">
              {(distCats.length > 0 ? distCats : snap.categories).map((cat) => (
                <button
                  key={cat.category}
                  type="button"
                  className={`rt-chip${catFilter === cat.category ? ' is-active' : ''}`}
                  onClick={() => {
                    setInnerTab('processes');
                    if (distMode === 'cpu') setSortBy('cpu');
                    setCatFilter((cur) => (cur === cat.category ? 'all' : cat.category));
                  }}
                >
                  <span
                    className="w-[6px] h-[6px] rounded-full shrink-0"
                    style={{ background: CAT_COLORS[cat.category] || 'var(--seg-other)' }}
                  />
                  <span>{t.rtCatLabel(cat.category)}</span>
                  <span className="font-hud-mono tabular-nums text-hud-fg-2">
                    {distMode === 'cpu' ? `${cat.cpuPct.toFixed(1)}%` : fmtBytes(cat.rssBytes)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Runtime Alerts (with safe copyable kill command & conversation jump pills) */}
        {snap.alerts.length > 0 && (
          <div className="flex flex-col gap-1">
            {snap.alerts.map((a) => (
              <div
                key={a.id}
                className={`flex flex-col gap-1.5 px-2 py-1.5 rounded-lg text-[10.5px] font-hud ${
                  a.severity === 'bad'
                    ? 'bg-tint-bad text-hud-bad border border-tint-bad-border'
                    : a.severity === 'warn'
                      ? 'bg-tint-warn text-hud-warn border border-tint-warn-border'
                      : 'bg-tint-accent text-hud-accent-ink border border-tint-accent-border'
                }`}
              >
                <div className="flex items-center justify-between gap-2 min-w-0">
                  <div className="min-w-0">
                    <span className="font-semibold">{a.title}</span>
                    <span className="opacity-85"> — {a.detail}</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {a.metric && (
                      <span className="font-hud-mono font-semibold tabular-nums">{a.metric}</span>
                    )}
                    {a.actionCommand && (
                      <button
                        type="button"
                        className="hud-btn !py-[1.5px] !px-1.5 !text-[9.5px]"
                        data-tip={a.actionCommand}
                        onClick={() => void handleCopy(`alert-${a.id}`, a.actionCommand || '')}
                      >
                        {copiedKey === `alert-${a.id}` ? <IconCheck size={9} /> : <IconCopy size={9} />}
                        <span>{copiedKey === `alert-${a.id}` ? t.copied : t.rtCopyKill}</span>
                      </button>
                    )}
                  </div>
                </div>
                {a.conversationRefs && a.conversationRefs.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    {a.conversationRefs.map((ref) => (
                      <button
                        key={ref.id}
                        type="button"
                        className="rt-chat-chip"
                        title={
                          t.lang === 'zh'
                            ? `点击切换到对话：${ref.title || ref.id}`
                            : `Open conversation: ${ref.title || ref.id}`
                        }
                        onClick={() => onJumpConversation(ref.id)}
                      >
                        <span>↗ {shortConvLabel(ref.title, ref.id)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Scope Toggle (All Stack vs This Chat) + Search Filter */}
        <div className="flex items-center gap-1.5 pt-0.5 min-w-0">
          {targetConvId && (
            <div
              className="inline-flex items-center gap-0.5 p-[2px] rounded-md bg-hud-tab-track border border-hud-hairline shrink-0"
              data-tip={snap.targetConversation?.title || targetConvId}
            >
              <button
                type="button"
                className={`px-1.5 py-[2.5px] rounded text-[10px] font-hud cursor-pointer border-0 ${
                  scope === 'all' ? 'bg-hud-card text-hud-fg font-semibold' : 'bg-transparent text-hud-muted'
                }`}
                onClick={() => setScope('all')}
              >
                {t.rtScopeAll}
              </button>
              <button
                type="button"
                className={`px-1.5 py-[2.5px] rounded text-[10px] font-hud cursor-pointer border-0 ${
                  scope === 'chat' ? 'bg-hud-card text-hud-accent-ink font-semibold' : 'bg-transparent text-hud-muted'
                }`}
                onClick={() => setScope('chat')}
              >
                {t.rtScopeChat}
              </button>
            </div>
          )}
          <div className="rt-search-wrap">
            <IconSearch size={11} className="text-hud-faint" />
            <input
              type="text"
              value={query}
              onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)}
              placeholder={t.rtSearchPlaceholder}
              className="rt-search-input"
              aria-label={t.rtSearchPlaceholder}
            />
            {query && (
              <button
                type="button"
                className="bg-transparent border-0 p-0 text-hud-muted hover:text-hud-fg cursor-pointer inline-flex"
                onClick={() => setQuery('')}
                aria-label="Clear filter"
              >
                <IconX size={10} />
              </button>
            )}
          </div>
        </div>

        {scope === 'chat' && targetConvId && (
          <div className="text-[10px] font-hud text-hud-muted px-0.5">{t.rtChatScopeHint}</div>
        )}
      </section>

      {/* ── Inner 3-Tab Switcher ── */}
      <div className="rt-inner-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={innerTab === 'processes'}
          className={`rt-inner-btn${innerTab === 'processes' ? ' is-active' : ''}`}
          onClick={() => setInnerTab('processes')}
        >
          <span>{t.rtSubProcesses}</span>
          <span className="micro-badge">{visibleProcesses.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={innerTab === 'network'}
          className={`rt-inner-btn${innerTab === 'network' ? ' is-active' : ''}`}
          onClick={() => setInnerTab('network')}
        >
          <span>{t.rtSubNetwork}</span>
          <span className="micro-badge">{visibleEndpoints.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={innerTab === 'commands'}
          className={`rt-inner-btn${innerTab === 'commands' ? ' is-active' : ''}`}
          onClick={() => setInnerTab('commands')}
        >
          <span>{t.rtSubCommands}</span>
          <span className="micro-badge">{visibleLiveCmds.length + visibleRecentCmds.length}</span>
        </button>
      </div>

      {/* ── Sub-Tab 1: Processes & Memory ── */}
      {innerTab === 'processes' && (
        <div className="flex flex-col gap-2.5 min-w-0">
          {visibleMcpGroups.length > 0 && (
            <section className="hud-card flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="card-k">{t.rtMcpAuditTitle}</span>
                <span className="micro-badge">{visibleMcpGroups.length}</span>
              </div>
              <div className="flex flex-col">
                {visibleMcpGroups.map((g) => (
                  <div key={g.server} className="rt-row !px-1.5">
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                        <span className="font-hud-mono text-[11px] font-semibold text-hud-fg truncate">
                          {g.server}
                        </span>
                        {g.usedInTargetConv && <span className="rt-tag is-ok">{t.rtUsedInChat}</span>}
                        {g.duplicate && <span className="rt-tag is-accent">×{g.instances}</span>}
                        {g.orphanCount > 0 && <span className="rt-tag is-bad">{t.rtMcpOrphanBadge}</span>}
                        {g.idleHeavy && <span className="rt-tag is-warn">{t.rtMcpIdleBadge}</span>}
                      </div>
                      <div className="flex items-center gap-2 shrink-0 font-hud-mono text-[10.5px] tabular-nums">
                        <span className="text-hud-fg font-semibold">{fmtBytes(g.rssBytes)}</span>
                        <span className="text-hud-muted">{g.cpuPct.toFixed(1)}%</span>
                      </div>
                    </div>
                    {(g.recentCalls14d !== null || g.contextTokens !== null) && (
                      <div className="flex items-center gap-2 text-[10px] font-hud-mono text-hud-muted tabular-nums">
                        {g.sessionCalls !== null && g.sessionCalls > 0 && (
                          <span className="text-hud-ok">{g.sessionCalls}× chat</span>
                        )}
                        {g.recentCalls14d !== null && <span>{t.rtMcpCalls14d(g.recentCalls14d)}</span>}
                        {g.contextTokens !== null && g.contextTokens > 0 && (
                          <span>· {fmtNum(g.contextTokens, t.lang)} schema</span>
                        )}
                        {g.unusedToolCount !== null && g.unusedToolCount > 0 && (
                          <span>· {g.unusedToolCount} unused</span>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="hud-card flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5">
                <span className="card-k">{t.rtSubProcesses}</span>
                {catFilter !== 'all' && (
                  <button
                    type="button"
                    className="rt-tag is-accent cursor-pointer"
                    onClick={() => setCatFilter('all')}
                  >
                    {t.rtCatLabel(catFilter)} ×
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {viewMode === 'grouped' ? (
                  <button
                    type="button"
                    className="hud-btn !py-[2px] !px-1.5 !text-[9.5px] font-hud-mono"
                    onClick={() => setSortBy((cur) => (cur === 'mem' ? 'cpu' : 'mem'))}
                    title={t.lang === 'zh' ? '切换内存 / CPU 排序' : 'Toggle RAM / CPU sort'}
                  >
                    {sortBy === 'mem' ? 'RAM ↓' : 'CPU ↓'}
                  </button>
                ) : treeRenderMeta && treeRenderMeta.parentPids.length > 0 ? (
                  <button
                    type="button"
                    className="hud-btn !py-[2px] !px-1.5 !text-[9.5px]"
                    onClick={() => {
                      const anyCollapsed = collapsedTreePids.size > 0;
                      if (anyCollapsed) {
                        setCollapsedTreePids(new Set());
                      } else {
                        // Collapse inner branches (depth >= 1) first if available, else all parents
                        const deepParents = treeRenderMeta.rows
                          .filter((r) => r.hasChildren && r.depth >= 1)
                          .map((r) => r.proc.pid);
                        setCollapsedTreePids(new Set(deepParents.length ? deepParents : treeRenderMeta.parentPids));
                      }
                    }}
                  >
                    {collapsedTreePids.size > 0
                      ? t.lang === 'zh'
                        ? '展开全部'
                        : 'Expand all'
                      : t.lang === 'zh'
                        ? '折叠分支'
                        : 'Fold branches'}
                  </button>
                ) : null}
                <div className="inline-flex items-center gap-0.5 p-[2px] rounded-md bg-hud-tab-track border border-hud-hairline">
                  <button
                    type="button"
                    className={`px-1.5 py-[2px] rounded text-[10px] font-hud cursor-pointer border-0 ${
                      viewMode === 'grouped' ? 'bg-hud-card text-hud-fg font-semibold' : 'bg-transparent text-hud-muted'
                    }`}
                    onClick={() => setViewMode('grouped')}
                  >
                    {t.rtViewGrouped}
                  </button>
                  <button
                    type="button"
                    className={`px-1.5 py-[2px] rounded text-[10px] font-hud cursor-pointer border-0 ${
                      viewMode === 'tree' ? 'bg-hud-card text-hud-fg font-semibold' : 'bg-transparent text-hud-muted'
                    }`}
                    onClick={() => setViewMode('tree')}
                  >
                    {t.rtViewTree}
                  </button>
                </div>
              </div>
            </div>

            {visibleProcesses.length === 0 ? (
              <div className="py-3 text-center text-[11px] text-hud-muted">{t.rtNoProcesses}</div>
            ) : (
              <div className="flex flex-col">
                {(viewMode === 'tree' && treeRenderMeta
                  ? treeRenderMeta.rows
                  : visibleProcesses.map((proc) => ({
                      proc,
                      depth: 0,
                      hasChildren: false,
                      collapsed: false,
                      descendantCount: 0,
                      descendantMem: 0,
                      ancestorContinues: [] as boolean[],
                      isLastSibling: true,
                    }))
                ).map(({ proc: p, depth, hasChildren, collapsed, descendantCount, descendantMem, ancestorContinues, isLastSibling }) => {
                  const open = expandedPids.has(p.pid);
                  const copyId = `pid-${p.pid}`;
                  const killId = `kill-${p.pid}`;
                  const canShowKill = Boolean(
                    !p.isSelf && (p.isOrphan || p.category === 'subcmd' || p.category === 'mcp' || p.category === 'browser'),
                  );
                  const chatLabel =
                    p.conversationId && p.attributionKind !== 'shared'
                      ? shortConvLabel(p.conversationTitle, p.conversationId)
                      : '';
                  const selfMem = p.memBytes || p.rssBytes;
                  const showSubtreeMem = viewMode === 'tree' && collapsed && descendantCount > 0;
                  const displayMem = showSubtreeMem ? selfMem + descendantMem : selfMem;
                  return (
                    <div key={p.pid} className={`rt-row${open ? ' is-inspected' : ''}`}>
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <div className="flex items-center gap-1 min-w-0 flex-1">
                          {viewMode === 'tree' ? (
                            <span className="rt-tree-prefix">
                              {ancestorContinues.map((active, idx) => (
                                <span
                                  key={idx}
                                  className={`rt-tree-rail${active ? ' is-active' : ''}`}
                                  aria-hidden="true"
                                />
                              ))}
                              {depth > 0 && (
                                <span
                                  className={`rt-tree-branch${isLastSibling ? '' : ' is-mid'}`}
                                  aria-hidden="true"
                                />
                              )}
                              {hasChildren ? (
                                <button
                                  type="button"
                                  className="rt-tree-toggle"
                                  aria-label={
                                    collapsed
                                      ? t.lang === 'zh'
                                        ? '展开子进程'
                                        : 'Expand child processes'
                                      : t.lang === 'zh'
                                        ? '折叠子进程'
                                        : 'Collapse child processes'
                                  }
                                  aria-expanded={!collapsed}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleTreeBranch(p.pid);
                                  }}
                                >
                                  {collapsed ? <IconChevronRight size={10} /> : <IconChevronDown size={10} />}
                                </button>
                              ) : (
                                <span
                                  className={`rt-tree-leaf-slot${depth > 0 ? ' has-parent' : ''}`}
                                  aria-hidden="true"
                                />
                              )}
                            </span>
                          ) : null}
                          <button
                            type="button"
                            className="rt-row-btn"
                            onClick={() => togglePid(p.pid)}
                          >
                            <div className="flex items-center gap-1.5 min-w-0">
                              {viewMode !== 'tree' && (
                                <span className="text-hud-muted inline-flex shrink-0">
                                  {open ? <IconChevronDown size={10} /> : <IconChevronRight size={10} />}
                                </span>
                              )}
                              <span
                                className="w-[6px] h-[6px] rounded-full shrink-0"
                                style={{ background: CAT_COLORS[p.category] || 'var(--seg-other)' }}
                              />
                              <span className="font-hud text-[11px] font-medium text-hud-fg truncate">
                                {p.label}
                              </span>
                              {showSubtreeMem && (
                                <span
                                  className="rt-tag is-muted"
                                  data-tip={
                                    t.lang === 'zh'
                                      ? `自身 ${fmtBytes(selfMem)} + ${descendantCount} 个子进程 ${fmtBytes(descendantMem)}`
                                      : `Self ${fmtBytes(selfMem)} + ${descendantCount} children ${fmtBytes(descendantMem)}`
                                  }
                                >
                                  +{descendantCount}
                                </span>
                              )}
                              {p.isSelf && (
                                <span className="rt-tag is-accent">
                                  {t.lang === 'zh' ? '本面板' : 'HUD'}
                                </span>
                              )}
                              {p.isZombie && (
                                <span className="rt-tag is-warn">
                                  {t.lang === 'zh' ? '僵尸/已退出' : 'Zombie'}
                                </span>
                              )}
                              {p.isOrphan && <span className="rt-tag is-bad">{t.rtMcpOrphanBadge}</span>}
                              {p.closeWaitCount >= 3 && (
                                <span className="rt-tag is-warn">CW:{p.closeWaitCount}</span>
                              )}
                              {p.listenPorts.length > 0 && (
                                <span className="rt-tag is-muted">
                                  :{p.listenPorts[0]}
                                  {p.listenPorts.length > 1 ? `+${p.listenPorts.length - 1}` : ''}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2 shrink-0 font-hud-mono text-[10.5px] tabular-nums">
                              <span
                                className="text-hud-fg font-semibold"
                                title={
                                  showSubtreeMem
                                    ? `Self ${fmtBytes(selfMem)} + ${descendantCount} children ${fmtBytes(descendantMem)}`
                                    : undefined
                                }
                              >
                                {showSubtreeMem ? `Σ ${fmtBytes(displayMem)}` : fmtBytes(displayMem)}
                              </span>
                              <span className="text-hud-muted w-[36px] text-right">
                                {p.cpuPct.toFixed(1)}%
                              </span>
                            </div>
                          </button>
                        </div>
                      </div>

                      {open && (
                        <div className="l2-well p-2 mt-0.5 flex flex-col gap-1.5 text-[10px] font-hud-mono text-hud-muted hud-expand-anim">
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <span>
                              PID <strong className="text-hud-fg">{p.pid}</strong> · PPID {p.ppid} ·{' '}
                              {fmtElapsed(p.elapsedSec)} · {p.roleDetail}
                              {snap.memoryMetric !== 'rss' && p.rssBytes > 0 ? ` · RSS ${fmtBytes(p.rssBytes)}` : ''}
                            </span>
                            <div className="flex items-center gap-1">
                              {chatLabel && p.conversationId && (
                                <button
                                  type="button"
                                  className="rt-chat-chip"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onJumpConversation(p.conversationId!);
                                  }}
                                >
                                  {chatLabel}
                                </button>
                              )}
                              {canShowKill && (
                                <button
                                  type="button"
                                  className="hud-btn !py-[1px] !px-1.5 !text-[9.5px] !text-hud-bad"
                                  onClick={() =>
                                    void handleCopy(killId, safeKillCmd(p.pid, snap.platform))
                                  }
                                >
                                  {copiedKey === killId ? <IconCheck size={9} /> : <IconCopy size={9} />}
                                  <span>{copiedKey === killId ? t.copied : t.rtCopyKill}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                className="hud-btn !py-[1px] !px-1.5 !text-[9.5px]"
                                onClick={() => void handleCopy(copyId, p.commandRedacted)}
                              >
                                {copiedKey === copyId ? <IconCheck size={9} /> : <IconCopy size={9} />}
                                <span>{copiedKey === copyId ? t.copied : t.inspCopy}</span>
                              </button>
                            </div>
                          </div>
                          {(p.bytesIn || p.bytesOut) ? (
                            <div className="text-hud-fg-2">
                              {t.rtTrafficLabel}: ↓ {fmtBytes(p.bytesIn || 0)} · ↑ {fmtBytes(p.bytesOut || 0)}
                              {p.rxBytesPerSec || p.txBytesPerSec
                                ? ` (live ↓${fmtRate(p.rxBytesPerSec || 0) || '0'} ↑${fmtRate(p.txBytesPerSec || 0) || '0'})`
                                : ''}
                            </div>
                          ) : null}
                          {p.cwd && (
                            <div className="truncate text-hud-fg-2" title={p.cwd}>
                              cwd: {p.cwd}
                            </div>
                          )}
                          {p.listenPorts.length > 0 && (
                            <div>ports: {p.listenPorts.map((port) => `:${port}`).join(', ')}</div>
                          )}
                          <pre className="rt-cmd-code">{p.commandRedacted}</pre>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {snap.recentExited.length > 0 && (
            <section className="hud-card !py-2">
              <button
                type="button"
                className="w-full flex items-center justify-between gap-2 bg-transparent border-0 p-0 cursor-pointer text-hud-muted hover:text-hud-fg"
                onClick={() => setExitedOpen((v) => !v)}
              >
                <span className="card-k">{t.rtExitedTitle(snap.recentExited.length)}</span>
                {exitedOpen ? <IconChevronDown size={11} /> : <IconChevronRight size={11} />}
              </button>
              {exitedOpen && (
                <div className="mt-1.5 flex flex-col gap-1">
                  {snap.recentExited.map((ex) => (
                    <div
                      key={`${ex.pid}-${ex.exitedAtMs}`}
                      className="flex items-center justify-between gap-2 text-[10px] font-hud-mono text-hud-muted py-0.5"
                    >
                      <span className="truncate">
                        {ex.label} (PID {ex.pid})
                      </span>
                      <span className="shrink-0 tabular-nums">
                        peak {fmtBytes(ex.peakRssBytes)} · {fmtClock(ex.exitedAtMs)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* ── Sub-Tab 2: Network & Proxy Diagnostics ── */}
      {innerTab === 'network' && (
        <div className="flex flex-col gap-2.5 min-w-0">
          <section className="hud-card flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="card-k">{t.rtProxyTitle}</span>
              <button
                type="button"
                className="update-action-btn !py-[3px] !px-2 !text-[10px]"
                disabled={diagnosing}
                onClick={onRunDiagnostics}
              >
                {diagnosing ? t.rtDiagnosing : t.rtRunDiag}
              </button>
            </div>
            <div className="l2-well p-2 flex flex-col gap-1 text-[10.5px] font-hud-mono">
              <div className="flex items-center justify-between gap-2">
                <span className="text-hud-muted">{t.rtProxySystem}</span>
                <span className="text-hud-fg truncate">{sysProxySummary}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-hud-muted">{t.rtProxyEnv}</span>
                <span className="text-hud-fg truncate">{envProxySummary}</span>
              </div>
              {totals.trafficAvailable && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-hud-muted">{t.rtTrafficLabel}</span>
                  <span className="text-hud-fg tabular-nums">
                    ↓ {fmtBytes(totals.totalBytesIn)} · ↑ {fmtBytes(totals.totalBytesOut)}
                    {liveRxStr || liveTxStr ? ` (${liveRxStr || '0'} / ${liveTxStr || '0'})` : ''}
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-hud-hairline text-[10px]">
                <span className={snap.network.proxyAudit.proxyMismatch ? 'text-hud-warn font-semibold' : 'text-hud-muted'}>
                  {snap.network.proxyAudit.summary}
                </span>
                <span className="text-hud-faint shrink-0 tabular-nums">
                  {t.rtProxyObserved(
                    snap.network.proxyAudit.observedProxyConnections,
                    snap.network.proxyAudit.observedDirectExternalConnections,
                  )}
                </span>
              </div>
            </div>

            {snap.network.lastDiagnostics && (
              <div className="flex flex-col gap-1 pt-1 border-t border-hud-hairline">
                <div className="flex items-center justify-between gap-2">
                  <span className="card-k">{t.rtDiagTitle}</span>
                  <span className={`rt-tag ${diagTagClass(snap.network.lastDiagnostics.verdict)}`}>
                    {snap.network.lastDiagnostics.verdict.toUpperCase()}
                  </span>
                </div>
                <div className="text-[10.5px] font-hud text-hud-fg-2">
                  {snap.network.lastDiagnostics.summary}
                </div>
                <div className="flex flex-col gap-1 mt-0.5">
                  {snap.network.lastDiagnostics.checks.map((c) => (
                    <div
                      key={c.id}
                      className="flex items-center justify-between gap-2 text-[10px] font-hud-mono py-0.5"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className={`rt-tag ${diagTagClass(c.status)}`}>{c.status.toUpperCase()}</span>
                        <span className="text-hud-fg shrink-0">{t.rtDiagCheckLabel(c.id)}</span>
                        <span className="text-hud-muted truncate" title={c.detail}>
                          {c.detail}
                        </span>
                      </div>
                      {c.latencyMs !== null && (
                        <span className="text-hud-fg-2 shrink-0 tabular-nums">{c.latencyMs}ms</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          <section className="hud-card flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="card-k">{t.rtEndpointsTitle(visibleEndpoints.length)}</span>
              <span className="micro-badge">{snap.network.source}</span>
            </div>
            {visibleEndpoints.length === 0 ? (
              <div className="py-3 text-center text-[11px] text-hud-muted">{t.rtNoEndpoints}</div>
            ) : (
              <div className="flex flex-col">
                {visibleEndpoints.map((ep) => {
                  const open = expandedHosts.has(ep.ip);
                  return (
                    <div key={ep.ip} className="rt-row">
                      <button
                        type="button"
                        className="rt-row-btn"
                        onClick={() => toggleHost(ep.ip)}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          {open ? <IconChevronDown size={10} /> : <IconChevronRight size={10} />}
                          <span className={`rt-tag ${endpointTagClass(ep.category)}`}>
                            {t.rtEndpointCatLabel(ep.category)}
                          </span>
                          <span className="font-hud-mono text-[10.5px] text-hud-fg truncate" title={ep.host}>
                            {ep.host}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0 font-hud-mono text-[10px] text-hud-muted tabular-nums">
                          <span>
                            :{ep.ports.slice(0, 2).join(',')}
                            {ep.ports.length > 2 ? ` +${ep.ports.length - 2}` : ''}
                          </span>
                          <span className="text-hud-fg font-semibold">
                            {ep.establishedCount}/{ep.connectionCount}
                          </span>
                        </div>
                      </button>
                      {open && (
                        <div className="l2-well p-2 mt-0.5 flex flex-col gap-1 text-[10px] font-hud-mono text-hud-muted hud-expand-anim">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate">
                              IP: <strong className="text-hud-fg">{ep.ip}</strong> · {ep.states.join(', ')}
                            </span>
                            <button
                              type="button"
                              className="hud-btn !py-[1px] !px-1.5 !text-[9.5px] shrink-0"
                              onClick={() => void handleCopy(`ep-${ep.ip}`, ep.resolvedName ? `${ep.resolvedName} (${ep.ip})` : ep.ip)}
                            >
                              {copiedKey === `ep-${ep.ip}` ? <IconCheck size={9} /> : <IconCopy size={9} />}
                              <span>{copiedKey === `ep-${ep.ip}` ? t.copied : t.inspCopy}</span>
                            </button>
                          </div>
                          {ep.processes.map((pr) => (
                            <div
                              key={pr.pid}
                              className="flex items-center justify-between gap-2 text-hud-fg-2"
                            >
                              <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                                <span
                                  className="w-[5px] h-[5px] rounded-full shrink-0"
                                  style={{ background: CAT_COLORS[pr.category] || 'var(--seg-other)' }}
                                />
                                <span className="truncate">
                                  {pr.label} (PID {pr.pid})
                                </span>
                              </span>
                              <span className="shrink-0 tabular-nums">
                                :{pr.ports.slice(0, 3).join(',')}
                                {pr.ports.length > 3 ? `+${pr.ports.length - 3}` : ''} ×{pr.count}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="hud-card flex flex-col gap-1.5">
            <span className="card-k">{t.rtListenTitle(visibleListenPorts.length)}</span>
            {visibleListenPorts.length === 0 ? (
              <div className="py-2 text-center text-[11px] text-hud-muted">{t.rtNoListen}</div>
            ) : (
              <div className="flex flex-col gap-1">
                {visibleListenPorts.map((lp) => {
                  const urlKey = `port-${lp.port}-${lp.pid}`;
                  const devUrl = `http://localhost:${lp.port}`;
                  const lpChat = lp.conversationId
                    ? shortConvLabel(lp.conversationTitle, lp.conversationId)
                    : '';
                  return (
                    <div
                      key={`${lp.protocol}:${lp.port}:${lp.pid}`}
                      className="flex items-center justify-between gap-2 text-[10.5px] font-hud-mono py-1 border-b border-hud-hairline last:border-0"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-semibold text-hud-accent-ink tabular-nums">
                          :{lp.port}
                        </span>
                        {lp.isDevServer && (
                          <span className={`rt-tag ${(lp.elapsedSec || 0) >= 3600 ? 'is-warn' : 'is-ok'}`}>
                            {t.rtDevServer}
                            {lp.elapsedSec && lp.elapsedSec >= 3600 ? ` · ${fmtElapsed(lp.elapsedSec)}` : ''}
                          </span>
                        )}
                        <span className="text-hud-fg truncate">{lp.label}</span>
                        {lpChat && lp.conversationId && (
                          <button
                            type="button"
                            className="rt-chat-chip"
                            onClick={() => onJumpConversation(lp.conversationId!)}
                          >
                            {lpChat}
                          </button>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {lp.isDevServer && (
                          <button
                            type="button"
                            className="hud-btn !py-[1px] !px-1.5 !text-[9.5px]"
                            onClick={() => void handleCopy(urlKey, devUrl)}
                          >
                            {copiedKey === urlKey ? <IconCheck size={9} /> : <IconCopy size={9} />}
                            <span>{copiedKey === urlKey ? t.copied : t.rtCopyUrl}</span>
                          </button>
                        )}
                        <span className="text-hud-muted tabular-nums">PID {lp.pid}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ── Sub-Tab 3: Subcommands (Live + SQLite History) ── */}
      {innerTab === 'commands' && (
        <div className="flex flex-col gap-2.5 min-w-0">
          <section className="hud-card flex flex-col gap-1.5">
            <span className="card-k">{t.rtLiveCmdTitle(visibleLiveCmds.length)}</span>
            {visibleLiveCmds.length === 0 ? (
              <div className="py-2.5 text-center text-[11px] text-hud-muted">{t.rtNoLiveCmd}</div>
            ) : (
              <div className="flex flex-col gap-1.5">
                {visibleLiveCmds.map((cmd) => {
                  const cmdChat = cmd.conversationId
                    ? shortConvLabel(cmd.conversationTitle, cmd.conversationId)
                    : '';
                  const killId = `cmd-kill-${cmd.pid}`;
                  return (
                    <div key={cmd.pid} className="l2-well p-2 flex flex-col gap-1 font-hud-mono text-[10px]">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-semibold text-hud-fg truncate">{cmd.label}</span>
                          {cmdChat && cmd.conversationId && (
                            <button
                              type="button"
                              className="rt-chat-chip"
                              onClick={() => onJumpConversation(cmd.conversationId!)}
                            >
                              {cmdChat}
                            </button>
                          )}
                        </div>
                        <span className="text-hud-muted shrink-0 tabular-nums">
                          {fmtBytes(cmd.rssBytes)} · {cmd.cpuPct.toFixed(1)}% · {fmtElapsed(cmd.elapsedSec)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[9.5px] text-hud-faint">
                        <span className="truncate">{cmd.parentChain.join(' › ')}</span>
                        <button
                          type="button"
                          className="hud-btn !py-[1px] !px-1.5 !text-[9px] !text-hud-bad shrink-0"
                          onClick={() => void handleCopy(killId, safeKillCmd(cmd.pid, snap.platform))}
                        >
                          {copiedKey === killId ? <IconCheck size={9} /> : <IconCopy size={9} />}
                          <span>{copiedKey === killId ? t.copied : t.rtCopyKill}</span>
                        </button>
                      </div>
                      {cmd.cwd && <div className="text-[9.5px] text-hud-muted truncate">cwd: {cmd.cwd}</div>}
                      <pre className="rt-cmd-code">{cmd.commandRedacted}</pre>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="hud-card flex flex-col gap-1.5">
            <span className="card-k">{t.rtRecentCmdTitle(visibleRecentCmds.length)}</span>
            {visibleRecentCmds.length === 0 ? (
              <div className="py-2.5 text-center text-[11px] text-hud-muted">{t.rtNoRecentCmd}</div>
            ) : (
              <div className="flex flex-col gap-1">
                {visibleRecentCmds.map((rc, idx) => {
                  const rcChat = shortConvLabel(rc.conversationTitle, rc.conversationId);
                  return (
                    <div
                      key={`${rc.tsMs}-${idx}`}
                      className="py-1.5 border-b border-hud-hairline last:border-0 flex flex-col gap-0.5 font-hud-mono text-[10px]"
                    >
                      <div className="flex items-center justify-between gap-2 text-hud-muted">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="rt-tag is-muted">{rc.toolName}</span>
                          {rcChat && rc.conversationId && (
                            <button
                              type="button"
                              className="rt-chat-chip"
                              onClick={() => onJumpConversation(rc.conversationId)}
                            >
                              {rcChat}
                            </button>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="tabular-nums">
                            {rc.durationMs ? `${(rc.durationMs / 1000).toFixed(1)}s · ` : ''}
                            {rc.tsMs ? fmtClock(rc.tsMs) : ''}
                          </span>
                          <button
                            type="button"
                            className="hud-btn !py-[1px] !px-1 !text-[9px]"
                            onClick={() => void handleCopy(`rc-${rc.tsMs}-${idx}`, rc.commandRedacted)}
                            aria-label={t.inspCopy}
                          >
                            {copiedKey === `rc-${rc.tsMs}-${idx}` ? <IconCheck size={9} /> : <IconCopy size={9} />}
                          </button>
                        </div>
                      </div>
                      <pre className="rt-cmd-code">{rc.commandRedacted}</pre>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Honest Scope & Privacy Footer */}
      <div className="px-1 text-center font-hud text-[9.5px] text-hud-faint">
        {t.rtBoundaryNote}
      </div>
    </div>
  );
}
