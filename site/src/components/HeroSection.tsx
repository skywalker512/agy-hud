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
  onJumpDemo,
}: HeroSectionProps) {
  const versionTag = `v${pluginManifest.version}`;
  const isZh = locale === 'zh';
  const h = copy.highlights;
  const [activeQ, setActiveQ] = useState<string | null>(null);
  const [railProgress, setRailProgress] = useState<number>(0);
  const [railGeom, setRailGeom] = useState<{ top: number; height: number }>({ top: 34, height: 0 });

  const listRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Record<string, HTMLElement | null>>({});
  const activeQRef = useRef<string | null>(null);
  const committedDemoQRef = useRef<string | null>(null);
  const manualLockScrollYRef = useRef<number | null>(null);
  const manualLockUntilRef = useRef<number>(0);
  const clickLockUntilRef = useRef<number>(0);
  const settleTimerRef = useRef<number | null>(null);
  const questionsRef = useRef(h.questions);
  questionsRef.current = h.questions;
  const onJumpDemoRef = useRef(onJumpDemo);
  onJumpDemoRef.current = onJumpDemo;

  // Yield scroll takeover whenever user explicitly triggers a non-chapter demo view (Try pill or lower CTA)
  useEffect(() => {
    if (!demoJump) return;
    if (demoJump.id === 'hero-live') return;
    const matched = questionsRef.current.find((q) => q.id === demoJump.id);
    if (!matched) {
      manualLockUntilRef.current = performance.now() + 950;
      manualLockScrollYRef.current = typeof window !== 'undefined' ? window.scrollY : 0;
      activeQRef.current = null;
      committedDemoQRef.current = null;
      setActiveQ(null);
    }
  }, [demoJump]);

  // Measure exact progress rail span from Dot 01 center to Dot 04 center so it never overshoots into bottom runway
  useEffect(() => {
    const listEl = listRef.current;
    if (!listEl) return;
    const DOT_OFFSET_Y = 34; // top-7 (28px) + 1px border + 5px dot radius
    const measureRail = () => {
      const qs = questionsRef.current;
      if (qs.length < 2) return;
      const firstEl = cardRefs.current[qs[0].id];
      const lastEl = cardRefs.current[qs[qs.length - 1].id];
      if (!firstEl || !lastEl) return;
      const top = firstEl.offsetTop + DOT_OFFSET_Y;
      const height = Math.max(0, lastEl.offsetTop - firstEl.offsetTop);
      setRailGeom((prev) => (prev.top === top && prev.height === height ? prev : { top, height }));
    };
    measureRail();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measureRail);
    ro.observe(listEl);
    for (const q of h.questions) {
      const el = cardRefs.current[q.id];
      if (el) ro.observe(el);
    }
    return () => ro.disconnect();
  }, [h.questions]);

  // Apple-grade Sticky Scrollytelling engine (desktop lg+):
  // - Continuous 0..1 chapter rail progress aligned dead-center with Dot 01 -> Dot 04
  // - Golden focus-line distance (44% vh) with 36px hysteresis (zero boundary jitter)
  // - 115ms settle debounce so rapid wheel flings skip intermediate cards smoothly
  // - Clean reset to flagship Live top when scrolling back to Hero, and quiet release below Chapter 4
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const DOT_OFFSET_Y = 34;
    let rafId = 0;

    const clearSettle = () => {
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
    };

    const evaluate = () => {
      rafId = 0;
      if (!mq.matches) {
        clearSettle();
        if (activeQRef.current !== null) {
          activeQRef.current = null;
          setActiveQ(null);
        }
        return;
      }

      const listEl = listRef.current;
      const qs = questionsRef.current;
      if (!listEl || qs.length === 0) return;

      const now = performance.now();
      const vh = window.innerHeight || 800;
      const focusY = vh * 0.44;

      // Always keep continuous rail progress fluid, even during click-scroll animation
      const firstEl = cardRefs.current[qs[0].id];
      const lastEl = cardRefs.current[qs[qs.length - 1].id];
      if (firstEl && lastEl) {
        const firstRect = firstEl.getBoundingClientRect();
        const lastRect = lastEl.getBoundingClientRect();
        const firstDotY = firstRect.top + DOT_OFFSET_Y;
        const lastDotY = lastRect.top + DOT_OFFSET_Y;
        const span = Math.max(1, lastDotY - firstDotY);
        const rawProg = Math.max(0, Math.min(1, (focusY - firstDotY) / span));
        setRailProgress((prev) => (Math.abs(prev - rawProg) < 0.004 ? prev : rawProg));

        // During programmatic smooth scroll (lower CTA jump), hold lock & update anchor once settled
        if (now < manualLockUntilRef.current) {
          manualLockScrollYRef.current = window.scrollY;
          return;
        }
        if (manualLockScrollYRef.current !== null) {
          if (Math.abs(window.scrollY - manualLockScrollYRef.current) < 180) {
            return;
          }
          manualLockScrollYRef.current = null;
        }
        if (now < clickLockUntilRef.current) {
          return;
        }

        // Back at Hero top (or initial mount at scrollY=0 on tall 1440p monitors): restore calm flagship Live view
        if (window.scrollY < 24 || firstRect.top > vh * 0.72) {
          clearSettle();
          if (activeQRef.current !== null) {
            activeQRef.current = null;
            setActiveQ(null);
          }
          if (committedDemoQRef.current !== null) {
            committedDemoQRef.current = null;
            onJumpDemoRef.current({ id: 'hero-live', tab: 'live', action: 'live-top' });
          }
          return;
        }

        // Scrolled completely past Chapter 4 into lower sections: quietly release active chapter highlight
        if (lastRect.bottom < vh * 0.14) {
          clearSettle();
          if (activeQRef.current !== null) {
            activeQRef.current = null;
            setActiveQ(null);
          }
          return;
        }
      }

      // Pick nearest card center to the golden focus line with 36px hysteresis
      let bestId: string | null = null;
      let bestDist = Infinity;
      let currentDist = Infinity;

      for (const q of qs) {
        const el = cardRefs.current[q.id];
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        const center = rect.top + rect.height * 0.5;
        const dist = Math.abs(center - focusY);
        if (q.id === activeQRef.current) currentDist = dist;
        if (dist < bestDist) {
          bestDist = dist;
          bestId = q.id;
        }
      }

      const HYSTERESIS_PX = 36;
      const shouldSwitch =
        bestId !== null &&
        bestId !== activeQRef.current &&
        (activeQRef.current === null || bestDist + HYSTERESIS_PX < currentDist);

      if (shouldSwitch && bestId) {
        activeQRef.current = bestId;
        setActiveQ(bestId);

        // Debounce iframe postMessage slightly so rapid wheel flings skip intermediate cards smoothly
        clearSettle();
        const targetId = bestId;
        settleTimerRef.current = window.setTimeout(() => {
          settleTimerRef.current = null;
          if (activeQRef.current !== targetId || committedDemoQRef.current === targetId) return;
          const q = questionsRef.current.find((item) => item.id === targetId);
          if (q) {
            committedDemoQRef.current = q.id;
            onJumpDemoRef.current({ id: q.id, tab: q.tab, action: q.action });
          }
        }, 115);
      }
    };

    const onScroll = () => {
      if (!rafId) rafId = window.requestAnimationFrame(evaluate);
    };
    const onUserInterrupt = () => {
      clickLockUntilRef.current = 0;
    };

    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    window.addEventListener('wheel', onUserInterrupt, { passive: true });
    window.addEventListener('touchstart', onUserInterrupt, { passive: true });
    mq.addEventListener?.('change', onScroll);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      clearSettle();
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      window.removeEventListener('wheel', onUserInterrupt);
      window.removeEventListener('touchstart', onUserInterrupt);
      mq.removeEventListener?.('change', onScroll);
    };
  }, []);

  const handleCardClick = (item: (typeof h.questions)[number]) => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    manualLockScrollYRef.current = null;
    manualLockUntilRef.current = 0;
    clickLockUntilRef.current = performance.now() + 650;
    activeQRef.current = item.id;
    committedDemoQRef.current = item.id;
    setActiveQ(item.id);
    onJumpDemo({ id: item.id, tab: item.tab, action: item.action });

    // On desktop, gently center the clicked chapter card so visual & demo state feel anchored together
    if (typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches) {
      const el = cardRefs.current[item.id];
      if (el) {
        const rect = el.getBoundingClientRect();
        const targetY = window.scrollY + rect.top - window.innerHeight * 0.44 + rect.height * 0.5;
        if (Math.abs(targetY - window.scrollY) > 48) {
          window.scrollTo({ top: Math.max(0, Math.round(targetY)), behavior: 'smooth' });
        }
      }
    }
  };

  const activeChapterIdx = activeQ ? h.questions.findIndex((q) => q.id === activeQ) : -1;
  const activeChapterLabel =
    activeChapterIdx >= 0
      ? `0${activeChapterIdx + 1} · ${h.questions[activeChapterIdx].tag}`
      : null;

  return (
    <section id="top" class="relative pt-5 pb-16 sm:pt-6 lg:pt-4 sm:pb-24">
      <div class="mx-auto max-w-6xl px-4 sm:px-6">
        {/* Classic 2-column grid: left Hero + Apple-grade 4-Chapter Scrollytelling; right pre-pinned full-height sticky HUD */}
        <div class="grid items-start gap-10 lg:grid-cols-[minmax(0,1.06fr)_minmax(384px,436px)] xl:grid-cols-[minmax(0,1.08fr)_minmax(410px,452px)] lg:gap-14">
          {/* Left column: Optically centered Hero Pitch + Scrollytelling 4 Core Questions */}
          <div class="min-w-0">
            <div class="lg:flex lg:min-h-[calc(var(--demo-h)-68px)] lg:flex-col lg:justify-center lg:py-4">
              <div class="mb-5">
                <span class="inline-flex max-w-full items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1 font-mono text-[11.5px] font-medium text-[var(--fg-2)]">
                  <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--seg-cache)]" />
                  <span class="truncate">
                    {versionTag} · {copy.hero.badgeSuffix}
                  </span>
                </span>
              </div>

              <h1
                class={`display-heading text-balance text-[34px] font-bold text-[var(--fg)] sm:text-[46px] lg:text-[52px] ${
                  isZh ? 'leading-[1.16] lg:leading-[1.14]' : 'leading-[1.08] lg:leading-[1.06]'
                }`}
              >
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

            {/* 4 Core Questions — Apple-Grade Sticky Scroll Narrative with Measured Progress Rail & Bottom Runway */}
            <div id="overview" class="mt-12 scroll-mt-24 border-t border-[var(--border)] pt-10 lg:mt-6 lg:pt-12">
              <p class="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--accent-ink)]">
                {h.eyebrow}
              </p>
              <h2 class="display-heading text-balance mt-2 text-[24px] font-bold tracking-tight text-[var(--fg)] sm:text-[32px]">
                {isZh ? (
                  <>
                    <span>把 Antigravity 的每个黑盒，</span>
                    <span class="text-[var(--muted)]">变成透明仪表盘。</span>
                  </>
                ) : (
                  <>
                    <span>Every Antigravity blind spot. </span>
                    <span class="text-[var(--muted)]">Visible in one calm pane.</span>
                  </>
                )}
              </h2>
              <p class="mt-2.5 text-[14.5px] leading-relaxed text-[var(--muted)]">
                {isZh
                  ? '缓慢向下滚动或点击任意章节——真实侧边栏会顺滑同步到对应视图。'
                  : 'Scroll gently or click any chapter — the live HUD follows right along.'}
              </p>

              {/* Chapter list with exact-measured vertical progress rail + generous bottom runway so Ch4 never unpins early */}
              <div
                ref={listRef}
                class="relative mt-9 flex flex-col gap-6 sm:gap-8 lg:gap-14 lg:pl-7 lg:pb-[clamp(260px,calc(var(--demo-h)*0.56),540px)]"
              >
                {/* Continuous Vertical Progress Track (lg+, spans dead-center Dot 01 -> Dot 04) */}
                {railGeom.height > 0 && (
                  <div
                    aria-hidden="true"
                    class="pointer-events-none absolute left-2 hidden w-[2px] rounded-full bg-[var(--border)] lg:block"
                    style={{ top: `${railGeom.top}px`, height: `${railGeom.height}px` }}
                  >
                    <div
                      class="w-full rounded-full bg-[var(--accent)] transition-[height] duration-150 ease-out"
                      style={{ height: `${Math.round(railProgress * 100)}%` }}
                    />
                  </div>
                )}

                {h.questions.map((item, idx) => {
                  const isActive = activeQ === item.id;
                  const hasAnyActive = activeQ !== null;
                  const isPassed = activeChapterIdx >= 0 && idx <= activeChapterIdx;
                  return (
                    <article
                      key={item.id}
                      data-qid={item.id}
                      role="button"
                      tabIndex={0}
                      ref={(el) => {
                        cardRefs.current[item.id] = el;
                      }}
                      onClick={() => handleCardClick(item)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleCardClick(item);
                        }
                      }}
                      class={`scroll-chapter-card relative cursor-pointer p-5 sm:p-6 ${
                        isActive
                          ? 'is-active'
                          : hasAnyActive
                            ? 'is-dimmed'
                            : ''
                      }`}
                    >
                      {/* Timeline node dot aligned dead-center on the left rail (top-7 = 28px, +1px border + 5px radius = 34px) */}
                      <span
                        aria-hidden="true"
                        class={`pointer-events-none absolute top-7 -left-[25px] hidden h-2.5 w-2.5 rounded-full border-2 transition-all duration-300 lg:block ${
                          isActive
                            ? 'scale-125 border-[var(--accent)] bg-[var(--accent)] shadow-[0_0_0_4px_var(--tint-accent)]'
                            : isPassed
                              ? 'border-[var(--accent)] bg-[var(--bg)]'
                              : 'border-[var(--border-strong)] bg-[var(--bg)]'
                        }`}
                      />

                      <div class="flex items-center justify-between gap-2">
                        <span class="inline-flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                          <span class="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-2)]">
                            <QuestionIcon id={item.id} />
                          </span>
                          <span class="text-[var(--faint)]">0{idx + 1}</span>
                          <span>{item.tag}</span>
                        </span>
                        <span
                          class={`inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold transition-colors ${
                            isActive ? 'text-[var(--accent-ink)]' : 'text-[var(--faint)]'
                          }`}
                        >
                          {isActive ? (
                            <>
                              <span class="h-1.5 w-1.5 rounded-full bg-[var(--accent-ink)]" />
                              <span>{isZh ? '右侧同步中' : 'Synced live'}</span>
                            </>
                          ) : (
                            <>
                              <span>{h.tryLive}</span>
                              <IconArrowRight size={12} />
                            </>
                          )}
                        </span>
                      </div>

                      <h3 class="mt-3.5 text-[18px] font-semibold tracking-tight text-[var(--fg)] sm:text-[19px]">
                        {item.question}
                      </h3>
                      <p class="mt-1.5 text-[13.5px] leading-relaxed text-[var(--muted)]">
                        {item.summary}
                      </p>

                      <ul class="mt-4 flex flex-col gap-1.5 text-[13px] text-[var(--fg-2)]">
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

          {/* Right column: Pre-pinned full-height sticky real AGY-HUD side pane */}
          <div class="relative lg:sticky lg:top-[72px]">
            <LiveHudFrame
              locale={locale}
              theme={theme}
              activeThemeId={activeThemeId}
              contrast={contrast}
              jumpCmd={demoJump}
              activeChapterLabel={activeChapterLabel}
              onCycleTheme={onCycleTheme}
              onSelectTheme={onSelectTheme}
              onJumpDemo={onJumpDemo}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
