import type { Translations } from '../../i18n';
import type { HudTab } from '../../types/telemetry';
import { IconAccount, IconCalls, IconPulse } from '../common/Icons';

interface TabNavProps {
  tab: HudTab;
  totalCalls: number;
  t: Translations;
  onSwitchTab: (next: HudTab) => void;
}

const TAB_ORDER: readonly HudTab[] = ['live', 'calls', 'account'];

export function TabNav({ tab, totalCalls, t, onSwitchTab }: TabNavProps) {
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

  return (
    <nav className="hud-tabs" role="tablist" aria-label={t.lang === 'zh' ? 'HUD 视图标签' : 'HUD views'}>
      <button
        type="button"
        role="tab"
        data-tab="live"
        aria-selected={tab === 'live'}
        aria-controls="tab-live"
        tabIndex={tab === 'live' ? 0 : -1}
        className={`hud-tab-btn${tab === 'live' ? ' is-active' : ''}`}
        onClick={() => onSwitchTab('live')}
        onKeyDown={handleKeyDown}
      >
        <IconPulse size={12} className="hud-tab-icon opacity-80" />
        <span>{t.tabLive}</span>
      </button>
      <button
        type="button"
        role="tab"
        data-tab="calls"
        aria-selected={tab === 'calls'}
        aria-controls="tab-calls"
        tabIndex={tab === 'calls' ? 0 : -1}
        className={`hud-tab-btn${tab === 'calls' ? ' is-active' : ''}`}
        onClick={() => onSwitchTab('calls')}
        onKeyDown={handleKeyDown}
      >
        <IconCalls size={12} className="hud-tab-icon opacity-80" />
        <span>{t.tabCalls}</span>
        {totalCalls > 0 && <span className="micro-badge">{totalCalls}</span>}
      </button>
      <button
        type="button"
        role="tab"
        data-tab="account"
        aria-selected={tab === 'account'}
        aria-controls="tab-account"
        tabIndex={tab === 'account' ? 0 : -1}
        className={`hud-tab-btn${tab === 'account' ? ' is-active' : ''}`}
        onClick={() => onSwitchTab('account')}
        onKeyDown={handleKeyDown}
      >
        <IconAccount size={12} className="hud-tab-icon opacity-80" />
        <span>{t.tabAccount}</span>
      </button>
    </nav>
  );
}
