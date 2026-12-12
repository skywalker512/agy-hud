import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { evaluateHudAdvisories } from '../lib/advisories.ts';
import { buildCacheTtlOverview, computePreFlightQuote } from '../lib/cache-ttl.ts';
import {
  buildContextTaxAudit,
  classifyToolGroup,
  clearContextTaxCache,
  computeHonestSchemaCostUSD,
  formatContextTaxMarkdown,
} from '../lib/context-tax.ts';
import {
  buildContextTreeBlob,
  buildGenMetadataBlob,
  buildPlannerStepPayload,
} from './helpers/fixtures.ts';

function createTaxTestDb(
  dir: string,
  convId: string,
  toolSchemas: { name: string; tokens: number }[],
  calledTools: string[],
  numCalls = 5,
): { id: string; dbPath: string; key: string; updatedMs: number } {
  const convDir = join(dir, 'conversations');
  mkdirSync(convDir, { recursive: true });
  const dbPath = join(convDir, `${convId}.db`);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE steps (
        idx INTEGER PRIMARY KEY,
        step_type INTEGER NOT NULL,
        status INTEGER NOT NULL,
        metadata BLOB,
        step_payload BLOB
      );
      CREATE TABLE gen_metadata (
        idx INTEGER PRIMARY KEY,
        data BLOB
      );
    `);

    const totalSchemaTok = toolSchemas.reduce((s, t) => s + t.tokens, 0);
    const tree = buildContextTreeBlob([
      { name: 'System Prompt', items: [{ name: 'identity', tokens: 8_000 }] },
      { name: 'Tools', items: toolSchemas },
    ]);
    const gmData = buildGenMetadataBlob({
      reportedCtx: totalSchemaTok + 48_000,
      ctxLimit: 256_000,
      contextTree: tree,
    });

    const insGm = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');
    for (let i = 0; i < numCalls; i++) {
      insGm.run(i, gmData);
    }

    const insStep = db.prepare(
      'INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)',
    );
    calledTools.forEach((toolName, i) => {
      const payload = buildPlannerStepPayload({
        toolCalls: [{ name: toolName, args: '{}' }],
      });
      insStep.run(i + 1, 15, 3, Buffer.alloc(0), payload);
    });
  } finally {
    db.close();
  }
  const nowMs = Date.now();
  return { id: convId, dbPath, key: `${dbPath}:1`, updatedMs: nowMs };
}

test('computePreFlightQuote computes smooth warm-to-cold USD & 5h quota expected price', () => {
  const pred = {
    bgMissRate: 0.02,
    t50Sec: 300,
    shapeK: 2.5,
    warmStartUSD: 0.04,
    warmStartQuota5hPct: 0.02,
    missPenaltyUSD: 0.36,
    missPenaltyQuota5hPct: 0.18,
  };

  const warm = computePreFlightQuote(pred, 15);
  assert.equal(warm.isCold, false);
  assert.ok(warm.survivalProb > 0.95);
  assert.ok(warm.expectedUSD < 0.06, `expected warm quote near $0.04, got ${warm.expectedUSD}`);
  assert.ok(warm.expectedQuota5hPct !== null && warm.expectedQuota5hPct < 0.03);
  assert.ok(warm.coldMultiplier < 1.5);

  const half = computePreFlightQuote(pred, 300);
  assert.equal(half.isCold, true);
  assert.ok(Math.abs(half.survivalProb - 0.49) < 0.02);
  assert.ok(Math.abs(half.expectedUSD - (0.04 + 0.51 * 0.36)) < 0.01);
  assert.ok(half.coldMultiplier > 4);

  const cold = computePreFlightQuote(pred, 3600);
  assert.equal(cold.isCold, true);
  assert.ok(cold.expectedUSD > 0.39 && cold.expectedUSD <= 0.4001);
  assert.ok(cold.expectedQuota5hPct !== null && cold.expectedQuota5hPct > 0.19);
});

test('buildCacheTtlOverview populates warmStartUSD and warmStartQuota5hPct from fitted quota', () => {
  const nowMs = Date.now();
  const telemetry = {
    latest: {
      modelId: 'claude-opus-5.5',
      modelDisplay: 'Claude Opus 5.5',
      model: 'claude-opus-5.5',
      timestampMs: nowMs - 20_000,
      totalPromptTokens: 100_000,
    },
    summary: { latestCallMs: nowMs - 20_000 },
  };
  const fittedQuota = {
    available: true,
    pools: [
      {
        label: 'Claude / GPT',
        fitSummary: {
          quality: 'high',
          models: [{ family: 'claude-opus-5-5', tokenWeights: [1.0, 0.1, 5.0] }],
        },
      },
    ],
  };

  const overview = buildCacheTtlOverview([], telemetry, fittedQuota);
  assert.ok(overview.currentSession);
  assert.ok(overview.currentSession.warmStartUSD > 0);
  assert.ok(overview.currentSession.missPenaltyUSD > overview.currentSession.warmStartUSD);
  assert.equal(overview.currentSession.warmStartQuota5hPct, 0.01);
  assert.equal(overview.currentSession.missPenaltyQuota5hPct, 0.09);
});

test('evaluateHudAdvisories stays calm when healthy and triggers all 3 v1.3 rules accurately', () => {
  const nowMs = Date.now();

  // 1. Calm session -> 0 advisories
  const calm = evaluateHudAdvisories({
    nowMs,
    telemetry: {
      latest: {
        modelId: 'gemini-4-neon',
        modelDisplay: 'Gemini 4 Neon',
        totalPromptTokens: 80_000,
        contextLimit: 256_000,
      },
      compactions: [],
    },
    cacheTtl: {
      totalPairs: 0,
      totalLongGapPairs: 0,
      totalExpiredMisses: 0,
      totalMissCostUSD: 0,
      sideColdStartCount: 0,
      sideColdStartCostUSD: 0,
      sideSysPrefixOnlyCount: 0,
      revertTotalCount: 0,
      revertKeptCount: 0,
      revertExpiredCount: 0,
      models: [],
      currentSession: {
        family: 'gemini-4-neon',
        providerKind: 'gemini',
        confidence: 'prior',
        sampleCount: 10,
        longGapCount: 2,
        bgMissRate: 0.02,
        t50Sec: 600,
        shapeK: 2.0,
        p80Sec: 300,
        p50Sec: 600,
        p20Sec: 1200,
        lastCallMs: nowMs - 30_000,
        cachedContextTokens: 80_000,
        warmStartUSD: 0.016,
        warmStartQuota5hPct: 0.005,
        missPenaltyUSD: 0.144,
        missPenaltyQuota5hPct: 0.045,
      },
    },
    headroomTurns: 18,
  });
  assert.equal(calm.length, 0);

  // 1b. Live API retry advisory takes top priority and suppresses ttft_attribution
  const liveRetryAdvs = evaluateHudAdvisories({
    nowMs,
    telemetry: {
      activeStep: {
        idx: 11,
        stepType: 17,
        statusName: 'RETRYING',
        createdAtMs: nowMs - 8_000,
        firstRetryAtMs: nowMs - 45_000,
        retryAttempt: 4,
        retrySummary: '503 No capacity',
        retryCategory: 'capacity',
        retryHttpStatus: 503,
        retryError: 'transport error (Unavailable, HTTP 503): No capacity available',
        modelDisplay: 'Gemini 4 Neon (High)',
      },
      summary: { totalRetries: 4, totalRetryWaitSec: 45 },
    },
    geminiPulse: {
      attribution: {
        verdict: 'account_or_network',
        currentTtftSec: 12.0,
        currentNewInput: 2_000,
      },
    },
  });
  assert.equal(liveRetryAdvs.length, 1);
  assert.equal(liveRetryAdvs[0].id, 'api_retry');
  assert.equal(liveRetryAdvs[0].severity, 'bad');
  assert.match(liveRetryAdvs[0].titleEn, /retrying #4/i);
  assert.match(liveRetryAdvs[0].titleZh, /重试第 4 次/);

  // 1c. Completed call with retries surfaces historical api_retry advisory
  const histRetryAdvs = evaluateHudAdvisories({
    nowMs,
    telemetry: {
      latest: {
        idx: 2,
        ttftSec: 11.5,
        retryCount: 5,
        retryWaitSec: 100.3,
        retryErrorSummary: '503 No capacity',
        retryErrorCategory: 'capacity',
        retryHttpStatus: 503,
        retryAttempts: [
          { attempt: 1, summary: '503 No capacity', waitSec: 4.0, retryable: true, error: '503', category: 'capacity', httpStatus: 503 },
        ],
      },
      summary: { totalRetries: 8, totalRetryWaitSec: 140.2 },
    },
  });
  assert.equal(histRetryAdvs.some((a) => a.id === 'api_retry' && a.severity === 'bad'), true);

  // 2. Rule 3 (`cold_compact`): high context (78%) + warm cache -> MUST NOT fire; cold cache -> FIRES with /compact copy
  const highCtxTel = {
    latest: {
      modelId: 'gemini-4-neon',
      modelDisplay: 'Gemini 4 Neon',
      totalPromptTokens: 200_000,
      contextLimit: 256_000,
    },
    compactions: [{ beforeCtx: 200_000, afterCtx: 50_000 }],
    contextBreakdown: {
      toolResultsByTool: [
        { name: 'run_command', tokens: 62_000 },
        { name: 'read_file', tokens: 38_000 },
      ],
    },
  };
  const basePred = {
    family: 'gemini-4-neon',
    providerKind: 'gemini' as const,
    confidence: 'fitted' as const,
    sampleCount: 25,
    longGapCount: 8,
    bgMissRate: 0.02,
    t50Sec: 300,
    shapeK: 2.2,
    p80Sec: 150,
    p50Sec: 300,
    p20Sec: 600,
    cachedContextTokens: 200_000,
    warmStartUSD: 0.04,
    warmStartQuota5hPct: 0.01,
    missPenaltyUSD: 0.36,
    missPenaltyQuota5hPct: 0.09,
  };
  const warmHighCtx = evaluateHudAdvisories({
    nowMs,
    telemetry: highCtxTel,
    cacheTtl: {
      totalPairs: 0,
      totalLongGapPairs: 0,
      totalExpiredMisses: 0,
      totalMissCostUSD: 0,
      sideColdStartCount: 0,
      sideColdStartCostUSD: 0,
      sideSysPrefixOnlyCount: 0,
      revertTotalCount: 0,
      revertKeptCount: 0,
      revertExpiredCount: 0,
      models: [],
      currentSession: { ...basePred, lastCallMs: nowMs - 20_000 },
    },
    headroomTurns: 4,
  });
  assert.equal(warmHighCtx.some((a) => a.id === 'cold_compact'), false);

  const coldHighCtx = evaluateHudAdvisories({
    nowMs,
    telemetry: highCtxTel,
    cacheTtl: {
      totalPairs: 0,
      totalLongGapPairs: 0,
      totalExpiredMisses: 0,
      totalMissCostUSD: 0,
      sideColdStartCount: 0,
      sideColdStartCostUSD: 0,
      sideSysPrefixOnlyCount: 0,
      revertTotalCount: 0,
      revertKeptCount: 0,
      revertExpiredCount: 0,
      models: [],
      currentSession: { ...basePred, lastCallMs: nowMs - 1_200_000 },
    },
    headroomTurns: 4,
  });
  const compactAdv = coldHighCtx.find((a) => a.id === 'cold_compact');
  assert.ok(compactAdv);
  assert.equal(compactAdv.action?.kind, 'copy');
  assert.match(compactAdv.action?.text || '', /^\/compact .*run_command and read_file/);

  // 3. Rule 1 (`quota_wall`): trusted fit (< 45m wall) suggests lighter sibling; untrusted provisional fit stays silent
  const makeQuota = (quality: 'high' | 'provisional') => ({
    available: true,
    pools: [
      {
        label: 'Gemini',
        remainingPct: 14,
        windows: [
          {
            spanKey: '5h',
            remainingPct: 14,
            resetAtMs: nowMs + 2 * 3_600_000,
            estConfidence: quality === 'high' ? 'high' : 'low',
            runway: {
              status: 'warning',
              willExhaustBeforeReset: true,
              exhaustInSec: 1_500, // 25m
              exhaustAtMs: nowMs + 1_500_000,
            },
          },
        ],
        fitSummary: {
          quality,
          driftWarning: false,
          models: [
            { family: 'gemini-4-neon', k: 1.0, beta: 0.4, baseRates: [2.0, 0.2, 12.0] },
            { family: 'gemini-3.8-flash', k: 0.25, beta: 0.4, baseRates: [0.3, 0.03, 2.5] },
          ],
        },
      },
    ],
  });

  const untrustedWall = evaluateHudAdvisories({
    nowMs,
    telemetry: highCtxTel,
    accountQuota: makeQuota('provisional'),
  });
  assert.equal(untrustedWall.some((a) => a.id === 'quota_wall'), false);

  const trustedWall = evaluateHudAdvisories({
    nowMs,
    telemetry: highCtxTel,
    accountQuota: makeQuota('high'),
  });
  const wallAdv = trustedWall.find((a) => a.id === 'quota_wall');
  assert.ok(wallAdv);
  assert.match(wallAdv.titleEn, /Gemini 3\.8 Flash/);
  assert.match(wallAdv.titleZh, /Gemini 3\.8 Flash/);

  // 4. Rule 2 (`ttft_attribution`): triggers on slow verdict, suppressed when actively waiting for 1st token
  const pulseSlow = {
    attribution: {
      verdict: 'cache_miss',
      currentTtftSec: 9.2,
      currentNewInput: 120_000,
      localP50TtftSec: 1.8,
      globalP50TtftSec: 2.1,
    },
  };
  const attrFired = evaluateHudAdvisories({
    nowMs,
    telemetry: { latest: highCtxTel.latest },
    geminiPulse: pulseSlow,
  });
  assert.equal(attrFired.some((a) => a.id === 'ttft_attribution'), true);

  const attrWaiting = evaluateHudAdvisories({
    nowMs,
    telemetry: {
      latest: highCtxTel.latest,
      activeStep: { stepType: 15, streamStartMs: 0 },
    },
    geminiPulse: pulseSlow,
  });
  assert.equal(attrWaiting.some((a) => a.id === 'ttft_attribution'), false);

  // 5. Rule 0 (`safety_retry`): surfaces live during TTFT wait with top priority, and on exhausted/recovered turns
  const liveSafety = evaluateHudAdvisories({
    nowMs,
    telemetry: {
      latest: highCtxTel.latest,
      activeStep: {
        stepType: 15,
        streamStartMs: 0,
        createdAtMs: nowMs - 18_000,
        retryInfo: {
          kind: 'safety_filter',
          blockedCount: 3,
          attemptNumber: 4,
          maxRetries: 4,
          retriesRemaining: 1,
          firstBlockedAtMs: nowMs - 110_000,
          lastBlockedAtMs: nowMs - 19_000,
          wastedSec: 92,
          wastedCostUSD: 0.21,
          message: 'blocked by content safety filters',
          shortMessage: 'blocked by content safety filters',
        },
      },
    },
    accountQuota: makeQuota('high'),
  });
  assert.equal(liveSafety[0]?.id, 'safety_retry');
  assert.equal(liveSafety[0]?.severity, 'bad');
  assert.match(liveSafety[0].titleEn, /3× blocked, 1 left/);
  assert.match(liveSafety[0].titleZh, /已拦 3 次，余 1 次/);

  const exhaustedSafety = evaluateHudAdvisories({
    nowMs,
    telemetry: {
      latest: { ...highCtxTel.latest, isSafetyBlocked: true, retriesRemaining: 0 },
      latestTurnSafety: {
        turnIndex: 17,
        blockedCount: 4,
        wastedSec: 134,
        wastedCostUSD: 0.27,
        recovered: false,
        retriesExhausted: true,
        retriesRemaining: 0,
        lastBlockedAtMs: nowMs - 5_000,
        shortMessage: 'blocked by content safety filters',
      },
    },
  });
  assert.equal(exhaustedSafety[0]?.id, 'safety_retry');
  assert.equal(exhaustedSafety[0]?.severity, 'bad');
  assert.match(exhaustedSafety[0].titleEn, /retries exhausted/);
});

test('Context Tax Audit computes honest cached+cold cost, MCP groups, and loaded/called ratios across SQLite DBs', () => {
  clearContextTaxCache();
  assert.equal(classifyToolGroup('mcp_agy-fast_fast_apply_edits'), 'mcp:agy-fast');
  assert.equal(classifyToolGroup('mcp__linear__get_issue'), 'mcp:linear');
  assert.equal(classifyToolGroup('mcp:figma:get_node'), 'mcp:figma');
  assert.equal(classifyToolGroup('run_command'), 'builtin');

  // Honest cost: 10k tokens, 10 calls (2 cold starts), $2/M input, $0.20/M cached
  // cached = 10k * 10 * 0.2 / 1e6 = 0.02
  // cold delta = 10k * 2 * (2.0 - 0.2) / 1e6 = 0.036
  // total = 0.056
  const honest = computeHonestSchemaCostUSD(10_000, 10, 2, 2.0, 0.2);
  assert.ok(Math.abs(honest - 0.056) < 1e-6, `expected 0.056, got ${honest}`);

  const root = mkdtempSync(join(tmpdir(), 'agy-hud-ctx-tax-'));
  try {
    const schemas = [
      { name: 'run_command', tokens: 3_200 },
      { name: 'mcp_agy-fast_fast_apply_edits', tokens: 1_500 },
      { name: 'mcp_cloudflare_execute', tokens: 1_400 },
      { name: 'mcp_cloudflare_docs', tokens: 900 },
    ];
    const c1 = createTaxTestDb(root, 'aaaa1111-2222-3333-4444-555555555551', schemas, [
      'run_command',
      'mcp_agy-fast_fast_apply_edits',
      'mcp_agy-fast_fast_apply_edits',
    ], 6);
    const c2 = createTaxTestDb(root, 'aaaa1111-2222-3333-4444-555555555552', schemas, [
      'run_command',
    ], 4);

    const audit = buildContextTaxAudit({
      conversations: [c1, c2],
      targetConvId: c1.id,
      telemetry: {
        latest: {
          modelId: 'gemini-4-neon',
          modelDisplay: 'Gemini 4 Neon',
          totalPromptTokens: 60_000,
          contextLimit: 256_000,
        },
        summary: { count: 6, contextLimit: 256_000 },
        contextBreakdown: {
          reportedTotal: 60_000,
          contextLimit: 256_000,
          systemPrompt: 8_000,
          skills: 2_000,
          rules: 1_000,
          toolsSchema: 7_000,
          mcpTools: 3_800,
          toolSchemaItems: schemas,
          systemPromptItems: [{ name: 'Skills', tokens: 2_000 }],
        },
      },
      nowMs: Date.now(),
    });

    assert.equal(audit.available, true);
    assert.equal(audit.auditedSessions, 2);
    assert.equal(audit.auditedSessionsWithSchema, 2);
    assert.equal(audit.unusedToolCount, 2);
    assert.equal(audit.unusedToolsTokens, 2_300);

    const agyTool = audit.tools.find((t) => t.name === 'mcp_agy-fast_fast_apply_edits');
    assert.ok(agyTool);
    assert.equal(agyTool.loadedSessions, 2);
    assert.equal(agyTool.sessionCalls, 2);
    assert.equal(agyTool.recentCalls14d, 2);
    assert.equal(agyTool.neverCalled, false);

    const cfTool = audit.tools.find((t) => t.name === 'mcp_cloudflare_execute');
    assert.ok(cfTool);
    assert.equal(cfTool.loadedSessions, 2);
    assert.equal(cfTool.recentCalls14d, 0);
    assert.equal(cfTool.neverCalled, true);

    const cfGroup = audit.mcpGroups.find((g) => g.server === 'cloudflare');
    assert.ok(cfGroup);
    assert.equal(cfGroup.toolCount, 2);
    assert.equal(cfGroup.unusedToolCount, 2);
    assert.equal(cfGroup.totalTokens, 2_300);

    const md = formatContextTaxMarkdown(audit);
    assert.match(md, /AGY-HUD Context Tax Audit/);
    assert.match(md, /`cloudflare`/);
    assert.match(md, /`mcp_cloudflare_execute` \*\(0 calls\)\*/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    clearContextTaxCache();
  }
});
