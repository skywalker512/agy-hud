import type { Translations } from '../../i18n';
import type { HudTab, PulseHealthStatus } from '../../types/telemetry';
import { IconAccount, IconCalls, IconGlobe, IconPulse } from '../common/Icons';

interface TabNavProps {
  tab: HudTab;
  totalCalls: number;
  pulseStatus?: PulseHealthStatus | 'unknown';
  t: Translations;
  onSwitchTab: (next: HudTab) => void;
}

const TAB_ORDER: readonly HudTab[] = ['live', 'calls', 'quota', 'insights'];

export function TabNav({ tab, totalCalls, pulseStatus, t, onSwitchTab }: TabNavProps) {
  const handleKeyDown = (e: KeyboardEvent) => {
    const idx = TAB_ORDER.indexOf(tab);
    if (idx < 0) return;
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % TAB_ORDER.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = TAB_ORDER.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      const nextTab = TAB_ORDER[nextIdx];
      onSwitchTab(nextTab);
      const nav = (e.currentTarget as HTMLElement | null)?.parentElement;
      const btn = nav?.querySelector<HTMLButtonElement>(`[data-tab="${nextTab}"]`);
      btn?.focus();
    }
  };

  const pulseAlertDot =
    pulseStatus === 'outage'
      ? 'bg-hud-bad'
      : pulseStatus === 'degraded'
        ? 'bg-hud-warn'
        : null;

  return (
    <nav className="hud-tabs" role="tablist" aria-label={t.lang === 'zh' ? 'HUD 视图标签' : 'HUD views'}>
      <button
        type="button"
        role="tab"
        data-tab="live"
        title={t.tabLive}
        aria-label={t.tabLive}
        aria-selected={tab === 'live'}
        aria-controls="tab-live"
        tabIndex={tab === 'live' ? 0 : -1}
        className={`hud-tab-btn${tab === 'live' ? ' is-active' : ''}`}
        onClick={() => onSwitchTab('live')}
        onKeyDown={handleKeyDown}
      >
        <IconPulse size={12} className="hud-tab-icon opacity-80" />
        <span className="hud-tab-label">{t.tabLive}</span>
      </button>
      <button
        type="button"
        role="tab"
        data-tab="calls"
        title={t.tabCalls}
        aria-label={t.tabCalls}
        aria-selected={tab === 'calls'}
        aria-controls="tab-calls"
        tabIndex={tab === 'calls' ? 0 : -1}
        className={`hud-tab-btn${tab === 'calls' ? ' is-active' : ''}`}
        onClick={() => onSwitchTab('calls')}
        onKeyDown={handleKeyDown}
      >
        <IconCalls size={12} className="hud-tab-icon opacity-80" />
        <span className="hud-tab-label">{t.tabCalls}</span>
        {totalCalls > 0 && <span className="micro-badge hud-tab-badge">{totalCalls}</span>}
      </button>
      <button
        type="button"
        role="tab"
        data-tab="quota"
        title={t.tabQuota}
        aria-label={t.tabQuota}
        aria-selected={tab === 'quota'}
        aria-controls="tab-quota"
        tabIndex={tab === 'quota' ? 0 : -1}
        className={`hud-tab-btn${tab === 'quota' ? ' is-active' : ''}`}
        onClick={() => onSwitchTab('quota')}
        onKeyDown={handleKeyDown}
      >
        <IconAccount size={12} className="hud-tab-icon opacity-80" />
        <span className="hud-tab-label">{t.tabQuota}</span>
      </button>
      <button
        type="button"
        role="tab"
        data-tab="insights"
        title={t.tabInsights}
        aria-label={t.tabInsights}
        aria-selected={tab === 'insights'}
        aria-controls="tab-insights"
        tabIndex={tab === 'insights' ? 0 : -1}
        className={`hud-tab-btn${tab === 'insights' ? ' is-active' : ''}`}
        onClick={() => onSwitchTab('insights')}
        onKeyDown={handleKeyDown}
      >
        <IconGlobe size={12} className="hud-tab-icon opacity-80" />
        <span className="hud-tab-label">{t.tabInsights}</span>
        {pulseAlertDot && <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${pulseAlertDot}`} />}
      </button>
    </nav>
  );
}
