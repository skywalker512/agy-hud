import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Locale } from '../i18n/content';
import {
  AGY_THEMES,
  buildHostThemePayload,
  type AgyTheme,
  type ContrastMode,
} from '../themes/agyThemes';
import { IconActivity, IconClock, IconSpark, IconSwarm } from './Icons';
import { SegmentedControl, type SegmentedOption } from './SegmentedControl';

export interface DemoJumpRequest {
  id: string;
  tab: 'live' | 'calls' | 'quota' | 'pulse';
  action?: 'live-top' | 'context' | 'simulate-ttft' | 'swarm' | 'calls-top' | 'global-trend' | 'quota' | 'cache-ttl' | 'wrapped';
}

export interface DemoJumpCmd extends DemoJumpRequest {
  seq: number;
}

interface LiveHudFrameProps {
  locale: Locale;
  theme: AgyTheme;
  activeThemeId: string;
  contrast: ContrastMode;
  jumpCmd?: DemoJumpCmd | null;
  activeChapterLabel?: string | null;
  onCycleTheme: () => void;
  onSelectTheme: (themeId: string) => void;
  onJumpDemo: (req: DemoJumpRequest) => void;
}

export function LiveHudFrame({
  locale,
  theme,
  activeThemeId,
  contrast,
  jumpCmd,
  activeChapterLabel,
  onCycleTheme,
  onSelectTheme,
  onJumpDemo,
}: LiveHudFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const initialLangRef = useRef<Locale>(locale);
  const initialModeRef = useRef<'dark' | 'light'>(theme.mode);
  const iframeReadyRef = useRef<boolean>(false);
  const pendingJumpRef = useRef<DemoJumpCmd | null>(null);
  const [activeStop, setActiveStop] = useState<string>('');
  const [hoveredThemeName, setHoveredThemeName] = useState<string | null>(null);
  const [pulseGlow, setPulseGlow] = useState<boolean>(false);
  const [frameReady, setFrameReady] = useState<boolean>(false);
  const isZh = locale === 'zh';

  const syncFrame = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      {
        type: 'theme-change',
        payload: buildHostThemePayload(theme, contrast),
      },
      '*',
    );
    win.postMessage({ type: 'agy-demo-locale', lang: locale }, '*');
  }, [theme, contrast, locale]);

  const syncFrameRef = useRef(syncFrame);
  syncFrameRef.current = syncFrame;

  const markFrameReady = useCallback(() => {
    iframeReadyRef.current = true;
    syncFrameRef.current();
    setFrameReady(true);
    const queued = pendingJumpRef.current;
    if (queued) {
      pendingJumpRef.current = null;
      const win = iframeRef.current?.contentWindow;
      win?.postMessage(
        { type: 'agy-demo-navigate', tab: queued.tab, action: queued.action || '' },
        '*',
      );
    }
  }, []);

  useEffect(() => {
    syncFrame();
  }, [syncFrame]);

  useEffect(() => {
    if (!jumpCmd) return;
    const mappedStop =
      jumpCmd.action === 'simulate-ttft'
        ? 'simulate-ttft'
        : jumpCmd.action === 'global-trend'
          ? 'global-trend'
          : jumpCmd.action === 'swarm'
            ? 'swarm'
            : jumpCmd.action === 'wrapped'
              ? 'wrapped'
              : '';
    setActiveStop(mappedStop);
    setPulseGlow(true);
    const glowTimer = window.setTimeout(() => setPulseGlow(false), 380);
    const win = iframeRef.current?.contentWindow;
    if (!iframeReadyRef.current || !win) {
      pendingJumpRef.current = jumpCmd;
      return () => window.clearTimeout(glowTimer);
    }
    win.postMessage(
      {
        type: 'agy-demo-navigate',
        tab: jumpCmd.tab,
        action: jumpCmd.action || '',
      },
      '*',
    );
    return () => window.clearTimeout(glowTimer);
  }, [jumpCmd]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (
        event.source === iframeRef.current?.contentWindow &&
        event.data &&
        event.data.type === 'agy-demo-ready'
      ) {
        markFrameReady();
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, [markFrameReady]);

  const tourStops = useMemo<
    Array<DemoJumpRequest & { label: string; icon: 'clock' | 'activity' | 'swarm' | 'spark' }>
  >(
    () => [
      { id: 'simulate-ttft', tab: 'live', action: 'simulate-ttft', label: isZh ? '等首字' : 'TTFT', icon: 'clock' },
      { id: 'global-trend', tab: 'pulse', action: 'global-trend', label: isZh ? '大盘' : 'Pulse', icon: 'activity' },
      { id: 'swarm', tab: 'live', action: 'swarm', label: 'Swarm', icon: 'swarm' },
      { id: 'wrapped', tab: 'quota', action: 'wrapped', label: isZh ? '战报' : 'Poster', icon: 'spark' },
    ],
    [isZh],
  );

  const renderIcon = (kind: 'clock' | 'activity' | 'swarm' | 'spark') => {
    if (kind === 'clock') return <IconClock size={11} class="shrink-0" />;
    if (kind === 'activity') return <IconActivity size={11} class="shrink-0" />;
    if (kind === 'swarm') return <IconSwarm size={11} class="shrink-0" />;
    return <IconSpark size={11} class="shrink-0" />;
  };

  const tourOptions = useMemo<SegmentedOption<string>[]>(
    () =>
      tourStops.map((stop) => ({
        value: stop.id,
        label: (
          <span class="inline-flex min-w-0 items-center justify-center gap-1">
            {renderIcon(stop.icon)}
            <span class="truncate">{stop.label}</span>
          </span>
        ),
      })),
    [tourStops],
  );

  return (
    <div
      id="live-demo"
      class={`flex w-full scroll-mt-20 flex-col overflow-hidden rounded-2xl border bg-[var(--surface)] transition-[border-color,box-shadow] duration-300 lg:h-[var(--demo-h)] ${
        pulseGlow
          ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/30'
          : 'border-[var(--border-strong)]'
      }`}
      style={{ boxShadow: 'var(--hud-frame-shadow)' }}
    >
      {/* Antigravity Auxiliary Side-Pane Chrome */}
      <div class="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2">
        <div class="flex min-w-0 items-center gap-2">
          <span class="flex items-center gap-1" aria-hidden="true">
            <span class="h-2 w-2 rounded-full bg-[var(--border-strong)]" />
            <span class="h-2 w-2 rounded-full bg-[var(--border-strong)]" />
            <span class="h-2 w-2 rounded-full bg-[var(--border-strong)]" />
          </span>
          {activeChapterLabel ? (
            <span class="inline-flex min-w-0 items-center gap-1.5 truncate rounded-full bg-[var(--tint-accent)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent-ink)]">
              <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-ink)]" />
              <span class="truncate">{activeChapterLabel}</span>
            </span>
          ) : (
            <span class="inline-flex min-w-0 items-center gap-1.5 truncate font-mono text-[10.5px] font-medium text-[var(--muted)]">
              <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--seg-cache)]" />
              <span class="truncate text-[var(--fg-2)]">
                {isZh ? '真实侧边栏 · 直接交互' : 'Live Sidecar · Interactive'}
              </span>
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onCycleTheme}
          title={isZh ? '点击切换下一套 Antigravity 主题' : 'Click to cycle Antigravity theme'}
          class="tactile-btn inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--fg-2)] hover:border-[var(--border-strong)] hover:text-[var(--fg)]"
        >
          <span
            class="h-2 w-2 rounded-full"
            style={{ backgroundColor: theme.swatches[2] }}
          />
          <span class="max-w-[116px] truncate">{theme.name}</span>
          {contrast === 'strong' && (
            <span class="text-[9px] text-[var(--muted)]">HC</span>
          )}
        </button>
      </div>

      {/* Real compiled `web/` HUD iframe driven by shared fixture + live host theme sync */}
      <iframe
        ref={iframeRef}
        src={`./hud-demo/?lang=${initialLangRef.current}&mode=${initialModeRef.current}`}
        title={isZh ? 'AGY-HUD 真实交互面板预览' : 'AGY-HUD Real Interactive Panel Preview'}
        onLoad={markFrameReady}
        class={`block h-[560px] w-full overscroll-contain border-0 bg-[var(--bg)] transition-opacity duration-200 sm:h-[620px] lg:h-auto lg:min-h-0 lg:flex-1 ${
          frameReady ? 'opacity-100' : 'opacity-0'
        }`}
      />

      {/* Interactive Feature Tour Sliding Segmented Bar */}
      <div class="flex shrink-0 items-center gap-2 border-t border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5">
        <span class="shrink-0 font-mono text-[9.5px] font-semibold uppercase tracking-wide text-[var(--faint)]">
          {isZh ? '演示' : 'Try'}
        </span>
        <SegmentedControl
          fullWidth
          ariaLabel={isZh ? '快捷演示场景' : 'Demo tour scenes'}
          options={tourOptions}
          value={activeStop}
          onChange={(id) => {
            const stop = tourStops.find((s) => s.id === id);
            if (stop) onJumpDemo(stop);
          }}
          class="rounded-lg border border-[var(--border)] bg-[var(--surface-2)]/70 p-0.5"
          indicatorClass="rounded-md bg-[var(--surface)] ring-1 ring-[var(--border-strong)] shadow-2xs"
          buttonClass="flex min-w-0 items-center justify-center rounded-md px-1.5 py-1 font-mono text-[10px] font-medium text-[var(--muted)] hover:text-[var(--fg)] data-[active=true]:text-[var(--accent-ink)]"
        />
      </div>

      {/* Tactile 16-theme quick swatch bar (click to switch; hover only previews name, zero screen flash) */}
      <div
        class="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--bg-subtle)]/75 px-3 py-1.5"
        onMouseLeave={() => setHoveredThemeName(null)}
      >
        <span class="min-w-0 truncate font-mono text-[9.5px] font-medium text-[var(--muted)]">
          {hoveredThemeName || (isZh ? '16 套官方主题' : '16 Themes')}
        </span>
        <div
          class="flex shrink-0 flex-nowrap items-center justify-end gap-[3px]"
          role="group"
          aria-label={isZh ? '点击切换主题' : 'Click to switch theme'}
        >
          {AGY_THEMES.map((item) => {
            const isSelected = item.id === activeThemeId;
            return (
              <button
                key={item.id}
                type="button"
                title={item.name}
                aria-label={item.name}
                aria-pressed={isSelected}
                onMouseEnter={() => setHoveredThemeName(item.name)}
                onFocus={() => setHoveredThemeName(item.name)}
                onBlur={() => setHoveredThemeName(null)}
                onClick={() => onSelectTheme(item.id)}
                class={`tactile-btn h-3.5 w-3.5 cursor-pointer rounded-full border hover:scale-120 ${
                  isSelected
                    ? 'scale-110 border-[var(--fg)] ring-1 ring-[var(--fg)]/45'
                    : 'border-[var(--border-strong)]/80 opacity-85 hover:opacity-100'
                }`}
                style={{
                  background: `linear-gradient(135deg, ${item.swatches[0]} 48%, ${item.swatches[2]} 52%)`,
                }}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
