import {
  getModelSeriesColor,
  PULSE_MODEL_COLORS_TOKEN,
  shortModelLabel,
} from '../../../../../plugin/sidecars/hud_panel/lib/pulse-chart-core.ts';

export type GlobalTrendMetric = 'ttft' | 'tps' | 'cache' | 'uptime';

// Stable, permanent color per Gemini family so toggling models NEVER shifts line/pill colors.
export const GEMINI_FAMILY_COLORS: Record<string, string> = PULSE_MODEL_COLORS_TOKEN;

export function stableGeminiModelColor(family: string, modelListIndex = 0): string {
  return getModelSeriesColor(family, modelListIndex, 'token');
}

export function shortGlobalModelName(label: string): string {
  return shortModelLabel(label).replace(/^Hydrogen$/, 'Hydro');
}
