import { useEffect, useRef, useState } from 'preact/hooks';
import pluginManifest from '../../../plugin/plugin.json';
import type { Locale, SiteCopy } from '../i18n/content';
import type { AgyTheme, ContrastMode } from '../themes/agyThemes';
import { IconActivity, IconArrowRight, IconCheck, IconClock, IconGauge, IconLayers } from './Icons';
import { InstallSwitcher } from './InstallSwitcher';
import { LiveHudFrame, type DemoJumpCmd, type DemoJumpRequest } from './LiveHudFrame';

interface HeroSectionProps {
  locale: Locale;
  theme: AgyTheme;
  activeThemeId: string;
  contrast: ContrastMode;
  copy: SiteCopy;
  demoJump: DemoJumpCmd | null;
  onCycleTheme: () => void;
  onSelectTheme: (themeId: string) => void;
  onPreviewTheme: (themeId: string | null) => void;
  onJumpDemo: (req: DemoJumpRequest) => void;
}

function QuestionIcon({ id }: { id: string }) {
  if (id === 'quota') return <IconGauge size={16} class="text-[var(--seg-out)]" />;
  if (id === 'context') return <IconLayers size={16} class="text-[var(--accent-ink)]" />;
  if (id === 'cache') return <IconClock size={16} class="text-[var(--seg-cache)]" />;
  return <IconActivity size={16} class="text-[var(--seg-think)]" />;
}

export function HeroSection({
  locale,
  theme,
  activeThemeId,
  contrast,
  copy,
  demoJump,
  onCycleTheme,
  onSelectTheme,
  onPreviewTheme,
  onJumpDemo,
}: HeroSectionProps) {
  const versionTag = `v${pluginManifest.version}`;
  const h = copy.highlights;
  const [activeQ, setActiveQ] = useState<string | null>(null);
  const cardRefs = useRef<Record<string, HTMLElement | null>>({});
  const lastObservedRef = useRef<string | null>(null);

  // Scroll-driven sticky narrative on desktop (lg+): as each question enters the center band,
  // smoothly switch the sticky real HUD iframe right beside it — zero jump-to-top friction.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    if (!mq.matches) return;

    const io = new IntersectionObserver(
      (entries) => {
        if (!mq.matches) return;
        let best: { id: string; ratio: number } | null = null;
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.qid;
          if (!id || !entry.isIntersecting) continue;
          if (!best || entry.intersectionRatio > best.ratio) {
            best = { id, ratio: entry.intersectionRatio };
          }
        }
        if (best && best.id !== lastObservedRef.current) {
          lastObservedRef.current = best.id;
          const q = h.questions.find((item) => item.id === best!.id);
          if (q) {
            setActiveQ(q.id);
            onJumpDemo({ id: q.id, tab: q.tab, action: q.action });
          }
        }
      },
      { rootMargin: '-28% 0px -42% 0px', threshold: [0.15, 0.4, 0.7] },
    );

    for (const q of h.questions) {
      const el = cardRefs.current[q.id];
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, [h.questions, onJumpDemo]);

  return (
    <section id="top" class="relative pt-8 pb-16 sm:pt-12 sm:pb-20">
      <div class="mx-auto max-w-6xl px-4 sm:px-6">
        {/* Shared 2-column grid: left scrolls through Hero + 4 Core Questions while right HUD iframe stays sticky */}
        <div class="grid items-start gap-10 lg:grid-cols-[minmax(0,1.06fr)_minmax(380px,432px)] lg:gap-14">
          {/* Left column: Hero Pitch + Scroll Narrative of 4 Core Questions */}
          <div class="min-w-0">
            <div class="lg:min-h-[600px] lg:pt-5">
              <div class="mb-5">
                <span class="inline-flex max-w-full items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1 font-mono text-[11.5px] font-medium text-[var(--fg-2)]">
                  <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--seg-cache)]" />
                  <span class="truncate">
                    {versionTag} · {copy.hero.badgeSuffix}
                  </span>
                </span>
              </div>

              <h1 class="display-heading text-[36px] leading-[1.08] font-bold text-[var(--fg)] sm:text-[48px] lg:text-[52px] lg:leading-[1.06]">
                {copy.hero.headline}
              </h1>

              <p class="mt-5 max-w-xl text-[15.5px] leading-[1.68] text-[var(--muted)] sm:text-[16.5px]">
                {copy.hero.subhead}
              </p>

              {/* Immediate 1-line install right in the Hero */}
              <div id="install" class="mt-7 max-w-xl scroll-mt-24">
                <InstallSwitcher locale={locale} copy={copy} />
              </div>

              {/* 3 crisp security & architecture trust badges */}
              <div class="mt-4 flex flex-wrap items-center gap-2">
                {copy.hero.trustBadges.map((badge) => (
                  <span
                    key={badge}
                    class="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)]/75 px-2.5 py-1 font-mono text-[11px] text-[var(--fg-2)]"
                  >
                    <IconCheck size={11} class="text-[var(--seg-cache)]" />
                    <span>{badge}</span>
                  </span>
                ))}
              </div>
            </div>

            {/* 4 Core Questions — Sticky Scroll Narrative driving the real HUD beside it */}
            <div id="overview" class="mt-14 scroll-mt-24 border-t border-[var(--border)] pt-12 lg:mt-16">
              <p class="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--accent-ink)]">
                {h.eyebrow}
              </p>
              <h2 class="display-heading mt-2 text-[24px] font-bold tracking-tight text-[var(--fg)] sm:text-[30px]">
                {h.heading}
              </h2>
              <p class="mt-2.5 text-[14.5px] leading-relaxed text-[var(--muted)]">{h.subhead}</p>

              <div class="mt-8 flex flex-col gap-5">
                {h.questions.map((item) => {
                  const isActive = activeQ === item.id;
                  return (
                    <article
                      key={item.id}
                      data-qid={item.id}
                      role="button"
                      tabIndex={0}
                      ref={(el) => {
                        cardRefs.current[item.id] = el;
                      }}
                      onClick={() => {
                        lastObservedRef.current = item.id;
                        setActiveQ(item.id);
                        onJumpDemo({ id: item.id, tab: item.tab, action: item.action });
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          lastObservedRef.current = item.id;
                          setActiveQ(item.id);
                          onJumpDemo({ id: item.id, tab: item.tab, action: item.action });
                        }
                      }}
                      class={`bento-card cursor-pointer p-5 transition-all sm:p-6 ${
                        isActive
                          ? '!border-[var(--accent)] ring-1 ring-[var(--accent)]/35'
                          : 'hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div class="flex items-center justify-between gap-2">
                        <span class="inline-flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                          <span class="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-2)]">
                            <QuestionIcon id={item.id} />
                          </span>
                          <span>{item.tag}</span>
                        </span>
                        <span
                          class={`inline-flex items-center gap-1 font-mono text-[11px] font-semibold transition-colors ${
                            isActive ? 'text-[var(--accent-ink)]' : 'text-[var(--faint)]'
                          }`}
                        >
                          <span>{h.tryLive}</span>
                          <IconArrowRight size={12} />
                        </span>
                      </div>

                      <h3 class="mt-3.5 text-[18px] font-semibold tracking-tight text-[var(--fg)]">
                        {item.question}
                      </h3>
                      <p class="mt-1.5 text-[13.5px] leading-relaxed text-[var(--muted)]">
                        {item.summary}
                      </p>

                      <ul class="mt-3.5 flex flex-col gap-1.5 text-[13px] text-[var(--fg-2)]">
                        {item.bullets.map((b) => (
                          <li key={b} class="flex items-start gap-2">
                            <IconCheck size={13} class="mt-1 shrink-0 text-[var(--seg-cache)]" />
                            <span>{b}</span>
                          </li>
                        ))}
                      </ul>
                    </article>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right column: Sticky real embedded AGY-HUD side pane (stays beside Hero & all 4 questions on lg+) */}
          <div class="relative lg:sticky lg:top-[72px]">
            <LiveHudFrame
              locale={locale}
              theme={theme}
              activeThemeId={activeThemeId}
              contrast={contrast}
              jumpCmd={demoJump}
              onCycleTheme={onCycleTheme}
              onSelectTheme={onSelectTheme}
              onPreviewTheme={onPreviewTheme}
              onJumpDemo={onJumpDemo}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
