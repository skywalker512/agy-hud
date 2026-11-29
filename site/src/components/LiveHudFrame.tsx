import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { Locale } from '../i18n/content';
import {
  AGY_THEMES,
  buildHostThemePayload,
  type AgyTheme,
  type ContrastMode,
} from '../themes/agyThemes';
import { IconActivity, IconClock, IconSpark, IconSwarm } from './Icons';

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
  onCycleTheme: () => void;
  onSelectTheme: (themeId: string) => void;
  onPreviewTheme: (themeId: string | null) => void;
  onJumpDemo: (req: DemoJumpRequest) => void;
}

export function LiveHudFrame({
  locale,
  theme,
  activeThemeId,
  contrast,
  jumpCmd,
  onCycleTheme,
  onSelectTheme,
  onPreviewTheme,
  onJumpDemo,
}: LiveHudFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const initialLangRef = useRef<Locale>(locale);
  const initialModeRef = useRef<'dark' | 'light'>(theme.mode);
  const iframeReadyRef = useRef<boolean>(false);
  const pendingJumpRef = useRef<DemoJumpCmd | null>(null);
  const didAutoSimRef = useRef<boolean>(false);
  const [activeStop, setActiveStop] = useState<string>('simulate-ttft');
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

  useEffect(() => {
    syncFrame();
  }, [syncFrame]);

  useEffect(() => {
    if (!jumpCmd) return;
    setActiveStop(jumpCmd.id);
    didAutoSimRef.current = true;
    const win = iframeRef.current?.contentWindow;
    if (!iframeReadyRef.current || !win) {
      pendingJumpRef.current = jumpCmd;
      return;
    }
    win.postMessage(
      {
        type: 'agy-demo-navigate',
        tab: jumpCmd.tab,
        action: jumpCmd.action || '',
      },
      '*',
    );
  }, [jumpCmd]);

  useEffect(() => {
    let autoTimer: number | null = null;
    const onMessage = (event: MessageEvent) => {
      if (
        event.source === iframeRef.current?.contentWindow &&
        event.data &&
        event.data.type === 'agy-demo-ready'
      ) {
        iframeReadyRef.current = true;
        syncFrame();
        const queued = pendingJumpRef.current;
        if (queued) {
          pendingJumpRef.current = null;
          const win = iframeRef.current?.contentWindow;
          win?.postMessage(
            { type: 'agy-demo-navigate', tab: queued.tab, action: queued.action || '' },
            '*',
          );
          return;
        }
        // Auto-play one gentle live TTFT stopwatch cycle on initial arrival so visitors see live motion immediately
        if (!didAutoSimRef.current) {
          didAutoSimRef.current = true;
          autoTimer = window.setTimeout(() => {
            const win = iframeRef.current?.contentWindow;
            if (!win) return;
            win.postMessage({ type: 'agy-demo-navigate', tab: 'live', action: 'simulate-ttft' }, '*');
          }, 900);
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      if (autoTimer !== null) window.clearTimeout(autoTimer);
    };
  }, [syncFrame]);

  const tourStops: Array<DemoJumpRequest & { label: string; icon: 'clock' | 'activity' | 'swarm' | 'spark' }> = [
    { id: 'simulate-ttft', tab: 'live', action: 'simulate-ttft', label: isZh ? '模拟等首字' : 'Sim TTFT', icon: 'clock' },
    { id: 'global-trend', tab: 'pulse', action: 'global-trend', label: isZh ? '双源大盘' : 'Pulse Chart', icon: 'activity' },
    { id: 'swarm', tab: 'live', action: 'swarm', label: isZh ? 'Swarm 树' : 'Swarm Tree', icon: 'swarm' },
    { id: 'wrapped', tab: 'quota', action: 'wrapped', label: isZh ? '战报海报' : '2× Poster', icon: 'spark' },
  ];

  const renderIcon = (kind: 'clock' | 'activity' | 'swarm' | 'spark') => {
    if (kind === 'clock') return <IconClock size={11} class="shrink-0" />;
    if (kind === 'activity') return <IconActivity size={11} class="shrink-0" />;
    if (kind === 'swarm') return <IconSwarm size={11} class="shrink-0" />;
    return <IconSpark size={11} class="shrink-0" />;
  };

  return (
    <div
      id="live-demo"
      class="flex w-full scroll-mt-20 flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--surface)] lg:max-h-[calc(100vh-88px)]"
      style={{ boxShadow: 'var(--hud-frame-shadow)' }}
    >
      {/* Antigravity Auxiliary Side-Pane Chrome */}
      <div class="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2">
        <div class="flex min-w-0 items-center gap-2">
          <span class="flex items-center gap-1" aria-hidden="true">
            <span class="h-2 w-2 rounded-full bg-[var(--border-strong)]" />
            <span class="h-2 w-2 rounded-full bg-[var(--border-strong)]" />
            <span class="h-2 w-2 rounded-full bg-[var(--border-strong)]" />
          </span>
          <span class="inline-flex items-center gap-1.5 truncate font-mono text-[10.5px] font-medium text-[var(--muted)]">
            <span class="h-1.5 w-1.5 rounded-full bg-[var(--seg-cache)]" />
            <span class="truncate">{isZh ? '真实侧边栏 · 直接交互' : 'Live Sidecar · Interactive'}</span>
          </span>
        </div>

        <button
          type="button"
          onClick={onCycleTheme}
          title={isZh ? '点击切换下一套 Antigravity 主题' : 'Click to cycle Antigravity theme'}
          class="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--fg-2)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--fg)]"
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
        src={`./hud-demo/index.html?lang=${initialLangRef.current}&mode=${initialModeRef.current}`}
        title={isZh ? 'AGY-HUD 真实交互面板预览' : 'AGY-HUD Real Interactive Panel Preview'}
        onLoad={syncFrame}
        class="block h-[540px] w-full border-0 bg-[var(--bg)] sm:h-[580px] lg:h-[600px] lg:min-h-[420px] lg:flex-1"
      />

      {/* Interactive Feature Tour Chips */}
      <div class="flex items-center gap-1.5 overflow-x-auto border-t border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-2">
        <span class="shrink-0 font-mono text-[9.5px] font-semibold uppercase tracking-wide text-[var(--faint)]">
          {isZh ? '直达' : 'Try'}
        </span>
        {tourStops.map((stop) => {
          const isActive = activeStop === stop.id;
          return (
            <button
              key={stop.id}
              type="button"
              onClick={() => onJumpDemo(stop)}
              class={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium transition-colors ${
                isActive
                  ? 'border-[var(--tint-accent-border)] bg-[var(--tint-accent)] text-[var(--accent-ink)]'
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--fg-2)] hover:border-[var(--border-strong)] hover:text-[var(--fg)]'
              }`}
            >
              {renderIcon(stop.icon)}
              <span>{stop.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tactile 16-theme quick swatch bar right under the live HUD bezel */}
      <div
        class="flex items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--bg-subtle)]/75 px-3 py-1.5"
        onMouseLeave={() => onPreviewTheme(null)}
      >
        <span class="shrink-0 font-mono text-[9.5px] font-medium text-[var(--faint)]">
          {isZh ? '16 套官方主题' : '16 Themes'}
        </span>
        <div class="flex flex-wrap items-center justify-end gap-1" role="group" aria-label={isZh ? '快速切换主题' : 'Quick theme switch'}>
          {AGY_THEMES.map((item) => {
            const isSelected = item.id === activeThemeId;
            return (
              <button
                key={item.id}
                type="button"
                title={item.name}
                aria-label={item.name}
                aria-pressed={isSelected}
                onMouseEnter={() => onPreviewTheme(item.id)}
                onClick={() => onSelectTheme(item.id)}
                class={`h-3 w-3 cursor-pointer rounded-full border transition-transform hover:scale-125 ${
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
