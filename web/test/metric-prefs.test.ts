import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CHART_METRIC_STORAGE_KEY,
  DEFAULT_CHART_METRIC,
  readSavedChartMetric,
  saveChartMetric,
} from '../src/utils/metricPrefs.ts';

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

test('default chart metric opens on ttft and ignores legacy v1 tps preference', () => {
  assert.equal(DEFAULT_CHART_METRIC, 'ttft');

  // Fresh install defaults to TTFT
  const fresh = createMemoryStorage();
  assert.equal(readSavedChartMetric(fresh), 'ttft');

  // Upgrading users with legacy agy_hud_metric='tps' migrate cleanly to TTFT default
  const upgraded = createMemoryStorage({ agy_hud_metric: 'tps' });
  assert.equal(readSavedChartMetric(upgraded), 'ttft');

  // Explicit selection on v2 key is persisted and restored
  saveChartMetric('cache', upgraded);
  assert.equal(upgraded.getItem(CHART_METRIC_STORAGE_KEY), 'cache');
  assert.equal(readSavedChartMetric(upgraded), 'cache');

  // Invalid stored values safely fall back to TTFT
  const corrupted = createMemoryStorage({ [CHART_METRIC_STORAGE_KEY]: 'invalid_metric' });
  assert.equal(readSavedChartMetric(corrupted), 'ttft');
});
