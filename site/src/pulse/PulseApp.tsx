import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { IconArrowUpRight, IconGitHub } from '../components/Icons';
import { BrandLogo } from '../components/Navbar';
import { SegmentedControl, type SegmentedOption } from '../components/SegmentedControl';
import { ThemePicker } from '../components/ThemePicker';
import { detectInitialLocale, saveLocale, type Locale } from '../i18n/content';
import {
  applyAgyThemeToDocument,
  getInitialContrast,
  getInitialThemeId,
  getThemeById,
  saveContrast,
  saveThemeId,
  type ContrastMode,
} from '../themes/agyThemes';
import {
  fetchLiveGeminiPulse,
  formatAgeText,
  GEMINI_SPECS,
  getSavedFeedUrl,
  isPulseStale,
  loadCachedPulse,
  sanitizeGcpIncidentUrl,
  saveFeedUrl,
  type PulseDashboardData,
  type PulseModelData,
} from './pulseApi';
import { PulseChart, type PulseChartMetric, type PulseRange } from './PulseChart';
import { computePulseInsights } from './pulseInsights';
import { PulseInsightsStrip, PulseModelSelector } from './PulseScorecards';
import { PulseUnifiedTable } from './PulseTables';

const RANGES: readonly PulseRange[] = ['2h', '6h', '24h', '7d'];

export function PulseApp() {
  const [themeId, setThemeId] = useState<string>(() => getInitialThemeId());
  const [contrast, setContrast] = useState<ContrastMode>(() => getInitialContrast());
  const [locale, setLocale] = useState<Locale>(() => detectInitialLocale());
  const isZh = locale === 'zh';

  const [feedUrl, setFeedUrl] = useState<string>(() => getSavedFeedUrl());
  const [feedDraft, setFeedDraft] = useState<string>(() => getSavedFeedUrl());
  const [feedOpen, setFeedOpen] = useState<boolean>(false);

  const [data, setData] = useState<PulseDashboardData | null>(() => loadCachedPulse());
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [metric, setMetric] = useState<PulseChartMetric>('ttft');
  const [range, setRange] = useState<PulseRange>('24h');
  const [showVercel, setShowVercel] = useState<boolean>(false);
  const [splitProviders, setSplitProviders] = useState<boolean>(false);
  const [selectedFamilies, setSelectedFamilies] = useState<string[]>([
    'gemini-4-neon',
    'gemini-4-hydrogen',
    'gemini-3.8-flash',
  ]);
  const [expandedFamily, setExpandedFamily] = useState<string | null>('gemini-4-neon');

  const activeTheme = getThemeById(themeId);

  useEffect(() => {
    applyAgyThemeToDocument(activeTheme, contrast);
  }, [activeTheme, contrast]);
  useEffect(() => {
    saveThemeId(themeId);
  }, [themeId]);
  useEffect(() => {
    saveContrast(contrast);
  }, [contrast]);
  useEffect(() => {
    document.documentElement.lang = isZh ? 'zh-CN' : 'en';
    document.title = isZh ? 'Gemini 大盘 — AGY-HUD 全球监控' : 'Gemini Pulse — AGY-HUD Live Global Telemetry';
    saveLocale(locale);
  }, [locale, isZh]);

  const reqSeqRef = useRef(0);
  const fetchedAtRef = useRef(data?.fetchedAtMs || 0);
  fetchedAtRef.current = data?.fetchedAtMs || 0;
  const isZhRef = useRef(isZh);
  isZhRef.current = isZh;

  const loadData = useCallback(async (urlOverride?: string) => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const next = await fetchLiveGeminiPulse(urlOverride !== undefined ? urlOverride : feedUrl);
      if (seq === reqSeqRef.current) {
        setData(next);
        setNowTick(Date.now());
      }
    } catch (err: any) {
      if (seq === reqSeqRef.current) {
        setError(err?.message || (isZhRef.current ? '网络请求失败' : 'Network request failed'));
      }
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [feedUrl]);

  useEffect(() => {
    void loadData();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadData();
    }, 5 * 60_000);
    const clockTimer = window.setInterval(() => {
      if (!document.hidden) setNowTick(Date.now());
    }, 30_000);
    const onVisible = () => {
      if (!document.hidden) {
        setNowTick(Date.now());
        if (Date.now() - fetchedAtRef.current > 5 * 60_000) {
          void loadData();
        }
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(clockTimer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadData]);

  const models = data?.models || [];
  const incidents = data?.incidents || [];
  const stale = Boolean(data?.fetchedAtMs && isPulseStale(data.fetchedAtMs, nowTick));
  const hasVercel = models.some((m) => Boolean(m.sources?.vercel));

  const maxIntradayPts = useMemo(
    () => models.reduce((acc, m) => Math.max(acc, m.series.intraday30m.length), 0),
    [models],
  );
  const effectiveIsIntraday = metric !== 'e2e' && range !== '7d' && maxIntradayPts >= 2;

  const insights = useMemo(() => computePulseInsights(models), [models]);

  const singleModel: PulseModelData | null =
    selectedFamilies.length === 1 ? models.find((m) => m.family === selectedFamilies[0]) || null : null;

  // Fix: never show provider split on intraday uptime where byProvider isn't plotted
  const canSplitProviders = useMemo(() => {
    if (!singleModel) return false;
    if (effectiveIsIntraday) {
      if (metric === 'uptime') return false;
      const provs = new Set<string>();
      for (const b of singleModel.series.intraday30m) {
        for (const k of Object.keys(b.byProvider || {})) provs.add(k);
      }
      return provs.size >= 2;
    }
    const arr =
      metric === 'ttft'
        ? singleModel.series.ttft7d
        : metric === 'e2e'
          ? singleModel.series.e2e7d
          : metric === 'tps'
            ? singleModel.series.tps7d
            : metric === 'cache'
              ? singleModel.series.cache7d
              : singleModel.series.uptime7d;
    const provs = new Set<string>();
    for (const pt of arr) {
      for (const k of Object.keys(pt.byProvider || {})) provs.add(k);
    }
    return provs.size >= 2;
  }, [singleModel, effectiveIsIntraday, metric]);

  const hasVercelForView = useMemo(() => {
    if (metric !== 'ttft' && metric !== 'uptime') return false;
    const selected = models.filter((m) => selectedFamilies.includes(m.family));
    if (effectiveIsIntraday) {
      return selected.some((m) => {
        let count = 0;
        for (const pt of m.series.intraday30m) {
          const v = metric === 'ttft' ? pt.vercelTtftSec : (pt.vercelUptime15mPct ?? pt.vercelUptime1hPct);
          if (typeof v === 'number' && Number.isFinite(v) && (metric === 'uptime' ? v >= 0 : v > 0)) count += 1;
        }
        return count >= 2;
      });
    }
    return selected.some((m) => {
      const arr = metric === 'ttft' ? m.series.vercelTtft7d : m.series.vercelUptime7d;
      return Array.isArray(arr) && arr.length >= 2;
    });
  }, [models, selectedFamilies, effectiveIsIntraday, metric]);

  const canShowVercelOnChart =
    !splitProviders && (metric === 'ttft' || metric === 'uptime') && hasVercelForView;

  const vercelButtonLabel = !effectiveIsIntraday
    ? '+ Vercel 7d'
    : metric === 'uptime'
      ? '+ Vercel 15m'
      : range === '2h'
        ? isZh ? '+ Vercel 1h参考' : '+ Vercel 1h ref'
        : isZh ? '+ Vercel 1h桶' : '+ Vercel 1h';

  const vercelLegendLabel = !effectiveIsIntraday
    ? isZh ? 'Vercel AI (7d 日均)' : 'Vercel AI (7d daily)'
    : metric === 'uptime'
      ? isZh ? 'Vercel AI (15m 可用率)' : 'Vercel AI (15m uptime)'
      : range === '2h'
        ? isZh ? 'Vercel AI (1h 整点参考线)' : 'Vercel AI (1h ref line)'
        : isZh ? 'Vercel AI (1h 整点阶梯)' : 'Vercel AI (1h hourly step)';

  const vercelDisabledReason = splitProviders
    ? isZh ? '按线路拆解模式下不叠加 Vercel 曲线' : 'Disabled while splitting OpenRouter providers'
    : metric === 'tps'
      ? isZh ? 'Vercel 与 OpenRouter 吐字速率口径不同，不在同轴对比 TPS' : 'Vercel TPS uses a different throughput metric; omitted on TPS'
      : metric === 'cache'
        ? isZh ? 'Vercel AI Gateway 不提供缓存命中率指标' : 'Vercel AI Gateway does not expose cache hit %'
        : metric === 'e2e'
          ? isZh ? 'Vercel AI Gateway 不提供 E2E 延迟指标' : 'Vercel AI Gateway does not expose E2E latency'
          : !effectiveIsIntraday
            ? isZh ? '当前所选模型暂无 Vercel 7d 日线数据（等待 Worker 同步）' : 'No Vercel 7d daily series cached for selected models yet'
            : isZh ? '当前窗口尚未采集到 Vercel 旁证数据' : 'No Vercel data captured in this window yet';

  const overallStatus = useMemo<'ok' | 'degraded' | 'outage' | 'loading'>(() => {
    if (!models.length && loading) return 'loading';
    if (incidents.some((i) => i.severity === 'high' || /OUTAGE/i.test(i.impact)) || models.some((m) => m.status === 'outage')) {
      return 'outage';
    }
    if (incidents.length > 0 || models.some((m) => m.status === 'degraded')) return 'degraded';
    return 'ok';
  }, [models, incidents, loading]);

  const toggleFamily = (fam: string) => {
    setSelectedFamilies((prev) => {
      const next = prev.includes(fam) ? (prev.length > 1 ? prev.filter((x) => x !== fam) : prev) : [...prev, fam];
      if (next.length !== 1) setSplitProviders(false);
      return next;
    });
  };

  const handleSaveFeed = (e: Event) => {
    e.preventDefault();
    const clean = feedDraft.trim().replace(/\/+$/, '');
    const unchanged = clean === feedUrl;
    saveFeedUrl(clean);
    setFeedUrl(clean);
    setFeedOpen(false);
    if (unchanged) void loadData(clean);
  };

  const statusColor =
    overallStatus === 'outage'
      ? 'var(--seg-bad)'
      : overallStatus === 'degraded'
        ? 'var(--seg-out)'
        : overallStatus === 'loading'
          ? 'var(--faint)'
          : 'var(--seg-cache)';

  return (
    <div class="site-ambient min-h-screen text-[var(--fg)]">
      {/* Unified Site Navbar */}
      <header class="glass-nav sticky top-0 z-50">
        <div class="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <div class="flex items-center gap-4">
            <a
              href="../"
              class="flex items-center gap-2 text-[var(--fg)] no-underline transition-opacity hover:opacity-85"
            >
              <span class="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)]">
                <BrandLogo size={16} />
              </span>
              <span class="text-[14px] font-semibold tracking-tight">AGY-HUD</span>
            </a>

            <nav aria-label="Pulse navigation" class="hidden items-center gap-1 md:flex">
              <a
                href="../#overview"
                class="rounded-md px-2.5 py-1.5 text-[13px] font-medium text-[var(--muted)] no-underline transition-colors hover:text-[var(--fg)]"
              >
                {isZh ? '插件功能' : 'Features'}
              </a>
              <span class="inline-flex items-center gap-1.5 rounded-md bg-[var(--surface)] px-2.5 py-1.5 text-[13px] font-semibold text-[var(--fg)]">
                <span class="h-1.5 w-1.5 rounded-full" style={{ background: statusColor }} />
                <span>{isZh ? 'Gemini 大盘' : 'Gemini Pulse'}</span>
              </span>
              <a
                href={
                  isZh
                    ? 'https://github.com/skywalker512/agy-hud/blob/main/docs/GUIDE.zh-CN.md'
                    : 'https://github.com/skywalker512/agy-hud/blob/main/docs/GUIDE.md'
                }
                target="_blank"
                rel="noopener noreferrer"
                class="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-[13px] font-medium text-[var(--muted)] no-underline transition-colors hover:text-[var(--fg)]"
              >
                <span>{isZh ? '文档' : 'Docs'}</span>
                <IconArrowUpRight size={12} class="text-[var(--faint)]" />
              </a>
            </nav>
          </div>

          <div class="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              class="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 font-mono text-[11.5px] text-[var(--muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--fg)] disabled:opacity-50"
              title={isZh ? '立即刷新大盘数据' : 'Refresh Pulse now'}
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
                class={loading ? 'animate-spin' : ''}
              >
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <path d="M21 3v6h-6" />
              </svg>
              <span class="hidden sm:inline">
                {loading ? (isZh ? '同步中' : 'Sync') : formatAgeText(data?.fetchedAtMs || 0, isZh, nowTick)}
              </span>
            </button>

            <ThemePicker
              locale={locale}
              activeTheme={activeTheme}
              contrast={contrast}
              onSelectTheme={setThemeId}
              onSelectContrast={setContrast}
            />

            <button
              type="button"
              onClick={() => setLocale((l) => (l === 'en' ? 'zh' : 'en'))}
              class="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[11.5px] font-medium text-[var(--muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--fg)]"
            >
              <span class={locale === 'en' ? 'font-semibold text-[var(--fg)]' : ''}>EN</span>
              <span class="text-[var(--faint)]">/</span>
              <span class={locale === 'zh' ? 'font-semibold text-[var(--fg)]' : ''}>中文</span>
            </button>

            <a
              href="../#install"
              class="hidden h-8 items-center rounded-md bg-[var(--accent)] px-3 text-[12px] font-semibold text-[var(--accent-fg)] no-underline transition-opacity hover:opacity-90 sm:inline-flex"
            >
              {isZh ? '安装插件' : 'Install'}
            </a>
          </div>
        </div>
      </header>

      <main class="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        {/* Compact 1-Line Status & Dual-Source Bar */}
        <section class="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 class="display-heading text-[24px] font-bold tracking-tight text-[var(--fg)] sm:text-[28px]">
              {isZh ? 'Gemini 大盘' : 'Gemini Pulse'}
            </h1>
            <p class="mt-0.5 text-[13px] text-[var(--muted)]">
              {isZh
                ? '以 OpenRouter (30m) 为主口径，Vercel AI Gateway (1h) 为旁证，均为第三方网关对 Google 上游的公开观测'
                : 'OpenRouter (30m) primary baseline + Vercel AI Gateway (1h) cross-check — public third-party gateway telemetry'}
            </p>
          </div>

          <div
            class="flex flex-wrap items-center gap-2.5 rounded-xl border px-3.5 py-2"
            style={{
              borderColor:
                overallStatus === 'outage'
                  ? 'var(--tint-bad-border)'
                  : overallStatus === 'degraded' || stale
                    ? 'var(--tint-out-border)'
                    : 'var(--border-strong)',
              background:
                overallStatus === 'outage'
                  ? 'var(--tint-bad)'
                  : overallStatus === 'degraded' || stale
                    ? 'var(--tint-out)'
                    : 'var(--surface)',
            }}
          >
            <span class="h-2 w-2 shrink-0 rounded-full" style={{ background: statusColor }} />
            <span class="text-[12.5px] font-semibold text-[var(--fg)]">
              {overallStatus === 'outage'
                ? isZh ? 'Gemini / Vertex 严重故障' : 'Gemini / Vertex Outage'
                : overallStatus === 'degraded'
                  ? isZh ? '部分线路延迟偏高或降级' : 'Partial Degradation'
                  : overallStatus === 'loading'
                    ? isZh ? '正在探测全球节点…' : 'Probing global nodes…'
                    : isZh ? '全线正常' : 'All Systems Operational'}
            </span>
            <span class="text-[var(--faint)]">·</span>
            <span class="font-mono text-[11px] text-[var(--muted)]">
              OpenRouter{hasVercel ? ' + Vercel' : ''} · {formatAgeText(data?.fetchedAtMs || 0, isZh, nowTick)}
            </span>
            {stale && (
              <span
                class="rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold"
                style={{ background: 'var(--tint-out)', color: 'var(--seg-out)' }}
              >
                {isZh ? '快照偏旧' : 'Stale'}
              </span>
            )}
          </div>
        </section>

        {/* Active GCP Incidents Alert List */}
        {incidents.length > 0 && (
          <section class="mb-5 flex flex-col gap-2">
            {incidents.map((inc) => (
              <a
                key={inc.id}
                href={sanitizeGcpIncidentUrl(inc.url)}
                target="_blank"
                rel="noopener noreferrer"
                class="flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-[var(--fg)] no-underline transition-colors"
                style={{ borderColor: 'var(--tint-out-border)', background: 'var(--tint-out)' }}
              >
                <div class="min-w-0">
                  <div class="flex items-center gap-2 text-[12.5px] font-semibold">
                    <span
                      class="rounded px-1.5 py-0.5 font-mono text-[10.5px] uppercase"
                      style={{ background: 'var(--surface)', color: 'var(--seg-out)' }}
                    >
                      {inc.severity}
                    </span>
                    <span>{inc.service}</span>
                  </div>
                  <p class="mt-1 text-[12.5px] text-[var(--muted)]">{inc.summary}</p>
                </div>
                <IconArrowUpRight size={14} class="mt-0.5 shrink-0 text-[var(--muted)]" />
              </a>
            ))}
          </section>
        )}

        {/* Hero Workbench: Unified Time Range (2h · 6h · 24h · 7d) + Explicit + Vercel 1h + 5-Row Selector */}
        <section class="mb-6 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
            <SegmentedControl<PulseChartMetric>
              ariaLabel={isZh ? '监控指标' : 'Telemetry metric'}
              options={[
                { value: 'ttft', label: isZh ? 'TTFT 首字' : 'TTFT' },
                { value: 'e2e', label: isZh ? 'E2E 总耗' : 'E2E' },
                { value: 'tps', label: isZh ? 'TPS 速度' : 'TPS' },
                { value: 'cache', label: isZh ? '缓存命中' : 'Cache %' },
                { value: 'uptime', label: isZh ? '可用率' : 'Uptime' },
              ]}
              value={metric}
              onChange={setMetric}
              class="flex-wrap gap-0.5 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-1"
              indicatorClass="rounded-lg bg-[var(--surface)] shadow-xs ring-1 ring-[var(--border)]"
              buttonClass="rounded-lg px-3 py-1.5 text-[12px] font-medium text-[var(--muted)] hover:text-[var(--fg)] data-[active=true]:text-[var(--fg)]"
            />

            <div class="flex flex-wrap items-center gap-2">
              {/* Unified single range control: 2h · 6h · 24h · 7d */}
              <SegmentedControl<PulseRange>
                ariaLabel={isZh ? '时间范围' : 'Time range'}
                options={RANGES.map((r): SegmentedOption<PulseRange> => {
                  const disabled = metric === 'e2e' && r !== '7d';
                  return {
                    value: r,
                    label: r,
                    disabled,
                    title: disabled
                      ? isZh ? 'E2E 延迟仅 OpenRouter 提供 7 天日线' : 'E2E latency is 7d daily only'
                      : r === '7d'
                        ? isZh ? 'OpenRouter 7 天日均 P50' : 'OpenRouter 7d daily P50'
                        : isZh ? `近 ${r}（30m 滚动窗口，每 5m 采样）` : `Last ${r} (30m rolling, 5m samples)`,
                  };
                })}
                value={metric === 'e2e' ? '7d' : range}
                onChange={setRange}
                class="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-0.5 font-mono text-[11px]"
                indicatorClass="rounded-md bg-[var(--surface)] shadow-2xs ring-1 ring-[var(--border)]"
                buttonClass="rounded-md px-2.5 py-1 text-[var(--muted)] hover:text-[var(--fg)] data-[active=true]:font-semibold data-[active=true]:text-[var(--fg)]"
              />

              {/* Explicit + Vercel cross-check toggle (1h step TTFT / 15m uptime / 7d daily) */}
              <button
                type="button"
                disabled={!canShowVercelOnChart}
                onClick={() => setShowVercel((v) => !v)}
                title={
                  canShowVercelOnChart
                    ? !effectiveIsIntraday
                      ? isZh ? '叠加/隐藏 Vercel AI Gateway 7d 日均虚线旁证（沿用同模型色）' : 'Toggle Vercel AI Gateway 7d daily dashed cross-check (same model color)'
                      : metric === 'uptime'
                        ? isZh ? '叠加/隐藏 Vercel AI Gateway 15m 实时可用率虚线旁证（沿用同模型色）' : 'Toggle Vercel AI Gateway 15m rolling uptime cross-check (same model color)'
                        : isZh ? '叠加/隐藏 Vercel AI Gateway 1h 整点阶梯旁证（Vercel 首字按小时聚合）' : 'Toggle Vercel AI Gateway 1h hourly-bucket step cross-check (same model color)'
                    : vercelDisabledReason
                }
                class={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors ${
                  !canShowVercelOnChart
                    ? 'cursor-not-allowed border-[var(--border)] bg-[var(--surface-2)] text-[var(--faint)] opacity-55'
                    : showVercel
                      ? 'cursor-pointer border-[var(--accent)] bg-[var(--tint-accent)] text-[var(--accent-ink)]'
                      : 'cursor-pointer border-[var(--border)] bg-[var(--surface-2)] text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                <span class="inline-block w-3 border-t-2 border-dashed border-current" />
                <span>{vercelButtonLabel}</span>
              </button>

              {singleModel && canSplitProviders && (
                <button
                  type="button"
                  onClick={() => setSplitProviders((v) => !v)}
                  class={`cursor-pointer rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                    splitProviders
                      ? 'border-[var(--accent)] bg-[var(--tint-accent)] text-[var(--accent-ink)]'
                      : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  {isZh ? '按线路拆解' : 'Split Providers'}
                </button>
              )}

              {selectedFamilies.length < GEMINI_SPECS.length && (
                <button
                  type="button"
                  onClick={() => setSelectedFamilies(GEMINI_SPECS.map((s) => s.family))}
                  class="cursor-pointer rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--muted)] hover:text-[var(--fg)]"
                >
                  {isZh ? '全选 5 模型' : 'All 5'}
                </button>
              )}
            </div>
          </div>

          <div class="grid gap-5 lg:grid-cols-[minmax(0,1fr)_296px] lg:items-start">
            <div class="min-w-0">
              <PulseChart
                models={models}
                selectedFamilies={selectedFamilies}
                metric={metric}
                range={range}
                showVercel={showVercel && canShowVercelOnChart}
                splitProviders={splitProviders && canSplitProviders}
                locale={locale}
                error={error}
                onRetry={() => void loadData()}
              />
              <div class="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 font-mono text-[10.5px] text-[var(--faint)]">
                <span class="flex flex-wrap items-center gap-3">
                  <span class="inline-flex items-center gap-1.5">
                    <span class="inline-block w-3 border-t-2 border-solid border-[var(--muted)]" />
                    <span>
                      {effectiveIsIntraday
                        ? isZh ? 'OpenRouter (30m · 5m采样)' : 'OpenRouter (30m · 5m samples)'
                        : isZh ? 'OpenRouter (7d 日均)' : 'OpenRouter (7d daily)'}
                    </span>
                  </span>
                  {showVercel && canShowVercelOnChart && (
                    <span class="inline-flex items-center gap-1.5">
                      <span class="inline-block w-3 border-t-2 border-dashed border-[var(--muted)]" />
                      <span>{vercelLegendLabel}</span>
                    </span>
                  )}
                </span>
                <span>
                  {isZh ? '颜色 = 模型 · 线型 = 来源 · 双击右侧模型独显' : 'Color = model · Stroke = source · Double-click to solo'}
                </span>
              </div>
            </div>

            <PulseModelSelector
              models={models}
              selectedFamilies={selectedFamilies}
              mode={data?.mode || 'worker'}
              isZh={isZh}
              onToggleModel={(fam) => {
                toggleFamily(fam);
                setExpandedFamily(fam);
              }}
              onSoloModel={(fam) => {
                setSplitProviders(false);
                setSelectedFamilies([fam]);
                if (metric === 'ttft' || metric === 'uptime') {
                  setShowVercel(true);
                }
                setExpandedFamily(fam);
              }}
            />
          </div>
        </section>

        {insights && <PulseInsightsStrip insights={insights} isZh={isZh} />}

        <PulseUnifiedTable
          models={models}
          insights={insights}
          expandedFamily={expandedFamily}
          loading={loading}
          isZh={isZh}
          onToggleExpand={(fam) => setExpandedFamily((cur) => (cur === fam ? null : fam))}
        />

        {/* Methodology + Compact Plugin CTA */}
        <section class="mb-8 grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
            <h2 class="text-[13.5px] font-semibold text-[var(--fg)]">
              {isZh ? '口径说明与双源共识' : 'Methodology & Dual-Source Consensus'}
            </h2>
            <p class="mt-1.5 text-[12.5px] leading-relaxed text-[var(--muted)]">
              {isZh
                ? 'OpenRouter 统计为近 30 分钟滚动窗口（每 5 分钟采样写入 24 小时环形缓存）与 7 天日均；Vercel AI Gateway 首字延迟为整点 1 小时桶（盘中以阶梯线 / 2h 参考虚线诚实呈现，7 天视图叠加日均曲线）、可用率优先采 15 分钟细粒度滚动（因吞吐口径不同，TPS 不跨源叠加）。两源永不混算平均：当 OpenRouter 持续偏慢且覆盖整点刷新周期后，若 Vercel 15m/1h 可用率均 ≥99% 且首字仍在 7 天基线正常区间，才标记为「OpenRouter 路由偏慢 · Vercel 正常」以避免小时桶滞后误报。'
                : 'OpenRouter reports a 30m rolling window (5m samples in a 24h ring buffer) plus 7d daily averages; Vercel AI Gateway exposes fixed hourly TTFT buckets (rendered honestly as hourly steps / 2h reference lines, plus 7d daily overlays) and 15m rolling uptime (TPS is omitted on Vercel due to differing throughput definitions). Sources are never averaged, and openrouter_routing consensus requires both Vercel 15m/1h uptime ≥99% and confirmation across an hourly bucket boundary.'}
            </p>
          </div>

          <div class="flex flex-col justify-between rounded-2xl border border-[var(--border-strong)] bg-[var(--surface)] p-4 sm:p-5">
            <div>
              <h2 class="text-[14px] font-semibold text-[var(--fg)]">
                {isZh ? '在 Antigravity 内对比本机实测' : 'Compare against your local calls'}
              </h2>
              <p class="mt-1 text-[12.5px] leading-relaxed text-[var(--muted)]">
                {isZh
                  ? '安装 AGY-HUD 侧边栏插件，在实时曲线上直接叠加本机 30m / 5m 实测分段。'
                  : 'Install AGY-HUD to overlay your local 30m / 5m segments directly on live Gemini Pulse curves.'}
              </p>
            </div>
            <a
              href="../#install"
              class="mt-4 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-[12.5px] font-semibold text-[var(--accent-fg)] no-underline transition-opacity hover:opacity-90"
            >
              <span>{isZh ? '一行命令安装 AGY-HUD' : 'Install AGY-HUD'}</span>
              <IconArrowUpRight size={14} />
            </a>
          </div>
        </section>

        {/* Minimal Footer + Optional Custom Worker Feed Drawer */}
        <footer class="border-t border-[var(--border)] pt-5 text-[12px] text-[var(--muted)]">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex flex-wrap items-center gap-2">
              <a href="../" class="font-semibold text-[var(--fg)] no-underline hover:underline">
                AGY-HUD
              </a>
              <span class="text-[var(--faint)]">·</span>
              <span>
                {data?.mode === 'worker'
                  ? isZh ? '通道：agy-hud Worker 聚合' : 'Channel: agy-hud Worker'
                  : isZh ? '通道：浏览器直连' : 'Channel: Direct browser'}
              </span>
              <span class="text-[var(--faint)]">·</span>
              <span>{isZh ? '来源：OpenRouter · Vercel · GCP' : 'Sources: OpenRouter · Vercel · GCP'}</span>
            </div>
            <div class="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setFeedOpen((v) => !v)}
                class="cursor-pointer font-mono text-[11.5px] text-[var(--muted)] underline-offset-4 hover:text-[var(--fg)] hover:underline"
              >
                {isZh ? '自定义 Worker 通道' : 'Custom Worker Feed'}
              </button>
              <a
                href="https://github.com/skywalker512/agy-hud"
                target="_blank"
                rel="noopener noreferrer"
                class="inline-flex items-center gap-1 text-[var(--muted)] no-underline hover:text-[var(--fg)]"
              >
                <IconGitHub size={13} />
                <span>GitHub</span>
              </a>
            </div>
          </div>

          {feedOpen && (
            <form
              onSubmit={handleSaveFeed}
              class="mt-4 rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] p-4"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="text-[12.5px] font-semibold text-[var(--fg)]">
                  {isZh ? '自定义 Cloudflare Worker 采集通道（可选）' : 'Custom Cloudflare Worker Channel (Optional)'}
                </span>
                <a
                  href="https://github.com/skywalker512/agy-hud/tree/main/workers/gemini-pulse"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="inline-flex items-center gap-1 text-[11.5px] text-[var(--accent-ink)] hover:underline"
                >
                  <span>{isZh ? '部署模板' : 'Deploy guide'}</span>
                  <IconArrowUpRight size={11} />
                </a>
              </div>
              <div class="mt-2.5 flex flex-wrap items-center gap-2">
                <input
                  type="url"
                  value={feedDraft}
                  onInput={(e) => setFeedDraft((e.target as HTMLInputElement).value)}
                  placeholder="https://agy-hud.512.pub"
                  class="h-8 min-w-[220px] flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 font-mono text-[11.5px] text-[var(--fg)] outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="submit"
                  class="h-8 cursor-pointer rounded-lg bg-[var(--accent)] px-3.5 text-[12px] font-semibold text-[var(--accent-fg)] hover:opacity-90"
                >
                  {isZh ? '保存' : 'Save'}
                </button>
                {feedUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setFeedDraft('');
                      saveFeedUrl('');
                      setFeedUrl('');
                      setFeedOpen(false);
                      void loadData('');
                    }}
                    class="h-8 cursor-pointer rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 text-[11.5px] text-[var(--muted)] hover:text-[var(--fg)]"
                  >
                    {isZh ? '切回直连' : 'Direct'}
                  </button>
                )}
              </div>
            </form>
          )}
        </footer>
      </main>
    </div>
  );
}
