import { useEffect, useMemo, useState } from 'preact/hooks';
import type { Locale, SiteCopy } from '../i18n/content';
import { IconCheck, IconCopy } from './Icons';
import { SegmentedControl, type SegmentedOption } from './SegmentedControl';

export type InstallMethod = 'unix' | 'windows' | 'agent' | 'manual';
type UninstallOs = 'unix' | 'windows';

function getCommand(method: InstallMethod, locale: Locale): { prompt: string; cmd: string; isPromptText?: boolean } {
  switch (method) {
    case 'unix':
      return {
        prompt: '$',
        cmd: 'curl -fsSL https://h.512.pub | sh',
      };
    case 'windows':
      return {
        prompt: 'PS>',
        cmd: 'irm https://h.512.pub | iex',
      };
    case 'agent':
      return {
        prompt: '>',
        cmd:
          locale === 'zh'
            ? '帮我按 https://h.512.pub/agent 安装 AGY-HUD 并验收。'
            : 'Install AGY-HUD following https://h.512.pub/agent and verify.',
        isPromptText: true,
      };
    case 'manual':
      return {
        prompt: '$',
        cmd: 'git clone https://github.com/skywalker512/agy-hud.git && node agy-hud/plugin/install.mjs',
      };
  }
}

function getUninstallCommand(os: UninstallOs): { prompt: string; cmd: string } {
  if (os === 'windows') {
    return {
      prompt: 'PS>',
      cmd: 'irm https://h.512.pub/u | iex',
    };
  }
  return {
    prompt: '$',
    cmd: 'curl -fsSL https://h.512.pub/u | sh',
  };
}

function detectDefaultMethod(): InstallMethod {
  if (typeof navigator === 'undefined') return 'unix';
  const ua = `${navigator.userAgent || ''} ${navigator.platform || ''}`.toLowerCase();
  if (ua.includes('win')) return 'windows';
  return 'unix';
}

interface InstallSwitcherProps {
  locale: Locale;
  copy: SiteCopy;
  compact?: boolean;
}

export function InstallSwitcher({ locale, copy, compact = false }: InstallSwitcherProps) {
  const [detected] = useState<InstallMethod>(() => detectDefaultMethod());
  const [method, setMethod] = useState<InstallMethod>(detected);
  const [actionMode, setActionMode] = useState<'install' | 'uninstall'>('install');
  const [uninstallOs, setUninstallOs] = useState<UninstallOs>(() => (detected === 'windows' ? 'windows' : 'unix'));
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(id);
  }, [copied]);

  const isUninstall = actionMode === 'uninstall';
  const active: { prompt: string; cmd: string; isPromptText?: boolean } = isUninstall
    ? getUninstallCommand(uninstallOs)
    : getCommand(method, locale);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(active.cmd);
      setCopied(true);
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = active.cmd;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) setCopied(true);
      } catch {
        /* ignore */
      }
    }
  };

  const installOptions = useMemo<SegmentedOption<InstallMethod>[]>(
    () => [
      {
        value: 'unix',
        label: (
          <span class="inline-flex items-center gap-1.5">
            <span>{copy.hero.tabs.unix}</span>
            {detected === 'unix' && (
              <span
                class="rounded px-1.5 py-px text-[9.5px] font-semibold"
                style={{ backgroundColor: 'var(--tint-ok)', color: 'var(--seg-cache)' }}
              >
                {copy.hero.autoDetected}
              </span>
            )}
          </span>
        ),
      },
      {
        value: 'windows',
        label: (
          <span class="inline-flex items-center gap-1.5">
            <span>{copy.hero.tabs.windows}</span>
            {detected === 'windows' && (
              <span
                class="rounded px-1.5 py-px text-[9.5px] font-semibold"
                style={{ backgroundColor: 'var(--tint-ok)', color: 'var(--seg-cache)' }}
              >
                {copy.hero.autoDetected}
              </span>
            )}
          </span>
        ),
      },
      { value: 'agent', label: copy.hero.tabs.agent },
      { value: 'manual', label: copy.hero.tabs.manual },
    ],
    [copy.hero.tabs, copy.hero.autoDetected, detected],
  );

  const uninstallOptions = useMemo<SegmentedOption<UninstallOs>[]>(
    () => [
      { value: 'unix', label: copy.hero.tabs.unix },
      { value: 'windows', label: copy.hero.tabs.windows },
    ],
    [copy.hero.tabs],
  );

  const toggleActionMode = () => {
    if (isUninstall) {
      setActionMode('install');
    } else {
      if (method === 'unix' || method === 'windows') {
        setUninstallOs(method);
      }
      setActionMode('uninstall');
    }
    setCopied(false);
  };

  return (
    <div class="surface-card overflow-hidden rounded-xl">
      {/* Tab strip with sliding segmented indicator */}
      <div class="flex flex-wrap items-center justify-between gap-1 border-b border-[var(--border)] bg-[var(--surface-2)]/70 px-1.5 py-1.5 sm:px-2">
        {isUninstall ? (
          <SegmentedControl
            ariaLabel="Uninstall OS"
            options={uninstallOptions}
            value={uninstallOs}
            onChange={(next) => {
              setUninstallOs(next);
              setCopied(false);
            }}
            class="gap-0.5 rounded-lg p-0.5"
            indicatorClass="rounded-md bg-[var(--surface)] shadow-2xs ring-1 ring-[var(--border-strong)]"
            buttonClass="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--muted)] hover:text-[var(--fg)] data-[active=true]:text-[var(--fg)] sm:gap-1.5 sm:px-2.5 sm:text-[12px]"
          />
        ) : (
          <SegmentedControl
            ariaLabel="Install method"
            options={installOptions}
            value={method}
            onChange={(next) => {
              setMethod(next);
              setCopied(false);
            }}
            class="flex-wrap gap-0.5 rounded-lg p-0.5"
            indicatorClass="rounded-md bg-[var(--surface)] shadow-2xs ring-1 ring-[var(--border-strong)]"
            buttonClass="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--muted)] hover:text-[var(--fg)] data-[active=true]:text-[var(--fg)] sm:gap-1.5 sm:px-2.5 sm:text-[12px]"
          />
        )}

        <button
          type="button"
          onClick={toggleActionMode}
          class={`tactile-btn cursor-pointer rounded-md px-2 py-1 text-[11.5px] font-medium ${
            isUninstall
              ? 'text-[var(--accent-ink)] hover:opacity-80'
              : 'text-[var(--faint)] hover:text-[var(--fg-2)]'
          }`}
        >
          {isUninstall ? copy.hero.backToInstall : copy.hero.uninstallToggle}
        </button>
      </div>

      {/* Command or Agent prompt row */}
      <div class={`flex items-center gap-2.5 bg-[var(--surface)] sm:gap-3 ${compact ? 'px-3 py-2.5 sm:px-3.5' : 'px-3 py-3 sm:px-4 sm:py-3.5'}`}>
        {isUninstall && (
          <span
            class="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold"
            style={{ backgroundColor: 'var(--tint-out)', color: 'var(--seg-out)' }}
          >
            {copy.hero.uninstallToggle}
          </span>
        )}
        <span
          class="shrink-0 select-none font-mono text-[11.5px] font-semibold sm:text-[12px]"
          style={{ color: isUninstall ? 'var(--seg-out)' : active.isPromptText ? 'var(--accent-ink)' : 'var(--seg-cache)' }}
        >
          {active.prompt}
        </span>
        <div class="hud-scroll min-w-0 flex-1 overflow-x-auto">
          <code
            class={`block whitespace-nowrap text-[11.5px] leading-relaxed text-[var(--fg)] sm:text-[12.5px] ${
              active.isPromptText ? 'font-sans' : 'font-mono'
            }`}
          >
            {active.cmd}
          </code>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          class="tactile-btn inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11.5px] font-medium"
          style={
            copied
              ? {
                  backgroundColor: 'var(--tint-ok)',
                  borderColor: 'var(--tint-ok-border)',
                  color: 'var(--seg-cache)',
                }
              : {
                  backgroundColor: 'var(--surface-2)',
                  borderColor: 'var(--border)',
                  color: 'var(--fg-2)',
                }
          }
        >
          <span class="copy-morph-wrap" aria-hidden="true">
            <span
              class="copy-morph-icon"
              style={{
                opacity: copied ? 0 : 1,
                transform: copied ? 'scale(0.55)' : 'scale(1)',
              }}
            >
              <IconCopy size={12} />
            </span>
            <span
              class="copy-morph-icon"
              style={{
                opacity: copied ? 1 : 0,
                transform: copied ? 'scale(1)' : 'scale(0.55)',
              }}
            >
              <IconCheck size={12} />
            </span>
          </span>
          <span>{copied ? copy.hero.copied : copy.hero.copy}</span>
        </button>
      </div>

      {/* Footnote */}
      <div class="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--surface-2)]/45 px-4 py-2 text-[11px] text-[var(--muted)]">
        <span class={isUninstall || method === 'agent' ? 'font-sans' : 'font-mono text-[10.5px]'}>
          {isUninstall ? copy.hero.uninstallHint : method === 'agent' ? copy.hero.agentHint : copy.hero.doctorTip}
        </span>
        <span class="shrink-0 whitespace-nowrap text-[var(--faint)]">{copy.hero.licenseTip}</span>
      </div>
    </div>
  );
}
