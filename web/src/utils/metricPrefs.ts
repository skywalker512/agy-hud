import type { ChartMetric } from '../types/telemetry';

export const CHART_METRIC_STORAGE_KEY = 'agy_hud_metric_v2';
export const CHART_METRICS: readonly ChartMetric[] = ['ttft', 'tps', 'out', 'cache', 'ctx', 'quota'];
export const DEFAULT_CHART_METRIC: ChartMetric = 'ttft';

export interface MinimalStorageReader {
  getItem(key: string): string | null;
}

export interface MinimalStorageWriter {
  setItem(key: string, value: string): void;
}

function getDefaultStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function readSavedChartMetric(storage: MinimalStorageReader | null = getDefaultStorage()): ChartMetric {
  try {
    const raw = storage?.getItem(CHART_METRIC_STORAGE_KEY) as ChartMetric | null;
    return raw && CHART_METRICS.includes(raw) ? raw : DEFAULT_CHART_METRIC;
  } catch {
    return DEFAULT_CHART_METRIC;
  }
}

export function saveChartMetric(
  metric: ChartMetric,
  storage: MinimalStorageWriter | null = getDefaultStorage(),
): void {
  try {
    storage?.setItem(CHART_METRIC_STORAGE_KEY, metric);
  } catch {
    /* ignore */
  }
}
