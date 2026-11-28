import { memo } from 'preact/compat';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { usePersistedOpen } from '../../hooks/usePersistedOpen';
import type { Translations } from '../../i18n';
import type {
  GcpActiveIncident,
  GeminiLocalBaseline,
  GeminiModelGlobalPulse,
  GeminiPulseSnapshot,
} from '../../types/telemetry';
import { copyText } from '../../utils/clipboard';
import { fmtClock, fmtNum, fmtSec, fmtTps } from '../../utils/format';
import { GlobalTrendView, type GlobalTrendMetric } from '../calls/GlobalTrendView';
import {
  IconAlert,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconPulse,
  IconRefresh,
} from '../common/Icons';
import { SelectPopover, type SelectPopoverOption } from '../common/SelectPopover';

const EMPTY_MODELS: GeminiModelGlobalPulse[] = [];
const EMPTY_INCIDENTS: GcpActiveIncident[] = [];

interface GeminiPulseCardProps {
  pulse: GeminiPulseSnapshot | undefined;
  refreshing: boolean;
  onRefresh: () => void;
  onToggleEnabled: (enabled: boolean) => void;
  t: Translations;
}

type LocalWindow = '30m' | '24h' | '7d';
type PulseView = 'overview' | 'trends' | 'arena';

interface ArenaFighter {
  id: string;
  kind: 'local' | 'global' | 'vercel' | 'endpoint';
  family: string;
  name: string;
  shortName: string;
  tag: string;
  ttftSec: number | null;
  tps: number | null;
  cachePct: number | null;
  uptimePct: number | null;
  samples: number;
}

function statusDotClass(status: string): string {
  if (status === 'outage') return 'bg-hud-bad';
  if (status === 'degraded') return 'bg-hud-warn';
  if (status === 'ok') return 'bg-hud-ok';
  return 'bg-hud-muted/50';
}

function shortGeminiLabel(m: GeminiModelGlobalPulse): string {
  return m.label.replace(/^Gemini\s+/i, '');
}

function fmtUptimePct(v: number | null | undefined): string {
  if (v === null || v === undefined) return '--';
  return v >= 99.95 ? '100%' : `${v.toFixed(1)}%`;
}

function readLocalWindow(local: GeminiLocalBaseline | null | undefined, win: LocalWindow) {
  if (!local) return { calls: 0, ttft: null, tps: null, cache: null, actualWin: win as LocalWindow };
  if (win === '30m' && (local.calls30m || 0) > 0) {
    return {
      calls: local.calls30m || 0,
      ttft: local.p50Ttft30mSec ?? null,
      tps: local.p50Tps30m ?? null,
      cache: local.cacheHit30mPct ?? null,
      actualWin: '30m' as LocalWindow,
    };
  }
  if (win === '24h' && (local.calls24h || 0) > 0) {
    return {
      calls: local.calls24h || 0,
      ttft: local.p50Ttft24hSec ?? null,
      tps: local.p50Tps24h ?? null,
      cache: local.cacheHit24hPct ?? null,
      actualWin: '24h' as LocalWindow,
    };
  }
  if (win === '7d' && local.calls7d > 0) {
    return {
      calls: local.calls7d,
      ttft: local.p50TtftSec,
      tps: local.p50Tps,
      cache: local.cacheHitPct,
      actualWin: '7d' as LocalWindow,
    };
  }
  return { calls: 0, ttft: null, tps: null, cache: null, actualWin: win };
}

function readBestLocalWindow(local: GeminiLocalBaseline | null | undefined, preferred: LocalWindow) {
  const direct = readLocalWindow(local, preferred);
  if (direct.calls > 0) return direct;
  const order: LocalWindow[] = preferred === '30m' ? ['24h', '7d'] : preferred === '24h' ? ['30m', '7d'] : ['24h', '30m'];
  for (const w of order) {
    const res = readLocalWindow(local, w);
    if (res.calls > 0) return res;
  }
  return direct;
}

function scoreMatchup(a: ArenaFighter, b: ArenaFighter) {
  let winsA = 0;
  let winsB = 0;
  let comparedMetrics = 0;
  const isLocalVsExternal = (a.kind === 'local') !== (b.kind === 'local');

  // TTFT: lower is better
  let ttftWinner: 'a' | 'b' | 'tie' = 'tie';
  if (a.ttftSec !== null && b.ttftSec !== null && a.ttftSec > 0 && b.ttftSec > 0) {
    comparedMetrics += 1;
    const ratio = a.ttftSec / b.ttftSec;
    if (ratio <= 0.92) {
      ttftWinner = 'a';
      winsA += 1;
    } else if (ratio >= 1.08) {
      ttftWinner = 'b';
      winsB += 1;
    }
  }

  // TPS: higher is better
  let tpsWinner: 'a' | 'b' | 'tie' = 'tie';
  if (a.tps !== null && b.tps !== null && a.tps > 0 && b.tps > 0) {
    comparedMetrics += 1;
    const ratio = a.tps / b.tps;
    if (ratio >= 1.08) {
      tpsWinner = 'a';
      winsA += 1;
    } else if (ratio <= 0.92) {
      tpsWinner = 'b';
      winsB += 1;
    }
  }

  // Cache: shown for info, excluded from win count when comparing local vs global (workload-dependent)
  let cacheWinner: 'a' | 'b' | 'tie' = 'tie';
  if (a.cachePct !== null && b.cachePct !== null) {
    const diff = a.cachePct - b.cachePct;
    if (!isLocalVsExternal) {
      comparedMetrics += 1;
      if (diff >= 3) {
        cacheWinner = 'a';
        winsA += 1;
      } else if (diff <= -3) {
        cacheWinner = 'b';
        winsB += 1;
      }
    }
  }

  // Uptime: higher is better (when both report uptime)
  let upWinner: 'a' | 'b' | 'tie' = 'tie';
  if (a.uptimePct !== null && b.uptimePct !== null) {
    comparedMetrics += 1;
    const diff = a.uptimePct - b.uptimePct;
    if (diff >= 1.0) {
      upWinner = 'a';
      winsA += 1;
    } else if (diff <= -1.0) {
      upWinner = 'b';
      winsB += 1;
    }
  }

  const overallWinner: 'a' | 'b' | 'tie' = winsA > winsB ? 'a' : winsB > winsA ? 'b' : 'tie';
  return { ttftWinner, tpsWinner, cacheWinner, upWinner, winsA, winsB, comparedMetrics, overallWinner };
}

function GeminiPulseCardImpl({
  pulse,
  refreshing,
  onRefresh,
  onToggleEnabled,
  t,
}: GeminiPulseCardProps) {
  const [open, toggleOpen] = usePersistedOpen('gemini-pulse-v2', true);
  const [view, setView] = useState<PulseView>('overview');
  const [trendMetric, setTrendMetric] = useState<GlobalTrendMetric>('ttft');
  const [localWin, setLocalWin] = useState<LocalWindow>('30m');
  const [fighterAId, setFighterAId] = useState<string>('');
  const [fighterBId, setFighterBId] = useState<string>('');
  const [copiedPk, setCopiedPk] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const isZh = t.lang === 'zh';
  const enabled = pulse ? pulse.enabled : true;
  const models = pulse?.models || EMPTY_MODELS;
  const incidents = pulse?.incidents || EMPTY_INCIDENTS;
  const overall = pulse?.overallStatus || 'unknown';
  const fetchedClock = pulse?.fetchedAtMs ? fmtClock(pulse.fetchedAtMs) : '';
  const isBusy = refreshing || Boolean(pulse?.loading);

  // Build unified fighter roster: Local + OpenRouter + Vercel AI Gateway + disambiguated endpoints
  const fighters = useMemo<ArenaFighter[]>(() => {
    const list: ArenaFighter[] = [];
    for (const m of models) {
      const short = shortGeminiLabel(m);
      const loc = readBestLocalWindow(m.local, localWin);
      if (loc.calls > 0 && (loc.ttft !== null || loc.tps !== null)) {
        list.push({
          id: `local:${m.family}`,
          kind: 'local',
          family: m.family,
          name: isZh ? `本机 · ${short} (${loc.actualWin})` : `Mine · ${short} (${loc.actualWin})`,
          shortName: isZh ? `本机 ${short}` : `Mine ${short}`,
          tag: isZh ? `${loc.actualWin} · ${loc.calls}次` : `${loc.actualWin} · ${loc.calls} calls`,
          ttftSec: loc.ttft,
          tps: loc.tps,
          cachePct: loc.cache,
          uptimePct: null,
          samples: loc.calls,
        });
      }
      list.push({
        id: `global:${m.family}`,
        kind: 'global',
        family: m.family,
        name: `OpenRouter · ${short} (30m)`,
        shortName: `OR ${short}`,
        tag: `OpenRouter 30m · ${fmtNum(m.requestCount30m, t.lang)}`,
        ttftSec: m.p50TtftSec,
        tps: m.p50Tps,
        cachePct: m.cacheHitPct,
        uptimePct: m.uptime30mPct,
        samples: m.requestCount30m,
      });

      const vercel = m.sources?.vercel;
      if (vercel && (vercel.p50TtftSec !== null || vercel.p50Tps !== null)) {
        list.push({
          id: `vercel:${m.family}`,
          kind: 'vercel',
          family: m.family,
          name: `Vercel · ${short} (1h)`,
          shortName: `Vercel ${short}`,
          tag: `Vercel 1h · ${vercel.primaryProvider || 'Vertex'}`,
          ttftSec: vercel.p50TtftSec,
          tps: vercel.p50Tps,
          cachePct: null,
          uptimePct: vercel.uptime1hPct ?? vercel.uptime15mPct ?? null,
          samples: 0,
        });
      }

      if (Array.isArray(m.endpoints) && m.endpoints.length >= 2) {
        const sliced = m.endpoints.slice(0, 3);
        const nameTotals = new Map<string, number>();
        const labels = sliced.map((ep) => {
          const base = /vertex/i.test(ep.providerName || ep.providerSlug)
            ? 'Vertex'
            : /ai[- ]?studio/i.test(ep.providerName || ep.providerSlug)
              ? 'AI Studio'
              : ep.providerName || ep.providerSlug || ep.endpointId.slice(0, 10);
          nameTotals.set(base, (nameTotals.get(base) || 0) + 1);
          return base;
        });
        const nameSeen = new Map<string, number>();
        sliced.forEach((ep, idx) => {
          const base = labels[idx];
          const nextIdx = (nameSeen.get(base) || 0) + 1;
          nameSeen.set(base, nextIdx);
          const prov = (nameTotals.get(base) || 0) > 1 ? `${base} #${nextIdx}` : base;
          list.push({
            id: `ep:${m.family}:${ep.endpointId}`,
            kind: 'endpoint',
            family: m.family,
            name: `${prov} · ${short} (30m)`,
            shortName: `${prov} ${short}`,
            tag: `OR 30m · ${fmtNum(ep.requestCount, t.lang)} req`,
            ttftSec: ep.p50TtftSec,
            tps: ep.p50Tps,
            cachePct: ep.cacheHitPct,
            uptimePct: null,
            samples: ep.requestCount,
          });
        });
      }
    }
    return list;
  }, [models, localWin, isZh, t.lang]);

  const fighterOptions = useMemo<SelectPopoverOption[]>(
    () => fighters.map((f) => ({ value: f.id, label: f.name, sublabel: f.tag })),
    [fighters],
  );

  const defaultMatchup = useMemo(() => {
    const activeFam = pulse?.activeFamily || '';
    const activeLocal = fighters.find((f) => f.id === `local:${activeFam}`);
    const activeGlobal = fighters.find((f) => f.id === `global:${activeFam}`);
    if (activeLocal && activeGlobal) return [activeLocal.id, activeGlobal.id];

    const anyLocal = fighters.find((f) => f.kind === 'local');
    if (anyLocal) {
      const peerGlobal = fighters.find((f) => f.id === `global:${anyLocal.family}`);
      if (peerGlobal) return [anyLocal.id, peerGlobal.id];
    }

    const activeVercel = fighters.find((f) => f.id === `vercel:${activeFam}`);
    if (activeGlobal && activeVercel) return [activeGlobal.id, activeVercel.id];

    const globals = fighters.filter((f) => f.kind === 'global');
    if (globals.length >= 2) return [globals[0].id, globals[1].id];
    return [fighters[0]?.id || '', fighters[1]?.id || fighters[0]?.id || ''];
  }, [fighters, pulse?.activeFamily]);

  const resolvedA = fighters.find((f) => f.id === fighterAId) || fighters.find((f) => f.id === defaultMatchup[0]) || null;
  const resolvedB = fighters.find((f) => f.id === fighterBId) || fighters.find((f) => f.id === defaultMatchup[1]) || null;

  const matchupResult = useMemo(
    () => (resolvedA && resolvedB ? scoreMatchup(resolvedA, resolvedB) : null),
    [resolvedA, resolvedB],
  );

  const hasVercelDuel = useMemo(() => fighters.some((f) => f.kind === 'vercel'), [fighters]);
  const hasLocalFighter = useMemo(() => fighters.some((f) => f.kind === 'local'), [fighters]);

  const applyPreset = (preset: 'me-vs-global' | 'or-vs-vercel' | 'speed-duel') => {
    if (preset === 'me-vs-global') {
      const activeLocal = fighters.find((f) => f.id === `local:${pulse?.activeFamily || ''}`) || fighters.find((f) => f.kind === 'local');
      if (activeLocal) {
        setFighterAId(activeLocal.id);
        setFighterBId(`global:${activeLocal.family}`);
        return;
      }
    }
    if (preset === 'or-vs-vercel') {
      const vf = fighters.find((f) => f.id === `vercel:${pulse?.activeFamily || ''}`) || fighters.find((f) => f.kind === 'vercel');
      if (vf) {
        setFighterAId(`global:${vf.family}`);
        setFighterBId(vf.id);
        return;
      }
    }
    const globals = fighters.filter((f) => f.kind === 'global' && f.ttftSec !== null).sort((a, b) => (a.ttftSec || 99) - (b.ttftSec || 99));
    if (globals.length >= 2) {
      setFighterAId(globals[0].id);
      setFighterBId(globals[globals.length - 1].id);
    }
  };

  const handleCopyArenaReport = () => {
    if (!resolvedA || !resolvedB || !matchupResult) return;
    const winnerLine =
      matchupResult.overallWinner === 'a'
        ? isZh
          ? `领先：${resolvedA.name}（${matchupResult.winsA}/${matchupResult.comparedMetrics} 项领先）`
          : `Leading: ${resolvedA.name} (${matchupResult.winsA}/${matchupResult.comparedMetrics} metrics)`
        : matchupResult.overallWinner === 'b'
          ? isZh
            ? `领先：${resolvedB.name}（${matchupResult.winsB}/${matchupResult.comparedMetrics} 项领先）`
            : `Leading: ${resolvedB.name} (${matchupResult.winsB}/${matchupResult.comparedMetrics} metrics)`
          : isZh
            ? `结论：持平（${matchupResult.winsA} : ${matchupResult.winsB}）`
            : `Result: Tie (${matchupResult.winsA} : ${matchupResult.winsB})`;
    const lines = [
      `AGY-HUD Gemini Pulse PK · ${resolvedA.shortName} vs ${resolvedB.shortName}`,
      `TTFT: ${resolvedA.ttftSec !== null ? fmtSec(resolvedA.ttftSec) : '--'} vs ${resolvedB.ttftSec !== null ? fmtSec(resolvedB.ttftSec) : '--'}`,
      `TPS: ${resolvedA.tps !== null ? `${fmtTps(resolvedA.tps)} t/s` : '--'} vs ${resolvedB.tps !== null ? `${fmtTps(resolvedB.tps)} t/s` : '--'}`,
      `Cache: ${resolvedA.cachePct !== null ? `${Math.round(resolvedA.cachePct)}%` : '--'} vs ${resolvedB.cachePct !== null ? `${Math.round(resolvedB.cachePct)}%` : '--'}`,
      winnerLine,
    ];
    void copyText(lines.join('\n')).then((ok) => {
      if (!ok) return;
      setCopiedPk(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedPk(false), 1400);
    });
  };

  const statusBadge = !enabled
    ? { cls: 'text-hud-muted bg-hud-fill', text: t.pulseStatusOff }
    : isBusy && models.length === 0
      ? { cls: 'text-hud-accent-ink bg-tint-accent font-medium', text: isZh ? '同步中' : 'Syncing' }
      : overall === 'outage'
        ? { cls: 'text-hud-bad bg-tint-bad font-semibold', text: t.pulseStatusOutage }
        : overall === 'degraded'
          ? { cls: 'text-hud-warn bg-tint-warn font-semibold', text: t.pulseStatusDegraded }
          : overall === 'ok'
            ? { cls: 'text-hud-ok bg-hud-fill font-medium', text: t.pulseStatusOk }
            : { cls: 'text-hud-muted bg-hud-fill', text: t.pulseStatusUnknown };

  const arenaCommentary = useMemo(() => {
    if (!resolvedA || !resolvedB || !matchupResult) return '';
    const bits: string[] = [];
    if (resolvedA.ttftSec && resolvedB.ttftSec) {
      if (resolvedA.ttftSec < resolvedB.ttftSec * 0.92) {
        bits.push(isZh ? `${resolvedA.shortName} 首字快 ${(resolvedB.ttftSec / resolvedA.ttftSec).toFixed(1)}x` : `${resolvedA.shortName} TTFT ${(resolvedB.ttftSec / resolvedA.ttftSec).toFixed(1)}x faster`);
      } else if (resolvedB.ttftSec < resolvedA.ttftSec * 0.92) {
        bits.push(isZh ? `${resolvedB.shortName} 首字快 ${(resolvedA.ttftSec / resolvedB.ttftSec).toFixed(1)}x` : `${resolvedB.shortName} TTFT ${(resolvedA.ttftSec / resolvedB.ttftSec).toFixed(1)}x faster`);
      }
    }
    if (resolvedA.tps && resolvedB.tps) {
      if (resolvedA.tps > resolvedB.tps * 1.08) {
        bits.push(isZh ? `${resolvedA.shortName} 吐字快 ${(resolvedA.tps / resolvedB.tps).toFixed(1)}x` : `${resolvedA.shortName} TPS ${(resolvedA.tps / resolvedB.tps).toFixed(1)}x faster`);
      } else if (resolvedB.tps > resolvedA.tps * 1.08) {
        bits.push(isZh ? `${resolvedB.shortName} 吐字快 ${(resolvedB.tps / resolvedA.tps).toFixed(1)}x` : `${resolvedB.shortName} TPS ${(resolvedB.tps / resolvedA.tps).toFixed(1)}x faster`);
      }
    }
    if (!bits.length) {
      return isZh ? '两方核心延迟与吐字速度基本持平。' : 'Matched closely across core latency and throughput.';
    }
    return bits.join(isZh ? '，' : ' · ');
  }, [resolvedA, resolvedB, matchupResult, isZh]);

  const renderMetricDuelRow = (
    label: string,
    valA: number | null,
    valB: number | null,
    fmt: (v: number) => string,
    winner: 'a' | 'b' | 'tie',
    lowerIsBetter: boolean,
    note?: string,
  ) => {
    const maxV = Math.max(0.001, valA || 0, valB || 0);
    const pctA =
      valA === null
        ? 0
        : lowerIsBetter
          ? Math.max(12, Math.round((Math.min(valA, valB ?? valA) / Math.max(0.01, valA)) * 100))
          : Math.max(8, Math.round((valA / maxV) * 100));
    const pctB =
      valB === null
        ? 0
        : lowerIsBetter
          ? Math.max(12, Math.round((Math.min(valA ?? valB, valB) / Math.max(0.01, valB)) * 100))
          : Math.max(8, Math.round((valB / maxV) * 100));

    return (
      <div className="flex flex-col gap-0.5">
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1.5 font-hud-mono text-[10px] tabular-nums">
          <div className={`flex items-center gap-1 ${winner === 'a' ? 'text-hud-ok font-bold' : 'text-hud-fg/85'}`}>
            <span>{valA !== null ? fmt(valA) : '--'}</span>
            {winner === 'a' && <IconCheck size={9} className="text-hud-ok" />}
          </div>
          <span className="font-hud text-[9px] font-semibold uppercase tracking-[0.03em] text-hud-muted">
            {label}
            {note ? <span className="ml-1 font-normal opacity-75">({note})</span> : null}
          </span>
          <div className={`flex items-center justify-end gap-1 ${winner === 'b' ? 'text-hud-accent-ink font-bold' : 'text-hud-fg/85'}`}>
            {winner === 'b' && <IconCheck size={9} className="text-hud-accent-ink" />}
            <span>{valB !== null ? fmt(valB) : '--'}</span>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-1 h-[5px]">
          <div className="w-full h-full rounded-full bg-hud-fill overflow-hidden flex justify-end">
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{
                width: `${pctA}%`,
                background: winner === 'a' ? 'var(--hud-ok)' : 'color-mix(in srgb, var(--hud-ok) 48%, transparent)',
              }}
            />
          </div>
          <div className="w-full h-full rounded-full bg-hud-fill overflow-hidden flex justify-start">
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{
                width: `${pctB}%`,
                background: winner === 'b' ? 'var(--seg-input)' : 'color-mix(in srgb, var(--seg-input) 48%, transparent)',
              }}
            />
          </div>
        </div>
      </div>
    );
  };

  return (
    <section id="gemini-pulse-card" className="hud-card">
      <div
        className="card-head flex items-center justify-between gap-2 cursor-pointer select-none"
        onClick={toggleOpen}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="card-k truncate">{t.pulseTitle}</span>
          <span className={`inline-flex items-center gap-1 px-1.5 py-[0.5px] rounded-full font-hud text-[9.5px] whitespace-nowrap ${statusBadge.cls}`}>
            <span className={`w-1.5 h-1.5 rounded-full ${isBusy ? 'bg-hud-accent animate-pulse' : enabled ? statusDotClass(overall) : 'bg-hud-muted/40'}`} />
            <span>{statusBadge.text}</span>
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
          {enabled && (
            <button
              type="button"
              className="collapse-btn"
              aria-label={isZh ? '刷新 Gemini 大盘' : 'Refresh Gemini Pulse'}
              disabled={isBusy}
              data-tip={t.pulseRefreshTip(fetchedClock)}
              onClick={onRefresh}
            >
              <IconRefresh size={11} className={isBusy ? 'animate-spin' : ''} />
            </button>
          )}
          <button
            type="button"
            className="collapse-btn"
            aria-label={open ? (isZh ? '收起 Gemini 大盘' : 'Collapse Gemini Pulse') : (isZh ? '展开 Gemini 大盘' : 'Expand Gemini Pulse')}
            aria-expanded={open}
            onClick={toggleOpen}
          >
            {open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
          </button>
        </div>
      </div>

      {open && (
        <div className="hud-expand-anim mt-2.5 flex flex-col gap-2 min-w-0">
          {!enabled ? (
            <div className="l2-well px-2.5 py-2 flex items-center justify-between gap-2 text-[10.5px] font-hud text-hud-muted leading-[1.4]">
              <span className="min-w-0">{t.pulseDisabledNote}</span>
              <button
                type="button"
                className="hud-btn !py-[2px] !px-2 !text-[10px] shrink-0"
                onClick={() => onToggleEnabled(true)}
              >
                {isZh ? '重新开启' : 'Enable'}
              </button>
            </div>
          ) : (
            <>
              {models.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
                  <div className="metric-tabs" role="tablist" aria-label={isZh ? '大盘视图模式' : 'Pulse mode'}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={view === 'overview'}
                      className={`metric-tab${view === 'overview' ? ' is-active' : ''}`}
                      onClick={() => setView('overview')}
                    >
                      {isZh ? '总览' : 'Overview'}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={view === 'trends'}
                      className={`metric-tab${view === 'trends' ? ' is-active' : ''}`}
                      onClick={() => setView('trends')}
                    >
                      {isZh ? '趋势折线' : 'Trends'}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={view === 'arena'}
                      className={`metric-tab inline-flex items-center gap-1${view === 'arena' ? ' is-active' : ''}`}
                      onClick={() => setView('arena')}
                    >
                      <IconPulse size={10} />
                      <span>{isZh ? '对比 PK' : 'Arena PK'}</span>
                    </button>
                  </div>

                  {view !== 'trends' && (
                    <div
                      className="flex items-center gap-1"
                      data-tip={
                        isZh
                          ? '切换本机对比时间窗：30m 与 OpenRouter 统计窗口对齐；若近 30 分钟本地无调用，可切 24h 或 7d。'
                          : 'Choose your local comparison window: 30m aligns with OpenRouter 30m stats; switch to 24h/7d if 30m is empty.'
                      }
                    >
                      <span className="font-hud text-[9px] text-hud-muted">{isZh ? '本机窗' : 'Mine'}</span>
                      <div className="metric-tabs" role="group" aria-label={isZh ? '本机统计窗口' : 'Local window'}>
                        {(['30m', '24h', '7d'] as const).map((w) => (
                          <button
                            key={w}
                            type="button"
                            className={`metric-tab font-hud-mono${localWin === w ? ' is-active' : ''}`}
                            onClick={() => setLocalWin(w)}
                          >
                            {w}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {isBusy && models.length > 0 && (
                <div className="flex items-center gap-1.5 px-2 py-1 rounded-md bg-tint-accent text-[9.5px] font-hud text-hud-accent-ink">
                  <IconRefresh size={10} className="animate-spin shrink-0" />
                  <span>{isZh ? '正在同步 OpenRouter + Vercel 双源数据…' : 'Syncing OpenRouter + Vercel stats…'}</span>
                </div>
              )}

              {pulse?.error && models.length > 0 && !isBusy && (
                <div className="flex items-center gap-1.5 px-2 py-1 rounded-md bg-tint-warn text-[9.5px] font-hud text-hud-warn">
                  <IconAlert size={11} className="shrink-0" />
                  <span className="truncate">{t.pulseErrorNote(pulse.error)}</span>
                </div>
              )}

              {incidents.length > 0 && (
                <div className="l2-well px-2.5 py-1.5 flex items-start gap-1.5 text-[10px] font-hud text-hud-warn border border-hud-warn/25">
                  <IconAlert size={12} className="shrink-0 mt-[1px]" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="font-semibold text-hud-fg truncate">
                        {incidents[0].service} · {incidents[0].severity.toUpperCase()}
                      </span>
                      {incidents.length > 1 && (
                        <span className="font-hud-mono text-[9px] text-hud-warn shrink-0">
                          +{incidents.length - 1}
                        </span>
                      )}
                    </div>
                    <div className="text-hud-muted leading-[1.35] break-words">
                      {incidents[0].url ? (
                        <a
                          href={incidents[0].url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-hud-muted hover:text-hud-fg underline decoration-hud-hairline"
                        >
                          {incidents[0].summary}
                        </a>
                      ) : (
                        incidents[0].summary
                      )}
                    </div>
                  </div>
                </div>
              )}

              {models.length === 0 ? (
                <div className="l2-well px-2.5 py-2 flex items-center gap-2 text-[10.5px] font-hud text-hud-muted">
                  {isBusy && <IconRefresh size={11} className="animate-spin shrink-0 text-hud-accent-ink" />}
                  <span>{pulse?.error ? t.pulseErrorNote(pulse.error) : t.pulseLoading}</span>
                </div>
              ) : view === 'overview' ? (
                <div className="l2-well px-2 py-1.5 flex flex-col gap-1 min-w-0">
                  <div className="pulse-overview-grid grid grid-cols-[minmax(0,1.45fr)_44px_40px_36px_40px] items-center gap-1 px-1 pb-1 border-b border-hud-hairline font-hud text-[9px] font-semibold uppercase tracking-[0.03em] text-hud-muted">
                    <span>{t.pulseColModel}</span>
                    <span className="text-right">TTFT</span>
                    <span className="text-right">TPS</span>
                    <span className="text-right pulse-col-hide-xs">{t.pulseColCache}</span>
                    <span className="text-right">{t.pulseColUp}</span>
                  </div>

                  {models.map((m) => {
                    const isActive = pulse?.activeFamily === m.family;
                    const ttftStr = m.p50TtftSec !== null ? fmtSec(m.p50TtftSec) : '--';
                    const tpsStr = m.p50Tps !== null ? fmtTps(m.p50Tps) : '--';
                    const cacheStr = m.cacheHitPct !== null ? `${Math.round(m.cacheHitPct)}%` : '--';
                    const upStr = fmtUptimePct(m.uptime30mPct);
                    const vercel = m.sources?.vercel ?? null;

                    const loc = readLocalWindow(m.local, localWin);
                    const ttftRatio =
                      loc.ttft !== null && m.p50TtftSec !== null && m.p50TtftSec > 0 ? loc.ttft / m.p50TtftSec : null;
                    const vsBadge =
                      ttftRatio !== null
                        ? ttftRatio <= 0.85
                          ? { cls: 'text-hud-ok bg-tint-ok', text: isZh ? `快${(1 / ttftRatio).toFixed(1)}x` : `${(1 / ttftRatio).toFixed(1)}x↑` }
                          : ttftRatio >= 1.35
                            ? { cls: 'text-hud-bad bg-tint-bad', text: isZh ? `慢${ttftRatio.toFixed(1)}x` : `${ttftRatio.toFixed(1)}x↓` }
                            : { cls: 'text-hud-muted bg-hud-fill', text: isZh ? '持平' : '~1x' }
                        : null;

                    const ttftCls =
                      m.p50TtftSec !== null && m.p50TtftSec >= 8
                        ? 'text-hud-bad font-semibold'
                        : m.p50TtftSec !== null && m.p50TtftSec >= 4
                          ? 'text-hud-warn font-medium'
                          : 'text-hud-fg';
                    const upCls =
                      m.uptime30mPct !== null && m.uptime30mPct < 90
                        ? 'text-hud-bad font-semibold'
                        : m.uptime30mPct !== null && m.uptime30mPct < 99
                          ? 'text-hud-warn font-medium'
                          : 'text-hud-ok';

                    const localLine =
                      loc.calls > 0
                        ? isZh
                          ? `你的本机 ${loc.actualWin}（${loc.calls} 次）：首字 P50 ${loc.ttft !== null ? fmtSec(loc.ttft) : '--'} · 速度 ${loc.tps !== null ? fmtTps(loc.tps) : '--'} · 缓存 ${loc.cache !== null ? `${loc.cache.toFixed(0)}%` : '--'}`
                          : `Your ${loc.actualWin} local (${loc.calls} calls): TTFT P50 ${loc.ttft !== null ? fmtSec(loc.ttft) : '--'} · TPS ${loc.tps !== null ? fmtTps(loc.tps) : '--'} · Cache ${loc.cache !== null ? `${loc.cache.toFixed(0)}%` : '--'}`
                        : isZh
                          ? `你的本机 ${localWin}：暂无调用（可切换 24h / 7d）`
                          : `Your ${localWin} local: no calls yet (try 24h / 7d)`;

                    const vercelTipLine =
                      vercel && (vercel.p50TtftSec !== null || vercel.p50Tps !== null)
                        ? `\nVercel AI (1h ${vercel.primaryProvider || 'Vertex'}): TTFT ${vercel.p50TtftSec !== null ? fmtSec(vercel.p50TtftSec) : '--'} · TPS ${vercel.p50Tps !== null ? fmtTps(vercel.p50Tps) : '--'} · Up ${fmtUptimePct(vercel.uptime1hPct ?? vercel.uptime15mPct)}`
                        : '';

                    const rowTip = `${t.pulseRowTip({
                      label: m.label,
                      provider: m.primaryProvider || 'Google',
                      req30m: m.requestCount30m > 0 ? fmtNum(m.requestCount30m, t.lang) : '--',
                      p50Ttft: ttftStr,
                      p90Ttft: m.p90TtftSec !== null ? fmtSec(m.p90TtftSec) : '--',
                      p50Tps: tpsStr,
                      cachePct: m.cacheHitPct !== null ? `${m.cacheHitPct.toFixed(1)}%` : '--',
                      uptimePct: upStr,
                      degraded: m.degradedProviders.join(', '),
                      localLine,
                    })}${vercelTipLine}\n${isZh ? '点击进入对比 PK' : 'Click to open Arena PK'}`;

                    const openArenaForRow = () => {
                      const locF = fighters.find((f) => f.id === `local:${m.family}`);
                      if (locF) {
                        setFighterAId(locF.id);
                        setFighterBId(`global:${m.family}`);
                      } else {
                        setFighterAId(`global:${m.family}`);
                        const vf = fighters.find((f) => f.id === `vercel:${m.family}`);
                        const other = vf || fighters.find((f) => f.kind === 'global' && f.family !== m.family);
                        if (other) setFighterBId(other.id);
                      }
                      setView('arena');
                    };

                    return (
                      <div
                        key={m.family}
                        role="button"
                        tabIndex={0}
                        className={`px-1 py-[3.5px] rounded cursor-pointer transition-colors hover:bg-hud-fill/75${
                          isActive ? ' bg-hud-fill/80' : ''
                        }`}
                        data-tip={rowTip}
                        onClick={openArenaForRow}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openArenaForRow();
                          }
                        }}
                      >
                        <div className="pulse-overview-grid grid grid-cols-[minmax(0,1.45fr)_44px_40px_36px_40px] items-center gap-1 font-hud-mono text-[10px] tabular-nums">
                          <div className="flex items-center gap-1 min-w-0 font-hud text-[10.5px]">
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass(m.status)}`} />
                            <span className={`truncate ${isActive ? 'font-semibold text-hud-fg' : 'text-hud-fg/90'}`}>
                              {shortGeminiLabel(m)}
                            </span>
                            {vsBadge && (
                              <span className={`px-1 py-[0.5px] rounded font-hud-mono text-[8.5px] font-semibold shrink-0 ${vsBadge.cls}`}>
                                {vsBadge.text}
                              </span>
                            )}
                          </div>
                          <span className={`text-right ${ttftCls}`}>{ttftStr}</span>
                          <span className="text-right text-hud-fg/90">{tpsStr}</span>
                          <span className="text-right text-hud-muted pulse-col-hide-xs">{cacheStr}</span>
                          <span className={`text-right ${upCls}`}>{upStr}</span>
                        </div>
                        {/* Dual-source Vercel 1h secondary reference line */}
                        {vercel && (vercel.p50TtftSec !== null || vercel.p50Tps !== null) && (
                          <div className="pulse-overview-grid grid grid-cols-[minmax(0,1.45fr)_44px_40px_36px_40px] items-center gap-1 pl-2.5 pt-[1px] font-hud-mono text-[8.5px] text-hud-muted/85 tabular-nums">
                            <span className="truncate font-hud">
                              Vercel 1h
                              {m.statusReason === 'openrouter_routing'
                                ? isZh ? ' · OR 路由慢' : ' · OR slow'
                                : ''}
                            </span>
                            <span className="text-right">
                              {vercel.p50TtftSec !== null ? fmtSec(vercel.p50TtftSec) : '--'}
                            </span>
                            <span className="text-right">
                              {vercel.p50Tps !== null ? fmtTps(vercel.p50Tps) : '--'}
                            </span>
                            <span className="text-right pulse-col-hide-xs">--</span>
                            <span className="text-right">{fmtUptimePct(vercel.uptime1hPct ?? vercel.uptime15mPct)}</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : view === 'trends' ? (
                <GlobalTrendView
                  geminiPulse={pulse}
                  metric={trendMetric}
                  onSelectMetric={setTrendMetric}
                  lang={t.lang}
                />
              ) : (
                <div className="l2-well px-2.5 py-2 flex flex-col gap-2 min-w-0">
                  {/* Quick matchup preset pills */}
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <div className="flex flex-wrap items-center gap-1">
                      {hasLocalFighter && (
                        <button
                          type="button"
                          className="px-1.5 py-[2px] rounded-full bg-hud-card border border-hud-hairline font-hud text-[9.5px] text-hud-fg/90 hover:border-hud-accent cursor-pointer transition-colors"
                          onClick={() => applyPreset('me-vs-global')}
                        >
                          {isZh ? '我 vs 大盘' : 'Me vs Global'}
                        </button>
                      )}
                      {hasVercelDuel && (
                        <button
                          type="button"
                          className="px-1.5 py-[2px] rounded-full bg-hud-card border border-hud-hairline font-hud text-[9.5px] text-hud-fg/90 hover:border-hud-accent cursor-pointer transition-colors"
                          onClick={() => applyPreset('or-vs-vercel')}
                        >
                          OR vs Vercel
                        </button>
                      )}
                      <button
                        type="button"
                        className="px-1.5 py-[2px] rounded-full bg-hud-card border border-hud-hairline font-hud text-[9.5px] text-hud-fg/90 hover:border-hud-accent cursor-pointer transition-colors"
                        onClick={() => applyPreset('speed-duel')}
                      >
                        {isZh ? '快慢极速战' : 'Fast vs Slow'}
                      </button>
                    </div>

                    <button
                      type="button"
                      className="inline-flex items-center gap-1 px-1.5 py-[2px] rounded bg-hud-fill hover:bg-hud-card font-hud text-[9.5px] text-hud-muted hover:text-hud-fg cursor-pointer transition-colors"
                      onClick={handleCopyArenaReport}
                    >
                      {copiedPk ? <IconCheck size={10} className="text-hud-ok" /> : <IconCopy size={10} />}
                      <span>{copiedPk ? (isZh ? '已复制' : 'Copied') : isZh ? '复制对比' : 'Copy PK'}</span>
                    </button>
                  </div>

                  {/* Theme-synced SelectPopover Fighter Selectors */}
                  <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1.5">
                    <SelectPopover
                      value={resolvedA?.id || ''}
                      options={fighterOptions}
                      ariaLabel={isZh ? '左侧对战模型' : 'Left contestant'}
                      onChange={setFighterAId}
                      align="left"
                      size="sm"
                    />
                    <span className="font-hud-mono text-[10px] font-bold text-hud-muted px-0.5">VS</span>
                    <SelectPopover
                      value={resolvedB?.id || ''}
                      options={fighterOptions}
                      ariaLabel={isZh ? '右侧对战模型' : 'Right contestant'}
                      onChange={setFighterBId}
                      align="right"
                      size="sm"
                    />
                  </div>

                  {/* Transparent Metric-Lead Header (replaces opaque composite score) */}
                  {resolvedA && resolvedB && matchupResult && (
                    <>
                      <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-md bg-hud-card border border-hud-hairline">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1 font-hud-mono text-[11px] font-bold text-hud-ok tabular-nums">
                            <span>
                              {matchupResult.winsA}/{matchupResult.comparedMetrics}
                            </span>
                            {matchupResult.overallWinner === 'a' && (
                              <span className="px-1 py-[0.5px] rounded bg-tint-ok font-hud text-[8.5px] font-semibold">
                                {isZh ? '领先' : 'LEAD'}
                              </span>
                            )}
                          </div>
                          <div className="font-hud text-[9px] text-hud-muted truncate">{resolvedA.tag}</div>
                        </div>

                        <div className="font-hud text-[9.5px] text-hud-muted text-center shrink-0">
                          {matchupResult.overallWinner === 'tie'
                            ? isZh ? '持平' : 'TIE'
                            : isZh ? '领先指标' : 'METRICS'}
                        </div>

                        <div className="min-w-0 text-right">
                          <div className="flex items-center justify-end gap-1 font-hud-mono text-[11px] font-bold text-hud-accent-ink tabular-nums">
                            {matchupResult.overallWinner === 'b' && (
                              <span className="px-1 py-[0.5px] rounded bg-tint-accent font-hud text-[8.5px] font-semibold">
                                {isZh ? '领先' : 'LEAD'}
                              </span>
                            )}
                            <span>
                              {matchupResult.winsB}/{matchupResult.comparedMetrics}
                            </span>
                          </div>
                          <div className="font-hud text-[9px] text-hud-muted truncate">{resolvedB.tag}</div>
                        </div>
                      </div>

                      <div className="flex flex-col gap-1.5">
                        {renderMetricDuelRow(
                          isZh ? '首字 TTFT' : 'TTFT',
                          resolvedA.ttftSec,
                          resolvedB.ttftSec,
                          (v) => fmtSec(v),
                          matchupResult.ttftWinner,
                          true,
                        )}
                        {renderMetricDuelRow(
                          isZh ? '吐字 TPS' : 'TPS',
                          resolvedA.tps,
                          resolvedB.tps,
                          (v) => `${fmtTps(v)} t/s`,
                          matchupResult.tpsWinner,
                          false,
                        )}
                        {(resolvedA.cachePct !== null || resolvedB.cachePct !== null) &&
                          renderMetricDuelRow(
                            isZh ? '缓存命中' : 'Cache',
                            resolvedA.cachePct,
                            resolvedB.cachePct,
                            (v) => `${Math.round(v)}%`,
                            matchupResult.cacheWinner,
                            false,
                            (resolvedA.kind === 'local') !== (resolvedB.kind === 'local')
                              ? isZh ? '参考' : 'info'
                              : undefined,
                          )}
                        {(resolvedA.uptimePct !== null || resolvedB.uptimePct !== null) &&
                          renderMetricDuelRow(
                            isZh ? '可用率' : 'Uptime',
                            resolvedA.uptimePct,
                            resolvedB.uptimePct,
                            (v) => fmtUptimePct(v),
                            matchupResult.upWinner,
                            false,
                          )}
                      </div>

                      <div className="px-2 py-1 rounded bg-hud-fill/65 font-hud text-[9.5px] text-hud-fg/85 leading-[1.4]">
                        {arenaCommentary}
                      </div>
                    </>
                  )}
                </div>
              )}

              <div className="text-[9.5px] font-hud text-hud-muted leading-[1.35]">
                {t.pulseFootnote(fetchedClock)}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

export const GeminiPulseCard = memo(GeminiPulseCardImpl);
