import { useEffect, useMemo, useState } from 'preact/hooks';
import type { Locale, SiteCopy } from '../i18n/content';
import {
  DEFAULT_WORKER_FEED_URL,
  fetchLiveGeminiPulse,
  formatAgeText,
  isPulseStale,
  loadCachedPulse,
  type PulseDashboardData,
} from '../pulse/pulseApi';
import { PulseChart, type PulseRange } from '../pulse/PulseChart';
import {
  IconArrowRight,
  IconArrowUpRight,
  IconCheck,
  IconShield,
  IconSwarm,
  IconTerminal,
} from './Icons';
import { InstallSwitcher } from './InstallSwitcher';
import type { DemoJumpRequest } from './LiveHudFrame';
import { RevealSection } from './RevealSection';
import { SegmentedControl, type SegmentedOption } from './SegmentedControl';

interface HighlightsSectionProps {
  locale: Locale;
  copy: SiteCopy;
  onJumpDemo: (req: DemoJumpRequest) => void;
}

const LANDING_RANGES: readonly PulseRange[] = ['2h', '6h', '24h', '7d'];
const DEFAULT_LANDING_MODELS = ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash'];

function fmtUptime(v: number | null | undefined): string {
  if (v === null || v === undefined) return '--';
  return v >= 99.95 ? '100%' : `${v.toFixed(1)}%`;
}

export function HighlightsSection({ locale, copy, onJumpDemo }: HighlightsSectionProps) {
  const isZh = locale === 'zh';
  const [pulseData, setPulseData] = useState<PulseDashboardData | null>(() => loadCachedPulse());
  const [pulseErr, setPulseErr] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [range, setRange] = useState<PulseRange>('24h');
  const [showVercel, setShowVercel] = useState<boolean>(false);
  const [selectedFamilies, setSelectedFamilies] = useState<string[]>(DEFAULT_LANDING_MODELS);

  const loadPulse = async () => {
    setPulseErr(null);
    try {
      const next = await fetchLiveGeminiPulse(DEFAULT_WORKER_FEED_URL);
      setPulseData(next);
      setNowTick(Date.now());
    } catch (err: any) {
      setPulseErr(err?.message || (isZh ? '暂时无法连接实时大盘' : 'Unable to reach live Pulse feed'));
    }
  };

  useEffect(() => {
    void loadPulse();
    const timer = window.setInterval(() => {
      if (!document.hidden) setNowTick(Date.now());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const h = copy.highlights;
  const models = pulseData?.models || [];
  const hasIntraday = models.some((m) => m.series.intraday30m.length >= 2);
  const hasVercel7d = models.some((m) => (m.series.vercelTtft7d?.length || 0) >= 2);
  const canShowVercel = range === '7d' ? hasVercel7d : hasIntraday;
  const vercelLabel = range === '7d'
    ? '+ Vercel 7d'
    : range === '2h'
      ? isZh ? '+ Vercel 1h参考' : '+ Vercel 1h ref'
      : isZh ? '+ Vercel 1h桶' : '+ Vercel 1h';
  const pulseStale = Boolean(pulseData?.fetchedAtMs && isPulseStale(pulseData.fetchedAtMs, nowTick));

  const toggleModel = (fam: string) => {
    setSelectedFamilies((prev) =>
      prev.includes(fam) ? (prev.length > 1 ? prev.filter((x) => x !== fam) : prev) : [...prev, fam],
    );
  };

  const rangeOptions = useMemo<SegmentedOption<PulseRange>[]>(
    () => LANDING_RANGES.map((r) => ({ value: r, label: r })),
    [],
  );

  const heroSpecs = isZh
    ? [
        {
          figure: '2×',
          accent: 'var(--seg-out)',
          title: '视网膜战报海报与导出',
          desc: '一键生成带热力图与缓存省钱额的 2× 高清 PNG 战报，支持调用缩略图框选缩放与 Markdown / JSON 导出。',
          action: { id: 'wrapped', tab: 'quota' as const, action: 'wrapped' as const, label: '在实时面板预览战报' },
        },
        {
          figure: '16',
          accent: 'var(--accent-ink)',
          title: '套官方主题与高对比度',
          desc: '实时镜像 Antigravity 全部 12 套深色与 4 套浅色官方主题 CSS 变量，含高对比度模式与双语自适应。',
          action: null,
        },
        {
          figure: '0',
          accent: 'var(--seg-cache)',
          title: '改包 · 零 CDP · 零依赖',
          desc: '严格作为官方 Sidecar 运行于 Node.js 22.18+ 内置 node:sqlite，以 ?mode=ro 只读本地数据，支持插件内一键更新。',
          action: null,
        },
      ]
    : [
        {
          figure: '2×',
          accent: 'var(--seg-out)',
          title: 'Retina Wrapped Posters & Export',
          desc: 'Export 2× PNG coding summary cards with activity heatmaps and cache savings, plus minimap call zoom and Markdown/JSON export.',
          action: { id: 'wrapped', tab: 'quota' as const, action: 'wrapped' as const, label: 'Preview in live HUD' },
        },
        {
          figure: '16',
          accent: 'var(--accent-ink)',
          title: 'Official Themes + High Contrast',
          desc: 'Automatically mirrors all 12 dark and 4 light Antigravity host themes plus strong-contrast tokens and EN/ZH locale.',
          action: null,
        },
        {
          figure: '0',
          accent: 'var(--seg-cache)',
          title: 'Patches. Zero CDP. Zero Deps.',
          desc: 'Pure official Sidecar running natively on Node.js 22.18+ built-in node:sqlite (?mode=ro) with one-click in-app updates.',
          action: null,
        },
      ];

  return (
    <div class="mx-auto max-w-6xl px-4 pb-24 sm:px-6 sm:pb-32">
      {/* Act 3A: Live Dual-Source Gemini Pulse Editorial Card */}
      <RevealSection>
        <div class="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div class="max-w-2xl">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-mono text-[11.5px] font-semibold uppercase tracking-wider text-[var(--seg-cache)]">
                {h.pulseStrip.eyebrow}
              </span>
              {pulseData && (
                <span
                  class="rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold"
                  style={{
                    background: pulseStale
                      ? 'var(--tint-out)'
                      : pulseData.mode === 'worker'
                        ? 'var(--tint-ok)'
                        : 'var(--surface-2)',
                    color: pulseStale
                      ? 'var(--seg-out)'
                      : pulseData.mode === 'worker'
                        ? 'var(--seg-cache)'
                        : 'var(--muted)',
                  }}
                >
                  {pulseStale
                    ? isZh ? '缓存偏旧' : 'Stale cache'
                    : pulseData.mode === 'worker'
                      ? h.pulseStrip.liveTag
                      : h.pulseStrip.fallbackTag}{' '}
                  · {formatAgeText(pulseData.fetchedAtMs, isZh, nowTick)}
                </span>
              )}
            </div>
            <h2 class="display-heading mt-2 text-[28px] leading-[1.12] font-bold tracking-[-0.03em] text-[var(--fg)] sm:text-[38px]">
              {isZh ? (
                <>
                  <span>Gemini 全球大盘。</span>
                  <span class="text-[var(--muted)]">一眼分清谁慢了。</span>
                </>
              ) : (
                <>
                  <span>Gemini Global Pulse. </span>
                  <span class="text-[var(--muted)]">Know instantly if it’s upstream.</span>
                </>
              )}
            </h2>
          </div>

          <a
            href="./pulse/"
            class="tactile-btn inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-2 text-[13px] font-semibold text-[var(--fg)] no-underline hover:border-[var(--accent)] hover:text-[var(--accent-ink)]"
          >
            <span>{h.pulseStrip.openFull}</span>
            <IconArrowUpRight size={14} />
          </a>
        </div>

        <section class="rounded-[24px] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-8" style={{ boxShadow: 'var(--card-shadow)' }}>
          <p class="max-w-3xl text-[14px] leading-relaxed text-[var(--muted)]">{h.pulseStrip.desc}</p>

          {/* Live Chart + Interactive Model Selector */}
          <div class="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_272px] lg:items-start">
            <div class="min-w-0">
              <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
                <span class="font-mono text-[11px] font-medium text-[var(--muted)]">
                  {isZh ? 'TTFT 首字延迟（秒 · 越低越快）' : 'TTFT Latency (sec · lower is faster)'}
                </span>
                <div class="flex flex-wrap items-center gap-2">
                  <SegmentedControl
                    ariaLabel={isZh ? '时间范围' : 'Time range'}
                    options={rangeOptions}
                    value={range}
                    onChange={setRange}
                    class="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-0.5 font-mono text-[11px]"
                    indicatorClass="rounded-md bg-[var(--surface)] shadow-2xs ring-1 ring-[var(--border)]"
                    buttonClass="rounded-md px-2 py-0.5 text-[var(--muted)] hover:text-[var(--fg)] data-[active=true]:font-semibold data-[active=true]:text-[var(--fg)]"
                  />

                  <button
                    type="button"
                    disabled={!canShowVercel}
                    onClick={() => setShowVercel((v) => !v)}
                    class={`tactile-btn inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 font-mono text-[11px] font-medium ${
                      !canShowVercel
                        ? 'cursor-not-allowed border-[var(--border)] bg-[var(--surface-2)] text-[var(--faint)] opacity-50'
                        : showVercel
                          ? 'cursor-pointer border-[var(--accent)] bg-[var(--tint-accent)] text-[var(--accent-ink)]'
                          : 'cursor-pointer border-[var(--border)] bg-[var(--surface-2)] text-[var(--muted)] hover:text-[var(--fg)]'
                    }`}
                  >
                    <span class="inline-block w-2.5 border-t-2 border-dashed border-current" />
                    <span>{vercelLabel}</span>
                  </button>
                </div>
              </div>

              <PulseChart
                models={models}
                selectedFamilies={selectedFamilies}
                metric="ttft"
                range={range}
                showVercel={showVercel && canShowVercel}
                splitProviders={false}
                locale={locale}
                height={244}
                error={pulseErr}
                onRetry={() => void loadPulse()}
              />
            </div>

            {/* 5-Model Live Readout */}
            <div class="flex flex-col gap-1.5">
              {models.length === 0 ? (
                <div class="flex h-[244px] items-center justify-center rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface-2)]/60 px-4 text-center font-mono text-[11.5px] text-[var(--muted)]">
                  {pulseErr || (isZh ? '正在拉取实时双源快照…' : 'Loading live dual-source snapshot…')}
                </div>
              ) : (
                models.map((m) => {
                  const isSel = selectedFamilies.includes(m.family);
                  const vc = m.sources?.vercel;
                  const statusText =
                    m.status === 'outage'
                      ? isZh ? '故障' : 'Outage'
                      : m.status === 'degraded'
                        ? isZh ? '降级' : 'Degraded'
                        : isZh ? '正常' : 'OK';
                  const statusStyle =
                    m.status === 'outage'
                      ? { background: 'var(--tint-bad)', color: 'var(--seg-bad)' }
                      : m.status === 'degraded'
                        ? { background: 'var(--tint-out)', color: 'var(--seg-out)' }
                        : { background: 'var(--tint-ok)', color: 'var(--seg-cache)' };
                  return (
                    <button
                      key={m.family}
                      type="button"
                      onClick={() => toggleModel(m.family)}
                      class={`tactile-btn flex cursor-pointer flex-col gap-1 rounded-xl border px-3 py-2 text-left ${
                        isSel
                          ? 'bg-[var(--surface-2)]/80'
                          : 'border-[var(--border)] bg-transparent opacity-60 hover:opacity-100'
                      }`}
                      style={isSel ? { borderColor: `${m.color}88` } : undefined}
                    >
                      <div class="flex items-center justify-between gap-2">
                        <span class="inline-flex min-w-0 items-center gap-1.5 text-[12.5px] font-semibold text-[var(--fg)]">
                          <span class="h-2 w-2 shrink-0 rounded-full" style={{ background: m.color }} />
                          <span class="truncate">{m.shortLabel}</span>
                        </span>
                        <span
                          class="shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[9.5px] font-semibold"
                          style={statusStyle}
                        >
                          {statusText}
                        </span>
                      </div>
                      <div class="flex items-center justify-between gap-1.5 font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
                        <span class="whitespace-nowrap" title="OpenRouter 30m P50 TTFT">
                          OR <strong class="text-[var(--fg)]">{m.p50TtftSec !== null ? `${m.p50TtftSec.toFixed(1)}s` : '--'}</strong>
                        </span>
                        <span class="whitespace-nowrap" title="Vercel AI Gateway 1h P50 TTFT">
                          Vercel <strong class="text-[var(--fg-2)]">{vc?.p50TtftSec != null ? `${vc.p50TtftSec.toFixed(1)}s` : '--'}</strong>
                        </span>
                        <span class="whitespace-nowrap" title={isZh ? 'OpenRouter 30m 可用率' : 'OpenRouter 30m uptime'}>
                          {fmtUptime(m.uptime30mPct)}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </section>
      </RevealSection>

      {/* Act 3B: Apple-Style Asymmetric 12-Column Bento Showcase */}
      <RevealSection class="mt-20 sm:mt-24">
        <div class="mb-7 max-w-2xl">
          <p class="font-mono text-[11.5px] font-semibold uppercase tracking-wider text-[var(--seg-think)]">
            {isZh ? '专为深度工作流打磨' : 'BUILT FOR POWER WORKFLOWS'}
          </p>
          <h2 class="display-heading mt-2 text-[28px] leading-[1.12] font-bold tracking-[-0.03em] text-[var(--fg)] sm:text-[38px]">
            {isZh ? (
              <>
                <span>多代理蜂群、终端状态栏，</span>
                <span class="text-[var(--muted)]">以及每个克制的细节。</span>
              </>
            ) : (
              <>
                <span>Swarms, CLI statusline, </span>
                <span class="text-[var(--muted)]">and every quiet detail.</span>
              </>
            )}
          </h2>
        </div>

        <div class="grid gap-5 lg:grid-cols-12">
          {/* 7-col Hero Bento: Swarm & Multi-Session Rollup */}
          <article class="flex flex-col justify-between rounded-[24px] border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-8 lg:col-span-7" style={{ boxShadow: 'var(--card-shadow)' }}>
            <div>
              <span class="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--seg-think)]">
                <IconSwarm size={13} />
                <span>{h.swarm.eyebrow}</span>
              </span>
              <h3 class="display-heading mt-2.5 text-[24px] leading-[1.15] font-bold tracking-tight text-[var(--fg)] sm:text-[28px]">
                {h.swarm.title}
              </h3>
              <p class="mt-2.5 max-w-xl text-[14px] leading-relaxed text-[var(--muted)]">{h.swarm.desc}</p>
            </div>

            <div class="mt-6 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-2)] p-4">
              <div class="flex items-center justify-between font-mono text-[11px] text-[var(--muted)]">
                <span class="font-semibold text-[var(--fg)]">@coordinator · Swarm Rollup</span>
                <span class="tabular-nums text-[var(--seg-cache)]">$2.48 · 3 workers</span>
              </div>
              <div class="mt-3 flex flex-col gap-2 border-l-2 border-[var(--border-strong)] pl-3.5 font-mono text-[11.5px] tabular-nums">
                <div class="flex items-center justify-between gap-2">
                  <span class="truncate text-[var(--fg-2)]">@api-fix · Gemini 4 Neon</span>
                  <span class="rounded-full bg-[var(--tint-ok)] px-2 py-0.5 text-[10px] font-medium text-[var(--seg-cache)]">working</span>
                </div>
                <div class="flex items-center justify-between gap-2">
                  <span class="truncate text-[var(--fg-2)]">@ui-polish · Gemini 4 Hydrogen</span>
                  <span class="rounded-full bg-[var(--surface)] px-2 py-0.5 text-[10px] text-[var(--muted)]">waiting</span>
                </div>
                <div class="flex items-center justify-between gap-2">
                  <span class="truncate text-[var(--fg-2)]">@tests · Gemini 4 Carbon</span>
                  <span class="rounded-full bg-[var(--surface)] px-2 py-0.5 text-[10px] text-[var(--muted)]">done · $0.42</span>
                </div>
              </div>
            </div>

            <div class="mt-5 flex flex-wrap items-center justify-between gap-3">
              <ul class="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-[var(--muted)]">
                {h.swarm.bullets.slice(0, 2).map((b) => (
                  <li key={b} class="flex items-center gap-1.5">
                    <IconCheck size={12} class="shrink-0 text-[var(--seg-cache)]" />
                    <span>{b}</span>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                onClick={() => onJumpDemo({ id: 'swarm', tab: 'live', action: 'swarm' })}
                class="tactile-btn inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--tint-accent)] px-3.5 py-1.5 text-[12.5px] font-semibold text-[var(--accent-ink)] hover:opacity-85"
              >
                <span>{h.swarm.cta}</span>
                <IconArrowRight size={13} />
              </button>
            </div>
          </article>

          {/* 5-col Bento: Antigravity CLI /statusline */}
          <article class="flex flex-col justify-between rounded-[24px] border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-8 lg:col-span-5" style={{ boxShadow: 'var(--card-shadow)' }}>
            <div>
              <span class="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--seg-cache)]">
                <IconTerminal size={13} />
                <span>{h.swarm.cliLabel}</span>
              </span>
              <h3 class="display-heading mt-2.5 text-[24px] leading-[1.15] font-bold tracking-tight text-[var(--fg)] sm:text-[26px]">
                {isZh ? '终端里，同样一目了然。' : 'Same telemetry in your terminal.'}
              </h3>
              <p class="mt-2.5 text-[14px] leading-relaxed text-[var(--muted)]">
                {isZh
                  ? '一行命令为 Antigravity CLI (agy) 开启原生 /statusline 状态条，实时显示模型速度、缓存命中与 5h 配额。'
                  : 'Enable the native /statusline bar for Antigravity CLI (agy) with live speed, cache hit rate, and 5h quota.'}
              </p>
            </div>

            <div class="mt-6 flex flex-col gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)] p-4 font-mono">
              <div class="flex items-center gap-1.5" aria-hidden="true">
                <span class="h-2 w-2 rounded-full bg-[var(--border-strong)]" />
                <span class="h-2 w-2 rounded-full bg-[var(--border-strong)]" />
                <span class="h-2 w-2 rounded-full bg-[var(--border-strong)]" />
                <span class="ml-1.5 text-[10px] text-[var(--faint)]">agy · /statusline</span>
              </div>
              <div class="overflow-x-auto text-[11.5px] text-[var(--fg)] whitespace-nowrap">
                <span class="mr-2 select-none text-[var(--seg-cache)]">$</span>
                <span>{h.swarm.cliCmd}</span>
              </div>
              <div class="mt-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[11px] text-[var(--muted)] tabular-nums">
                <span class="text-[var(--seg-cache)]">●</span>{' '}
                <span class="font-semibold text-[var(--fg)]">Gemini 4 Neon</span>
                <span class="mx-1.5 text-[var(--faint)]">|</span>
                <span>96 t/s · 2.4s</span>
                <span class="mx-1.5 text-[var(--faint)]">|</span>
                <span class="text-[var(--seg-cache)]">84% cache</span>
                <span class="mx-1.5 text-[var(--faint)]">|</span>
                <span>5h 74%</span>
              </div>
            </div>
          </article>

          {/* Bottom 3 x 4-col Apple Big-Figure Anchor Bento Cards */}
          {heroSpecs.map((spec) => (
            <article
              key={spec.figure}
              class="flex flex-col justify-between rounded-[24px] border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-7 lg:col-span-4"
              style={{ boxShadow: 'var(--card-shadow)' }}
            >
              <div>
                <div
                  class="hero-figure font-mono text-[44px] leading-none font-bold tabular-nums sm:text-[50px]"
                  style={{ color: spec.accent }}
                >
                  {spec.figure}
                </div>
                <h3 class="mt-4 text-[18px] font-semibold tracking-tight text-[var(--fg)]">
                  {spec.title}
                </h3>
                <p class="mt-2 text-[13.5px] leading-relaxed text-[var(--muted)]">{spec.desc}</p>
              </div>
              {spec.action && (
                <button
                  type="button"
                  onClick={() => onJumpDemo(spec.action!)}
                  class="tactile-btn mt-5 inline-flex cursor-pointer items-center gap-1.5 self-start text-[12.5px] font-semibold text-[var(--accent-ink)] hover:opacity-80"
                >
                  <span>{spec.action.label}</span>
                  <IconArrowRight size={13} />
                </button>
              )}
            </article>
          ))}
        </div>
      </RevealSection>

      {/* Act 4A: Calm Security & 3-Q FAQ */}
      <RevealSection class="mt-20 border-t border-[var(--border)] pt-14 sm:mt-24">
        <div class="flex items-center gap-2.5 text-[var(--fg)]">
          <IconShield size={18} class="text-[var(--seg-cache)]" />
          <h3 class="display-heading text-[22px] font-bold tracking-tight sm:text-[26px]">
            {h.faq.heading}
          </h3>
        </div>
        <div class="mt-5 flex flex-col gap-2.5">
          {h.faq.items.map((item, idx) => (
            <details
              key={item.q}
              open={idx === 0}
              class="group rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-5 py-4 transition-colors hover:border-[var(--border-strong)]"
            >
              <summary class="flex cursor-pointer list-none items-center justify-between gap-3 text-[14.5px] font-semibold text-[var(--fg)]">
                <span>{item.q}</span>
                <span class="font-mono text-[14px] text-[var(--faint)] transition-transform duration-200 group-open:rotate-45">+</span>
              </summary>
              <p class="mt-2.5 max-w-3xl text-[13.5px] leading-relaxed text-[var(--muted)]">{item.a}</p>
            </details>
          ))}
        </div>
      </RevealSection>

      {/* Act 4B: Centered Apple Closing Install Stage */}
      <RevealSection class="mt-20 sm:mt-24">
        <section class="apple-stage px-6 py-10 text-center sm:px-12 sm:py-14">
          <h3 class="display-heading text-[30px] font-bold tracking-[-0.03em] text-[var(--fg)] sm:text-[42px]">
            {h.closing.heading}
          </h3>
          <p class="mx-auto mt-3 max-w-xl text-[15.5px] text-[var(--muted)]">{h.closing.subhead}</p>
          <div class="mx-auto mt-7 max-w-2xl text-left">
            <InstallSwitcher locale={locale} copy={copy} />
          </div>
        </section>
      </RevealSection>
    </div>
  );
}
