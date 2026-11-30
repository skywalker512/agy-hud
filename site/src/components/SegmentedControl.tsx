import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

export interface SegmentedOption<T extends string> {
  value: T;
  label: ComponentChildren;
  title?: string;
  disabled?: boolean;
}

interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  class?: string;
  buttonClass?: string;
  indicatorClass?: string;
  fullWidth?: boolean;
}

/**
 * Tactile sliding-pill segmented control (zero-dependency, resize-aware,
 * skips initial mount transition so the indicator never flies in on paint).
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  class: wrapClass = '',
  buttonClass = '',
  indicatorClass = '',
  fullWidth = false,
}: SegmentedControlProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [pill, setPill] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
    ready: boolean;
    animate: boolean;
  }>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    ready: false,
    animate: false,
  });
  const hasMeasuredRef = useRef(false);

  const measure = (allowAnimate: boolean) => {
    const container = containerRef.current;
    const activeBtn = btnRefs.current[value];
    if (!container || !activeBtn) {
      setPill((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }
    const left = activeBtn.offsetLeft;
    const top = activeBtn.offsetTop;
    const width = activeBtn.offsetWidth;
    const height = activeBtn.offsetHeight;
    if (width <= 0 || height <= 0) return;
    const animate = allowAnimate && hasMeasuredRef.current;
    hasMeasuredRef.current = true;
    setPill((prev) => {
      if (
        prev.ready &&
        prev.left === left &&
        prev.top === top &&
        prev.width === width &&
        prev.height === height &&
        prev.animate === animate
      ) {
        return prev;
      }
      return { left, top, width, height, ready: true, animate };
    });
  };

  useLayoutEffect(() => {
    measure(true);
  }, [value, options]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure(false));
    ro.observe(el);
    return () => ro.disconnect();
  }, [value, options]);

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      class={`relative inline-flex items-center ${fullWidth ? 'w-full' : ''} ${wrapClass}`}
    >
      {pill.ready && (
        <span
          aria-hidden="true"
          class={`segmented-indicator pointer-events-none absolute top-0 left-0 rounded-[inherit] ${
            pill.animate ? 'is-animated' : ''
          } ${indicatorClass}`}
          style={{
            width: `${pill.width}px`,
            height: `${pill.height}px`,
            transform: `translate3d(${pill.left}px, ${pill.top}px, 0)`,
          }}
        />
      )}
      {options.map((opt) => {
        const isActive = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              btnRefs.current[opt.value] = el;
            }}
            type="button"
            role="tab"
            aria-selected={isActive}
            disabled={opt.disabled}
            title={opt.title}
            onClick={() => {
              if (!opt.disabled) onChange(opt.value);
            }}
            class={`relative z-10 ${fullWidth ? 'flex-1' : ''} ${
              opt.disabled ? 'cursor-not-allowed opacity-35' : 'tactile-btn cursor-pointer'
            } ${buttonClass}`}
            data-active={isActive ? 'true' : 'false'}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
