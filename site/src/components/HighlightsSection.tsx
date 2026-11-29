import { useEffect, useState } from 'preact/hooks';
import type { Locale, SiteCopy } from '../i18n/content';
import {
  DEFAULT_WORKER_FEED_URL,
  fetchLiveGeminiPulse,
  formatAgeText,
  loadCachedPulse,
  type PulseDashboardData,
} from '../pulse/pulseApi';
import { PulseChart, type PulseRange } from '../pulse/PulseChart';
import {
  IconArrowRight,
  IconArrowUpRight,
  IconCheck,
  IconCpu,
  IconDownload,
  IconGauge,
  IconPalette,
  IconShield,
  IconSpark,
  IconSwarm,
  IconTerminal,
} from './Icons';
import { InstallSwitcher } from './InstallSwitcher';
import type { DemoJumpRequest } from './LiveHudFrame';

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

function AlsoIcon({ id }: { id: string }) {
  if (id === 'wrapped') return <IconSpark size={14} class="text-[var(--seg-out)]" />;
  if (id === 'trend') return <IconGauge size={14} class="text-[var(--seg-cache)]" />;
  if (id === 'export') return <IconDownload size={14} class="text-[var(--seg-think)]" />;
  if (id === 'themes') return <IconPalette size={14} class="text-[var(--accent-ink)]" />;
  return <IconCpu size={14} class="text-[var(--seg-cache)]" />;
}

export function HighlightsSection({ locale, copy, onJumpDemo }: HighlightsSectionProps) {
  const isZh = locale === 'zh';
  const [pulseData, setPulseData] = useState<PulseDashboardData | null>(() => loadCachedPulse());
  const [pulseErr, setPulseErr] = useState<string | null>(null);
  const [range, setRange] = useState<PulseRange>('24h');
  const [showVercel, setShowVercel] = useState<boolean>(false);
  const [selectedFamilies, setSelectedFamilies] = useState<string[]>(DEFAULT_LANDING_MODELS);

  const loadPulse = async () => {
    setPulseErr(null);
    try {
      const next = await fetchLiveGeminiPulse(DEFAULT_WORKER_FEED_URL);
      setPulseData(next);
    } catch (err: any) {
      setPulseErr(err?.message || (isZh ? '暂时无法连接实时大盘' : 'Unable to reach live Pulse feed'));
    }
  };

  useEffect(() => {
    void loadPulse();
  }, []);

  const h = copy.highlights;
  const models = pulseData?.models || [];
  const hasIntraday = models.some((m) => m.series.intraday30m.length >= 2);

  const toggleModel = (fam: string) => {
    setSelectedFamilies((prev) =>
      prev.includes(fam) ? (prev.length > 1 ? prev.filter((x) => x !== fam) : prev) : [...prev, fam],
    );
  };

  return (
    <div class="mx-auto max-w-6xl px-4 pb-20 sm:px-6 sm:pb-24">
      {/* 1. Live Interactive Dual-Source Gemini Pulse Chart (real data, zero fake fallback numbers) */}
      <section class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-7">
        <div class="flex flex-wrap items-end justify-between gap-4">
          <div class="max-w-2xl">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--seg-cache)]">
                {h.pulseStrip.eyebrow}
              </span>
              {pulseData && (
                <span
                  class="rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold"
                  style={{
                    background: pulseData.mode === 'worker' ? 'var(--tint-ok)' : 'var(--surface-2)',
                    color: pulseData.mode === 'worker' ? 'var(--seg-cache)' : 'var(--muted)',
                  }}
                >
                  {pulseData.mode === 'worker' ? h.pulseStrip.liveTag : h.pulseStrip.fallbackTag} · {formatAgeText(pulseData.fetchedAtMs, isZh)}
                </span>
              )}
            </div>
            <h2 class="display-heading mt-1.5 text-[22px] font-bold tracking-tight text-[var(--fg)] sm:text-[26px]">
              {h.pulseStrip.title}
            </h2>
            <p class="mt-2 text-[13.5px] leading-relaxed text-[var(--muted)]">{h.pulseStrip.desc}</p>
          </div>

          <a
            href="./pulse/"
            class="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-4 py-2 text-[13px] font-semibold text-[var(--fg)] no-underline transition-colors hover:border-[var(--accent)] hover:text-[var(--accent-ink)]"
          >
            <span>{h.pulseStrip.openFull}</span>
            <IconArrowUpRight size={14} />
          </a>
        </div>

        {/* Live Chart + Interactive Model Selector */}
        <div class="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_268px] lg:items-start">
          <div class="min-w-0">
            <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span class="font-mono text-[11px] font-medium text-[var(--muted)]">
                {isZh ? 'TTFT 首字延迟（秒 · 越低越快）' : 'TTFT Latency (sec · lower is faster)'}
              </span>
              <div class="flex flex-wrap items-center gap-2">
                <div class="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-0.5 font-mono text-[11px]">
                  {LANDING_RANGES.map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setRange(r)}
                      class={`cursor-pointer rounded-md px-2 py-0.5 transition-colors ${
                        range === r
                          ? 'bg-[var(--surface)] font-semibold text-[var(--fg)]'
                          : 'text-[var(--muted)] hover:text-[var(--fg)]'
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={range === '7d' || !hasIntraday}
                  onClick={() => setShowVercel((v) => !v)}
                  class={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 font-mono text-[11px] font-medium transition-colors ${
                    range === '7d' || !hasIntraday
                      ? 'cursor-not-allowed border-[var(--border)] bg-[var(--surface-2)] text-[var(--faint)] opacity-50'
                      : showVercel
                        ? 'cursor-pointer border-[var(--accent)] bg-[var(--tint-accent)] text-[var(--accent-ink)]'
                        : 'cursor-pointer border-[var(--border)] bg-[var(--surface-2)] text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  <span class="inline-block w-2.5 border-t-2 border-dashed border-current" />
                  <span>+ Vercel 1h</span>
                </button>
              </div>
            </div>

            <PulseChart
              models={models}
              selectedFamilies={selectedFamilies}
              metric="ttft"
              range={range}
              showVercel={showVercel && range !== '7d' && hasIntraday}
              splitProviders={false}
              locale={locale}
              height={236}
              error={pulseErr}
              onRetry={() => void loadPulse()}
            />
          </div>

          {/* 5-Model Live Readout (click to toggle curve; honest status badge separate from uptime) */}
          <div class="flex flex-col gap-1.5">
            {models.length === 0 ? (
              <div class="flex h-[236px] items-center justify-center rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface-2)]/60 px-4 text-center font-mono text-[11.5px] text-[var(--muted)]">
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
                    class={`flex cursor-pointer flex-col gap-1 rounded-xl border px-3 py-2 text-left transition-all ${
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
                    <div class="flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-[var(--muted)]">
                      <span>
                        OpenRouter <strong class="text-[var(--fg)]">{m.p50TtftSec !== null ? `${m.p50TtftSec.toFixed(1)}s` : '--'}</strong>
                      </span>
                      <span>
                        Vercel <strong class="text-[var(--fg-2)]">{vc?.p50TtftSec != null ? `${vc.p50TtftSec.toFixed(1)}s` : '--'}</strong>
                      </span>
                      <span>{fmtUptime(m.uptime30mPct)}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </section>

      {/* 2. Swarm & Multi-Session Cockpit + CLI /statusline */}
      <section class="mt-10 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-7">
        <div class="grid gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:items-center">
          <div>
            <span class="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--seg-think)]">
              <IconSwarm size={13} />
              <span>{h.swarm.eyebrow}</span>
            </span>
            <h3 class="display-heading mt-2 text-[22px] font-bold tracking-tight text-[var(--fg)] sm:text-[26px]">
              {h.swarm.title}
            </h3>
            <p class="mt-2.5 text-[14px] leading-relaxed text-[var(--muted)]">{h.swarm.desc}</p>
            <ul class="mt-4 flex flex-col gap-2 text-[13px] text-[var(--fg-2)]">
              {h.swarm.bullets.map((b) => (
                <li key={b} class="flex items-start gap-2">
                  <IconCheck size={13} class="mt-1 shrink-0 text-[var(--seg-cache)]" />
                  <span>{b}</span>
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => onJumpDemo({ id: 'swarm', tab: 'live', action: 'swarm' })}
              class="mt-5 inline-flex cursor-pointer items-center gap-1.5 text-[13px] font-semibold text-[var(--accent-ink)] hover:opacity-80"
            >
              <span>{h.swarm.cta}</span>
              <IconArrowRight size={13} />
            </button>
          </div>

          <div class="flex flex-col gap-3">
            {/* Compact visual Swarm hierarchy preview */}
            <div class="bento-well p-4">
              <div class="flex items-center justify-between font-mono text-[10.5px] text-[var(--muted)]">
                <span class="font-semibold text-[var(--fg)]">@coordinator · Swarm Rollup</span>
                <span class="tabular-nums text-[var(--seg-cache)]">$2.48 · 3 workers</span>
              </div>
              <div class="mt-2.5 flex flex-col gap-1.5 border-l-2 border-[var(--border-strong)] pl-3 font-mono text-[11px] tabular-nums">
                <div class="flex items-center justify-between gap-2">
                  <span class="truncate text-[var(--fg-2)]">@api-fix · Gemini 4 Neon</span>
                  <span class="rounded bg-[var(--tint-ok)] px-1.5 py-0.5 text-[9.5px] text-[var(--seg-cache)]">working</span>
                </div>
                <div class="flex items-center justify-between gap-2">
                  <span class="truncate text-[var(--fg-2)]">@ui-polish · Gemini 4 Hydrogen</span>
                  <span class="rounded bg-[var(--surface)] px-1.5 py-0.5 text-[9.5px] text-[var(--muted)]">waiting</span>
                </div>
                <div class="flex items-center justify-between gap-2">
                  <span class="truncate text-[var(--fg-2)]">@tests · Gemini 4 Carbon</span>
                  <span class="rounded bg-[var(--surface)] px-1.5 py-0.5 text-[9.5px] text-[var(--muted)]">done · $0.42</span>
                </div>
              </div>
            </div>

            {/* Antigravity CLI /statusline preview */}
            <div class="bento-well p-4">
              <div class="flex items-center gap-2 font-mono text-[11px] font-semibold text-[var(--fg-2)]">
                <IconTerminal size={13} class="text-[var(--seg-cache)]" />
                <span>{h.swarm.cliLabel}</span>
              </div>
              <div class="mt-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono text-[11.5px] text-[var(--fg)]">
                <span class="mr-2 select-none text-[var(--seg-cache)]">$</span>
                <span>{h.swarm.cliCmd}</span>
              </div>
              <div class="mt-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono text-[11px] text-[var(--muted)] tabular-nums">
                <span class="text-[var(--seg-cache)]">●</span>{' '}
                <span class="text-[var(--fg)]">Gemini 4 Neon</span>
                <span class="mx-1.5 text-[var(--faint)]">|</span>
                <span>96 t/s · 2.4s</span>
                <span class="mx-1.5 text-[var(--faint)]">|</span>
                <span class="text-[var(--seg-cache)]">84% cache</span>
                <span class="mx-1.5 text-[var(--faint)]">|</span>
                <span>5h 74%</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Compact 1-Strip Power-User Capabilities */}
      <section class="mt-10">
        <h3 class="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--faint)]">
          {h.also.heading}
        </h3>
        <div class="mt-3 flex flex-wrap gap-2">
          {h.also.items.map((item) => (
            <div
              key={item.id}
              title={item.desc}
              class="inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--fg-2)]"
            >
              <AlsoIcon id={item.id} />
              <span class="font-semibold text-[var(--fg)]">{item.title}</span>
              <span class="hidden text-[var(--muted)] sm:inline">— {item.desc}</span>
            </div>
          ))}
        </div>
      </section>

      {/* 4. Compact Collapsible Security & 3-Q FAQ */}
      <section class="mt-12 border-t border-[var(--border)] pt-10">
        <div class="flex items-center gap-2 text-[var(--fg)]">
          <IconShield size={16} class="text-[var(--seg-cache)]" />
          <h3 class="display-heading text-[19px] font-semibold sm:text-[21px]">
            {h.faq.heading}
          </h3>
        </div>
        <div class="mt-4 flex flex-col gap-2">
          {h.faq.items.map((item, idx) => (
            <details
              key={item.q}
              open={idx === 0}
              class="group rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3"
            >
              <summary class="cursor-pointer list-none text-[13.5px] font-semibold text-[var(--fg)] flex items-center justify-between gap-2">
                <span>{item.q}</span>
                <span class="font-mono text-[12px] text-[var(--faint)] transition-transform group-open:rotate-45">+</span>
              </summary>
              <p class="mt-2 text-[12.5px] leading-relaxed text-[var(--muted)]">{item.a}</p>
            </details>
          ))}
        </div>
      </section>

      {/* 5. Closing Install CTA */}
      <section class="mt-12 rounded-2xl border border-[var(--border-strong)] bg-[var(--surface)] p-6 sm:p-8">
        <div class="grid gap-6 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:items-center">
          <div>
            <h3 class="display-heading text-[24px] font-bold tracking-tight text-[var(--fg)] sm:text-[28px]">
              {h.closing.heading}
            </h3>
            <p class="mt-2 text-[14px] text-[var(--muted)]">{h.closing.subhead}</p>
          </div>
          <InstallSwitcher locale={locale} copy={copy} compact />
        </div>
      </section>
    </div>
  );
}
