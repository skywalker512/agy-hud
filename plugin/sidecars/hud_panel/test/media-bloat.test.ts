import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { evaluateHudAdvisories } from '../lib/advisories.ts';
import { buildSessionInfo } from '../lib/graph/session-info.ts';
import {
  buildChildHealthAlert,
  clearMediaPayloadCache,
  inspectMediaPayload,
} from '../lib/media-payload.ts';
import { evaluateTtftAttribution } from '../lib/pulse/local-baselines.ts';

const MB = 1024 * 1024;

function writeSizedFile(filePath: string, bytes: number) {
  writeFileSync(filePath, Buffer.alloc(bytes));
}

test('inspectMediaPayload scans videos/images, respects post-compaction step cutoff, and classifies severity', () => {
  clearMediaPayloadCache();
  const root = mkdtempSync(join(tmpdir(), 'agy-hud-media-'));
  try {
    const convId = '77cc7528-8a7f-4353-ba51-63aa42f19831';
    const dbPath = join(root, 'conversations', `${convId}.db`);
    const mediaDir = join(root, 'brain', convId, '.system_generated', 'logs', 'media');
    mkdirSync(mediaDir, { recursive: true });

    // Small screenshot only -> severity none
    writeSizedFile(join(mediaDir, 'step_4_media_0.png'), 2 * MB);
    let sum = inspectMediaPayload(dbPath, convId, -1);
    assert.equal(sum.totalFiles, 1);
    assert.equal(sum.imageCount, 1);
    assert.equal(sum.videoCount, 0);
    assert.equal(sum.severity, 'none');

    // Add 3 x 10 MB videos -> 32 MB total, 3 videos -> warn
    writeSizedFile(join(mediaDir, 'step_7_media_0.mp4'), 10 * MB);
    writeSizedFile(join(mediaDir, 'step_8_media_0.mp4'), 10 * MB);
    writeSizedFile(join(mediaDir, 'step_9_media_0.mp4'), 10 * MB);
    clearMediaPayloadCache();
    sum = inspectMediaPayload(dbPath, convId, -1);
    assert.equal(sum.totalFiles, 4);
    assert.equal(sum.videoCount, 3);
    assert.equal(sum.totalBytes, 32 * MB);
    assert.equal(sum.severity, 'warn');

    // Compact at step 8 -> drops step_4, step_7, step_8; only step_9 (10 MB) remains -> none
    const postCompact = inspectMediaPayload(dbPath, convId, 8);
    assert.equal(postCompact.totalFiles, 1);
    assert.equal(postCompact.videoCount, 1);
    assert.equal(postCompact.totalBytes, 10 * MB);
    assert.equal(postCompact.severity, 'none');

    // Add 5 more x 12 MB videos -> 92 MB total, 8 videos -> bad
    for (let i = 0; i < 5; i++) {
      writeSizedFile(join(mediaDir, `step_${18 + i}_media_0.mp4`), 12 * MB);
    }
    clearMediaPayloadCache();
    const heavy = inspectMediaPayload(dbPath, convId, -1);
    assert.equal(heavy.videoCount, 8);
    assert.equal(heavy.totalBytes, 92 * MB);
    assert.equal(heavy.severity, 'bad');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('buildChildHealthAlert distinguishes media_timeout, media_bloat, api_timeout, and healthy children', () => {
  const healthy = buildChildHealthAlert({
    mediaPayload: {
      totalFiles: 1,
      totalBytes: 1 * MB,
      videoCount: 0,
      videoBytes: 0,
      imageCount: 1,
      imageBytes: 1 * MB,
      audioCount: 0,
      audioBytes: 0,
      otherCount: 0,
      otherBytes: 0,
      afterCompactStepIdx: -1,
      severity: 'none',
    },
    latestTtftSec: 3.4,
    trailingError: null,
  });
  assert.equal(healthy, null);

  const mediaTimeout = buildChildHealthAlert({
    mediaPayload: {
      totalFiles: 16,
      totalBytes: 164 * MB,
      videoCount: 16,
      videoBytes: 164 * MB,
      imageCount: 0,
      imageBytes: 0,
      audioCount: 0,
      audioBytes: 0,
      otherCount: 0,
      otherBytes: 0,
      afterCompactStepIdx: -1,
      severity: 'bad',
    },
    latestTtftSec: 273.75,
    trailingError: {
      attemptCount: 2,
      summary: 'Stream idle timeout',
      category: 'network',
      rawError: 'API error (attempt 2): request failed: stream idle timeout (5m0s): context deadline exceeded',
      lastAttemptAtMs: 1_797_075_000_000,
    },
  });
  assert.equal(mediaTimeout?.kind, 'media_timeout');
  assert.equal(mediaTimeout?.severity, 'bad');
  assert.equal(mediaTimeout?.retryAttempts, 2);
  assert.equal(mediaTimeout?.videoCount, 16);

  // Warn-level media escalates to bad when TTFT already >= 90s
  const escalated = buildChildHealthAlert({
    mediaPayload: {
      totalFiles: 4,
      totalBytes: 44 * MB,
      videoCount: 4,
      videoBytes: 44 * MB,
      imageCount: 0,
      imageBytes: 0,
      audioCount: 0,
      audioBytes: 0,
      otherCount: 0,
      otherBytes: 0,
      afterCompactStepIdx: -1,
      severity: 'warn',
    },
    latestTtftSec: 118.3,
    trailingError: null,
  });
  assert.equal(escalated?.kind, 'media_bloat');
  assert.equal(escalated?.severity, 'bad');

  const standaloneTimeout = buildChildHealthAlert({
    mediaPayload: null,
    latestTtftSec: 8,
    trailingError: {
      attemptCount: 1,
      summary: 'Stream idle timeout',
      category: 'network',
      rawError: 'request failed: stream idle timeout (5m0s): context deadline exceeded',
      lastAttemptAtMs: 1_797_075_000_000,
    },
  });
  assert.equal(standaloneTimeout?.kind, 'api_timeout');
  assert.equal(standaloneTimeout?.severity, 'bad');
});

test('evaluateHudAdvisories surfaces media_bloat, trailing timeout, and bubbles child_alert into parent conversation', () => {
  const nowMs = 1_797_076_000_000;
  const childId = '77cc7528-8a7f-4353-ba51-63aa42f19831';

  // 1. Subagent itself: 164 MB media + 2x stream idle timeout -> single root-cause media_bloat (no duplicate generic api_retry)
  const selfAdvs = evaluateHudAdvisories({
    nowMs,
    telemetry: {
      latest: {
        idx: 8,
        ttftSec: 273.75,
        totalPromptTokens: 122_714,
        contextLimit: 512_000,
        cacheHitPct: 90.5,
        modelDisplay: 'Gemini 4 Neon (High)',
      },
      mediaPayload: {
        totalFiles: 16,
        totalBytes: 164 * MB,
        videoCount: 16,
        videoBytes: 164 * MB,
        imageCount: 0,
        imageBytes: 0,
        audioCount: 0,
        audioBytes: 0,
        otherCount: 0,
        otherBytes: 0,
        afterCompactStepIdx: -1,
        severity: 'bad',
      },
      trailingRetry: {
        stepIdx: 33,
        attemptCount: 2,
        firstAttemptAtMs: nowMs - 600_000,
        lastAttemptAtMs: nowMs - 300_000,
        error: 'API error (attempt 2): request failed: stream idle timeout (5m0s): context deadline exceeded',
        summary: 'Stream idle timeout',
        category: 'network',
        httpStatus: null,
        modelDisplay: 'Gemini 4 Neon (High)',
      },
    },
  });
  assert.equal(selfAdvs[0]?.id, 'media_bloat');
  assert.equal(selfAdvs[0]?.severity, 'bad');
  assert.match(selfAdvs[0].titleEn, /164 MB.*16 videos.*2× timeout/);
  assert.match(selfAdvs[0].titleZh, /164 MB.*16 视频.*2 次超时/);
  assert.equal(selfAdvs[0].action?.kind, 'copy');
  assert.equal(selfAdvs.some((a) => a.id === 'api_retry'), false);

  // 2. Standalone trailing timeout without heavy media -> api_retry fires
  const timeoutOnlyAdvs = evaluateHudAdvisories({
    nowMs,
    telemetry: {
      latest: { idx: 2, ttftSec: 5.2, totalPromptTokens: 20_000, contextLimit: 512_000 },
      mediaPayload: null,
      trailingRetry: {
        stepIdx: 9,
        attemptCount: 2,
        firstAttemptAtMs: nowMs - 400_000,
        lastAttemptAtMs: nowMs - 200_000,
        error: 'API error (attempt 2): request failed: stream idle timeout (5m0s): context deadline exceeded',
        summary: 'Stream idle timeout',
        category: 'network',
        httpStatus: null,
        modelDisplay: 'Gemini 4 Neon (High)',
      },
    },
  });
  assert.equal(timeoutOnlyAdvs[0]?.id, 'api_retry');
  assert.equal(timeoutOnlyAdvs[0]?.severity, 'bad');
  assert.match(timeoutOnlyAdvs[0].titleEn, /timed out/i);

  // 3. Parent conversation (healthy itself!) bubbles up child_alert with switch_conversation action
  const parentAdvs = evaluateHudAdvisories({
    nowMs,
    telemetry: {
      latest: {
        idx: 79,
        ttftSec: 5.4,
        totalPromptTokens: 200_000,
        contextLimit: 512_000,
        cacheHitPct: 99,
      },
      mediaPayload: null,
    },
    sessionInfo: {
      id: '3a375384-3a94-40e6-905c-0ad75c0094da',
      childSessions: [
        {
          id: '11111111-1111-1111-1111-111111111111',
          kind: 'subagent',
          subagentType: 'worker',
          title: 'Killed worker',
          updatedMs: nowMs - 60_000,
          swarm: { rosterName: 'old-worker', swarmState: 'killed' },
          healthAlert: { kind: 'media_timeout', severity: 'bad', mediaBytes: 200 * MB, videoCount: 20 },
        },
        {
          id: childId,
          kind: 'subagent',
          subagentType: 'self',
          title: 'Video motion audit',
          updatedMs: nowMs - 10 * 60_000,
          isActive: false,
          healthAlert: {
            kind: 'media_timeout',
            severity: 'bad',
            mediaBytes: 164 * MB,
            videoCount: 16,
            totalMediaFiles: 16,
            latestTtftSec: 273.8,
            retryAttempts: 2,
            errorSummary: 'Stream idle timeout',
            errorCategory: 'network',
            lastErrorAtMs: nowMs - 10 * 60_000,
          },
        },
      ],
    },
  });
  assert.equal(parentAdvs[0]?.id, 'child_alert');
  assert.equal(parentAdvs[0]?.severity, 'bad');
  assert.match(parentAdvs[0].titleEn, /Subagent media timeout \(164 MB · 16 videos\)/);
  assert.match(parentAdvs[0].titleZh, /子代理媒体过重超时（164 MB · 16 视频）/);
  assert.equal(parentAdvs[0].action?.kind, 'switch_conversation');
  if (parentAdvs[0].action?.kind === 'switch_conversation') {
    assert.equal(parentAdvs[0].action.conversationId, childId);
  }
});

test('evaluateTtftAttribution classifies slow high-cache turns with heavy media as heavy_media instead of normal', () => {
  const attr = evaluateTtftAttribution({
    latest: {
      modelId: 'gemini-4-neon',
      modelDisplay: 'Gemini 4 Neon (High)',
      ttftSec: 273.75,
      newInput: 7_013,
      cachedInput: 115_701,
      genTps: 142.3,
      e2eTps: 6.4,
      isBuffered: false,
    },
    globalModel: {
      family: 'gemini-4-neon',
      slug: 'google/gemini-4-neon',
      label: 'Gemini 4 Neon',
      status: 'ok',
      p50TtftSec: 2.1,
      p75TtftSec: 3.0,
      p90TtftSec: 4.5,
      p50Tps: 160,
      p90Tps: 210,
      cacheHitPct: 85,
      uptime5mPct: 99.9,
      uptime30mPct: 99.9,
      avgPromptTokens: 45_000,
      requestCount30m: 500,
      windowMinutes: 30,
      primaryProvider: 'Google',
      degradedProviders: [],
    },
    localBaseline: {
      calls7d: 40,
      p50TtftSec: 3.2,
      p90TtftSec: 6.0,
      hitP50TtftSec: 2.8,
      missP50TtftSec: 5.4,
      p50Tps: 155,
      cacheHitPct: 90,
      ctxBuckets: [],
      matched100k: null,
      calls30m: 5,
      p50Ttft30mSec: 3.0,
      p50Tps30m: 155,
      cacheHit30mPct: 90,
      calls24h: 15,
      p50Ttft24hSec: 3.1,
      p50Tps24h: 155,
      cacheHit24hPct: 90,
      daily7d: [],
      intraday24h: [],
    },
    activeIncidents: [],
    mediaPayload: {
      totalFiles: 12,
      totalBytes: 120 * MB,
      videoCount: 12,
      videoBytes: 120 * MB,
      imageCount: 0,
      imageBytes: 0,
      audioCount: 0,
      audioBytes: 0,
      otherCount: 0,
      otherBytes: 0,
      afterCompactStepIdx: -1,
      severity: 'bad',
    },
  });
  assert.equal(attr?.verdict, 'heavy_media');
});

test('buildSessionInfo detects subagents running background tools while LS is IDLE and surfaces subagentSpec.role titles', () => {
  const nowMs = 1_797_080_000_000;
  const parentId = '3a375384-3a94-40e6-905c-0ad75c0094da';
  const bgChildId = 'dc4a9c0d-7b8e-445a-bfa7-1b1c8cc97c7f';
  const killedChildId = '4bdf14b4-a6b5-4a5d-ab29-ed2b0e8338ec';

  const byId = new Map<string, any>([
    [parentId, { id: parentId, title: 'Main', calls: 10, outputTokens: 1000, costUSD: 1, savedUSD: 0, pricedCount: 10, unpricedCount: 0 }],
    [bgChildId, {
      id: bgChildId,
      title: '',
      subagentRole: '',
      source: 'app',
      hasActiveStep: false,
      activeStepKind: '',
      hasActiveBgTool: true,
      activeBgToolStartMs: nowMs - 455_000, // 7.5 min > 5m SQLite cap
      activeBgToolName: 'run_command',
      calls: 20,
      outputTokens: 2000,
      costUSD: 0.5,
      savedUSD: 0,
      pricedCount: 20,
      unpricedCount: 0,
    }],
    [killedChildId, {
      id: killedChildId,
      title: '',
      subagentRole: 'Killed Lab',
      source: 'app',
      hasActiveStep: false,
      activeStepKind: '',
      hasActiveBgTool: true,
      activeBgToolStartMs: nowMs - 60_000,
      calls: 5,
      outputTokens: 500,
      costUSD: 0.1,
      savedUSD: 0,
      pricedCount: 5,
      unpricedCount: 0,
    }],
  ]);

  const graph = {
    byId,
    parentLinks: new Map([
      [bgChildId, { parentId, kind: 'subagent' }],
      [killedChildId, { parentId, kind: 'subagent' }],
    ]),
    childrenByParent: new Map([
      [parentId, [
        { id: bgChildId, kind: 'subagent', subagentType: 'self', title: '', calls: 20, outputTokens: 2000, costUSD: 0.5, savedUSD: 0, pricedCount: 20, unpricedCount: 0, updatedMs: nowMs - 10_000, latestTsMs: nowMs - 10_000, key: 'k1' },
        { id: killedChildId, kind: 'subagent', subagentType: 'self', title: 'Killed Lab', subagentRole: 'Killed Lab', calls: 5, outputTokens: 500, costUSD: 0.1, savedUSD: 0, pricedCount: 5, unpricedCount: 0, updatedMs: nowMs - 20_000, latestTsMs: nowMs - 20_000, key: 'k2' },
      ]],
    ]),
    sqTitleOverrides: new Map(),
    swarmIndex: null,
  };

  const lsSummaries = {
    [bgChildId]: {
      status: 'CASCADE_RUN_STATUS_IDLE',
      killed: false,
      trajectoryMetadata: { subagentSpec: { role: 'G4-acc2 Manga VLM Benchmark', typeName: 'self' } },
    },
    [killedChildId]: {
      status: 'CASCADE_RUN_STATUS_IDLE',
      killed: true,
      trajectoryMetadata: { subagentSpec: { role: 'Killed Lab', typeName: 'self' } },
    },
  };

  const info = buildSessionInfo(parentId, graph, lsSummaries, nowMs);
  assert.equal(info.activeChildCount, 1);
  const bg = info.childSessions.find((c: any) => c.id === bgChildId);
  const killed = info.childSessions.find((c: any) => c.id === killedChildId);
  assert.equal(bg?.isActive, true);
  assert.equal(bg?.activeKind, 'tool');
  assert.equal(bg?.title, 'G4-acc2 Manga VLM Benchmark');
  assert.equal(killed?.isActive, false);
});

