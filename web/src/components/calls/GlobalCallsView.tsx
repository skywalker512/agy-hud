import { memo } from 'preact/compat';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import { useElementWidth } from '../../hooks/useElementWidth';
import type { Translations } from '../../i18n';
import type {
  ChartMetric,
  GlobalCallAnomalyItem,
  GlobalCallsBucket,
  GlobalCallsMetric,
  GlobalCallsModelRow,
  GlobalCallsReport,
  GlobalCallsWindow,
  Lang,
} from '../../types/telemetry';
import {
  cacheTier,
  fmtCachePct,
  fmtClock,
  fmtNum,
  fmtSec,
  fmtTps,
  fmtUsd,
  friendlyFamilyName,
  ttftTier,
} from '../../utils/format';
import { IconArrowRight, IconRefresh, IconSearch, IconX } from '../common/Icons';
import { stableGeminiModelColor } from './GlobalTrendView';
import { buildMonotonePath, clamp, formatYTick, niceMax } from './trendMath';

export interface GlobalCallsViewProps {
  report: GlobalCallsReport | null;
  loading: boolean;
  windowRange: GlobalCallsWindow;
  selectedFamily: string;
  sessionMetric: ChartMetric;
  lang: Lang;
  t: Translations;
  onSelectWindow: (win: GlobalCallsWindow) => void;
  onSelectFamily: (family: string) => void;
  onSelectSessionMetric: (m: ChartMetric) => void;
  onRefresh: () => void;
  onOpenConversation: (convId: string) => void;
}

type FeedMode = 'slowest' | 'coldest' | 'recent';
type SourceFilter = 'all' | 'app' | 'cli';

const WINDOWS: readonly GlobalCallsWindow[] = ['1h', '6h', '24h', '7d', '30d'];
const METRICS: readonly GlobalCallsMetric[] = ['ttft', 'tps', 'cache', 'calls'];
const INITIAL_FEED_LIMIT = 12;

function toInitialGlobalMetric(m: ChartMetric): GlobalCallsMetric {
  if (m === 'ttft' || m === 'tps' || m === 'cache') return m;
  return 'ttft';
}

function modelDotColor(family: string, idx: number): string {
  const f = family.toLowerCase();
  if (f.startsWith('gemini')) return stableGeminiModelColor(family, idx);
  if (f.includes('opus')) return 'var(--seg-think)';
  if (f.includes('sonnet')) return 'var(--seg-input)';
  if (f.includes('gpt')) return 'var(--seg-out)';
  return stableGeminiModelColor(family, idx);
}

function shortFamilyLabel(family: string): string {
  return friendlyFamilyName(family)
    .replace(/^Gemini\s+/i, 'G')
    .replace(/^Claude\s+/i, 'C-');
}

function fmtShortTs(tsMs: number, nowMs: number): string {
  if (!tsMs) return '--';
  const d = new Date(tsMs);
  const now = new Date(nowMs);
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return fmtClock(tsMs);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function fmtCompactCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(Math.round(n));
}

function bucketMetricVal(b: GlobalCallsBucket, metric: GlobalCallsMetric): number | null {
  if (metric === 'ttft') return b.ttftP50;
  if (metric === 'tps') return b.tpsP50;
  if (metric === 'cache') return b.cacheHitPct;
  return b.calls;
}

function formatAxisLabel(v: number, metric: GlobalCallsMetric): string {
  if (metric === 'calls') return fmtCompactCount(v);
  return formatYTick(v, metric);
}

type Tone = 'ok' | 'warn' | 'bad' | undefined;

function ttftToTone(sec: number | null | undefined): Tone {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return undefined;
  const tier = ttftTier(sec);
  return tier === 'slow' ? 'bad' : tier === 'mid' ? 'warn' : 'ok';
}

function cacheToTone(pct: number | null | undefined): Tone {
  const tier = cacheTier(pct);
  return tier === 'low' ? 'bad' : tier === 'mid' ? 'warn' : tier === 'good' ? 'ok' : undefined;
}

function toneClass(tone: Tone): string {
  if (tone === 'bad') return 'text-hud-bad';
  if (tone === 'warn') return 'text-hud-warn';
  if (tone === 'ok') return 'text-hud-ok';
  return 'text-hud-fg';
}

function GlobalCallsViewImpl({
  report,
  loading,
  windowRange,
  selectedFamily,
  sessionMetric,
  lang,
  t,
  onSelectWindow,
  onSelectFamily,
  onSelectSessionMetric,
  onRefresh,
  onOpenConversation,
}: GlobalCallsViewProps) {
  const isZh = lang === 'zh';
  const rawId = useId();
  const gradId = `gc-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const [metric, setMetric] = useState<GlobalCallsMetric>(() => toInitialGlobalMetric(sessionMetric));
  const [hoveredBucketIdx, setHoveredBucketIdx] = useState<number | null>(null);
  const [feedMode, setFeedMode] = useState<FeedMode>('slowest');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [searchText, setSearchText] = useState<string>('');
  const [feedExpanded, setFeedExpanded] = useState<boolean>(false);

  const [svgW, setBoxWidthEl] = useElementWidth(360);
  const boxElRef = useRef<HTMLDivElement | null>(null);
  const boxRef = useCallback(
    (node: HTMLDivElement | null) => {
      boxElRef.current = node;
      setBoxWidthEl(node);
    },
    [setBoxWidthEl],
  );

  // Sync when switching metrics between Session and Global views
  const handleSelectMetric = (next: GlobalCallsMetric) => {
    setMetric(next);
    setHoveredBucketIdx(null);
    if (next === 'ttft' || next === 'tps' || next === 'cache') {
      onSelectSessionMetric(next);
    }
  };

  useEffect(() => {
    setHoveredBucketIdx(null);
    setFeedExpanded(false);
  }, [windowRange, selectedFamily]);

  useEffect(() => {
    const onEsc = () => {
      setHoveredBucketIdx(null);
      setSearchText('');
    };
    window.addEventListener('agy-hud-esc', onEsc);
    return () => window.removeEventListener('agy-hud-esc', onEsc);
  }, []);

  const summary = report?.summary || null;
  const models = report?.models || [];
  const buckets = report?.buckets || [];
  const activeFamily = report?.family && report.family !== 'all' ? report.family : 'all';
  const hasData = Boolean(summary && summary.calls > 0);
  const hasCliCalls = Boolean(summary && summary.sources.cli > 0);

  // If current feedMode has 0 rows while another mode has data, allow smooth manual selection without losing user choice
  const rawFeedList = useMemo<GlobalCallAnomalyItem[]>(() => {
    if (!report?.anomalies) return [];
    if (feedMode === 'slowest') return report.anomalies.slowest || [];
    if (feedMode === 'coldest') return report.anomalies.coldest || [];
    return report.anomalies.recent || [];
  }, [report?.anomalies, feedMode]);

  const filteredFeed = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return rawFeedList.filter((item) => {
      if (sourceFilter !== 'all' && item.source !== sourceFilter) return false;
      if (!q) return true;
      if (item.convTitle && item.convTitle.toLowerCase().includes(q)) return true;
      if (item.family && item.family.toLowerCase().includes(q)) return true;
      if (friendlyFamilyName(item.family).toLowerCase().includes(q)) return true;
      if (item.convId && item.convId.toLowerCase().includes(q)) return true;
      return false;
    });
  }, [rawFeedList, sourceFilter, searchText]);

  const visibleFeed = feedExpanded ? filteredFeed : filteredFeed.slice(0, INITIAL_FEED_LIMIT);

  // 4-cell KPI strip synced to active metric
  const statCells = useMemo(() => {
    if (!summary || summary.calls === 0) return [];
    if (metric === 'ttft') {
      const slow10Pct = summary.ttft.n > 0 ? (summary.ttft.slow10 / summary.ttft.n) * 100 : 0;
      const p50Tone = ttftToTone(summary.ttft.p50);
      const p95Tone = ttftToTone(summary.ttft.p95);
      const slowTone: Tone = slow10Pct >= 25 ? 'bad' : slow10Pct >= 10 ? 'warn' : undefined;
      return [
        { label: t.gcStatP50, value: summary.ttft.p50 !== null ? fmtSec(summary.ttft.p50) : '--', tone: p50Tone },
        { label: t.gcStatP95, value: summary.ttft.p95 !== null ? fmtSec(summary.ttft.p95) : '--', tone: p95Tone },
        { label: t.gcStatAvg, value: summary.ttft.avg !== null ? fmtSec(summary.ttft.avg) : '--' },
        {
          label: t.gcStatSlow10,
          value: `${summary.ttft.slow10}`,
          sub: summary.ttft.n > 0 ? `${slow10Pct.toFixed(0)}%` : undefined,
          tone: slowTone,
        },
      ];
    }
    if (metric === 'tps') {
      return [
        { label: t.gcStatP50, value: summary.tps.p50 !== null ? `${fmtTps(summary.tps.p50)}` : '--' },
        { label: t.gcStatAvg, value: summary.tps.avg !== null ? `${fmtTps(summary.tps.avg)}` : '--' },
        { label: t.gcStatPeak, value: summary.tps.peak !== null ? `${fmtTps(summary.tps.peak)}` : '--' },
        { label: t.gcStatSamples, value: fmtNum(summary.tps.n, lang) },
      ];
    }
    if (metric === 'cache') {
      const hitTone = cacheToTone(summary.cache.hitPct);
      const coldPct = summary.cache.promptCalls > 0 ? (summary.cache.coldCalls / summary.cache.promptCalls) * 100 : 0;
      const coldTone: Tone = coldPct >= 20 ? 'bad' : coldPct >= 10 ? 'warn' : undefined;
      return [
        { label: t.gcStatHit, value: fmtCachePct(summary.cache.hitPct), tone: hitTone },
        { label: t.gcStatCached, value: fmtNum(summary.cache.cachedInput, lang) },
        {
          label: t.gcStatCold,
          value: `${summary.cache.coldCalls}`,
          sub: summary.cache.promptCalls > 0 ? `${coldPct.toFixed(0)}%` : undefined,
          tone: coldTone,
        },
        { label: t.gcStatSaved, value: summary.cache.savedUSD > 0 ? fmtUsd(summary.cache.savedUSD) : '--', tone: summary.cache.savedUSD > 0 ? 'ok' as const : undefined },
      ];
    }
    return [
      { label: t.gcStatCalls, value: fmtNum(summary.calls, lang) },
      { label: t.gcStatConvs, value: `${summary.conversations}` },
      { label: t.gcStatSpend, value: fmtUsd(summary.costUSD) },
      { label: t.gcStatNewOut, value: fmtNum(summary.cache.newInput + summary.cache.outputTokens, lang) },
    ];
  }, [summary, metric, lang, t]);

  // SVG Chart Geometry
  const isNarrow = svgW < 340;
  const svgH = isNarrow ? 136 : 154;
  const padTop = 14;
  const padBottom = 20;
  const padRight = 10;

  const yMax = useMemo(() => {
    if (metric === 'cache') return 100;
    let rawMax = 0;
    for (const b of buckets) {
      const v = bucketMetricVal(b, metric);
      if (v !== null && v > rawMax) rawMax = v;
      if (metric === 'ttft' && b.ttftP95 !== null && b.ttftP95 > rawMax) {
        // Keep P95 visible unless it completely flattens P50 (>3.5x P50)
        const p50 = b.ttftP50 || 0;
        const capped = p50 > 0 ? Math.min(b.ttftP95, p50 * 3.5) : b.ttftP95;
        if (capped > rawMax) rawMax = capped;
      }
    }
    const floor = metric === 'ttft' ? 4 : metric === 'tps' ? 20 : 4;
    return niceMax(rawMax, floor);
  }, [buckets, metric]);

  const yTicks = useMemo(() => [yMax, yMax * 0.5, 0], [yMax]);
  const yTickLabels = useMemo(() => yTicks.map((v) => formatAxisLabel(v, metric)), [yTicks, metric]);
  const maxYChars = yTickLabels.reduce((a, b) => Math.max(a, b.length), 2);
  const padLeft = Math.max(isNarrow ? 30 : 34, Math.ceil(maxYChars * 5.8) + 8);
  const plotW = Math.max(60, svgW - padLeft - padRight);
  const chartH = Math.max(54, svgH - padTop - padBottom);
  const yBase = padTop + chartH;

  const minMs = report?.windowStartMs || (buckets.length ? buckets[0].bucketMs : 0);
  const maxMs = report?.windowEndMs || (buckets.length ? buckets[buckets.length - 1].bucketEndMs : 0);
  const spanMs = Math.max(1, maxMs - minMs);

  const toX = useCallback(
    (b: GlobalCallsBucket, idx: number) => {
      if (buckets.length <= 1) return padLeft + plotW / 2;
      const midTs = (b.bucketMs + b.bucketEndMs) / 2;
      if (spanMs > 1 && midTs >= minMs && midTs <= maxMs) {
        return padLeft + clamp((midTs - minMs) / spanMs, 0.02, 0.98) * plotW;
      }
      return padLeft + (idx / Math.max(1, buckets.length - 1)) * plotW;
    },
    [buckets.length, padLeft, plotW, spanMs, minMs, maxMs],
  );

  const toY = useCallback(
    (val: number) => padTop + chartH - clamp(yMax > 0 ? val / yMax : 0, 0, 1) * chartH,
    [padTop, chartH, yMax],
  );

  const plotPoints = useMemo(() => {
    const out: Array<{ idx: number; x: number; y: number; val: number; bucket: GlobalCallsBucket }> = [];
    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i];
      const v = bucketMetricVal(b, metric);
      if (v === null) continue;
      out.push({ idx: i, x: toX(b, i), y: toY(v), val: v, bucket: b });
    }
    return out;
  }, [buckets, metric, toX, toY]);

  const p95Points = useMemo(() => {
    if (metric !== 'ttft') return [];
    const out: Array<{ idx: number; x: number; y: number; val: number }> = [];
    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i];
      if (b.ttftP95 === null) continue;
      out.push({ idx: i, x: toX(b, i), y: toY(Math.min(b.ttftP95, yMax)), val: b.ttftP95 });
    }
    return out;
  }, [buckets, metric, toX, toY, yMax]);

  const primaryPath = useMemo(() => {
    if (metric === 'calls' || plotPoints.length < 2) return '';
    return buildMonotonePath(plotPoints, padTop, yBase);
  }, [metric, plotPoints, padTop, yBase]);

  const primaryAreaPath = useMemo(() => {
    if (!primaryPath || plotPoints.length < 2) return '';
    const first = plotPoints[0];
    const last = plotPoints[plotPoints.length - 1];
    return `${primaryPath} L ${last.x.toFixed(1)} ${yBase.toFixed(1)} L ${first.x.toFixed(1)} ${yBase.toFixed(1)} Z`;
  }, [primaryPath, plotPoints, yBase]);

  const p95Path = useMemo(() => {
    if (metric !== 'ttft' || p95Points.length < 2) return '';
    return buildMonotonePath(p95Points, padTop, yBase);
  }, [metric, p95Points, padTop, yBase]);

  const barW = useMemo(() => {
    if (metric !== 'calls' || plotPoints.length === 0) return 6;
    const maxSlots =
      windowRange === '1h'
        ? 12
        : windowRange === '6h'
          ? 24
          : windowRange === '24h'
            ? 48
            : windowRange === '7d'
              ? 28
              : 31;
    return clamp((plotW / maxSlots) * 0.72, 3.5, 16);
  }, [metric, plotPoints.length, plotW, windowRange]);

  const strokeColor =
    metric === 'ttft'
      ? 'var(--seg-out)'
      : metric === 'cache'
        ? 'var(--seg-cache)'
        : 'var(--hud-accent)';

  const xTicks = useMemo(() => {
    if (!buckets.length) return [];
    if (buckets.length === 1) {
      return [{ x: toX(buckets[0], 0), label: buckets[0].label, anchor: 'middle' as const }];
    }
    const lastIdx = buckets.length - 1;
    const firstX = toX(buckets[0], 0);
    const lastX = toX(buckets[lastIdx], lastIdx);
    if (Math.abs(lastX - firstX) < 52) {
      return [{ x: (firstX + lastX) / 2, label: buckets[lastIdx].label, anchor: 'middle' as const }];
    }
    if (Math.abs(lastX - firstX) < 110) {
      return [
        { x: firstX, label: buckets[0].label, anchor: 'start' as const },
        { x: lastX, label: buckets[lastIdx].label, anchor: 'end' as const },
      ];
    }
    const midIdx = Math.floor((buckets.length - 1) / 2);
    return [
      { x: firstX, label: buckets[0].label, anchor: 'start' as const },
      { x: toX(buckets[midIdx], midIdx), label: buckets[midIdx].label, anchor: 'middle' as const },
      { x: lastX, label: buckets[lastIdx].label, anchor: 'end' as const },
    ];
  }, [buckets, toX]);

  const safeHoveredIdx = hoveredBucketIdx !== null && hoveredBucketIdx >= 0 && hoveredBucketIdx < buckets.length
    ? hoveredBucketIdx
    : null;
  const activeReadoutBucket = safeHoveredIdx !== null
    ? buckets[safeHoveredIdx]
    : buckets.length > 0
      ? buckets[buckets.length - 1]
      : null;

  const hoveredPlotPt = safeHoveredIdx !== null
    ? plotPoints.find((p) => p.idx === safeHoveredIdx) || null
    : null;

  const handleSvgPointerMove = (e: PointerEvent) => {
    if (!boxElRef.current || plotPoints.length === 0) return;
    const rect = boxElRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * svgW;
    let best = plotPoints[0];
    let bestDist = Math.abs(best.x - svgX);
    for (let i = 1; i < plotPoints.length; i++) {
      const d = Math.abs(plotPoints[i].x - svgX);
      if (d < bestDist) {
        best = plotPoints[i];
        bestDist = d;
      }
    }
    setHoveredBucketIdx(best.idx);
  };

  const ttftSla3Y = metric === 'ttft' && yMax >= 3.2 ? toY(3) : null;
  const ttftSla10Y = metric === 'ttft' && yMax >= 10.5 ? toY(10) : null;
  const cacheTargetY = metric === 'cache' ? toY(80) : null;
  const nowMs = report?.generatedAtMs || Date.now();

  const metricLabel = (m: GlobalCallsMetric): string => {
    if (m === 'ttft') return t.tabTtft;
    if (m === 'tps') return t.tabTps;
    if (m === 'cache') return t.tabCache;
    return t.gcMetricCalls;
  };

  const renderModelTooltip = (m: GlobalCallsModelRow): string => {
    const srcParts = [`App ${m.sources.app}`];
    if (m.sources.cli > 0) srcParts.push(`CLI ${m.sources.cli}`);
    if (m.sources.ide > 0) srcParts.push(`IDE ${m.sources.ide}`);
    const medCtx = m.medianPromptTokens ? fmtNum(m.medianPromptTokens, lang) : '--';
    return isZh
      ? `${friendlyFamilyName(m.family)} (${windowRange})\n` +
        `• 调用：${m.calls} 次（${m.conversations} 会话 · ${srcParts.join(' / ')}）\n` +
        `• 首字：P50 ${m.ttftP50 !== null ? fmtSec(m.ttftP50) : '--'} · P90 ${m.ttftP90 !== null ? fmtSec(m.ttftP90) : '--'} · P95 ${m.ttftP95 !== null ? fmtSec(m.ttftP95) : '--'} · >10s ${m.slow10Count} 次\n` +
        `• 速度：P50 ${m.tpsP50 !== null ? `${fmtTps(m.tpsP50)} t/s` : '--'} · 均值 ${m.tpsAvg !== null ? `${fmtTps(m.tpsAvg)} t/s` : '--'}\n` +
        `• 缓存：${fmtCachePct(m.cacheHitPct)}（冷启动 ${m.coldCalls} 次 · 中位上下文 ${medCtx}）\n` +
        `• 费用：${fmtUsd(m.costUSD)}${m.savedUSD > 0 ? `（省 ${fmtUsd(m.savedUSD)}）` : ''}\n` +
        `点击切换筛选该模型`
      : `${friendlyFamilyName(m.family)} (${windowRange})\n` +
        `• Volume: ${m.calls} calls (${m.conversations} sessions · ${srcParts.join(' / ')})\n` +
        `• TTFT: P50 ${m.ttftP50 !== null ? fmtSec(m.ttftP50) : '--'} · P90 ${m.ttftP90 !== null ? fmtSec(m.ttftP90) : '--'} · P95 ${m.ttftP95 !== null ? fmtSec(m.ttftP95) : '--'} · >10s: ${m.slow10Count}\n` +
        `• GEN TPS: P50 ${m.tpsP50 !== null ? `${fmtTps(m.tpsP50)} t/s` : '--'} · Avg ${m.tpsAvg !== null ? `${fmtTps(m.tpsAvg)} t/s` : '--'}\n` +
        `• Cache: ${fmtCachePct(m.cacheHitPct)} (${m.coldCalls} cold starts · median ctx ${medCtx})\n` +
        `• Spend: ${fmtUsd(m.costUSD)}${m.savedUSD > 0 ? ` (saved ${fmtUsd(m.savedUSD)})` : ''}\n` +
        `Click to filter by this model`;
  };

  const renderCallTooltip = (item: GlobalCallAnomalyItem): string => {
    const dt = new Date(item.ts);
    const fullTime = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')} ${fmtClock(item.ts)}`;
    return isZh
      ? `${item.convTitle || item.convId}\n` +
        `• 时间：${fullTime} · 来源：${item.source.toUpperCase()} · 模型：${friendlyFamilyName(item.family)}\n` +
        `• 首字：${item.ttftSec !== null ? fmtSec(item.ttftSec) : '--'} · 速度：${item.genTps !== null ? `${fmtTps(item.genTps)} t/s` : '--'}\n` +
        `• 缓存：${fmtCachePct(item.cacheHitPct)}（缓存读 ${fmtNum(item.cachedInput, 'zh')} / 新输入 ${fmtNum(item.newInput, 'zh')} / 输出 ${fmtNum(item.outputTokens, 'zh')}）\n` +
        `• 费用：${fmtUsd(item.costUSD)}${item.savedUSD > 0 ? ` · 省 ${fmtUsd(item.savedUSD)}` : ''}\n` +
        `点击右侧「进会话」打开该会话明细`
      : `${item.convTitle || item.convId}\n` +
        `• Time: ${fullTime} · Source: ${item.source.toUpperCase()} · Model: ${friendlyFamilyName(item.family)}\n` +
        `• TTFT: ${item.ttftSec !== null ? fmtSec(item.ttftSec) : '--'} · GEN: ${item.genTps !== null ? `${fmtTps(item.genTps)} t/s` : '--'}\n` +
        `• Cache: ${fmtCachePct(item.cacheHitPct)} (cached ${fmtNum(item.cachedInput)} / new ${fmtNum(item.newInput)} / out ${fmtNum(item.outputTokens)})\n` +
        `• Spend: ${fmtUsd(item.costUSD)}${item.savedUSD > 0 ? ` · saved ${fmtUsd(item.savedUSD)}` : ''}\n` +
        `Click "Open" to inspect this session`;
  };

  return (
    <div className="flex flex-col gap-2.5 min-w-0">
      {/* Card 1: Global Trend Chart + KPI Strip */}
      <section className="hud-card flex flex-col gap-2 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="card-k">{t.gcTrendTitle}</span>
            {summary && summary.calls > 0 && (
              <span className="trend-count-badge inline-flex items-center px-1.5 py-px rounded-full font-hud-mono tabular-nums font-medium text-hud-muted bg-hud-fill whitespace-nowrap">
                {fmtNum(summary.calls, lang)} · {summary.conversations}
                {isZh ? '会话' : 'c'}
              </span>
            )}
            {report?.indexing && (
              <span className="inline-flex items-center px-1.5 py-px rounded-full font-hud text-[9px] text-hud-accent-ink bg-tint-accent whitespace-nowrap">
                {t.gcIndexingBadge(report.indexedCount, report.dbCount)}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <div
              className="flex items-center gap-0.5 p-[2px] rounded-full bg-hud-fill"
              role="group"
              aria-label={isZh ? '全局时间范围' : 'Global time window'}
            >
              {WINDOWS.map((w) => {
                const isActive = windowRange === w;
                return (
                  <button
                    key={w}
                    type="button"
                    onClick={() => onSelectWindow(w)}
                    className={`px-1.5 py-[1.5px] rounded-full font-hud-mono text-[9.5px] cursor-pointer transition-colors border-0 ${
                      isActive
                        ? 'bg-hud-card text-hud-fg font-semibold shadow-sm'
                        : 'bg-transparent text-hud-muted hover:text-hud-fg'
                    }`}
                  >
                    {w}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="collapse-btn"
              disabled={loading}
              aria-label={t.rtRefresh}
              data-tip={t.gcRefreshTip}
              onClick={onRefresh}
            >
              <IconRefresh size={11} className={loading ? 'animate-spin text-hud-accent-ink' : ''} />
            </button>
          </div>
        </div>

        {/* Row 2: Metric Tabs + Active Model Filter Chip */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
          <div className="metric-tabs" role="tablist" aria-label={t.gcTrendTitle}>
            {METRICS.map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={metric === m}
                className={`metric-tab${metric === m ? ' is-active' : ''}`}
                onClick={() => handleSelectMetric(m)}
              >
                {metricLabel(m)}
              </button>
            ))}
          </div>

          {activeFamily !== 'all' && (
            <button
              type="button"
              className="trend-model-pill is-active"
              data-tip={t.gcClearModelFilter}
              onClick={() => onSelectFamily('all')}
            >
              <span
                className="inline-block w-[6px] h-[6px] rounded-full shrink-0"
                style={{ backgroundColor: modelDotColor(activeFamily, 0) }}
              />
              <span className="truncate max-w-[130px]">{friendlyFamilyName(activeFamily)}</span>
              <IconX size={10} className="opacity-70 shrink-0" />
            </button>
          )}
        </div>

        {/* 4-Cell KPI Strip */}
        {statCells.length > 0 && (
          <div className="narrow-grid-2 grid grid-cols-4 gap-1.5 min-w-0">
            {statCells.map((cell) => (
              <div
                key={cell.label}
                className="trend-stat-cell rounded-[7px] px-2 py-1.5 flex flex-col gap-[1px] min-w-0"
              >
                <span className="trend-stat-label font-hud font-medium text-hud-muted truncate">
                  {cell.label}
                </span>
                <div className="flex items-baseline gap-1 min-w-0">
                  <span className={`trend-stat-val font-hud-mono font-bold tabular-nums truncate ${toneClass(cell.tone)}`}>
                    {cell.value}
                  </span>
                  {cell.sub && (
                    <span className="font-hud-mono text-[9px] text-hud-muted tabular-nums shrink-0">
                      {cell.sub}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* SVG Chart */}
        <div ref={boxRef} className="relative w-full min-w-0 select-none">
          {!report && loading ? (
            <div className="l2-well px-3 py-6 text-center font-hud text-[11px] text-hud-muted flex items-center justify-center gap-2">
              <IconRefresh size={12} className="animate-spin text-hud-accent-ink" />
              <span>{t.gcLoading}</span>
            </div>
          ) : !hasData || plotPoints.length === 0 ? (
            <div className="l2-well px-3 py-5 text-center font-hud text-[11px] text-hud-muted flex flex-col items-center gap-2">
              <span>{t.gcNoData}</span>
              {report?.suggestedWindow && (
                <button
                  type="button"
                  className="hud-btn !py-1 !px-2.5 !text-[10.5px]"
                  onClick={() => onSelectWindow(report.suggestedWindow!)}
                >
                  {isZh ? `查看近 ${report.suggestedWindow}` : `Switch to ${report.suggestedWindow}`}
                </button>
              )}
            </div>
          ) : (
            <svg
              className="trend-main-svg block w-full overflow-visible focus:outline-none focus-visible:ring-1 focus-visible:ring-hud-accent rounded-sm"
              style={{ height: `${svgH}px` }}
              viewBox={`0 0 ${svgW} ${svgH}`}
              tabIndex={0}
              role="img"
              aria-label={t.gcTrendTitle}
              onPointerMove={handleSvgPointerMove}
              onPointerLeave={() => setHoveredBucketIdx(null)}
              onKeyDown={(e) => {
                if (!plotPoints.length) return;
                const pos = safeHoveredIdx === null
                  ? -1
                  : plotPoints.findIndex((p) => p.idx === safeHoveredIdx);
                if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  const next = pos < 0 ? 0 : Math.min(plotPoints.length - 1, pos + 1);
                  setHoveredBucketIdx(plotPoints[next].idx);
                } else if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  const prev = pos < 0 ? plotPoints.length - 1 : Math.max(0, pos - 1);
                  setHoveredBucketIdx(plotPoints[prev].idx);
                } else if (e.key === 'Escape') {
                  setHoveredBucketIdx(null);
                }
              }}
            >
              <defs>
                <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color={strokeColor} stop-opacity="0.24" />
                  <stop offset="100%" stop-color={strokeColor} stop-opacity="0.01" />
                </linearGradient>
              </defs>

              {/* Y gridlines & labels */}
              {yTicks.map((tv, gi) => {
                const gy = toY(tv);
                return (
                  <g key={`gc-y-${gi}`}>
                    <line
                      x1={padLeft}
                      y1={gy.toFixed(1)}
                      x2={(padLeft + plotW).toFixed(1)}
                      y2={gy.toFixed(1)}
                      stroke="var(--hud-fg)"
                      stroke-width="1"
                      stroke-dasharray={gi === 2 ? undefined : '2 3'}
                      opacity={gi === 2 ? 0.14 : 0.07}
                    />
                    <text
                      x={(padLeft - 6).toFixed(1)}
                      y={(gy + 3).toFixed(1)}
                      text-anchor="end"
                      className="trend-axis-label"
                    >
                      {yTickLabels[gi]}
                    </text>
                  </g>
                );
              })}

              {/* Reference SLA lines */}
              {ttftSla3Y !== null && (
                <g>
                  <line
                    x1={padLeft}
                    y1={ttftSla3Y.toFixed(1)}
                    x2={(padLeft + plotW).toFixed(1)}
                    y2={ttftSla3Y.toFixed(1)}
                    stroke="var(--hud-warn)"
                    stroke-width="1"
                    stroke-dasharray="3 3"
                    opacity="0.45"
                  />
                  <text
                    x={(padLeft + plotW - 2).toFixed(1)}
                    y={(ttftSla3Y - 2.5).toFixed(1)}
                    text-anchor="end"
                    className="trend-ref-label"
                    fill="var(--hud-warn)"
                    opacity="0.85"
                  >
                    3s
                  </text>
                </g>
              )}
              {ttftSla10Y !== null && (
                <g>
                  <line
                    x1={padLeft}
                    y1={ttftSla10Y.toFixed(1)}
                    x2={(padLeft + plotW).toFixed(1)}
                    y2={ttftSla10Y.toFixed(1)}
                    stroke="var(--hud-bad)"
                    stroke-width="1"
                    stroke-dasharray="3 3"
                    opacity="0.42"
                  />
                  <text
                    x={(padLeft + plotW - 2).toFixed(1)}
                    y={(ttftSla10Y - 2.5).toFixed(1)}
                    text-anchor="end"
                    className="trend-ref-label"
                    fill="var(--hud-bad)"
                    opacity="0.85"
                  >
                    10s
                  </text>
                </g>
              )}
              {cacheTargetY !== null && (
                <g>
                  <line
                    x1={padLeft}
                    y1={cacheTargetY.toFixed(1)}
                    x2={(padLeft + plotW).toFixed(1)}
                    y2={cacheTargetY.toFixed(1)}
                    stroke="var(--hud-ok)"
                    stroke-width="1"
                    stroke-dasharray="3 3"
                    opacity="0.45"
                  />
                  <text
                    x={(padLeft + plotW - 2).toFixed(1)}
                    y={(cacheTargetY - 2.5).toFixed(1)}
                    text-anchor="end"
                    className="trend-ref-label"
                    fill="var(--hud-ok)"
                    opacity="0.85"
                  >
                    80%
                  </text>
                </g>
              )}

              {/* Data Series */}
              {metric === 'calls' ? (
                <g>
                  {plotPoints.map((pt) => {
                    const isHov = safeHoveredIdx === pt.idx;
                    const h = Math.max(2, yBase - pt.y);
                    return (
                      <rect
                        key={`gc-bar-${pt.bucket.bucketMs}`}
                        x={(pt.x - barW / 2).toFixed(1)}
                        y={(yBase - h).toFixed(1)}
                        width={barW.toFixed(1)}
                        height={h.toFixed(1)}
                        rx="2"
                        fill={strokeColor}
                        opacity={isHov ? 1 : 0.78}
                      />
                    );
                  })}
                </g>
              ) : (
                <g>
                  {primaryAreaPath && <path d={primaryAreaPath} fill={`url(#${gradId})`} />}
                  {p95Path && (
                    <path
                      d={p95Path}
                      fill="none"
                      stroke="var(--hud-bad)"
                      stroke-width="1.2"
                      stroke-dasharray="3 2.5"
                      stroke-linecap="round"
                      opacity="0.55"
                    />
                  )}
                  {primaryPath && (
                    <path
                      d={primaryPath}
                      fill="none"
                      stroke={strokeColor}
                      stroke-width="1.9"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  )}
                  {plotPoints.map((pt, pi) => {
                    const isHov = safeHoveredIdx === pt.idx;
                    const isLast = pi === plotPoints.length - 1;
                    const dotColor =
                      metric === 'ttft'
                        ? ttftTier(pt.val) === 'slow'
                          ? 'var(--hud-bad)'
                          : ttftTier(pt.val) === 'mid'
                            ? 'var(--hud-warn)'
                            : 'var(--hud-ok)'
                        : metric === 'cache' && pt.val < 60
                          ? 'var(--hud-bad)'
                          : strokeColor;
                    const showDot = isHov || isLast || plotPoints.length <= 28 || (metric === 'cache' && pt.val < 60);
                    if (!showDot) return null;
                    return (
                      <circle
                        key={`gc-pt-${pt.bucket.bucketMs}`}
                        cx={pt.x.toFixed(1)}
                        cy={pt.y.toFixed(1)}
                        r={isHov ? '4.2' : isLast ? '3.1' : '2.2'}
                        fill={dotColor}
                        stroke="var(--hud-card)"
                        stroke-width="1.1"
                      />
                    );
                  })}
                </g>
              )}

              {/* X-axis ticks */}
              {xTicks.map((tk, ti) => (
                <text
                  key={`gc-xt-${ti}`}
                  x={tk.x.toFixed(1)}
                  y={(svgH - 4).toFixed(1)}
                  text-anchor={tk.anchor}
                  className="trend-axis-label"
                >
                  {tk.label}
                </text>
              ))}

              {/* Hover crosshair */}
              {hoveredPlotPt && (
                <line
                  className="trend-crosshair-line"
                  x1={hoveredPlotPt.x.toFixed(1)}
                  y1={padTop}
                  x2={hoveredPlotPt.x.toFixed(1)}
                  y2={yBase.toFixed(1)}
                />
              )}
            </svg>
          )}
        </div>

        {/* Fixed bottom readout strip */}
        {activeReadoutBucket && (
          <div className="l2-well px-2 py-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-hud-mono text-[10px] tabular-nums">
            <span className="text-[9.5px] font-semibold text-hud-muted shrink-0">
              {activeReadoutBucket.label}
            </span>
            <span className="text-hud-fg font-semibold">
              {activeReadoutBucket.calls}
              {isZh ? '次' : 'c'}
            </span>
            {activeReadoutBucket.ttftP50 !== null && (
              <span className="inline-flex items-center gap-1">
                <span className="font-hud text-[9.5px] text-hud-muted">TTFT</span>
                <span className={`font-semibold ${toneClass(ttftToTone(activeReadoutBucket.ttftP50))}`}>
                  {fmtSec(activeReadoutBucket.ttftP50)}
                </span>
                {activeReadoutBucket.ttftP95 !== null && (
                  <span className="text-[9px] text-hud-muted">
                    / P95 {fmtSec(activeReadoutBucket.ttftP95)}
                  </span>
                )}
              </span>
            )}
            {activeReadoutBucket.tpsP50 !== null && (
              <span className="inline-flex items-center gap-1">
                <span className="font-hud text-[9.5px] text-hud-muted">GEN</span>
                <span className="font-semibold text-hud-fg">{fmtTps(activeReadoutBucket.tpsP50)} t/s</span>
              </span>
            )}
            {activeReadoutBucket.cacheHitPct !== null && (
              <span className="inline-flex items-center gap-1">
                <span className="font-hud text-[9.5px] text-hud-muted">{t.tabCache}</span>
                <span className={`font-semibold ${toneClass(cacheToTone(activeReadoutBucket.cacheHitPct))}`}>
                  {fmtCachePct(activeReadoutBucket.cacheHitPct)}
                </span>
              </span>
            )}
            {activeReadoutBucket.costUSD > 0 && (
              <span className="text-hud-muted ml-auto">{fmtUsd(activeReadoutBucket.costUSD)}</span>
            )}
          </div>
        )}
      </section>

      {/* Card 2: Cross-Session All-Model Comparison Table */}
      {models.length > 0 && (
        <section className="hud-card flex flex-col gap-2 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="card-k">{t.gcModelsTitle}</span>
              <span className="micro-badge">{models.length}</span>
            </div>
            {activeFamily !== 'all' ? (
              <button
                type="button"
                className="filter-chip is-active"
                onClick={() => onSelectFamily('all')}
              >
                {t.gcAllModels}
              </button>
            ) : (
              <span className="font-hud text-[9.5px] text-hud-muted truncate">{t.gcModelsHint}</span>
            )}
          </div>

          <div className="l2-well px-2 py-1.5 flex flex-col gap-0.5 min-w-0">
            <div className="global-models-grid text-[9px] font-hud font-semibold uppercase tracking-[0.03em] text-hud-muted px-1 pb-1 border-b border-hud-hairline">
              <span>{t.gcColModel}</span>
              <span className="text-right">{t.gcColCalls}</span>
              <span className="text-right">{t.gcColTtft}</span>
              <span className="text-right global-models-hide-xxs">{t.gcColTps}</span>
              <span className="text-right">{t.gcColCache}</span>
              <span className="text-right global-models-hide-xs">{t.gcColCost}</span>
            </div>

            {models.map((m, idx) => {
              const isSelected = activeFamily === m.family;
              const ttftCls = m.ttftP50 !== null ? toneClass(ttftToTone(m.ttftP50)) : 'text-hud-muted';
              const cacheCls = m.cacheHitPct !== null ? toneClass(cacheToTone(m.cacheHitPct)) : 'text-hud-muted';
              const dotColor = modelDotColor(m.family, idx);
              return (
                <button
                  key={m.family}
                  type="button"
                  onClick={() => onSelectFamily(isSelected ? 'all' : m.family)}
                  data-tip={renderModelTooltip(m)}
                  className={`global-models-grid w-full text-left border rounded-md px-1 py-[4px] cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-tint-accent border-tint-accent-border'
                      : 'bg-transparent border-transparent hover:bg-hud-fill/75'
                  }`}
                >
                  <span className="flex items-center gap-1.5 min-w-0 font-hud text-[10.5px]">
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: dotColor }}
                    />
                    <span className={`truncate ${isSelected ? 'font-semibold text-hud-fg' : 'text-hud-fg/90'}`}>
                      {shortFamilyLabel(m.family)}
                    </span>
                  </span>
                  <span className="text-right text-hud-fg/90">{fmtCompactCount(m.calls)}</span>
                  <span className={`text-right font-semibold ${ttftCls}`}>
                    {m.ttftP50 !== null ? fmtSec(m.ttftP50) : '--'}
                  </span>
                  <span className="text-right text-hud-fg/90 global-models-hide-xxs">
                    {m.tpsP50 !== null ? fmtTps(m.tpsP50) : '--'}
                  </span>
                  <span className={`text-right font-medium ${cacheCls}`}>
                    {m.cacheHitPct !== null ? `${Math.round(m.cacheHitPct)}%` : '--'}
                  </span>
                  <span className="text-right text-hud-muted global-models-hide-xs">
                    {fmtUsd(m.costUSD)}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Card 3: Global Slow TTFT / Cold Start / Recent Feed */}
      <section className="hud-card flex flex-col gap-2 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
          <span className="card-k">{t.gcFeedTitle}</span>
          <div className="metric-tabs" role="tablist" aria-label={t.gcFeedTitle}>
            {(
              [
                ['slowest', t.gcFeedSlowest, report?.anomalies?.slowest?.length || 0],
                ['coldest', t.gcFeedColdest, report?.anomalies?.coldest?.length || 0],
                ['recent', t.gcFeedRecent, report?.anomalies?.recent?.length || 0],
              ] as const
            ).map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={feedMode === key}
                className={`metric-tab${feedMode === key ? ' is-active' : ''}`}
                onClick={() => {
                  setFeedMode(key);
                  setFeedExpanded(false);
                }}
              >
                {label}
                {count > 0 ? ` (${count})` : ''}
              </button>
            ))}
          </div>
        </div>

        {/* Search + Optional Source Filter */}
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <div className="relative flex-1 min-w-[140px]">
            <IconSearch
              size={11}
              className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-hud-muted opacity-75"
            />
            <input
              id="global-call-search"
              type="text"
              value={searchText}
              onInput={(e) => setSearchText((e.currentTarget as HTMLInputElement).value)}
              placeholder={t.gcFeedSearchPlaceholder}
              className="w-full pl-6 pr-6 py-[4px] rounded-md bg-hud-surface-2 border border-hud-hairline text-[11px] font-hud text-hud-fg placeholder:text-hud-muted/70 focus:outline-none focus:border-hud-accent"
            />
            {searchText && (
              <button
                type="button"
                aria-label={isZh ? '清空搜索' : 'Clear search'}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 bg-transparent border-0 p-0.5 text-hud-muted hover:text-hud-fg cursor-pointer"
                onClick={() => setSearchText('')}
              >
                <IconX size={11} />
              </button>
            )}
          </div>

          {hasCliCalls && (
            <div className="inline-flex items-center gap-0.5 p-[2px] rounded-md bg-hud-tab-track border border-hud-hairline shrink-0">
              {(['all', 'app', 'cli'] as const).map((src) => (
                <button
                  key={src}
                  type="button"
                  onClick={() => setSourceFilter(src)}
                  className={`px-1.5 py-[2px] rounded font-hud text-[9.5px] cursor-pointer border-0 transition-colors ${
                    sourceFilter === src
                      ? 'bg-hud-tab-active-bg text-hud-fg font-semibold'
                      : 'bg-transparent text-hud-muted hover:text-hud-fg'
                  }`}
                >
                  {src === 'all' ? t.gcSourceAll : src.toUpperCase()}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Feed Rows */}
        {visibleFeed.length === 0 ? (
          <div className="l2-well px-3 py-4 text-center font-hud text-[11px] text-hud-muted">
            {t.gcFeedEmpty}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5 min-w-0">
            {visibleFeed.map((item, idx) => {
              const ttftTone = ttftToTone(item.ttftSec);
              const cacheTone = cacheToTone(item.cacheHitPct);
              const title = item.convTitle || (item.convId ? `${item.convId.slice(0, 8)}…` : '--');
              return (
                <div
                  key={`${item.convId}-${item.ts}-${idx}`}
                  className="history-row cursor-default"
                  data-tip={renderCallTooltip(item)}
                >
                  <div className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1 min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-hud-mono text-[10px] text-hud-muted tabular-nums shrink-0">
                        {fmtShortTs(item.ts, nowMs)}
                      </span>
                      <span className="history-model">{shortFamilyLabel(item.family)}</span>
                      {item.source === 'cli' && (
                        <span className="row-micro-pill text-hud-accent-ink bg-tint-accent">CLI</span>
                      )}
                      {item.isCold && (
                        <span className="row-micro-pill text-hud-warn bg-tint-warn">{t.gcColdBadge}</span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 font-hud-mono text-[10.5px] tabular-nums shrink-0">
                      {item.ttftSec !== null && (
                        <span className={`font-semibold ${toneClass(ttftTone)}`}>
                          {fmtSec(item.ttftSec)}
                        </span>
                      )}
                      {item.cacheHitPct !== null && (
                        <span className={`font-medium ${toneClass(cacheTone)}`}>
                          {fmtCachePct(item.cacheHitPct)}
                        </span>
                      )}
                      {item.totalPromptTokens > 0 && (
                        <span className="text-[9.5px] text-hud-muted">
                          {fmtNum(item.totalPromptTokens, lang)}
                        </span>
                      )}
                      {item.costUSD > 0 && (
                        <span className="text-[9.5px] text-hud-muted">{fmtUsd(item.costUSD)}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <span className="font-hud text-[10.5px] text-hud-muted truncate min-w-0">
                      {title}
                    </span>
                    {item.convId && (
                      <button
                        type="button"
                        className="inline-flex items-center gap-0.5 px-1.5 py-[1px] rounded bg-hud-card border border-hud-hairline font-hud text-[9.5px] font-medium text-hud-accent-ink hover:border-hud-accent cursor-pointer shrink-0 transition-colors"
                        onClick={() => onOpenConversation(item.convId)}
                      >
                        <span>{t.gcJumpSession}</span>
                        <IconArrowRight size={9} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}

            {!feedExpanded && filteredFeed.length > INITIAL_FEED_LIMIT && (
              <button
                type="button"
                className="hud-btn w-full justify-center !py-1.5 !text-[10.5px]"
                onClick={() => setFeedExpanded(true)}
              >
                {t.gcShowMore(visibleFeed.length, filteredFeed.length)}
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

export const GlobalCallsView = memo(GlobalCallsViewImpl);
