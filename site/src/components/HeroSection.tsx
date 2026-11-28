import { useState } from 'preact/hooks';
import pluginManifest from '../../../plugin/plugin.json';
import type { Locale, SiteCopy } from '../i18n/content';
import { AGY_DARK_THEMES, AGY_LIGHT_THEMES, type AgyTheme, type ContrastMode } from '../themes/agyThemes';
import { IconCheck } from './Icons';
import { InstallSwitcher } from './InstallSwitcher';
import { LiveHudFrame, type DemoJumpCmd, type DemoJumpRequest } from './LiveHudFrame';

interface HeroSectionProps {
  locale: Locale;
  theme: AgyTheme;
  activeThemeId: string;
  contrast: ContrastMode;
  copy: SiteCopy;
  demoJump: DemoJumpCmd | null;
  canReturnToFeature?: boolean;
  onReturnToFeature?: () => void;
  onCycleTheme: () => void;
  onSelectTheme: (themeId: string) => void;
  onJumpDemo: (req: DemoJumpRequest) => void;
}

export function HeroSection({
  locale,
  theme,
  activeThemeId,
  contrast,
  copy,
  demoJump,
  canReturnToFeature,
  onReturnToFeature,
  onCycleTheme,
  onSelectTheme,
  onJumpDemo,
}: HeroSectionProps) {
  const isZh = locale === 'zh';
  const [hoveredTheme, setHoveredTheme] = useState<AgyTheme | null>(null);
  const labelTheme = hoveredTheme || theme;
  const versionTag = `v${pluginManifest.version}`;

  return (
    <section id="top" class="relative pt-8 pb-16 sm:pt-12 sm:pb-20">
      <div class="mx-auto max-w-6xl px-4 sm:px-6">
        <div class="grid items-start gap-10 lg:grid-cols-[minmax(0,1.06fr)_minmax(380px,432px)] lg:gap-14">
          {/* Left column: Crisp value proposition + immediate install + 3 trust badges */}
          <div class="min-w-0 lg:pt-6">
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

          {/* Right column: Real embedded AGY-HUD + compact 16-theme swatch dock */}
          <div class="relative">
            <LiveHudFrame
              locale={locale}
              theme={theme}
              contrast={contrast}
              jumpCmd={demoJump}
              canReturnToFeature={canReturnToFeature}
              onReturnToFeature={onReturnToFeature}
              onCycleTheme={onCycleTheme}
              onJumpDemo={onJumpDemo}
            />

            {/* Compact 16-theme dock attached right beneath the live demo */}
            <div class="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface)]/80 px-3 py-2">
              <div class="flex items-center justify-between gap-2 text-[10.5px]">
                <span class="font-mono text-[var(--muted)]">
                  {labelTheme.name} · {labelTheme.mode === 'dark' ? (isZh ? '深色' : 'Dark') : (isZh ? '浅色' : 'Light')}
                </span>
                <span class="font-mono text-[10px] text-[var(--faint)]">
                  {isZh ? '16 套官方主题' : '16 official themes'}
                </span>
              </div>

              <div
                class="mt-1.5 flex flex-wrap items-center gap-1"
                role="radiogroup"
                aria-label={copy.hero.themeStripLabel}
                onMouseLeave={() => setHoveredTheme(null)}
              >
                {AGY_DARK_THEMES.map((th) => {
                  const isActive = activeThemeId === th.id;
                  return (
                    <button
                      key={th.id}
                      type="button"
                      role="radio"
                      aria-checked={isActive}
                      aria-label={`${th.name} (${isZh ? '深色' : 'Dark'})`}
                      title={th.name}
                      onClick={() => onSelectTheme(th.id)}
                      onMouseEnter={() => setHoveredTheme(th)}
                      onFocus={() => setHoveredTheme(th)}
                      onBlur={() => setHoveredTheme(null)}
                      class={`flex h-5 w-5 cursor-pointer items-center justify-center rounded-full transition-transform ${
                        isActive
                          ? 'scale-110 ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--surface)]'
                          : 'hover:scale-115'
                      }`}
                    >
                      <span
                        class="h-3.5 w-3.5 rounded-full border border-white/20"
                        style={{ background: `linear-gradient(135deg, ${th.swatches[0]} 48%, ${th.swatches[2]} 52%)` }}
                      />
                    </button>
                  );
                })}
                <span class="mx-0.5 h-3.5 w-px bg-[var(--border-strong)]" aria-hidden="true" />
                {AGY_LIGHT_THEMES.map((th) => {
                  const isActive = activeThemeId === th.id;
                  return (
                    <button
                      key={th.id}
                      type="button"
                      role="radio"
                      aria-checked={isActive}
                      aria-label={`${th.name} (${isZh ? '浅色' : 'Light'})`}
                      title={th.name}
                      onClick={() => onSelectTheme(th.id)}
                      onMouseEnter={() => setHoveredTheme(th)}
                      onFocus={() => setHoveredTheme(th)}
                      onBlur={() => setHoveredTheme(null)}
                      class={`flex h-5 w-5 cursor-pointer items-center justify-center rounded-full transition-transform ${
                        isActive
                          ? 'scale-110 ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--surface)]'
                          : 'hover:scale-115'
                      }`}
                    >
                      <span
                        class="h-3.5 w-3.5 rounded-full border border-black/20"
                        style={{ background: `linear-gradient(135deg, ${th.swatches[0]} 48%, ${th.swatches[2]} 52%)` }}
                      />
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
