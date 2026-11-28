import { useEffect, useState } from 'preact/hooks';
import type { Locale, SiteCopy } from '../i18n/content';
import {
  DEFAULT_WORKER_FEED_URL,
  GEMINI_SPECS,
  type PulseModelData,
} from '../pulse/pulseApi';
import {
  IconActivity,
  IconArrowRight,
  IconArrowUpRight,
  IconCheck,
  IconClock,
  IconCpu,
  IconDownload,
  IconGauge,
  IconLayers,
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

interface MiniPulseRow {
  family: string;
  label: string;
  color: string;
  status: 'ok' | 'degraded' | 'outage';
  orTtft: number | null;
  orTps: number | null;
  orUptime: number | null;
  vercelTtft: number | null;
  vercelTps: number | null;
}

const FALLBACK_PULSE_ROWS: MiniPulseRow[] = [
  { family: 'gemini-4-neon', label: 'Gemini 4 Neon', color: '#4f86f7', status: 'ok', orTtft: 4.5, orTps: 76, orUptime: 100, vercelTtft: 4.1, vercelTps: 126 },
  { family: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', color: '#34d399', status: 'ok', orTtft: 1.5, orTps: 145, orUptime: 100, vercelTtft: 1.4, vercelTps: 152 },
  { family: 'gemini-4-carbon', label: 'Gemini 4 Carbon', color: '#a78bfa', status: 'ok', orTtft: 6.2, orTps: 58, orUptime: 99.8, vercelTtft: 5.4, vercelTps: 74 },
  { family: 'gemini-4-argon', label: 'Gemini 4 Argon', color: '#fbbf24', status: 'ok', orTtft: 2.3, orTps: 118, orUptime: 100, vercelTtft: 2.1, vercelTps: 132 },
  { family: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', color: '#f87171', status: 'ok', orTtft: 1.1, orTps: 185, orUptime: 100, vercelTtft: 1.0, vercelTps: 196 },
];

function fmtUptime(v: number | null): string {
  if (v === null) return '--';
  return v >= 99.95 ? '100%' : `${v.toFixed(1)}%`;
}

function QuestionIcon({ id }: { id: string }) {
  if (id === 'quota') return <IconGauge size={16} class="text-[var(--seg-out)]" />;
  if (id === 'context') return <IconLayers size={16} class="text-[var(--accent-ink)]" />;
  if (id === 'cache') return <IconClock size={16} class="text-[var(--seg-cache)]" />;
  return <IconActivity size={16} class="text-[var(--seg-think)]" />;
}

function AlsoIcon({ id }: { id: string }) {
  if (id === 'arena') return <IconActivity size={15} class="text-[var(--accent-ink)]" />;
  if (id === 'wrapped') return <IconSpark size={15} class="text-[var(--seg-out)]" />;
  if (id === 'trend') return <IconGauge size={15} class="text-[var(--seg-cache)]" />;
  if (id === 'export') return <IconDownload size={15} class="text-[var(--seg-think)]" />;
  if (id === 'themes') return <IconPalette size={15} class="text-[var(--accent-ink)]" />;
  return <IconCpu size={15} class="text-[var(--seg-cache)]" />;
}

export function HighlightsSection({ locale, copy, onJumpDemo }: HighlightsSectionProps) {
  const [pulseRows, setPulseRows] = useState<MiniPulseRow[]>(FALLBACK_PULSE_ROWS);
  const [pulseLive, setPulseLive] = useState(false);

  // Fetch live dual-source Gemini Pulse snapshot for the landing page strip
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${DEFAULT_WORKER_FEED_URL}/v1/pulse.json`, {
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) return;
        const json = (await res.json()) as { models?: Partial<PulseModelData>[] };
        if (cancelled || !Array.isArray(json?.models) || !json.models.length) return;
        const rows: MiniPulseRow[] = GEMINI_SPECS.map((spec) => {
          const m = json.models!.find((row) => row?.family === spec.family);
          const v = m?.sources?.vercel;
          return {
            family: spec.family,
            label: spec.label,
            color: spec.color,
            status: m?.status === 'outage' || m?.status === 'degraded' ? m.status : 'ok',
            orTtft: typeof m?.p50TtftSec === 'number' ? m.p50TtftSec : null,
            orTps: typeof m?.p50Tps === 'number' ? m.p50Tps : null,
            orUptime: typeof m?.uptime30mPct === 'number' ? m.uptime30mPct : null,
            vercelTtft: typeof v?.p50TtftSec === 'number' ? v.p50TtftSec : null,
            vercelTps: typeof v?.p50Tps === 'number' ? v.p50Tps : null,
          };
        });
        if (!cancelled) {
          setPulseRows(rows);
          setPulseLive(true);
        }
      } catch {
        /* keep graceful fallback rows */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const h = copy.highlights;

  return (
    <div class="mx-auto max-w-6xl px-4 pb-20 sm:px-6 sm:pb-24">
      {/* 1. Four Core Questions */}
      <section id="overview" class="scroll-mt-20 border-t border-[var(--border)] pt-16 sm:pt-20">
        <div class="max-w-2xl">
          <p class="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--accent-ink)]">
            {h.eyebrow}
          </p>
          <h2 class="display-heading mt-2 text-[26px] font-bold tracking-tight text-[var(--fg)] sm:text-[34px]">
            {h.heading}
          </h2>
          <p class="mt-3 text-[15px] leading-relaxed text-[var(--muted)]">{h.subhead}</p>
        </div>

        <div class="mt-10 grid gap-4 md:grid-cols-2">
          {h.questions.map((item) => (
            <article
              key={item.id}
              class="bento-card flex flex-col justify-between p-5 sm:p-6"
            >
              <div>
                <div class="flex items-center justify-between gap-2">
                  <span class="inline-flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                    <span class="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-2)]">
                      <QuestionIcon id={item.id} />
                    </span>
                    <span>{item.tag}</span>
                  </span>
                </div>

                <h3 class="mt-4 text-[18px] font-semibold tracking-tight text-[var(--fg)]">
                  {item.question}
                </h3>
                <p class="mt-1.5 text-[13.5px] leading-relaxed text-[var(--muted)]">
                  {item.summary}
                </p>

                <ul class="mt-4 flex flex-col gap-2 text-[13px] text-[var(--fg-2)]">
                  {item.bullets.map((b) => (
                    <li key={b} class="flex items-start gap-2">
                      <IconCheck size={13} class="mt-1 shrink-0 text-[var(--seg-cache)]" />
                      <span>{b}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div class="mt-5 border-t border-[var(--border)] pt-3.5">
                <button
                  type="button"
                  onClick={() => onJumpDemo({ id: item.id, tab: item.tab, action: item.action })}
                  class="inline-flex cursor-pointer items-center gap-1.5 text-[12.5px] font-semibold text-[var(--accent-ink)] transition-opacity hover:opacity-80"
                >
                  <span>{h.tryLive}</span>
                  <IconArrowRight size={13} />
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* 2. Swarm & Multi-Session Cockpit + CLI /statusline */}
      <section class="mt-12 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-8">
        <div class="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)] lg:items-center">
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

          <div class="bento-well p-4 sm:p-5">
            <div class="flex items-center gap-2 font-mono text-[11px] font-semibold text-[var(--fg-2)]">
              <IconTerminal size={13} class="text-[var(--seg-cache)]" />
              <span>{h.swarm.cliLabel}</span>
            </div>
            <div class="mt-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 font-mono text-[12px] text-[var(--fg)]">
              <span class="mr-2 select-none text-[var(--seg-cache)]">$</span>
              <span>{h.swarm.cliCmd}</span>
            </div>
            <div class="mt-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 font-mono text-[11px] text-[var(--muted)] tabular-nums">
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
      </section>

      {/* 3. Live Dual-Source Gemini Pulse Mini-Table */}
      <section class="mt-12 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-8">
        <div class="flex flex-wrap items-end justify-between gap-4">
          <div class="max-w-2xl">
            <div class="flex items-center gap-2">
              <span class="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--seg-cache)]">
                {h.pulseStrip.eyebrow}
              </span>
              <span
                class="rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold"
                style={{
                  background: pulseLive ? 'var(--tint-ok)' : 'var(--surface-2)',
                  color: pulseLive ? 'var(--seg-cache)' : 'var(--muted)',
                }}
              >
                {pulseLive ? h.pulseStrip.liveTag : h.pulseStrip.fallbackTag}
              </span>
            </div>
            <h3 class="display-heading mt-1.5 text-[22px] font-bold tracking-tight text-[var(--fg)] sm:text-[26px]">
              {h.pulseStrip.title}
            </h3>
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

        <div class="mt-5 overflow-x-auto">
          <table class="w-full border-collapse text-left text-[12.5px] tabular-nums">
            <thead>
              <tr class="border-b border-[var(--border)] text-[10.5px] font-semibold uppercase tracking-wide text-[var(--faint)]">
                <th class="py-2 pr-4">{h.pulseStrip.colModel}</th>
                <th class="py-2 pr-4">{h.pulseStrip.colOr}</th>
                <th class="py-2 pr-4">{h.pulseStrip.colVercel}</th>
                <th class="py-2 text-right">{h.pulseStrip.colUptime}</th>
              </tr>
            </thead>
            <tbody>
              {pulseRows.map((row) => (
                <tr key={row.family} class="border-b border-[var(--border)]/60 last:border-b-0">
                  <td class="py-2.5 pr-4 font-semibold text-[var(--fg)] whitespace-nowrap">
                    <span class="inline-flex items-center gap-2">
                      <span class="h-2 w-2 rounded-full" style={{ background: row.color }} />
                      <span>{row.label}</span>
                    </span>
                  </td>
                  <td class="py-2.5 pr-4 font-mono text-[var(--fg-2)] whitespace-nowrap">
                    <span class="font-semibold text-[var(--fg)]">
                      {row.orTtft !== null ? `${row.orTtft.toFixed(1)}s` : '--'}
                    </span>
                    <span class="mx-1.5 text-[var(--faint)]">·</span>
                    <span>{row.orTps !== null ? `${Math.round(row.orTps)} t/s` : '--'}</span>
                  </td>
                  <td class="py-2.5 pr-4 font-mono text-[var(--fg-2)] whitespace-nowrap">
                    {row.vercelTtft !== null || row.vercelTps !== null ? (
                      <>
                        <span class="font-semibold text-[var(--fg)]">
                          {row.vercelTtft !== null ? `${row.vercelTtft.toFixed(1)}s` : '--'}
                        </span>
                        <span class="mx-1.5 text-[var(--faint)]">·</span>
                        <span>{row.vercelTps !== null ? `${Math.round(row.vercelTps)} t/s` : '--'}</span>
                      </>
                    ) : (
                      <span class="text-[var(--faint)]">--</span>
                    )}
                  </td>
                  <td class="py-2.5 text-right font-mono whitespace-nowrap">
                    <span
                      class="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                      style={{
                        background:
                          row.status === 'outage'
                            ? 'var(--tint-bad)'
                            : row.status === 'degraded'
                              ? 'var(--tint-out)'
                              : 'var(--tint-ok)',
                        color:
                          row.status === 'outage'
                            ? 'var(--seg-bad)'
                            : row.status === 'degraded'
                              ? 'var(--seg-out)'
                              : 'var(--seg-cache)',
                      }}
                    >
                      {fmtUptime(row.orUptime)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 4. Compact 2-Column "Also Included" Checklist */}
      <section class="mt-14">
        <h3 class="display-heading text-[20px] font-semibold text-[var(--fg)] sm:text-[22px]">
          {h.also.heading}
        </h3>
        <div class="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {h.also.items.map((item) => (
            <div
              key={item.id}
              class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4"
            >
              <div class="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--fg)]">
                <AlsoIcon id={item.id} />
                <span>{item.title}</span>
              </div>
              <p class="mt-1.5 text-[12.5px] leading-relaxed text-[var(--muted)]">{item.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* 5. Security & 3-Q FAQ */}
      <section class="mt-14 border-t border-[var(--border)] pt-12">
        <div class="flex items-center gap-2 text-[var(--fg)]">
          <IconShield size={16} class="text-[var(--seg-cache)]" />
          <h3 class="display-heading text-[20px] font-semibold sm:text-[22px]">
            {h.faq.heading}
          </h3>
        </div>
        <div class="mt-5 grid gap-4 md:grid-cols-3">
          {h.faq.items.map((item) => (
            <div
              key={item.q}
              class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5"
            >
              <h4 class="text-[13.5px] font-semibold text-[var(--fg)]">{item.q}</h4>
              <p class="mt-2 text-[12.5px] leading-relaxed text-[var(--muted)]">{item.a}</p>
            </div>
          ))}
        </div>
      </section>

      {/* 6. Closing Install CTA */}
      <section class="mt-14 rounded-2xl border border-[var(--border-strong)] bg-[var(--surface)] p-6 sm:p-8">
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
