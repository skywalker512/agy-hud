import { useCallback, useEffect, useState } from 'preact/hooks';
import { Footer } from './components/Footer';
import { HeroSection } from './components/HeroSection';
import { HighlightsSection } from './components/HighlightsSection';
import type { DemoJumpCmd, DemoJumpRequest } from './components/LiveHudFrame';
import { Navbar } from './components/Navbar';
import { COPY, detectInitialLocale, saveLocale, type Locale } from './i18n/content';
import {
  AGY_THEMES,
  applyAgyThemeToDocument,
  getInitialContrast,
  getInitialThemeId,
  getThemeById,
  saveContrast,
  saveThemeId,
  type ContrastMode,
} from './themes/agyThemes';

export function App() {
  const [themeId, setThemeId] = useState<string>(() => getInitialThemeId());
  const [contrast, setContrast] = useState<ContrastMode>(() => getInitialContrast());
  const [locale, setLocale] = useState<Locale>(() => detectInitialLocale());
  const [demoJump, setDemoJump] = useState<DemoJumpCmd | null>(null);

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
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
    document.title =
      locale === 'zh'
        ? 'AGY-HUD — Google Antigravity 原生遥测侧边栏'
        : 'AGY-HUD — Native Telemetry for Google Antigravity';
    saveLocale(locale);
  }, [locale]);

  const handleCycleTheme = useCallback(() => {
    setThemeId((curr) => {
      const idx = AGY_THEMES.findIndex((t) => t.id === curr);
      const next = AGY_THEMES[(idx + 1) % AGY_THEMES.length];
      return next.id;
    });
  }, []);

  const handleJumpDemo = useCallback((req: DemoJumpRequest, scrollIntoView = false) => {
    setDemoJump((prev) => ({
      seq: (prev?.seq || 0) + 1,
      tab: req.tab,
      action: req.action,
      id: req.id,
    }));
    if (scrollIntoView) {
      const isDesktop = typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches;
      if (isDesktop) {
        // On desktop, #live-demo is pre-pinned at the top of the page; scrolling to top shows it cleanly without crossing Chapter 4
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        const target = document.getElementById('live-demo');
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    }
  }, []);

  const handleHeroJumpDemo = useCallback(
    (req: DemoJumpRequest) => {
      const isDesktop = typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches;
      handleJumpDemo(req, !isDesktop);
    },
    [handleJumpDemo],
  );

  const handleSectionJumpDemo = useCallback(
    (req: DemoJumpRequest) => {
      handleJumpDemo(req, true);
    },
    [handleJumpDemo],
  );

  const copy = COPY[locale];

  return (
    <div class="site-ambient min-h-screen text-[var(--fg)]">
      <Navbar
        locale={locale}
        activeTheme={activeTheme}
        contrast={contrast}
        copy={copy}
        onToggleLocale={() => setLocale((l) => (l === 'en' ? 'zh' : 'en'))}
        onSelectTheme={setThemeId}
        onSelectContrast={setContrast}
      />

      <main>
        <HeroSection
          locale={locale}
          theme={activeTheme}
          activeThemeId={activeTheme.id}
          contrast={contrast}
          copy={copy}
          demoJump={demoJump}
          onCycleTheme={handleCycleTheme}
          onSelectTheme={setThemeId}
          onJumpDemo={handleHeroJumpDemo}
        />
        <HighlightsSection
          locale={locale}
          copy={copy}
          onJumpDemo={handleSectionJumpDemo}
        />
      </main>

      <Footer locale={locale} copy={copy} />
    </div>
  );
}
