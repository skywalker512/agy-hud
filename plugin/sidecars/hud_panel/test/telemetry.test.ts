import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { KNOWN_MODEL_ENUMS } from '../lib/constants.ts';
import {
  parseErrorStepPayload,
  parseExecutorMetadata,
} from '../lib/protobuf.ts';
import { poolKeyForModel, resolveLimitFallback } from '../lib/pricing.ts';
import { resolveModelFamily } from '../lib/quota-solver.ts';
import { computeHeadroomFromInvocations } from '../lib/statusline/format.ts';
import {
  classifyApiError,
  clipLiveStreamText,
  extractLiveStepFromTrajectory,
  isLoopbackHost,
  iterFields,
  parseApiErrorStepPayload,
  parseContextBreakdown,
  parseGenRow,
  parsePlannerPayload,
  readDurationSec,
  readTelemetry,
  readVarint,
  resolveLiveFallbackStep,
  resolveLsGeneratorModel,
} from '../server.ts';
import {
  bField,
  buildApiErrorStepPayload,
  buildContextTreeBlob,
  buildGenMetadataBlob,
  buildPlannerStepPayload,
  buildStepMetadata,
  createSchema,
  durationMsg,
  encodeVarint,
  vField,
} from './helpers/fixtures.ts';

test('protobuf varint and duration decoders round-trip cleanly', () => {
  const msg = durationMsg(27.944);
  assert.ok(Math.abs(readDurationSec(msg) - 27.944) < 1e-6);
  const [val, next] = readVarint(encodeVarint(256_000), 0);
  assert.equal(val, 256_000n);
  assert.equal(next, encodeVarint(256_000).length);
  assert.equal([...iterFields(msg)].length, 2);
});

test('readTelemetry excludes buffered turns from avgGenTps and detects #8-style tool-call stalls + clamped tool intervals', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-test-'));
  try {
    const dbPath = join(dir, 'ff88a419-709a-4a6c-8906-05213320d9a5.db');
    const db = createSchema(dbPath);
    const insGm = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');
    const insStep = db.prepare(
      'INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)'
    );

    // Call #1 (gmIdx=0): sustained multi-tool turn (500 tok over 10s = 50 tok/s)
    // Tool 1 finishes streaming at t=1037.184 while planner finishes at t=1039.606; tool execution ends at t=1040.606 (true exec = 1.0s).
    insGm.run(
      0,
      buildGenMetadataBlob({
        output: 500,
        thinking: 200,
        candidate: 300,
        ttftSec: 5.0,
        genSec: 10.0,
      })
    );
    insStep.run(
      0,
      14,
      3,
      buildStepMetadata({ createdSec: 1024.0, completedSec: 1024.0 }),
      bField(19, bField(2, 'Inspect codebase'))
    );
    insStep.run(
      1,
      15,
      3,
      buildStepMetadata({
        createdSec: 1024.6,
        streamStartSec: 1029.606,
        completedSec: 1039.606,
        endSec: 1039.606,
        gmIdx: 0,
      }),
      buildPlannerStepPayload({
        thinking: 'Checking files',
        toolCalls: [
          { name: 'read_file', args: '{"Path":"/a"}' },
          { name: 'read_file', args: '{"Path":"/b"}' },
        ],
      })
    );
    insStep.run(
      2,
      132,
      3,
      buildStepMetadata({
        createdSec: 1035.0,
        streamStartSec: 1037.184, // Tool 1 finished streaming 2.422s BEFORE planner finished
        completedSec: 1037.184,
        endSec: 1040.606,
        toolName: 'read_file',
        gmIdx: 0,
      }),
      null
    );

    // Call #2 (gmIdx=1): single-packet buffered turn (300 tok in 2ms -> artificial genTps = 150,000 tok/s)
    insGm.run(
      1,
      buildGenMetadataBlob({
        output: 300,
        thinking: 50,
        candidate: 250,
        ttftSec: 6.0,
        genSec: 0.002,
      })
    );
    insStep.run(
      3,
      15,
      3,
      buildStepMetadata({
        createdSec: 1041.0,
        streamStartSec: 1047.0,
        completedSec: 1047.002,
        endSec: 1047.002,
        gmIdx: 1,
      }),
      buildPlannerStepPayload({ reply: 'Short buffered reply' })
    );

    // Call #3 (gmIdx=2): #8-style slow tool-call turn (244 tok in 27.944s = 8.73 tok/s: 0.599s thinking + 27.345s tool gen stall)
    insGm.run(
      2,
      buildGenMetadataBlob({
        cached: 153_600,
        newIn: 6_400,
        output: 244,
        thinking: 88,
        candidate: 156,
        reportedCtx: 160_000,
        ctxLimit: 256_000,
        ttftSec: 26.951,
        genSec: 27.944,
      })
    );
    insStep.run(
      4,
      15,
      3,
      buildStepMetadata({
        createdSec: 1725.139,
        streamStartSec: 1752.09,
        completedSec: 1780.034,
        endSec: 1780.034,
        gmIdx: 2,
      }),
      buildPlannerStepPayload({
        thinking: 'Need to run syntax check',
        toolCalls: [{ name: 'run_command', args: '{"CommandLine":"node --check server.mjs"}' }],
      })
    );
    insStep.run(
      5,
      132,
      3,
      buildStepMetadata({
        createdSec: 1752.689,
        streamStartSec: 1780.033,
        completedSec: 1780.033,
        endSec: 1782.998, // 2.964s post-planner tool execution
        toolName: 'run_command',
        gmIdx: 2,
      }),
      null
    );
    db.close();

    const parsed1 = parseGenRow(1, buildGenMetadataBlob({ output: 300, ttftSec: 6.0, genSec: 0.002 }));
    assert.ok(parsed1);
    assert.equal(parsed1.isBuffered, true);

    const tel = readTelemetry(dbPath);
    assert.equal(tel.invocations.length, 3);
    assert.ok(
      tel.summary.avgGenTps <= tel.summary.peakGenTps,
      `avgGenTps (${tel.summary.avgGenTps}) must never exceed peakGenTps (${tel.summary.peakGenTps})`
    );
    assert.equal(tel.summary.peakGenTps, 50);

    const slowCall = tel.invocations[2];
    assert.equal(slowCall.isToolStall, true);
    assert.equal(slowCall.stepToolCount, 1);
    assert.ok(Math.abs(slowCall.thinkSec - 0.599) < 0.01);
    assert.ok(Math.abs(slowCall.toolGenSec - 27.345) < 0.01);

    // Total tool execution time = 1.000s (from call #1, clamped at 1039.606) + 2.964s (from call #3, clamped at 1780.034) = 3.964s
    assert.ok(
      Math.abs(tel.summary.totalToolSec - 3.964) < 0.02,
      `expected clamped totalToolSec ~3.964s, got ${tel.summary.totalToolSec}`
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parsePlannerPayload and clipLiveStreamText preserve full detail and sliding tail for #9-scale 25k thinking', () => {
  const longThinking = `${'A'.repeat(25_800)}TAIL_MARKER_25848`;
  const payload = buildPlannerStepPayload({ thinking: longThinking, reply: 'Done.' });

  const detail = parsePlannerPayload(payload, false);
  assert.ok(detail);
  assert.equal(detail.thinkingChars, longThinking.length);
  assert.equal(detail.thinking, longThinking);
  assert.ok(detail.thinking.endsWith('TAIL_MARKER_25848'));

  const live = parsePlannerPayload(payload, true);
  assert.ok(live);
  assert.equal(live.thinkingChars, longThinking.length);
  assert.equal(live.thinkingTruncated, true);
  assert.equal(live.thinking.length, 24_000);
  assert.ok(live.thinking.startsWith('…'));
  assert.ok(live.thinking.endsWith('TAIL_MARKER_25848'));

  const shortLive = clipLiveStreamText('short thought', 24_000);
  assert.equal(shortLive.truncatedHead, false);
  assert.equal(shortLive.totalChars, 13);
});

test('readTelemetry resolves compaction model from meta.f9.f1, marks compact turns, and detects active checkpoints', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-compact-'));
  try {
    const dbPath = join(dir, '11111111-2222-3333-4444-555555555555.db');
    const db = createSchema(dbPath);
    const insGm = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');
    const insStep = db.prepare(
      'INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)'
    );

    // Turn 1: initial invocation establishing enum 1037 -> gemini-4-carbon and 160k context
    insGm.run(0, buildGenMetadataBlob({ reportedCtx: 160_000, ctxLimit: 256_000 }));
    insStep.run(
      0,
      14,
      3,
      buildStepMetadata({ createdSec: 1_700_000_000 }),
      bField(19, bField(2, 'First prompt'))
    );
    insStep.run(
      1,
      15,
      3,
      buildStepMetadata({ createdSec: 1_700_000_001, streamStartSec: 1_700_000_003, completedSec: 1_700_000_007, gmIdx: 0 }),
      buildPlannerStepPayload({ reply: 'First answer' })
    );

    // Turn 2: /compact turn with completed step_type = 23 whose meta.f9.f1 = 1037 (modelEnum)
    insStep.run(
      2,
      14,
      3,
      buildStepMetadata({ createdSec: 1_700_000_010 }),
      bField(19, bField(2, '/compact'))
    );
    const compactUsage = Buffer.concat([
      vField(1, 1037),
      vField(2, 1200),
      vField(3, 450),
      vField(5, 120_000),
      vField(9, 100),
      vField(10, 350),
    ]);
    const compactMeta = Buffer.concat([
      bField(1, durationMsg(1_700_000_011)),
      bField(7, durationMsg(1_700_000_016)),
      bField(8, durationMsg(1_700_000_016)),
      bField(9, compactUsage),
      bField(20, vField(3, 1)),
    ]);
    insStep.run(
      3,
      23,
      3,
      compactMeta,
      bField(30, bField(5, 'Compacted context summary'))
    );

    // Post-compact invocation at gmIdx=1 showing context drop 160k -> 24k
    insGm.run(1, buildGenMetadataBlob({ reportedCtx: 24_000, ctxLimit: 256_000 }));
    insStep.run(
      4,
      14,
      3,
      buildStepMetadata({ createdSec: 1_700_000_020 }),
      bField(19, bField(2, 'After compact'))
    );
    insStep.run(
      5,
      15,
      3,
      buildStepMetadata({ createdSec: 1_700_000_021, streamStartSec: 1_700_000_023, completedSec: 1_700_000_027, gmIdx: 1 }),
      buildPlannerStepPayload({ reply: 'Second answer' })
    );

    // Ongoing compaction: turn 4 /compact + active step_type = 23 with status = 0 and no end/completed timestamp
    insStep.run(
      6,
      14,
      3,
      buildStepMetadata({ createdSec: 1_700_000_030 }),
      bField(19, bField(2, '/compact'))
    );
    insStep.run(
      7,
      23,
      0,
      Buffer.concat([bField(32, durationMsg(1_700_000_031)), vField(11, 1037)]),
      null
    );
    db.close();

    const tel = readTelemetry(dbPath);
    assert.equal(tel.compactions.length, 1);
    const cmp = tel.compactions[0];
    assert.equal(cmp.modelId, 'gemini-4-carbon');
    assert.equal(cmp.outputTokens, 450);
    assert.equal(cmp.beforeCtx, 160_000);
    assert.equal(cmp.afterCtx, 24_000);
    assert.equal(cmp.priced, true);
    assert.ok(cmp.costUSD > 0);
    assert.equal(cmp.summaryPreview, 'Compacted context summary');
    assert.equal(tel.turns[1].isCompact, true);
    assert.equal(tel.turns[1].compactCount, 1);
    assert.equal(tel.activeStep?.stepType, 23);
    assert.equal(tel.activeStep?.statusName, 'COMPACTING');
    assert.equal(tel.activeStep?.modelId, 'gemini-4-carbon');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readTelemetry estimates trailing /compact afterCtx immediately via KNOWN_MODEL_ENUMS until next gmIdx arrives', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-compact-est-'));
  const dbPath = join(dir, 'test.db');
  try {
    const db = createSchema(dbPath);
    const insGm = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');
    const insStep = db.prepare(
      'INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)'
    );

    // First invocation: enum 1427 with empty modelId/modelDisplay, testing KNOWN_MODEL_ENUMS fallback
    insGm.run(0, buildGenMetadataBlob({
      modelId: '',
      modelDisplay: '',
      modelEnum: 1427,
      newIn: 14_000,
      cached: 8_000,
      reportedCtx: 24_000,
      ctxLimit: 256_000,
    }));
    insStep.run(0, 14, 3, buildStepMetadata({ createdSec: 1_700_000_000 }), bField(19, bField(2, 'First')));
    insStep.run(
      1,
      15,
      3,
      buildStepMetadata({ createdSec: 1_700_000_001, streamStartSec: 1_700_000_002, completedSec: 1_700_000_005, gmIdx: 0 }),
      buildPlannerStepPayload({ reply: 'First reply' })
    );

    // Peak invocation before /compact
    insGm.run(1, buildGenMetadataBlob({
      modelId: '',
      modelDisplay: '',
      modelEnum: 1427,
      newIn: 5_000,
      cached: 200_000,
      reportedCtx: 207_827,
      ctxLimit: 256_000,
    }));
    insStep.run(2, 14, 3, buildStepMetadata({ createdSec: 1_700_000_010 }), bField(19, bField(2, 'Second')));
    insStep.run(
      3,
      15,
      3,
      buildStepMetadata({ createdSec: 1_700_000_011, streamStartSec: 1_700_000_013, completedSec: 1_700_000_018, gmIdx: 1 }),
      buildPlannerStepPayload({ reply: 'Second reply' })
    );

    // Completed /compact pointing to future gmIdx = 2 (not inserted yet)
    insStep.run(4, 14, 3, buildStepMetadata({ createdSec: 1_700_000_020 }), bField(19, bField(2, '/compact')));
    const compactUsage = Buffer.concat([
      vField(1, 1427),
      vField(2, 2000),
      vField(3, 6300),
      vField(5, 205_000),
      vField(9, 127),
      vField(10, 6173),
    ]);
    const compactMeta = Buffer.concat([
      bField(1, durationMsg(1_700_000_021)),
      bField(7, durationMsg(1_700_000_035)),
      bField(8, durationMsg(1_700_000_035)),
      bField(9, compactUsage),
      bField(20, vField(3, 2)),
    ]);
    insStep.run(5, 23, 3, compactMeta, bField(30, bField(5, 'Immediate summary')));

    const telBefore = readTelemetry(dbPath);
    assert.equal(telBefore.compactions.length, 1);
    const cmpEst = telBefore.compactions[0];
    assert.equal(cmpEst.modelId, 'gemini-4-carbon');
    assert.equal(cmpEst.beforeCtx, 207_827);
    assert.equal(cmpEst.afterCtx, 24_173);
    assert.equal(cmpEst.afterCtxEstimated, true);

    // Now the next invocation arrives at gmIdx = 2 with exact reportedCtx
    insGm.run(2, buildGenMetadataBlob({
      modelId: '',
      modelDisplay: '',
      modelEnum: 1427,
      newIn: 4_000,
      cached: 24_000,
      reportedCtx: 28_658,
      ctxLimit: 256_000,
    }));
    db.close();

    const telAfter = readTelemetry(dbPath);
    assert.equal(telAfter.compactions.length, 1);
    const cmpExact = telAfter.compactions[0];
    assert.equal(cmpExact.beforeCtx, 207_827);
    assert.equal(cmpExact.afterCtx, 28_658);
    assert.equal(cmpExact.afterCtxEstimated, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('built sidecar ui/index.html uses classic non-module non-crossorigin tags for iframe gateway compatibility', () => {
  const uiIndexPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'ui', 'index.html');
  const html = readFileSync(uiIndexPath, 'utf-8');
  assert.ok(html.includes('<script src="/preload.js"></script>'));
  assert.ok(html.includes('<link rel="stylesheet" href="/styles.css">'));
  assert.ok(html.includes('<script src="/app.js"></script>'));
  assert.equal(html.includes('crossorigin'), false);
  assert.equal(html.includes('type="module"'), false);
});

test('resolveLsGeneratorModel resolves -high/-low tier suffixes and placeholder enums immediately', () => {
  const carbonHigh = resolveLsGeneratorModel('gemini-4-carbon-high');
  assert.equal(carbonHigh.modelId, 'gemini-4-carbon');
  assert.equal(carbonHigh.model, 'gemini-4-carbon');

  const m37 = resolveLsGeneratorModel('MODEL_PLACEHOLDER_M37');
  assert.equal(m37.modelId, 'gemini-4-carbon');

  const neonXHigh = resolveLsGeneratorModel('gemini-4-neon-xhigh');
  assert.equal(neonXHigh.modelId, 'gemini-4-neon');
  assert.ok(neonXHigh.modelDisplay.includes('(XHigh)'));

  const m537 = resolveLsGeneratorModel('MODEL_PLACEHOLDER_M537');
  assert.equal(m537.modelId, 'gemini-pro-orchestrator-neon');
  assert.equal(m537.modelDisplay, 'Orchestrator (Neon)');

  const m556 = resolveLsGeneratorModel('MODEL_PLACEHOLDER_M556');
  assert.equal(m556.modelId, 'gemini-4-helium');
  assert.equal(m556.modelDisplay, 'Gemini Helium (High)');

  const m557 = resolveLsGeneratorModel('MODEL_PLACEHOLDER_M557');
  assert.equal(m557.modelId, 'gemini-4-helium');
  assert.equal(m557.modelDisplay, 'Gemini Helium (Medium)');

  const m558 = resolveLsGeneratorModel('MODEL_PLACEHOLDER_M558');
  assert.equal(m558.modelId, 'gemini-4-helium');
  assert.equal(m558.modelDisplay, 'Gemini Helium (Low)');

  const m559 = resolveLsGeneratorModel('MODEL_PLACEHOLDER_M559');
  assert.equal(m559.modelId, 'gemini-4-helium');
  assert.equal(m559.modelDisplay, 'Gemini Helium (XHigh)');

  const m562 = resolveLsGeneratorModel('MODEL_PLACEHOLDER_M562');
  assert.equal(m562.modelId, 'gemini-helium-tiered-xhigh');
  assert.equal(m562.modelDisplay, 'Gemini Helium (XHigh)');

  const m198 = resolveLsGeneratorModel('MODEL_PLACEHOLDER_M198');
  assert.equal(m198.modelId, 'gemini-3.5-flash-lite');
  assert.equal(m198.modelDisplay, 'Gemini 3.5 Flash Lite');

  assert.equal(KNOWN_MODEL_ENUMS.get(1198)?.modelId, 'gemini-3.5-flash-lite');
  assert.equal(KNOWN_MODEL_ENUMS.get(1557)?.modelDisplay, 'Gemini Helium (Medium)');
  assert.equal(KNOWN_MODEL_ENUMS.get(1558)?.modelDisplay, 'Gemini Helium (Low)');
  assert.equal(KNOWN_MODEL_ENUMS.get(1559)?.modelDisplay, 'Gemini Helium (XHigh)');
  assert.equal(KNOWN_MODEL_ENUMS.get(1562)?.modelId, 'gemini-helium-tiered-xhigh');
  assert.equal(KNOWN_MODEL_ENUMS.get(1562)?.modelDisplay, 'Gemini Helium (XHigh)');

  const m530 = resolveLsGeneratorModel('MODEL_PLACEHOLDER_M530');
  assert.equal(m530.modelId, 'gemini-4-hydrogen-tiered-high');
  assert.equal(m530.modelDisplay, 'Gemini Hydrogen (High)');

  const m669 = resolveLsGeneratorModel('MODEL_PLACEHOLDER_M669');
  assert.equal(m669.modelId, 'gemini-flash-worker-agy');
  assert.equal(m669.modelDisplay, 'Gemini 4 Hydrogen (Orchestrator)');

  // Helium family, pool, and context limit fallback
  assert.equal(resolveModelFamily('gemini-4-helium', 'Gemini Helium (High)', 'gemini-4-helium'), 'gemini-4-helium');
  assert.equal(resolveModelFamily('gemini-helium-high', 'Gemini Helium (High)', 'gemini-helium-high'), 'gemini-4-helium');
  assert.equal(resolveModelFamily('gemini-helium-tiered-xhigh', 'Gemini Helium (XHigh)', 'gemini-helium-tiered-xhigh'), 'gemini-4-helium');
  assert.equal(poolKeyForModel('gemini-helium-high', 'Gemini Helium (High)', 'gemini-helium-high'), 'gemini');
  assert.equal(poolKeyForModel('gemini-helium-tiered-xhigh', 'Gemini Helium (XHigh)', 'gemini-helium-tiered-xhigh'), 'gemini');
  assert.equal(resolveLimitFallback('gemini-helium-xhigh'), 512_000);
  assert.equal(resolveLimitFallback('gemini-helium-tiered-xhigh'), 512_000);

  // Unknown future placeholder never leaks raw MODEL_PLACEHOLDER_* when fallback exists
  const futurePlaceholder = resolveLsGeneratorModel('MODEL_PLACEHOLDER_M999', {
    model: 'gemini-4-carbon',
    modelId: 'gemini-4-carbon',
    modelDisplay: 'Gemini 4 Carbon',
  });
  assert.equal(futurePlaceholder.modelId, 'gemini-4-carbon');
});

test('isLoopbackHost strictly gates loopback addresses', () => {
  assert.equal(isLoopbackHost('127.0.0.1'), true);
  assert.equal(isLoopbackHost('localhost'), true);
  assert.equal(isLoopbackHost('::1'), true);
  assert.equal(isLoopbackHost('[::1]'), true);
  assert.equal(isLoopbackHost('example.com'), false);
  assert.equal(isLoopbackHost('192.168.1.20'), false);
  assert.equal(isLoopbackHost(''), false);
});

test('extractLiveStepFromTrajectory detects /compact across user inputs, checkpoints, and queued messages', () => {
  const compactCmd = extractLiveStepFromTrajectory({
    stepCount: 5,
    runStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastModifiedTime: '2026-11-14T11:17:19.000Z',
    steps: [
      { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
      {
        type: 'CORTEX_STEP_TYPE_USER_INPUT',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: { createdAt: '2026-11-14T11:17:19.000Z', generatorModel: 'gemini-4-carbon' },
        userInput: { items: [{ text: '/compact' }] },
      },
    ],
  });
  assert.equal(compactCmd.liveStep?.stepType, 23);
  assert.equal(compactCmd.liveStep?.statusName, 'COMPACTING');

  const compactWithQueuedFollowup = extractLiveStepFromTrajectory({
    stepCount: 6,
    runStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastModifiedTime: '2026-11-14T11:17:25.000Z',
    steps: [
      {
        type: 'CORTEX_STEP_TYPE_USER_INPUT',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: { createdAt: '2026-11-14T11:17:19.000Z', generatorModel: 'gemini-4-carbon' },
        userInput: { items: [{ command: 'collapse_all' }] },
      },
      {
        type: 'CORTEX_STEP_TYPE_USER_INPUT',
        status: 'CORTEX_STEP_STATUS_PENDING',
        metadata: { createdAt: '2026-11-14T11:17:24.000Z' },
        userInput: { items: [{ text: 'continue after compact' }] },
      },
    ],
  });
  assert.equal(compactWithQueuedFollowup.liveStep?.stepType, 23);
  assert.equal(compactWithQueuedFollowup.liveStep?.statusName, 'COMPACTING');

  const runningCheckpoint = extractLiveStepFromTrajectory({
    stepCount: 6,
    runStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastModifiedTime: '2026-11-14T11:17:20.000Z',
    steps: [
      {
        type: 'CORTEX_STEP_TYPE_CHECKPOINT',
        status: 'CORTEX_STEP_STATUS_UNSPECIFIED',
        metadata: { startedAt: '2026-11-14T11:17:20.000Z', generatorModel: 'gemini-4-carbon' },
      },
    ],
  });
  assert.equal(runningCheckpoint.liveStep?.stepType, 23);
  assert.equal(runningCheckpoint.liveStep?.statusName, 'COMPACTING');

  const normalFallback = extractLiveStepFromTrajectory({
    stepCount: 4,
    runStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastModifiedTime: '2026-11-14T11:18:00.000Z',
    steps: [
      {
        type: 'CORTEX_STEP_TYPE_USER_INPUT',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: { createdAt: '2026-11-14T11:18:00.000Z' },
        userInput: { items: [{ text: 'normal prompt' }] },
      },
    ],
  });
  assert.equal(normalFallback.liveStep?.stepType, 15);
  assert.equal(normalFallback.liveStep?.syntheticFallback, true);
});

test('extractLiveStepFromTrajectory preserves model from tail steps on syntheticFallback and resolves M461 placeholder', () => {
  const m461 = resolveLsGeneratorModel('MODEL_PLACEHOLDER_M461');
  assert.equal(m461.modelId, 'gemini-4-hydrogen-high');
  assert.equal(m461.modelDisplay, 'Gemini 4 Hydrogen (High)');

  const res = extractLiveStepFromTrajectory({
    stepCount: 3,
    runStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastModifiedTime: '2026-11-15T03:46:38.000Z',
    offset: 0,
    steps: [
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: { generatorModel: 'MODEL_PLACEHOLDER_M461' },
      },
      {
        type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: { generatorModel: 'MODEL_PLACEHOLDER_M461' },
      },
    ],
  });
  assert.equal(res.liveStep.syntheticFallback, true);
  assert.equal(res.liveStep.modelId, 'gemini-4-hydrogen-high');
  assert.equal(res.liveStep.modelDisplay, 'Gemini 4 Hydrogen (High)');
});

test('parseContextBreakdown and readTelemetry expose additive mcpTools, skills, rules, and checkpointTokens sub-counts', () => {
  const richTree = buildContextTreeBlob([
    {
      name: 'System Prompt',
      items: [
        { name: 'identity', tokens: 300 },
        { name: 'guidelines', tokens: 1_200 },
        { name: 'skills', tokens: 1_850 },
        { name: 'user_rules', tokens: 640 },
        { name: 'workspace_rules', tokens: 260 },
      ],
    },
    {
      name: 'Tools',
      items: [
        { name: 'read_file', tokens: 900 },
        { name: 'run_command', tokens: 1_100 },
        { name: 'mcp_github_list_issues', tokens: 750 },
        { name: 'mcp__linear__get_issue', tokens: 450 },
        { name: 'mcp:figma:get_node', tokens: 300 },
      ],
    },
    {
      name: 'Chat Messages',
      items: [
        { name: 'CORTEX_STEP_TYPE_USER_INPUT', tokens: 2_000 },
        { name: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', tokens: 5_000 },
        { name: 'CORTEX_STEP_TYPE_CHECKPOINT', tokens: 4_200 },
        { name: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE', tokens: 500 },
        { name: 'CORTEX_STEP_TYPE_GENERIC', tokens: 8_000 },
      ],
    },
  ]);

  const blob = buildGenMetadataBlob({
    reportedCtx: 27_450,
    ctxLimit: 256_000,
    contextTree: richTree,
  });

  const bd = parseContextBreakdown(blob);
  assert.ok(bd);
  assert.equal(bd.systemPrompt, 4_250);
  assert.equal(bd.toolsSchema, 3_500);
  assert.equal(bd.checkpoint, 4_200);
  assert.equal(bd.checkpointTokens, 4_200);
  assert.equal(bd.skills, 1_850);
  assert.equal(bd.rules, 900); // user_rules (640) + workspace_rules (260); excludes guidelines (1200)
  assert.equal(bd.mcpTools, 1_500); // mcp_github (750) + mcp__linear (450) + mcp:figma (300)

  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-ctx-sub-'));
  try {
    const dbPath = join(dir, 'ctx.db');
    const db = createSchema(dbPath);
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, blob);
    db.close();

    const tel = readTelemetry(dbPath);
    assert.ok(tel.contextBreakdown);
    assert.equal(tel.contextBreakdown.mcpTools, 1_500);
    assert.equal(tel.contextBreakdown.skills, 1_850);
    assert.equal(tel.contextBreakdown.rules, 900);
    assert.equal(tel.contextBreakdown.checkpointTokens, 4_200);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // Plain session with no MCP tools, skills, rules, or checkpoints returns 0 cleanly
  const plainTree = buildContextTreeBlob([
    {
      name: 'System Prompt',
      items: [
        { name: 'identity', tokens: 300 },
        { name: 'guidelines', tokens: 900 },
      ],
    },
    {
      name: 'Tools',
      items: [{ name: 'read_file', tokens: 800 }],
    },
    {
      name: 'Chat Messages',
      items: [{ name: 'CORTEX_STEP_TYPE_USER_INPUT', tokens: 1_000 }],
    },
  ]);
  const plainBd = parseContextBreakdown(buildGenMetadataBlob({ reportedCtx: 3_000, contextTree: plainTree }));
  assert.ok(plainBd);
  assert.equal(plainBd.mcpTools, 0);
  assert.equal(plainBd.skills, 0);
  assert.equal(plainBd.rules, 0);
  assert.equal(plainBd.checkpointTokens, 0);
});

test('parseGenRow flags short <1s buffered burst flushes (>800 tok/s) while keeping fast sustained streams unbuffered', () => {
  // Real Opus 5.5 buffered flush: 9.14s TTFT, 0.764s gen, 835 out => 1092 tok/s
  const burst = parseGenRow(12, buildGenMetadataBlob({ output: 835, ttftSec: 9.14, genSec: 0.764 }));
  assert.ok(burst);
  assert.equal(burst.isBuffered, true);

  // Legitimate fast sustained stream (e.g. Flash/Hydrogen at 400 tok/s over 0.8s)
  const fastStream = parseGenRow(13, buildGenMetadataBlob({ output: 320, ttftSec: 1.2, genSec: 0.8 }));
  assert.ok(fastStream);
  assert.equal(fastStream.isBuffered, false);
});

test('parsePlannerPayload, parseErrorStepPayload, and readTelemetry detect content safety filter blocks and live retry streaks', () => {
  const safetyErrText = "response was blocked by content safety filters: The model output could not be generated. This output contains sensitive words that violate Google's [Generative AI Prohibited Use policy](https://policies.google.com/terms/generative-ai/use-policy).";
  const buildBlockedPlanner = (thinking: string) => Buffer.concat([
    bField(20, Buffer.concat([
      bField(3, Buffer.from(thinking, 'utf8')),
      vField(12, 11),
    ])),
    bField(31, bField(2, Buffer.from(safetyErrText, 'utf8'))),
  ]);
  const buildRetryErrorStep = (rem: number) => bField(24, Buffer.concat([
    bField(3, bField(2, Buffer.from(`A ${safetyErrText}\nRetries remaining: ${rem}`, 'utf8'))),
    vField(4, 1),
  ]));

  const parsedPlanner = parsePlannerPayload(buildBlockedPlanner('thinking draft'), false);
  assert.ok(parsedPlanner);
  assert.equal(parsedPlanner.stopReason, 11);
  assert.match(parsedPlanner.errorMessage, /content safety filters/);

  const parsedErr = parseErrorStepPayload(buildRetryErrorStep(2));
  assert.ok(parsedErr);
  assert.equal(parsedErr.errorKind, 'safety_filter');
  assert.equal(parsedErr.retriesRemaining, 2);
  assert.equal(parsedErr.shouldRetry, true);

  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-safety-'));
  try {
    const dbPath = join(dir, 'safety.db');
    const db = createSchema(dbPath);
    const t0 = 1_796_050_000;

    // 1. Healthy baseline call #0 (120 tok/s)
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      0,
      buildGenMetadataBlob({ modelId: 'gemini-4-neon', modelEnum: 1532, cached: 100_000, newIn: 2_000, output: 600, ttftSec: 2.0, genSec: 5.0, extraKv: [['last_step_index', '0']] }),
    );
    db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
      0, 14, 3, buildStepMetadata({ createdSec: t0 }), null,
    );
    db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
      1, 15, 3, buildStepMetadata({ createdSec: t0 + 1, streamStartSec: t0 + 3, completedSec: t0 + 8, gmIdx: 0, modelEnum: 1532 }), buildPlannerStepPayload({ reply: 'ok' }),
    );

    // 2. Turn 2: two safety-blocked attempts (retries remaining 3 -> 2) followed by an active 3rd attempt
    db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
      2, 14, 3, buildStepMetadata({ createdSec: t0 + 20 }), null,
    );
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      1,
      buildGenMetadataBlob({ modelId: 'gemini-4-neon', modelEnum: 1532, cached: 100_000, newIn: 2_000, output: 200, ttftSec: 25.0, genSec: 5.0, extraKv: [['last_step_index', '2']] }),
    );
    db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
      3, 15, 7, buildStepMetadata({ createdSec: t0 + 21, streamStartSec: t0 + 46, completedSec: t0 + 51, gmIdx: 1, modelEnum: 1532 }), buildBlockedPlanner('attempt 1 think'),
    );
    db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
      4, 17, 3, buildStepMetadata({ createdSec: t0 + 51, completedSec: t0 + 51 }), buildRetryErrorStep(3),
    );

    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      2,
      buildGenMetadataBlob({ modelId: 'gemini-4-neon', modelEnum: 1532, cached: 100_000, newIn: 2_000, output: 200, ttftSec: 30.0, genSec: 5.0, extraKv: [['last_step_index', '4']] }),
    );
    db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
      5, 15, 7, buildStepMetadata({ createdSec: t0 + 52, streamStartSec: t0 + 82, completedSec: t0 + 87, gmIdx: 2, modelEnum: 1532 }), buildBlockedPlanner('attempt 2 think'),
    );
    db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
      6, 17, 3, buildStepMetadata({ createdSec: t0 + 87, completedSec: t0 + 87 }), buildRetryErrorStep(2),
    );

    // Active 3rd attempt currently waiting for TTFT
    db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
      7, 15, 2, buildStepMetadata({ createdSec: t0 + 88, modelEnum: 1532 }), null,
    );
    db.close();

    const tel = readTelemetry(dbPath);
    assert.equal(tel.summary.safetyBlockedCount, 2);
    assert.equal(tel.summary.safetyWastedSec, 65);
    assert.ok(tel.summary.safetyWastedCostUSD > 0);
    // Safety-blocked 40 tok/s calls must not drag down avgGenTps from the healthy 120 tok/s call
    assert.ok(Math.abs(tel.summary.avgGenTps - 120) < 0.5, `expected ~120 tok/s, got ${tel.summary.avgGenTps}`);
    assert.equal(tel.invocations[1].isSafetyBlocked, true);
    assert.equal(tel.invocations[1].retriesRemaining, 3);
    assert.equal(tel.invocations[2].isSafetyBlocked, true);
    assert.equal(tel.invocations[2].retriesRemaining, 2);

    assert.ok(tel.activeStep?.retryInfo);
    assert.equal(tel.activeStep.retryInfo.kind, 'safety_filter');
    assert.equal(tel.activeStep.retryInfo.blockedCount, 2);
    assert.equal(tel.activeStep.retryInfo.attemptNumber, 3);
    assert.equal(tel.activeStep.retryInfo.retriesRemaining, 2);
    assert.equal(tel.activeStep.retryInfo.maxRetries, 4);
    assert.equal(tel.activeStep.retryInfo.wastedSec, 65);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('classifyApiError, parseGenRow, parseApiErrorStepPayload, and readTelemetry capture retries, backoff wait, and trailing live retry state', () => {
  assert.deepEqual(
    classifyApiError('API error (attempt 3): transport error (Unavailable, HTTP 503): No capacity available for model gemini-4-neon-high'),
    { summary: '503 No capacity', category: 'capacity', httpStatus: 503 },
  );
  assert.deepEqual(
    classifyApiError('RESOURCE_EXHAUSTED (code 429): Resource exhausted.'),
    { summary: '429 Rate limit', category: 'rate_limit', httpStatus: 429 },
  );
  assert.deepEqual(
    classifyApiError('stream reading error: read tcp 192.168.1.2:443: connection reset by peer'),
    { summary: 'Connection reset', category: 'network', httpStatus: null },
  );
  assert.deepEqual(
    classifyApiError('request failed: Post "https://daily-cloudcode-pa.googleapis.com": context canceled by user'),
    { summary: 'Canceled by user', category: 'canceled', httpStatus: null },
  );

  // parseGenRow with 3 retry attempts + final successful attempt
  const retriedBlob = buildGenMetadataBlob({
    modelEnum: 1532,
    modelId: 'gemini-4-neon',
    modelDisplay: 'Gemini 4 Neon (High)',
    cached: 25_000,
    newIn: 4_000,
    output: 460,
    thinking: 170,
    candidate: 290,
    ttftSec: 11.5,
    genSec: 1.8,
    retryAttempts: [
      { error: 'transport error (Unavailable, HTTP 503): No capacity available', outcome: 1, waitSec: 4.0 },
      { error: 'transport error (Unavailable, HTTP 503): No capacity available', outcome: 1, waitSec: 6.894 },
      { error: 'transport error (Unavailable, HTTP 503): No capacity available', outcome: 1, waitSec: 12.384 },
      { traceId: 'd6c2215600c0e5a0', includeUsage: true },
    ],
  });
  const retried = parseGenRow(0, retriedBlob);
  assert.ok(retried);
  assert.equal(retried.retryCount, 3);
  assert.ok(Math.abs((retried.retryWaitSec || 0) - 23.278) < 0.01);
  assert.equal(retried.retryErrorSummary, '503 No capacity');
  assert.equal(retried.retryErrorCategory, 'capacity');
  assert.equal(retried.retryHttpStatus, 503);
  assert.equal(retried.callFailed, undefined);
  assert.equal(retried.retryAttempts?.length, 3);
  assert.equal(retried.ttftSec, 11.5); // Model TTFT remains pure

  // parseGenRow with terminal user-canceled zero-output failure
  const canceledBlob = buildGenMetadataBlob({
    cached: 0,
    newIn: 0,
    output: 0,
    thinking: 0,
    candidate: 0,
    ttftSec: 0,
    genSec: 0,
    retryAttempts: [
      { error: 'request failed: Post "https://daily-cloudcode-pa.googleapis.com": context canceled by user', outcome: 3 },
    ],
    topError: 'request failed: context canceled by user',
  });
  const canceled = parseGenRow(1, canceledBlob);
  assert.ok(canceled);
  assert.equal(canceled.callFailed, true);
  assert.equal(canceled.callCanceled, true);
  assert.equal(canceled.retryCount, undefined);

  // parseApiErrorStepPayload + readTelemetry trailingRetry + summary rollups
  const errPayload1 = buildApiErrorStepPayload(
    'API error (attempt 1): transport error (Unavailable, HTTP 503): No capacity available for model gemini-4-neon-high',
  );
  const errPayload2 = buildApiErrorStepPayload(
    'API error (attempt 2): transport error (Unavailable, HTTP 503): No capacity available for model gemini-4-neon-high',
  );
  const parsedStepErr = parseApiErrorStepPayload(errPayload2);
  assert.ok(parsedStepErr);
  assert.equal(parsedStepErr.attempt, 2);
  assert.equal(parsedStepErr.isRetryAttempt, true);
  assert.equal(parsedStepErr.summary, '503 No capacity');

  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-retry-'));
  try {
    const dbPath = join(dir, 'aa11bb22-cc33-44dd-88ee-ff0011223344.db');
    const db = createSchema(dbPath);
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, retriedBlob);
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(1, canceledBlob);
    const insStep = db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)');
    insStep.run(0, 14, 3, buildStepMetadata({ createdSec: 1000 }), bField(19, bField(2, 'Hello')));
    insStep.run(1, 15, 3, buildStepMetadata({ createdSec: 1025, streamStartSec: 1036.5, completedSec: 1038.3, endSec: 1038.3, gmIdx: 0 }), buildPlannerStepPayload({ reply: 'Done' }));
    // Trailing active retry loop on step 2 & 3 (no step_type=15 yet)
    insStep.run(2, 17, 3, buildStepMetadata({ createdSec: 1050, modelEnum: 1532 }), errPayload1);
    insStep.run(3, 17, 3, buildStepMetadata({ createdSec: 1055, modelEnum: 1532 }), errPayload2);
    db.close();

    const tel = readTelemetry(dbPath);
    assert.equal(tel.summary.retryCallCount, 1);
    assert.equal(tel.summary.totalRetries, 3);
    assert.ok(Math.abs(tel.summary.totalRetryWaitSec - 23.278) < 0.01);
    assert.equal(tel.summary.canceledCallCount, 1);
    assert.equal(tel.summary.failedCallCount, 0);
    assert.ok(tel.trailingRetry);
    assert.equal(tel.trailingRetry.attemptCount, 2);
    assert.equal(tel.trailingRetry.httpStatus, 503);
    assert.equal(tel.trailingRetry.summary, '503 No capacity');
    assert.equal(tel.trailingRetry.firstAttemptAtMs, 1_050_000);
    assert.equal(tel.trailingRetry.lastAttemptAtMs, 1_055_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('extractLiveStepFromTrajectory attaches safety retryInfo for active retries and inter-retry gaps', () => {
  const errMsgStep = (rem: number, at: string) => ({
    type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { createdAt: at, completedAt: at },
    errorMessage: {
      error: {
        userErrorMessage: `A response attempt was blocked by content safety filters: The model output could not be generated.\nRetries remaining: ${rem}`,
      },
    },
  });
  const blockedPlanner = (start: string, end: string) => ({
    type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
    status: 'CORTEX_STEP_STATUS_ERROR',
    metadata: { createdAt: start, completedAt: end, generatorModel: 'MODEL_PLACEHOLDER_M532' },
    plannerResponse: { stopReason: 'STOP_REASON_SAFETY' },
  });

  // Case 1: Active retry step after 2 blocked attempts
  const activeRes = extractLiveStepFromTrajectory({
    stepCount: 6,
    runStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastModifiedTime: '2026-11-30T15:20:00.000Z',
    steps: [
      { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE' },
      blockedPlanner('2026-11-30T15:18:20.000Z', '2026-11-30T15:18:50.000Z'),
      errMsgStep(3, '2026-11-30T15:18:50.500Z'),
      blockedPlanner('2026-11-30T15:18:51.000Z', '2026-11-30T15:19:21.000Z'),
      errMsgStep(2, '2026-11-30T15:19:21.500Z'),
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_RUNNING',
        metadata: { createdAt: '2026-11-30T15:19:22.000Z', generatorModel: 'MODEL_PLACEHOLDER_M532' },
      },
    ],
  });
  assert.ok(activeRes.liveStep?.retryInfo);
  assert.equal(activeRes.liveStep.retryInfo.kind, 'safety_filter');
  assert.equal(activeRes.liveStep.retryInfo.blockedCount, 2);
  assert.equal(activeRes.liveStep.retryInfo.retriesRemaining, 2);
  assert.equal(activeRes.liveStep.retryInfo.maxRetries, 4);
  assert.match(activeRes.sig, /:r2:2$/);

  // Case 2: Gap right after ERROR_MESSAGE before next PLANNER_RESPONSE spawns
  const gapRes = extractLiveStepFromTrajectory({
    stepCount: 5,
    runStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastModifiedTime: '2026-11-30T15:19:21.500Z',
    steps: [
      { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE' },
      blockedPlanner('2026-11-30T15:18:20.000Z', '2026-11-30T15:18:50.000Z'),
      errMsgStep(3, '2026-11-30T15:18:50.500Z'),
      blockedPlanner('2026-11-30T15:18:51.000Z', '2026-11-30T15:19:21.000Z'),
      errMsgStep(2, '2026-11-30T15:19:21.500Z'),
    ],
  });
  assert.equal(gapRes.liveStep?.syntheticFallback, true);
  assert.ok(gapRes.liveStep?.retryInfo);
  assert.equal(gapRes.liveStep.retryInfo.blockedCount, 2);
  assert.equal(gapRes.liveStep.retryInfo.retriesRemaining, 2);
});

test('extractLiveStepFromTrajectory detects live stepType=17 retrying loop and attaches prior retries to active planner', () => {
  const nowMs = Date.parse('2026-12-04T00:22:00.000Z');
  const retryRes = extractLiveStepFromTrajectory({
    stepCount: 10,
    runStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastModifiedTime: '2026-12-04T00:21:55.000Z',
    nowMs,
    offset: 7,
    steps: [
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: { createdAt: '2026-12-04T00:20:00.000Z', generatorModel: 'MODEL_PLACEHOLDER_M532' },
      },
      {
        type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: { createdAt: '2026-12-04T00:21:16.000Z' },
        errorMessage: {
          error: {
            userErrorMessage: 'API error (attempt 1): transport error (Unavailable, HTTP 503): No capacity available',
          },
        },
      },
      {
        type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: { createdAt: '2026-12-04T00:21:22.000Z' },
        errorMessage: {
          error: {
            userErrorMessage: 'API error (attempt 2): transport error (Unavailable, HTTP 503): No capacity available',
          },
        },
      },
    ],
  });
  assert.equal(retryRes.available, true);
  assert.ok(retryRes.liveStep);
  assert.equal(retryRes.liveStep.stepType, 17);
  assert.equal(retryRes.liveStep.statusName, 'RETRYING');
  assert.equal(retryRes.liveStep.retryAttempt, 2);
  assert.equal(retryRes.liveStep.retryHttpStatus, 503);
  assert.equal(retryRes.liveStep.retryCategory, 'capacity');
  assert.equal(retryRes.liveStep.modelId, 'gemini-4-neon');

  // Once planner starts generating after retries, prior retry metadata stays attached
  const streamAfterRetry = extractLiveStepFromTrajectory({
    stepCount: 11,
    runStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastModifiedTime: '2026-12-04T00:21:30.000Z',
    nowMs,
    offset: 8,
    steps: [
      {
        type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: { createdAt: '2026-12-04T00:21:22.000Z' },
        errorMessage: {
          error: {
            userErrorMessage: 'API error (attempt 2): transport error (Unavailable, HTTP 503): No capacity available',
          },
        },
      },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_RUNNING',
        metadata: { createdAt: '2026-12-04T00:21:30.000Z', generatorModel: 'MODEL_PLACEHOLDER_M532' },
        plannerResponse: {},
      },
    ],
  });
  assert.equal(streamAfterRetry.liveStep?.stepType, 15);
  assert.equal(streamAfterRetry.liveStep?.retryAttempt, 2);
  assert.equal(streamAfterRetry.liveStep?.retryHttpStatus, 503);
});

test('resolveLiveFallbackStep promotes long near-limit fallbacks to auto-compaction without false positives', () => {
  const t0 = 1_797_435_164_000;
  const baseFallback = extractLiveStepFromTrajectory({
    stepCount: 1022,
    runStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastModifiedTime: new Date(t0).toISOString(),
    nowMs: t0,
    steps: [
      { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE', metadata: { generatorModel: 'gemini-4-neon' } },
      { type: 'CORTEX_STEP_TYPE_RUN_COMMAND', status: 'CORTEX_STEP_STATUS_DONE', metadata: { generatorModel: 'gemini-4-neon' } },
    ],
  }).liveStep;
  assert.equal(baseFallback.syntheticFallback, true);
  assert.equal(baseFallback.fallbackSinceMs, t0);

  const nearLimitTel = {
    latest: {
      stepIdx: 1018,
      totalContext: 542_715,
      totalPromptTokens: 509_291,
      outputTokens: 1_416,
      contextLimit: 512_000,
    },
    invocations: [{ idx: 0, totalContext: 542_715, contextLimit: 512_000 }],
    compactions: [],
    trailingPayloadBytes: 23_606,
    pendingCompact: null,
    activeRetry: null,
  };

  // 1. Brief inter-step gap (<2s) stays WAIT TTFT to avoid false positives on normal tool -> planner handoffs
  const early = resolveLiveFallbackStep(baseFallback, nearLimitTel, t0 + 800);
  assert.equal(early.promotedKind, 'none');
  assert.equal(early.step.stepType, 15);

  // 2. Sustained (>=2s) near-limit fallback promotes to COMPACTING (stepType 23)
  const promoted = resolveLiveFallbackStep(baseFallback, nearLimitTel, t0 + 2_500);
  assert.equal(promoted.promotedKind, 'auto_compact');
  assert.equal(promoted.step.stepType, 23);
  assert.equal(promoted.step.statusName, 'COMPACTING');
  assert.equal(promoted.step.autoCompactInferred, true);

  // 3. Normal mid-session context well below limit never promotes even after 15s
  const calmTel = {
    ...nearLimitTel,
    latest: { stepIdx: 50, totalContext: 180_000, totalPromptTokens: 175_000, outputTokens: 800, contextLimit: 512_000 },
    trailingPayloadBytes: 4_000,
  };
  const calm = resolveLiveFallbackStep(baseFallback, calmTel, t0 + 15_000);
  assert.equal(calm.promotedKind, 'none');
  assert.equal(calm.step.stepType, 15);

  // 4. Safety-filter retry gap never promotes to compaction even near limit
  const retryStep = { ...baseFallback, retryInfo: { kind: 'safety_filter', blockedCount: 1 } };
  const retryRes = resolveLiveFallbackStep(retryStep, nearLimitTel, t0 + 10_000);
  assert.equal(retryRes.promotedKind, 'none');
  assert.equal(retryRes.step.stepType, 15);

  // 5. Already post-compact trailing checkpoint never re-promotes
  const postCompactTel = {
    ...nearLimitTel,
    compactions: [{ stepIdx: 1022, afterGmIdx: 1, afterCtx: 46_847 }],
  };
  const postCompact = resolveLiveFallbackStep(baseFallback, postCompactTel, t0 + 10_000);
  assert.equal(postCompact.promotedKind, 'none');

  // 6. Manual /compact pendingCompact promotes immediately (0ms delay)
  const manualTel = { ...calmTel, pendingCompact: { stepIdx: 51, createdAtMs: t0 - 100 } };
  const manual = resolveLiveFallbackStep(baseFallback, manualTel, t0 + 100);
  assert.equal(manual.promotedKind, 'manual_compact');
  assert.equal(manual.step.stepType, 23);
  assert.equal(manual.step.statusName, 'COMPACTING');
});

test('readTelemetry tracks trailingPayloadBytes after latest planner step and computeHeadroomFromInvocations preserves medianDelta at limit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-autocompact-'));
  try {
    const dbPath = join(dir, 'autocompact.db');
    const db = createSchema(dbPath);
    const t0 = 1_797_435_000;

    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      0,
      buildGenMetadataBlob({ modelId: 'gemini-4-neon', modelDisplay: 'Gemini 4 Neon (XHigh)', modelEnum: 1535, cached: 450_000, newIn: 20_000, output: 1_000, reportedCtx: 490_000, ctxLimit: 512_000, extraKv: [['last_step_index', '0']] }),
    );
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      1,
      buildGenMetadataBlob({ modelId: 'gemini-4-neon', modelDisplay: 'Gemini 4 Neon (XHigh)', modelEnum: 1535, cached: 495_000, newIn: 14_000, output: 1_200, reportedCtx: 542_000, ctxLimit: 512_000, extraKv: [['last_step_index', '2']] }),
    );
    db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
      0, 14, 3, buildStepMetadata({ createdSec: t0 }), null,
    );
    db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
      1, 15, 3, buildStepMetadata({ createdSec: t0 + 1, streamStartSec: t0 + 3, completedSec: t0 + 8, gmIdx: 0, modelEnum: 1535 }), buildPlannerStepPayload({ reply: 'step1' }),
    );
    db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
      2, 132, 3, buildStepMetadata({ createdSec: t0 + 8, completedSec: t0 + 9, gmIdx: 0, modelEnum: 1535 }), Buffer.alloc(10_000, 65),
    );
    db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
      3, 15, 3, buildStepMetadata({ createdSec: t0 + 10, streamStartSec: t0 + 12, completedSec: t0 + 15, gmIdx: 1, modelEnum: 1535 }), buildPlannerStepPayload({ reply: 'step2' }),
    );
    db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
      4, 132, 3, buildStepMetadata({ createdSec: t0 + 15, completedSec: t0 + 16, gmIdx: 1, modelEnum: 1535 }), Buffer.alloc(24_000, 66),
    );
    db.close();

    const tel = readTelemetry(dbPath);
    assert.equal(tel.trailingPayloadBytes, 24_000);
    const hr = computeHeadroomFromInvocations(tel.invocations, tel.latest.totalContext, tel.latest.contextLimit);
    assert.ok(hr);
    assert.equal(hr.turns, 0);
    assert.equal(hr.medianDelta, 52_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseExecutorMetadata and readTelemetry extract custom Plan/Execute model pairs across phase transitions', () => {
  const buildExecMetaBlob = (plannerEnum: number, execEnum: number | null) => {
    const innerParts = [vField(1, plannerEnum)];
    if (execEnum !== null) {
      innerParts.push(bField(60, vField(1, execEnum)));
    }
    return bField(17, bField(1, Buffer.concat(innerParts)));
  };

  const parsedPlan = parseExecutorMetadata(buildExecMetaBlob(1427, 1535));
  assert.deepEqual(parsedPlan, { plannerModelEnum: 1427, executionModelEnum: 1535 });
  const parsedSingle = parseExecutorMetadata(buildExecMetaBlob(1667, null));
  assert.deepEqual(parsedSingle, { plannerModelEnum: 1667, executionModelEnum: null });

  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-plan-exec-'));
  try {
    const dbPath = join(dir, '11111111-2222-3333-4444-555555555555.db');
    const db = createSchema(dbPath);
    db.exec('CREATE TABLE executor_metadata (idx INTEGER PRIMARY KEY, data BLOB)');

    // 1. Planning phase (Carbon High planning -> Neon XHigh execution)
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      0,
      buildGenMetadataBlob({
        modelEnum: 1427,
        modelId: 'gemini-4-carbon',
        modelDisplay: 'Gemini Carbon (High)',
        newIn: 10_000,
        cached: 0,
        output: 500,
        ttftSec: 2.0,
        genSec: 4.0,
      }),
    );
    db.prepare('INSERT INTO executor_metadata (idx, data) VALUES (?, ?)').run(0, buildExecMetaBlob(1427, 1535));

    const telPlan = readTelemetry(dbPath);
    assert.ok(telPlan.planExecute);
    assert.equal(telPlan.planExecute.activePhase, 'plan');
    assert.equal(telPlan.planExecute.planModel?.modelEnum, 1427);
    assert.equal(telPlan.planExecute.planModel?.modelDisplay, 'Gemini Carbon (High)');
    assert.equal(telPlan.planExecute.executionModel.modelEnum, 1535);
    assert.equal(telPlan.planExecute.executionModel.modelId, 'gemini-4-neon');
    assert.equal(telPlan.planExecute.executionModel.modelDisplay, 'Gemini 4 Neon (XHigh)');

    // 2. Execution phase (plannerModelEnum becomes 1535, still recovers planModel=1427 from history)
    db.prepare('INSERT INTO executor_metadata (idx, data) VALUES (?, ?)').run(1, buildExecMetaBlob(1535, 1535));
    const telExec = readTelemetry(dbPath);
    assert.ok(telExec.planExecute);
    assert.equal(telExec.planExecute.activePhase, 'execute');
    assert.equal(telExec.planExecute.planModel?.modelEnum, 1427);
    assert.equal(telExec.planExecute.executionModel.modelEnum, 1535);

    // 3. Switched back to single-model mode (no f17.1.60) -> planExecute clears to null
    db.prepare('INSERT INTO executor_metadata (idx, data) VALUES (?, ?)').run(2, buildExecMetaBlob(1532, null));
    const telSingle = readTelemetry(dbPath);
    assert.equal(telSingle.planExecute, null);

    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
