import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Translations } from '../../i18n';
import type { CallDetailPayload, StatsSnapshot } from '../../types/telemetry';
import { fmtClock, fmtQuotaPct, fmtSec } from '../../utils/format';

interface TooltipPortalProps {
  snap: StatsSnapshot | null;
  t: Translations;
  loadCallDetail: (convId: string, kind: 'inv' | 'compact' | 'turn', id: number) => Promise<CallDetailPayload | null>;
}

export function TooltipPortal({ snap, t, loadCallDetail }: TooltipPortalProps) {
  const tipRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [text, setText] = useState('');
  const [coords, setCoords] = useState({ x: 0, y: 0 });
  const [pos, setPos] = useState({ left: 0, top: 0 });

  const visibleRef = useRef(false);
  visibleRef.current = visible;
  // Cache ONLY the fetched raw `promptFull` string (not formatted stats/locale) so active turns
  // and EN/ZH language toggles always render fresh metrics.
  const fetchedPromptsRef = useRef<Map<string, string>>(new Map());
  const snapRef = useRef(snap);
  snapRef.current = snap;
  const tRef = useRef(t);
  tRef.current = t;

  useLayoutEffect(() => {
    const tipEl = tipRef.current;
    if (!visible || !tipEl) return;
    const pad = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = tipEl.getBoundingClientRect();
    let left = coords.x + 12;
    let top = coords.y + 14;
    if (left + rect.width + pad > vw) left = Math.max(pad, coords.x - rect.width - 12);
    if (top + rect.height + pad > vh) top = Math.max(pad, coords.y - rect.height - 12);
    setPos((prev) => (prev.left === left && prev.top === top ? prev : { left, top }));
  }, [visible, text, coords]);

  useEffect(() => {
    let activeTarget: HTMLElement | null = null;
    let showTimer: ReturnType<typeof setTimeout> | null = null;
    let lastX = 0;
    let lastY = 0;

    const hide = () => {
      if (showTimer) {
        clearTimeout(showTimer);
        showTimer = null;
      }
      activeTarget = null;
      setVisible(false);
    };

    const formatTurnTip = (turnIdx: number, promptFull: string): string | null => {
      const turn = (snapRef.current?.turns || []).find((x) => x.turnIndex === turnIdx);
      if (!turn) return null;
      const curT = tRef.current;
      const secStr = turn.totalSec > 0 ? fmtSec(turn.totalSec) : '';
      const qStr = fmtQuotaPct(turn.quotaPct5h);
      return curT.turnDividerTip(
        turn.turnIndex,
        fmtClock(turn.timestampMs),
        turn.callCount || 0,
        turn.outputTokens || 0,
        secStr,
        promptFull,
        turn.compactCount || 0,
        qStr,
      );
    };

    const showFor = (target: HTMLElement, tipText: string, cx: number, cy: number) => {
      if (!target.isConnected) {
        hide();
        return;
      }
      const convId = snapRef.current?.conversationId || '';
      const turnIdxStr = target.dataset.turnIdx || '';
      const turnCacheKey = convId && turnIdxStr ? `${convId}:${turnIdxStr}` : '';
      const cachedPrompt = turnCacheKey ? fetchedPromptsRef.current.get(turnCacheKey) : undefined;
      const rebuiltTip = cachedPrompt ? formatTurnTip(Number(turnIdxStr), cachedPrompt) : null;

      setText(rebuiltTip || tipText);
      setCoords({ x: cx, y: cy });
      setVisible(true);

      if (target.dataset.hasFull === '1' && turnIdxStr && convId && !cachedPrompt) {
        const turnIdx = Number(turnIdxStr);
        void loadCallDetail(convId, 'turn', turnIdx).then((detail) => {
          if (!detail?.promptFull) return;
          if (snapRef.current?.conversationId !== convId) return;
          if (fetchedPromptsRef.current.size > 60) fetchedPromptsRef.current.clear();
          fetchedPromptsRef.current.set(turnCacheKey, detail.promptFull);
          const nextTip = formatTurnTip(turnIdx, detail.promptFull);
          if (nextTip && activeTarget === target && target.isConnected) {
            setText(nextTip);
            setCoords({ x: lastX, y: lastY });
          }
        });
      }
    };

    const onMouseOver = (e: MouseEvent) => {
      const target = (e.target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null;
      if (!target) {
        if (activeTarget) hide();
        return;
      }
      if (target === activeTarget) return;
      const tipAttr = target.getAttribute('data-tip');
      if (!tipAttr) {
        hide();
        return;
      }
      if (showTimer) clearTimeout(showTimer);
      activeTarget = target;
      lastX = e.clientX;
      lastY = e.clientY;
      setVisible(false);
      showTimer = setTimeout(() => {
        showTimer = null;
        if (activeTarget !== target || !target.isConnected) return;
        const fresh = target.getAttribute('data-tip');
        if (fresh) showFor(target, fresh, lastX, lastY);
      }, 220);
    };

    const onMouseMove = (e: MouseEvent) => {
      lastX = e.clientX;
      lastY = e.clientY;
      if (!activeTarget) return;
      if (!activeTarget.isConnected) {
        hide();
        return;
      }
      if (!visibleRef.current) return;
      setCoords((prev) => (prev.x === e.clientX && prev.y === e.clientY ? prev : { x: e.clientX, y: e.clientY }));
    };

    const onMouseOut = (e: MouseEvent) => {
      if (!activeTarget) return;
      const next = (e.relatedTarget as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null;
      if (next !== activeTarget) hide();
    };

    const onFocusIn = (e: FocusEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el || typeof el.matches !== 'function') return;
      // Only show focus tooltips for keyboard focus-visible targets
      let isFocusVisible = false;
      try {
        isFocusVisible = el.matches(':focus-visible');
      } catch {
        isFocusVisible = false;
      }
      if (!isFocusVisible) return;
      const target = el.closest?.('[data-tip]') as HTMLElement | null;
      if (!target) return;
      const tipAttr = target.getAttribute('data-tip');
      if (!tipAttr) return;
      if (showTimer) clearTimeout(showTimer);
      activeTarget = target;
      const r = target.getBoundingClientRect();
      lastX = Math.round(r.left + Math.min(r.width / 2, 40));
      lastY = Math.round(r.bottom);
      showFor(target, tipAttr, lastX, lastY);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && visibleRef.current) hide();
    };

    document.addEventListener('mouseover', onMouseOver);
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseout', onMouseOut);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', hide);
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', hide);
    window.addEventListener('scroll', hide, true);
    return () => {
      if (showTimer) clearTimeout(showTimer);
      document.removeEventListener('mouseover', onMouseOver);
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseout', onMouseOut);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', hide);
      document.removeEventListener('pointerdown', hide, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', hide);
      window.removeEventListener('scroll', hide, true);
    };
  }, [loadCallDetail]);

  return (
    <div
      ref={tipRef}
      role="tooltip"
      className={`hud-tooltip${visible ? '' : ' hidden'}`}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
    >
      {text}
    </div>
  );
}
