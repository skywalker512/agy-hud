import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useState } from 'preact/hooks';

const NowSecContext = createContext<number>(Date.now());
const NowFastContext = createContext<number>(Date.now());

interface NowProviderProps {
  isActiveStep: boolean;
  clockSkewMs: number;
  children: ComponentChildren;
}

/**
 * Dual-cadence live-clock context:
 * - `useNowMs()` ticks at 1s (for badges, quota countdowns, PulseBar, ContextWindowCard)
 * - `useStopwatchMs()` ticks at 100ms ONLY while an active step is streaming (HeroSpeedCards, LiveCallRow)
 * This prevents 10Hz re-renders across non-stopwatch components during streaming.
 */
export function NowProvider({ isActiveStep, clockSkewMs, children }: NowProviderProps) {
  const [secNow, setSecNow] = useState<number>(() => Date.now());
  const [fastNow, setFastNow] = useState<number>(() => Date.now());

  useEffect(() => {
    const syncNow = () => {
      if (document.hidden) return;
      const now = Date.now();
      setSecNow(now);
      setFastNow(now);
    };
    const id = setInterval(() => {
      if (!document.hidden) {
        const now = Date.now();
        setSecNow(now);
        if (!isActiveStep) setFastNow(now);
      }
    }, 1000);
    document.addEventListener('visibilitychange', syncNow);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', syncNow);
    };
  }, [isActiveStep]);

  useEffect(() => {
    if (!isActiveStep) return;
    if (!document.hidden) {
      const now = Date.now();
      setSecNow(now);
      setFastNow(now);
    }
    const id = setInterval(() => {
      if (!document.hidden) setFastNow(Date.now());
    }, 100);
    return () => clearInterval(id);
  }, [isActiveStep]);

  return (
    <NowSecContext.Provider value={secNow - clockSkewMs}>
      <NowFastContext.Provider value={fastNow - clockSkewMs}>{children}</NowFastContext.Provider>
    </NowSecContext.Provider>
  );
}

export function useNowMs(): number {
  return useContext(NowSecContext);
}

export function useStopwatchMs(): number {
  return useContext(NowFastContext);
}
