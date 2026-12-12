import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { parseProcessCommandLines } from '../lib/constants.ts';
import { poolKeyForModel } from '../lib/pricing.ts';
import { resolveModelFamily } from '../lib/quota-solver.ts';
import {
  attachGraphQuotaSummaries,
  buildAccountHistory,
  buildSessionInfo,
  computeBaseReferenceUSD,
  computeCallCost,
  getConversationGraph,
  listConversations,
  pickTargetConversation,
  readTelemetry,
  resolveAllAppDataDirs,
  summarizeConversationDb,
} from '../server.ts';
import {
  bField,
  buildGenMetadataBlob,
  buildPlannerStepPayload,
  buildStepMetadata,
  createSchema,
  durationMsg,
  vField,
} from './helpers/fixtures.ts';

test('pickTargetConversation prevents Calls 3 <-> 6 oscillation from idle WAL checkpoints or subagents', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-hud-target-'));
  try {
    const convDir = join(root, 'conversations');
    const annoDir = join(root, 'annotations');
    mkdirSync(convDir, { recursive: true });
    mkdirSync(annoDir, { recursive: true });

    const oldSixCallsId = '68f3a538-8789-4d13-b0b5-dbfa727695fa';
    const currentThreeCallsId = 'ff88a419-709a-4a6c-8906-05213320d9a5';
    const subagentId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

    // 1) Previous conversation with 6 calls (true step timestamp = 1,700,000,000s)
    const oldDbPath = join(convDir, `${oldSixCallsId}.db`);
    {
      const db = createSchema(oldDbPath);
      const insGm = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');
      const insStep = db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)');
      for (let i = 0; i < 6; i++) {
        insGm.run(i, buildGenMetadataBlob({ output: 120 }));
        insStep.run(
          i,
          15,
          3,
          buildStepMetadata({ createdSec: 1_700_000_000 + i * 10, completedSec: 1_700_000_005 + i * 10, gmIdx: i }),
          null
        );
      }
      db.close();
    }

    // 2) Active main conversation with 3 calls (true step timestamp = 1,700_005_000s, i.e. 83 minutes newer)
    const curDbPath = join(convDir, `${currentThreeCallsId}.db`);
    {
      const db = createSchema(curDbPath);
      const insGm = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');
      const insStep = db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)');
      for (let i = 0; i < 3; i++) {
        insGm.run(i, buildGenMetadataBlob({ output: 150 }));
        insStep.run(
          i,
          15,
          3,
          buildStepMetadata({ createdSec: 1_700_005_000 + i * 10, completedSec: 1_700_005_005 + i * 10, gmIdx: i }),
          null
        );
      }
      db.close();
    }

    // 3) Subagent conversation spawned by currentThreeCallsId with even newer step timestamp
    const subDbPath = join(convDir, `${subagentId}.db`);
    {
      const db = createSchema(subDbPath);
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, buildGenMetadataBlob({ output: 80 }));
      db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
        0,
        15,
        3,
        buildStepMetadata({ createdSec: 1_700_005_500, completedSec: 1_700_005_505, gmIdx: 0 }),
        null
      );
      // Link subagent -> parent via parent_references (field 6 = parent UUID)
      db.prepare('INSERT INTO parent_references (idx, data) VALUES (?, ?)').run(
        0,
        bField(6, currentThreeCallsId)
      );
      db.close();
    }

    // Simulate an idle SQLite WAL truncate checkpoint bumping oldSixCallsId's filesystem mtime AFTER currentThreeCallsId!
    const oldWalPath = `${oldDbPath}-wal`;
    writeFileSync(oldWalPath, Buffer.alloc(0));
    const baseSec = 1_700_006_000;
    utimesSync(curDbPath, baseSec, baseSec);
    utimesSync(oldDbPath, baseSec + 120, baseSec + 120);
    utimesSync(oldWalPath, baseSec + 180, baseSec + 180);
    utimesSync(subDbPath, baseSec + 240, baseSec + 240);

    const conversations = listConversations(convDir, annoDir);
    // Raw filesystem mtime order puts subagent and oldSixCallsId ahead of currentThreeCallsId:
    assert.equal(conversations[0].id, subagentId);
    assert.equal(conversations[1].id, oldSixCallsId);

    const graph = getConversationGraph(conversations, { syncAll: true });
    const picked = pickTargetConversation({
      mode: 'auto',
      explicitConvId: '',
      conversations,
      graph,
      lsSummaries: null,
      prevAutoTargetId: currentThreeCallsId,
      nowMs: (baseSec + 250) * 1000,
    });
    assert.equal(picked.id, currentThreeCallsId);
    assert.equal(graph.byId.get(picked.id).calls, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('computeCallCost and summarizeConversationDb price orchestrator/flash-worker, backfill enums, and include /compact spend', () => {
  const orchCost = computeCallCost(
    'gemini-pro-orchestrator',
    'Orchestrator (Carbon)',
    'gemini-pro-orchestrator',
    100_000,
    500_000,
    10_000,
    1_700_000_000_000,
  );
  assert.equal(orchCost.priced, true);
  assert.equal(orchCost.pricingKey, 'gemini-4-pro-preview');
  assert.ok(Math.abs(orchCost.costUSD - 0.35) < 1e-9);

  const flashCost = computeCallCost(
    'gemini-flash-worker-agy',
    'Gemini Flash',
    'gemini-flash-worker-agy',
    100_000,
    500_000,
    10_000,
    1_700_000_000_000,
  );
  assert.equal(flashCost.priced, true);
  assert.equal(flashCost.pricingKey, 'gemini-3.8-flash');

  const hydOrchCost = computeCallCost(
    'gemini-flash-worker-agy',
    'Gemini 4 Hydrogen (Orchestrator)',
    'gemini-flash-worker-agy',
    100_000,
    500_000,
    10_000,
    1_700_000_000_000,
  );
  assert.equal(hydOrchCost.priced, true);
  assert.equal(hydOrchCost.pricingKey, 'gemini-4-hydrogen');
  assert.ok(Math.abs(hydOrchCost.costUSD - 0.2625) < 1e-9);

  const hydOrchBase = computeBaseReferenceUSD(
    'gemini-flash-worker-agy',
    'Gemini 4 Hydrogen (Orchestrator)',
    'gemini-flash-worker-agy',
    100_000,
    500_000,
    10_000,
  );
  assert.equal(hydOrchBase.family, 'gemini-4-hydrogen');
  assert.deepEqual(hydOrchBase.rates, [1.5, 0.075, 7.5]);
  assert.ok(Math.abs(hydOrchBase.baseUSD - 0.2625) < 1e-9);

  // Gemini 4 Neon ($3.00 / $0.15 / $15.00): 100k*3 + 500k*0.15 + 10k*15 = $0.525
  const neonCost = computeCallCost('gemini-4-neon', 'Gemini 4 Neon (High)', 'gemini-4-neon', 100_000, 500_000, 10_000, 1_700_000_000_000);
  assert.equal(neonCost.priced, true);
  assert.equal(neonCost.pricingKey, 'gemini-4-neon');
  assert.ok(Math.abs(neonCost.costUSD - 0.525) < 1e-9);
  const neonBase = computeBaseReferenceUSD('gemini-4-neon', 'Gemini 4 Neon (High)', 'gemini-4-neon', 100_000, 500_000, 10_000);
  assert.equal(neonBase.family, 'gemini-4-neon');
  assert.equal(neonBase.poolKey, 'gemini');
  assert.deepEqual(neonBase.rates, [3.0, 0.15, 15.0]);

  // Orchestrator (Neon) must match Neon rule ($3.00 / $0.15 / $15.00), NOT Carbon's 'gemini-pro-orchestrator' substring!
  const orchNeonCost = computeCallCost('gemini-pro-orchestrator-neon', 'Orchestrator (Neon)', 'gemini-pro-orchestrator-neon', 100_000, 500_000, 10_000, 1_700_000_000_000);
  assert.equal(orchNeonCost.priced, true);
  assert.equal(orchNeonCost.pricingKey, 'gemini-4-neon');
  assert.ok(Math.abs(orchNeonCost.costUSD - 0.525) < 1e-9);
  assert.equal(resolveModelFamily('gemini-pro-orchestrator-neon', 'Orchestrator (Neon)', 'gemini-pro-orchestrator-neon'), 'gemini-4-neon');
  assert.equal(poolKeyForModel('gemini-pro-orchestrator-neon', 'Orchestrator (Neon)', 'gemini-pro-orchestrator-neon'), 'gemini');

  // Orchestrator (Argon) prices via Gemini 4 Pro preview/GA rule and pools with 'gemini'
  const orchArgonCost = computeCallCost('gemini-pro-orchestrator-argon', 'Orchestrator (Argon)', 'gemini-pro-orchestrator-argon', 100_000, 500_000, 10_000, 1_700_000_000_000);
  assert.equal(orchArgonCost.priced, true);
  assert.equal(orchArgonCost.pricingKey, 'gemini-4-pro-preview');
  assert.ok(Math.abs(orchArgonCost.costUSD - 0.35) < 1e-9);
  assert.equal(resolveModelFamily('gemini-pro-orchestrator-argon', 'Orchestrator (Argon)', 'gemini-pro-orchestrator-argon'), 'gemini-4-argon');
  assert.equal(poolKeyForModel('gemini-pro-orchestrator-argon', 'Orchestrator (Argon)', 'gemini-pro-orchestrator-argon'), 'gemini');

  const ossCost = computeCallCost('gpt-oss-120b', 'GPT-OSS', 'gpt-oss-120b', 100_000, 0, 1_000, 1_700_000_000_000);
  assert.equal(ossCost.priced, false);
  assert.equal(ossCost.costUSD, 0);

  const dir = mkdtempSync(join(tmpdir(), 'agy-hud-sum-compact-'));
  const dbPath = join(dir, 'conv.db');
  try {
    const nowSec = Math.floor(Date.now() / 1000) - 300;
    const db = createSchema(dbPath);
    const insGm = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');
    const insStep = db.prepare(
      'INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)'
    );

    // Call 0: enum 1667 with empty modelId/modelDisplay -> backfilled via KNOWN_MODEL_ENUMS
    insGm.run(0, buildGenMetadataBlob({
      modelId: '',
      modelDisplay: '',
      modelEnum: 1667,
      newIn: 50_000,
      cached: 0,
      output: 1_000,
    }));
    insStep.run(
      0,
      15,
      3,
      buildStepMetadata({ createdSec: nowSec, streamStartSec: nowSec + 1, completedSec: nowSec + 3, gmIdx: 0 }),
      buildPlannerStepPayload({ reply: 'Plan step' })
    );

    // Call 1: flash worker
    insGm.run(1, buildGenMetadataBlob({
      modelId: 'gemini-flash-worker-agy',
      modelDisplay: 'Gemini Flash',
      modelEnum: 1669,
      newIn: 100_000,
      cached: 0,
      output: 2_000,
    }));
    insStep.run(
      1,
      15,
      3,
      buildStepMetadata({ createdSec: nowSec + 10, streamStartSec: nowSec + 11, completedSec: nowSec + 13, gmIdx: 1 }),
      buildPlannerStepPayload({ reply: 'Exec step' })
    );

    // Completed /compact step with usage on enum 1667
    const compactUsage = Buffer.concat([
      vField(1, 1667),
      vField(2, 50_000),
      vField(3, 1_000),
      vField(5, 0),
      vField(9, 200),
      vField(10, 800),
    ]);
    const compactMeta = Buffer.concat([
      bField(1, durationMsg(nowSec + 20)),
      bField(7, durationMsg(nowSec + 25)),
      bField(8, durationMsg(nowSec + 25)),
      bField(9, compactUsage),
    ]);
    insStep.run(2, 23, 3, compactMeta, bField(30, bField(5, 'Summary')));
    db.close();

    const conv = {
      id: '11111111-1111-1111-1111-111111111111',
      dbPath,
      annoPath: null,
      key: '1',
      annoKey: '',
      updatedMs: (nowSec + 25) * 1000,
      dbMtimeMs: (nowSec + 25) * 1000,
    };
    const sum = summarizeConversationDb(conv);
    assert.equal(sum.calls, 2);
    assert.equal(sum.pricedCount, 3);
    assert.equal(sum.unpricedCount, 0);
    assert.equal(sum.recentCalls.length, 3);
    const expectedOrch = computeCallCost('gemini-pro-orchestrator', 'Orchestrator (Carbon)', '', 50_000, 0, 1_000, nowSec * 1000).costUSD;
    const expectedFlash = computeCallCost('gemini-flash-worker-agy', 'Gemini Flash', '', 100_000, 0, 2_000, (nowSec + 10) * 1000).costUSD;
    assert.ok(Math.abs(sum.costUSD - (expectedOrch * 2 + expectedFlash)) < 1e-9);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveAllAppDataDirs merges antigravity and sibling antigravity-cli stores into buildAccountHistory', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-hud-multiroot-'));
  try {
    const appDir = join(root, 'antigravity');
    const cliDir = join(root, 'antigravity-cli');
    const appConvDir = join(appDir, 'conversations');
    const cliConvDir = join(cliDir, 'conversations');
    mkdirSync(appConvDir, { recursive: true });
    mkdirSync(cliConvDir, { recursive: true });

    const nowSec = Math.floor(Date.now() / 1000) - 120;
    const appId = '11111111-1111-1111-1111-111111111111';
    const cliId = '22222222-2222-2222-2222-222222222222';

    const writeDb = (dbPath, outputTok) => {
      const db = createSchema(dbPath);
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
        0,
        buildGenMetadataBlob({ newIn: 100_000, cached: 0, output: outputTok })
      );
      db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
        0,
        15,
        3,
        buildStepMetadata({ createdSec: nowSec, streamStartSec: nowSec + 1, completedSec: nowSec + 3, gmIdx: 0 }),
        buildPlannerStepPayload({ reply: 'ok' })
      );
      db.close();
    };

    writeDb(join(appConvDir, `${appId}.db`), 1_000);
    writeDb(join(cliConvDir, `${cliId}.db`), 2_000);

    const roots = resolveAllAppDataDirs(appDir);
    assert.equal(roots.length, 2);
    assert.deepEqual(roots.map((r) => r.source), ['app', 'cli']);

    const convs = listConversations(roots, '', 0);
    assert.equal(convs.length, 2);
    const graph = getConversationGraph(convs, { syncAll: true });
    const history = buildAccountHistory(graph);
    assert.equal(history.dbCount, 2);
    assert.equal(history.dbCountBySource.app, 1);
    assert.equal(history.dbCountBySource.cli, 1);
    assert.equal(history.callsBySource.app, 1);
    assert.equal(history.callsBySource.cli, 1);
    assert.ok(history.costBySource.cli > history.costBySource.app);
    assert.ok(Math.abs(history.totalCostUSD - (history.costBySource.app + history.costBySource.cli)) < 1e-9);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('resolveAllAppDataDirs discovers running agy/acp across OS command formats, persists discovered-roots.json, and trajectory_meta.source=17 classifies cli', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-hud-acp-'));
  try {
    const appDir = join(root, '.gemini', 'antigravity');
    const siblingAcpDir = join(root, '.gemini', 'antigravity-acp');
    const externalAcpDir = join(root, 'any-wrapper', 'hash1234', 'antigravity-acp');
    const customGeminiDir = join(root, 'custom gemini');
    const customCliDir = join(customGeminiDir, 'antigravity-cli');
    const customFlagDir = join(root, 'explicit-abs-app');
    const rootsPath = join(root, 'discovered-roots.json');

    for (const d of [appDir, siblingAcpDir, externalAcpDir, customCliDir, customFlagDir]) {
      mkdirSync(join(d, 'conversations'), { recursive: true });
    }

    const fakePs = [
      '/Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper.app/Contents/MacOS/Antigravity Helper --type=renderer --user-data-dir=/tmp/x',
      `/Users/sky/.local/bin/agy acp --gemini-dir ${join(root, 'any-wrapper', 'hash1234')} --app-data-dir antigravity-acp`,
      `agy --gemini-dir="${customGeminiDir}" -p "hello"`,
      `/usr/local/bin/agy --app-data-dir ${customFlagDir}`,
      'CommandLine="C:\\Users\\sky\\AppData\\Local\\agy.exe" acp --gemini-dir "C:\\Users\\sky\\AppData\\Roaming\\T3\\hash" --app-data-dir antigravity-acp',
    ].join('\n');

    const parsed = parseProcessCommandLines(fakePs, root);
    assert.equal(parsed.length, 4);
    assert.deepEqual(parsed.map((p) => p.source), ['cli', 'cli', 'cli', 'cli']);
    assert.ok(parsed.some((p) => p.appDataDir.includes('C:\\Users\\sky\\AppData\\Roaming\\T3\\hash')));

    // 1. Live process discovery writes discovered-roots.json
    const rootsLive = resolveAllAppDataDirs(appDir, {
      discoverExternal: true,
      homeDir: root,
      discoveredRootsPath: rootsPath,
      processCommands: fakePs,
    });
    const dirsLive = rootsLive.map((r) => r.appDataDir);
    assert.ok(dirsLive.includes(appDir));
    assert.ok(dirsLive.includes(siblingAcpDir));
    assert.ok(dirsLive.includes(externalAcpDir));
    assert.ok(dirsLive.includes(customCliDir));
    assert.ok(dirsLive.includes(customFlagDir));

    // 2. After process exits (empty processCommands), persisted discovered-roots.json keeps the roots
    const rootsAfterExit = resolveAllAppDataDirs(appDir, {
      discoverExternal: true,
      homeDir: root,
      discoveredRootsPath: rootsPath,
      processCommands: '',
    });
    const dirsAfterExit = rootsAfterExit.map((r) => r.appDataDir);
    assert.ok(dirsAfterExit.includes(externalAcpDir));
    assert.ok(dirsAfterExit.includes(customCliDir));
    assert.ok(dirsAfterExit.includes(customFlagDir));

    // 3. DB-level trajectory_meta.source = 17 classifies a conversation as 'cli' regardless of folder name
    const arbitraryDir = join(root, 'arbitrary-folder');
    mkdirSync(join(arbitraryDir, 'conversations'), { recursive: true });
    const convId = '33333333-3333-3333-3333-333333333333';
    const dbPath = join(arbitraryDir, 'conversations', `${convId}.db`);
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);
      CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT, trajectory_type INTEGER, source INTEGER);
    `);
    db.prepare('INSERT INTO trajectory_meta (trajectory_id, cascade_id, trajectory_type, source) VALUES (?, ?, ?, ?)').run(
      'traj-1',
      convId,
      4,
      17,
    );
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      0,
      buildGenMetadataBlob({ newIn: 10_000, cached: 0, output: 500 }),
    );
    db.close();

    const convs = listConversations([{ appDataDir: arbitraryDir, conversationsDir: join(arbitraryDir, 'conversations'), annotationsDir: '', source: 'app' }], '', 0);
    const graph = getConversationGraph(convs, { syncAll: true });
    assert.equal(graph.byId.get(convId)?.source, 'cli');
    assert.equal(graph.sourceCounts.cli, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('dailyHeatmap exposes additive newTokens/cachedTokens iceberg split and 52-week days52 history', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-hud-iceberg-52w-'));
  try {
    const appConvDir = join(root, 'antigravity', 'conversations');
    const cliConvDir = join(root, 'antigravity-cli', 'conversations');
    mkdirSync(appConvDir, { recursive: true });
    mkdirSync(cliConvDir, { recursive: true });

    // Anchor "now" to Tue 2026-11-17 15:00 local time
    const nowMs = new Date(2026, 10, 17, 15, 0, 0).getTime();
    const todaySec = Math.floor(new Date(2026, 10, 17, 11, 0, 0).getTime() / 1000);
    const old30wSec = Math.floor(new Date(2026, 3, 21, 11, 0, 0).getTime() / 1000); // ~30 weeks earlier (outside 16w, inside 52w)

    const appId = 'aaaaaaaa-1111-2222-3333-444444444444';
    const cliId = 'bbbbbbbb-1111-2222-3333-444444444444';

    // App DB: one call today (newIn=10_000, cached=80_000, output=2_500 [thinking 1_000 + candidate 1_500])
    // plus one call ~30 weeks ago (newIn=40_000, cached=200_000, output=5_000)
    {
      const db = createSchema(join(appConvDir, `${appId}.db`));
      const insGm = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');
      const insStep = db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)');
      insGm.run(0, buildGenMetadataBlob({ newIn: 40_000, cached: 200_000, output: 5_000, thinking: 2_000, candidate: 3_000 }));
      insStep.run(0, 15, 3, buildStepMetadata({ createdSec: old30wSec, completedSec: old30wSec + 5, gmIdx: 0 }), null);

      insGm.run(1, buildGenMetadataBlob({ newIn: 10_000, cached: 80_000, output: 2_500, thinking: 1_000, candidate: 1_500 }));
      insStep.run(1, 15, 3, buildStepMetadata({ createdSec: todaySec, completedSec: todaySec + 4, gmIdx: 1 }), null);
      db.close();
    }

    // CLI DB: one call today (newIn=4_000, cached=20_000, output=1_000)
    {
      const db = createSchema(join(cliConvDir, `${cliId}.db`));
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
        0,
        buildGenMetadataBlob({ newIn: 4_000, cached: 20_000, output: 1_000, thinking: 400, candidate: 600 }),
      );
      db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
        0,
        15,
        3,
        buildStepMetadata({ createdSec: todaySec + 60, completedSec: todaySec + 63, gmIdx: 0 }),
        null,
      );
      db.close();
    }

    const roots = resolveAllAppDataDirs(join(root, 'antigravity'));
    const convs = listConversations(roots, '', 0);
    const graph = getConversationGraph(convs, { syncAll: true });
    const history = buildAccountHistory(graph, nowMs);
    const hm = history.dailyHeatmap;

    // Backward-compatible 16w grid
    assert.equal(hm.weeks, 16);
    assert.equal(hm.activeDays, 1);
    assert.equal(hm.days[hm.days.length - 1].date, '2026-11-17');

    // Additive 52w grid
    assert.equal(hm.weeks52, 52);
    assert.ok(Array.isArray(hm.days52));
    assert.ok(hm.days52.length >= 358 && hm.days52.length <= 364);
    assert.equal(hm.days52[hm.days52.length - 1].date, '2026-11-17');
    const [f52y, f52m, f52d] = hm.days52[0].date.split('-').map(Number);
    assert.equal(new Date(f52y, f52m - 1, f52d, 12, 0, 0).getDay(), 1); // Monday-aligned
    assert.deepEqual(hm.days52.slice(hm.days52.length - hm.days.length), hm.days);
    assert.equal(hm.activeDays52, 2);
    assert.equal(hm.peakDate52, '2026-04-21');
    assert.ok(hm.peakCostUSD52 > hm.peakCostUSD);

    // Iceberg split on today (app + cli combined):
    // newTokens = (10_000 + 2_500) + (4_000 + 1_000) = 17_500 (no double counting of thinking)
    // cachedTokens = 80_000 + 20_000 = 100_000
    const todayEntry = hm.days[hm.days.length - 1];
    assert.equal(todayEntry.calls, 2);
    assert.equal(todayEntry.appCalls, 1);
    assert.equal(todayEntry.cliCalls, 1);
    assert.equal(todayEntry.outputTokens, 3_500);
    assert.equal(todayEntry.newTokens, 17_500);
    assert.equal(todayEntry.cachedTokens, 100_000);

    // Iceberg split on 30w-old day inside days52:
    const oldEntry = hm.days52.find((d) => d.date === '2026-04-21');
    assert.ok(oldEntry);
    assert.equal(oldEntry.calls, 1);
    assert.equal(oldEntry.newTokens, 45_000);
    assert.equal(oldEntry.cachedTokens, 200_000);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('buildSessionInfo and attachGraphQuotaSummaries recursively roll up Swarm workers, nested grandchildren, and Side-Q without double counting cycles', () => {
  const mkSum = (id: string, calls: number, out: number, cost: number, saved: number) => ({
    id,
    title: id,
    calls,
    outputTokens: out,
    costUSD: cost,
    savedUSD: saved,
    pricedCount: calls,
    unpricedCount: 0,
    updatedMs: 1000,
    latestTsMs: 1000,
    key: `${id}:${calls}`,
    familyUsage: {
      'gemini-4-neon': {
        poolKey: 'gemini',
        baseUSD: cost,
        inM: 0.1,
        caM: 0.5,
        outM: out / 1e6,
      },
    },
    recentCalls: [],
  });

  const rootSum = mkSum('root', 4, 2000, 1.5, 0.4);
  const workerSum = mkSum('worker-1', 6, 4500, 3.0, 1.1);
  const grandSum = mkSum('grand-1', 3, 1500, 0.8, 0.2);
  const sideQSum = mkSum('sideq-1', 2, 500, 0.2, 0.05);

  const byId = new Map([
    ['root', rootSum],
    ['worker-1', workerSum],
    ['grand-1', grandSum],
    ['sideq-1', sideQSum],
  ]);

  const childrenByParent = new Map([
    [
      'root',
      [
        { id: 'worker-1', kind: 'subagent', subagentType: 'worker', title: 'worker-1', calls: 6, outputTokens: 4500, costUSD: 3.0, savedUSD: 1.1, pricedCount: 6, unpricedCount: 0, updatedMs: 1000, latestTsMs: 1000, key: 'w1', swarm: { rosterName: 'worker-1' } },
        { id: 'sideq-1', kind: 'side_question', subagentType: '', title: 'sideq-1', calls: 2, outputTokens: 500, costUSD: 0.2, savedUSD: 0.05, pricedCount: 2, unpricedCount: 0, updatedMs: 900, latestTsMs: 900, key: 'sq1' },
      ],
    ],
    [
      'worker-1',
      [
        { id: 'grand-1', kind: 'subagent', subagentType: 'research', title: 'grand-1', calls: 3, outputTokens: 1500, costUSD: 0.8, savedUSD: 0.2, pricedCount: 3, unpricedCount: 0, updatedMs: 950, latestTsMs: 950, key: 'g1' },
      ],
    ],
    // Deliberate cycle back to root to verify cycle guard
    [
      'grand-1',
      [
        { id: 'root', kind: 'subagent', subagentType: '', title: 'root', calls: 4, outputTokens: 2000, costUSD: 1.5, savedUSD: 0.4, pricedCount: 4, unpricedCount: 0, updatedMs: 1000, latestTsMs: 1000, key: 'r' },
      ],
    ],
  ]);

  const fakeGraph = {
    byId,
    parentLinks: new Map(),
    childrenByParent,
    sqTitleOverrides: new Map(),
    swarmIndex: null,
  };

  const info = buildSessionInfo('root', fakeGraph);
  assert.equal(info.treeTotals.descendantCount, 3);
  assert.equal(info.treeTotals.swarmWorkerCount, 1);
  assert.equal(info.treeTotals.childCalls, 11);
  assert.equal(info.treeTotals.childOutputTokens, 6500);
  assert.ok(Math.abs(info.treeTotals.childCostUSD - 4.0) < 1e-9);
  assert.ok(Math.abs(info.treeTotals.childSavedUSD - 1.35) < 1e-9);
  assert.equal(info.treeTotals.calls, 15);
  assert.equal(info.treeTotals.outputTokens, 8500);
  assert.ok(Math.abs(info.treeTotals.costUSD - 5.5) < 1e-9);
  assert.ok(Math.abs(info.treeTotals.savedUSD - 1.75) < 1e-9);
  assert.ok(info.childKeys.includes('grand-1:g1'));

  const enriched = attachGraphQuotaSummaries({
    conversations: [{ id: 'root', title: 'Root' }, { id: 'worker-1', title: 'Worker 1' }],
    sessionInfo: info,
    graph: fakeGraph,
    accountQuota: null,
    opts: { fitPath: '' },
  });
  const selfPct = enriched.sessionInfo.quotaUsage?.gemini?.pct5h || 0;
  const childPct = enriched.sessionInfo.treeTotals?.childQuotaUsage?.gemini?.pct5h || 0;
  const treePct = enriched.sessionInfo.treeTotals?.quotaUsage?.gemini?.pct5h || 0;
  const dropdownRootPct = enriched.conversations[0]?.quotaUsage?.gemini?.pct5h || 0;
  assert.ok(selfPct > 0);
  assert.ok(childPct > selfPct * 2, `Expected childQuotaUsage (${childPct}) to sum all recursive descendants`);
  assert.ok(Math.abs(selfPct + childPct - treePct) < 1e-9, `Expected self + child == tree (${selfPct} + ${childPct} vs ${treePct})`);
  assert.ok(Math.abs(dropdownRootPct - treePct) < 1e-9, `Expected conversation dropdown quota (${dropdownRootPct}) to roll up descendants (${treePct})`);
  assert.ok(treePct > selfPct * 3, `Expected tree quota (${treePct}) to include all recursive descendants (> 3x root ${selfPct})`);
});

test('pickTargetConversation does not fall back to previous conversation when explicitConvId DB is not created yet', () => {
  const prevId = '68f3a538-8789-4d13-b0b5-dbfa727695fa';
  const newConvId = '11111111-2222-3333-4444-555555555555';
  const conversations = [
    { id: prevId, updatedMs: 1_700_005_000_000, dbMtimeMs: 1_700_005_000_000 },
  ];
  const fakeGraph = {
    byId: new Map([[prevId, { id: prevId, calls: 5, stepLatestTsMs: 1_700_005_000_000, trajectoryType: 0 }]]),
    parentLinks: new Map(),
  };

  // In auto mode with an explicit new conversation ID not yet on disk, must return null (pending) instead of prevId.
  const pickedAuto = pickTargetConversation({
    mode: 'auto',
    explicitConvId: newConvId,
    conversations,
    graph: fakeGraph,
    lsSummaries: null,
    prevAutoTargetId: prevId,
    nowMs: 1_700_005_010_000,
  });
  assert.equal(pickedAuto, null);

  // In latest mode, ignores explicitConvId and tracks newest active conversation without sticking to older active prevAutoTargetId.
  const newerActiveId = '22222222-3333-4444-5555-666666666666';
  const twoConvs = [
    { id: prevId, updatedMs: 1_700_005_000_000, dbMtimeMs: 1_700_005_000_000 },
    { id: newerActiveId, updatedMs: 1_700_006_000_000, dbMtimeMs: 1_700_006_000_000 },
  ];
  const twoGraph = {
    byId: new Map([
      [prevId, { id: prevId, calls: 5, stepLatestTsMs: 1_700_005_000_000, trajectoryType: 0 }],
      [newerActiveId, { id: newerActiveId, calls: 1, stepLatestTsMs: 1_700_006_000_000, trajectoryType: 0 }],
    ]),
    parentLinks: new Map(),
  };
  const pickedLatest = pickTargetConversation({
    mode: 'latest',
    explicitConvId: '',
    conversations: twoConvs,
    graph: twoGraph,
    lsSummaries: {
      [prevId]: { status: 'CASCADE_RUN_STATUS_RUNNING', lastModifiedTime: new Date(1_700_005_000_000).toISOString() },
      [newerActiveId]: { status: 'CASCADE_RUN_STATUS_RUNNING', lastModifiedTime: new Date(1_700_006_000_000).toISOString() },
    },
    prevAutoTargetId: prevId,
    nowMs: 1_700_006_010_000,
  });
  assert.equal(pickedLatest?.id, newerActiveId);
});

test('run_workflow children link via trajectory_metadata_blob & root_cascade_id and expose rootTreeTotals on child views', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-hud-workflow-link-'));
  const convDir = join(root, 'conversations');
  const annoDir = join(root, 'annotations');
  mkdirSync(convDir, { recursive: true });
  mkdirSync(annoDir, { recursive: true });

  const mainId = 'aaaa1111-1111-4111-8111-111111111111';
  const wfId = 'bbbb2222-2222-4222-8222-222222222222';
  const workerId = 'cccc3333-3333-4333-8333-333333333333';
  const grandId = 'dddd4444-4444-4444-8444-444444444444';

  try {
    // 1. Main session DB
    const mainDb = createSchema(join(convDir, `${mainId}.db`));
    mainDb.prepare('INSERT INTO trajectory_meta (trajectory_type) VALUES (?)').run(1);
    mainDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      0,
      buildGenMetadataBlob({ modelId: 'gemini-4-neon', modelDisplay: 'Gemini 4 Neon (High)', newIn: 100_000, cached: 0, output: 10_000 }),
    );
    mainDb.close();
    writeFileSync(join(annoDir, `${mainId}.pbtxt`), 'title: "Main Coordinator"\n');

    // 2. run_workflow child DB: empty parent_references, trajectory_type = 4, linked via trajectory_metadata_blob + root_cascade_id
    const wfDb = createSchema(join(convDir, `${wfId}.db`));
    wfDb.exec('CREATE TABLE trajectory_metadata_blob (data BLOB);');
    wfDb.prepare('INSERT INTO trajectory_meta (trajectory_type) VALUES (?)').run(4);
    const tmbBlob = Buffer.concat([
      bField(6, mainId),
      bField(12, bField(1, Buffer.concat([
        bField(1, mainId),
        bField(3, bField(2, 'run_workflow')),
      ]))),
    ]);
    wfDb.prepare('INSERT INTO trajectory_metadata_blob (data) VALUES (?)').run(tmbBlob);
    wfDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      0,
      buildGenMetadataBlob({
        modelId: 'gemini-4-neon',
        modelDisplay: 'Gemini 4 Neon (High)',
        newIn: 200_000,
        cached: 0,
        output: 20_000,
        extraKv: [['root_cascade_id', mainId]],
      }),
    );
    wfDb.close();

    // 3. Direct worker under main
    const workerDb = createSchema(join(convDir, `${workerId}.db`));
    workerDb.prepare('INSERT INTO trajectory_meta (trajectory_type) VALUES (?)').run(1);
    workerDb.prepare('INSERT INTO parent_references (idx, data) VALUES (?, ?)').run(0, bField(6, mainId));
    workerDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      0,
      buildGenMetadataBlob({ modelId: 'gemini-4-neon', modelDisplay: 'Gemini 4 Neon (High)', newIn: 50_000, cached: 0, output: 5_000 }),
    );
    workerDb.close();

    // 4. Grandchild under worker: has BOTH parent_cascade_id = workerId AND root_cascade_id = mainId -> must link to workerId!
    const grandDb = createSchema(join(convDir, `${grandId}.db`));
    grandDb.prepare('INSERT INTO trajectory_meta (trajectory_type) VALUES (?)').run(1);
    grandDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      0,
      buildGenMetadataBlob({
        modelId: 'gemini-4-neon',
        modelDisplay: 'Gemini 4 Neon (High)',
        newIn: 50_000,
        cached: 0,
        output: 5_000,
        extraKv: [
          ['parent_cascade_id', workerId],
          ['root_cascade_id', mainId],
        ],
      }),
    );
    grandDb.close();

    const convs = listConversations(convDir, annoDir, 0);
    const graph = getConversationGraph(convs, { requiredConvId: mainId, syncAll: true });

    // Workflow child must be linked under mainId with subagentType = 'workflow'
    assert.deepEqual(graph.parentLinks.get(wfId), { parentId: mainId, kind: 'subagent' });
    // Grandchild must prioritize direct parent (workerId) over root_cascade_id (mainId)
    assert.deepEqual(graph.parentLinks.get(grandId), { parentId: workerId, kind: 'subagent' });

    const mainInfo = buildSessionInfo(mainId, graph);
    assert.equal(mainInfo.rootTreeTotals, undefined);
    assert.equal(mainInfo.treeTotals.descendantCount, 3);
    assert.equal(mainInfo.treeTotals.calls, 4);
    const wfChild = mainInfo.childSessions.find((c: any) => c.id === wfId);
    assert.ok(wfChild);
    assert.equal(wfChild.subagentType, 'workflow');

    // Viewing the grandchild must expose rootTreeTotals pointing all the way up to mainId!
    const grandInfo = buildSessionInfo(grandId, graph);
    assert.equal(grandInfo.parentSession?.id, workerId);
    assert.ok(grandInfo.rootTreeTotals, 'child/grandchild must include rootTreeTotals');
    assert.equal(grandInfo.rootTreeTotals.rootId, mainId);
    assert.equal(grandInfo.rootTreeTotals.rootTitle, 'Main Coordinator');
    assert.equal(grandInfo.rootTreeTotals.descendantCount, 3);
    assert.equal(grandInfo.rootTreeTotals.calls, 4);
    assert.ok(Math.abs(grandInfo.rootTreeTotals.costUSD - mainInfo.treeTotals.costUSD) < 1e-9);
    assert.ok(grandInfo.childKeys.includes(`rt:${mainId}:3:4:`));

    // attachGraphQuotaSummaries must populate rootTreeTotals.quotaUsage matching root's full tree quota
    const enrichedMain = attachGraphQuotaSummaries({
      conversations: [{ id: mainId }],
      sessionInfo: mainInfo,
      graph,
      accountQuota: null,
      opts: { fitPath: '' },
    });
    const enrichedGrand = attachGraphQuotaSummaries({
      conversations: [{ id: grandId }],
      sessionInfo: grandInfo,
      graph,
      accountQuota: null,
      opts: { fitPath: '' },
    });
    const mainTreePct = enrichedMain.sessionInfo.treeTotals?.quotaUsage?.gemini?.pct5h || 0;
    const grandRootPct = enrichedGrand.sessionInfo.rootTreeTotals?.quotaUsage?.gemini?.pct5h || 0;
    assert.ok(mainTreePct > 0);
    assert.ok(Math.abs(grandRootPct - mainTreePct) < 1e-9);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('buildSessionInfo exposes live vs ended child status and honors authoritative LS IDLE over stale SQLite steps', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-hud-child-live-'));
  try {
    const convDir = join(root, 'conversations');
    const annoDir = join(root, 'annotations');
    mkdirSync(convDir, { recursive: true });
    mkdirSync(annoDir, { recursive: true });

    const nowSec = 1_795_000_000;
    const nowMs = nowSec * 1000;
    const parentId = '10000000-0000-4000-8000-000000000001';
    const runningChildId = '10000000-0000-4000-8000-000000000002';
    const toolChildId = '10000000-0000-4000-8000-000000000003';
    const endedChildId = '10000000-0000-4000-8000-000000000004';

    // Parent conversation
    const pDb = createSchema(join(convDir, `${parentId}.db`));
    pDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, buildGenMetadataBlob({ output: 100 }));
    pDb.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
      0, 15, 3, buildStepMetadata({ createdSec: nowSec - 60, completedSec: nowSec - 50, gmIdx: 0 }), null,
    );
    pDb.close();

    // Child 1: active LLM generation step (status 8 = GENERATING, no endAtMs)
    const c1Db = createSchema(join(convDir, `${runningChildId}.db`));
    c1Db.prepare('INSERT INTO parent_references (idx, data) VALUES (?, ?)').run(0, bField(6, parentId));
    c1Db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
      0, 15, 8, buildStepMetadata({ createdSec: nowSec - 15 }), null,
    );
    c1Db.close();

    // Child 2: active tool execution step (step_type 132, status 2 = RUNNING, no endAtMs)
    const c2Db = createSchema(join(convDir, `${toolChildId}.db`));
    c2Db.prepare('INSERT INTO parent_references (idx, data) VALUES (?, ?)').run(0, bField(6, parentId));
    c2Db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
      0, 132, 2, buildStepMetadata({ createdSec: nowSec - 10 }), null,
    );
    c2Db.close();

    // Child 3: completed conversation (status 3 = DONE + completedSec)
    const c3Db = createSchema(join(convDir, `${endedChildId}.db`));
    c3Db.prepare('INSERT INTO parent_references (idx, data) VALUES (?, ?)').run(0, bField(6, parentId));
    c3Db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)').run(
      0, 15, 3, buildStepMetadata({ createdSec: nowSec - 40, completedSec: nowSec - 30, gmIdx: 0 }), null,
    );
    c3Db.close();

    const convs = listConversations(convDir, annoDir, 0);
    const graph = getConversationGraph(convs, { requiredConvId: parentId, syncAll: true });

    // Offline fallback (no lsSummaries): SQLite detects gen + tool active children, ended child is false
    const offlineInfo = buildSessionInfo(parentId, graph, null, nowMs);
    assert.equal(offlineInfo.activeChildCount, 2);
    const offById = new Map<string, any>(offlineInfo.childSessions.map((c: any) => [c.id, c]));
    assert.equal(offById.get(runningChildId)?.isActive, true);
    assert.equal(offById.get(runningChildId)?.activeKind, 'gen');
    assert.equal(offById.get(toolChildId)?.isActive, true);
    assert.equal(offById.get(toolChildId)?.activeKind, 'tool');
    assert.equal(offById.get(endedChildId)?.isActive, false);

    // Authoritative LS overlay: LS reports runningChildId is now IDLE while toolChildId is RUNNING
    const liveInfo = buildSessionInfo(parentId, graph, {
      [runningChildId]: { status: 'CASCADE_RUN_STATUS_IDLE' },
      [toolChildId]: { status: 'CASCADE_RUN_STATUS_RUNNING' },
      [endedChildId]: { status: 'CASCADE_RUN_STATUS_IDLE' },
    }, nowMs);
    assert.equal(liveInfo.activeChildCount, 1);
    const liveById = new Map<string, any>(liveInfo.childSessions.map((c: any) => [c.id, c]));
    assert.equal(liveById.get(runningChildId)?.isActive, false, 'LS IDLE must clear stale SQLite active highlight');
    assert.equal(liveById.get(toolChildId)?.isActive, true);
    assert.equal(liveById.get(endedChildId)?.isActive, false);
    assert.notEqual(liveInfo.childKeys, offlineInfo.childKeys, 'childKeys must change when child active state flips');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('main fork and promoted Side-Q->Main conversations deduplicate inherited calls, preserve absorbed Side-Q calls, bind direct parent, and stay auto-targetable', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-hud-fork-promo-'));
  try {
    const convDir = join(root, 'conversations');
    const annoDir = join(root, 'annotations');
    mkdirSync(convDir, { recursive: true });
    mkdirSync(annoDir, { recursive: true });

    const mainId = '11111111-1111-4111-8111-111111111111';
    const forkId = '22222222-2222-4222-8222-222222222222';
    const deletedSide1Id = '33333333-3333-4333-8333-333333333333';
    const promoted1Id = '44444444-4444-4444-8444-444444444444';
    const deletedSide2Id = '55555555-5555-4555-8555-555555555555';
    const promoted2Id = '66666666-6666-4666-8666-666666666666';

    const buildPr = (parentCascadeId: string, stepIndex: number, parentTrajectoryType: number) => Buffer.concat([
      bField(1, 'aaaaaaaa-0000-4000-8000-000000000001'),
      vField(2, stepIndex),
      vField(3, parentTrajectoryType),
      vField(4, 15),
      vField(5, 2),
      bField(6, parentCascadeId),
    ]);
    const buildGm = (cascadeId: string, lastStepIdx: number, outTok = 100) => buildGenMetadataBlob({
      modelId: 'gemini-4-neon',
      modelDisplay: 'Gemini 4 Neon (High)',
      cached: 40_000,
      newIn: 2_000,
      output: outTok,
      extraKv: [
        ['cascade_id', cascadeId],
        ['last_step_index', String(lastStepIdx)],
      ],
    });
    const nowSec = Math.floor(Date.now() / 1000) - 60;

    const writeDb = (
      id: string,
      tt: number,
      prs: Buffer[],
      calls: Array<{ stepIdx: number; cascadeId: string; ts: number; outTok?: number }>,
      title: string,
    ) => {
      const db = createSchema(join(convDir, `${id}.db`));
      db.prepare('INSERT INTO trajectory_meta (trajectory_type) VALUES (?)').run(tt);
      const insPr = db.prepare('INSERT INTO parent_references (idx, data) VALUES (?, ?)');
      prs.forEach((p, idx) => insPr.run(idx, p));
      const insGm = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');
      const insStep = db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)');
      calls.forEach((c, gmIdx) => {
        insGm.run(gmIdx, buildGm(c.cascadeId, c.stepIdx - 1, c.outTok ?? 100));
        insStep.run(
          c.stepIdx,
          15,
          3,
          buildStepMetadata({ createdSec: c.ts, streamStartSec: c.ts + 1, completedSec: c.ts + 2, gmIdx }),
          buildPlannerStepPayload({ reply: `r-${c.stepIdx}` }),
        );
      });
      db.close();
      writeFileSync(join(annoDir, `${id}.pbtxt`), `title:"${title}"\n`);
    };

    // 1. Main conversation: 3 own calls at steps 2, 5, 8
    writeDb(mainId, 4, [], [
      { stepIdx: 2, cascadeId: mainId, ts: nowSec - 300 },
      { stepIdx: 5, cascadeId: mainId, ts: nowSec - 290 },
      { stepIdx: 8, cascadeId: mainId, ts: nowSec - 280 },
    ], 'Main Root');

    // 2. Direct Fork from Main at step 5: inherits 2 calls from Main + 2 own calls at steps 10, 12
    writeDb(forkId, 4, [
      buildPr(mainId, 5, 4),
    ], [
      { stepIdx: 2, cascadeId: mainId, ts: nowSec - 300 },
      { stepIdx: 5, cascadeId: mainId, ts: nowSec - 290 },
      { stepIdx: 10, cascadeId: forkId, ts: nowSec - 200 },
      { stepIdx: 12, cascadeId: forkId, ts: nowSec - 190 },
    ], 'Main Fork Branch');

    // 3. Promoted Side-Q #1 -> Main: branched from Main @ step 5 into deletedSide1Id (2 calls @ 7, 9),
    //    then promoted @ step 9 into promoted1Id (2 own calls @ 14, 16)
    writeDb(promoted1Id, 4, [
      buildPr(mainId, 5, 4),
      buildPr(deletedSide1Id, 9, 22),
    ], [
      { stepIdx: 2, cascadeId: mainId, ts: nowSec - 300 },
      { stepIdx: 5, cascadeId: mainId, ts: nowSec - 290 },
      { stepIdx: 7, cascadeId: deletedSide1Id, ts: nowSec - 250 },
      { stepIdx: 9, cascadeId: deletedSide1Id, ts: nowSec - 240 },
      { stepIdx: 14, cascadeId: promoted1Id, ts: nowSec - 150 },
      { stepIdx: 16, cascadeId: promoted1Id, ts: nowSec - 140 },
    ], 'Promoted Level 1');

    // 4. Promoted Side-Q #2 -> Main chained from promoted1Id @ step 14 into deletedSide2Id (1 call @ 18),
    //    then promoted @ step 18 into promoted2Id (1 own call @ 22 — newest overall)
    writeDb(promoted2Id, 4, [
      buildPr(mainId, 5, 4),
      buildPr(deletedSide1Id, 9, 22),
      buildPr(promoted1Id, 14, 4),
      buildPr(deletedSide2Id, 18, 22),
    ], [
      { stepIdx: 2, cascadeId: mainId, ts: nowSec - 300 },
      { stepIdx: 5, cascadeId: mainId, ts: nowSec - 290 },
      { stepIdx: 7, cascadeId: deletedSide1Id, ts: nowSec - 250 },
      { stepIdx: 9, cascadeId: deletedSide1Id, ts: nowSec - 240 },
      { stepIdx: 14, cascadeId: promoted1Id, ts: nowSec - 150 },
      { stepIdx: 18, cascadeId: deletedSide2Id, ts: nowSec - 80 },
      { stepIdx: 22, cascadeId: promoted2Id, ts: nowSec - 10 },
    ], 'Promoted Level 2');

    const convs = listConversations(convDir, annoDir, 0);
    const graph = getConversationGraph(convs, { syncAll: true });

    // Exact per-conversation deduplicated counts (no double-counting, no lost promoted Side-Q calls)
    assert.equal(graph.byId.get(mainId).calls, 3);
    assert.equal(graph.byId.get(forkId).calls, 2);
    assert.equal(graph.byId.get(forkId).inheritedCalls, 2);
    assert.equal(graph.byId.get(promoted1Id).calls, 4); // 2 absorbed from deletedSide1Id + 2 post-promotion
    assert.equal(graph.byId.get(promoted1Id).inheritedCalls, 2);
    assert.equal(graph.byId.get(promoted2Id).calls, 2); // 1 absorbed from deletedSide2Id + 1 post-promotion
    assert.equal(graph.byId.get(promoted2Id).inheritedCalls, 5);

    // Exact account-wide conservation: 3 + 2 + 4 + 2 = 11 total calls
    const history = buildAccountHistory(graph);
    assert.equal(history.totalCalls, 11);

    // Lineage links: direct parent & accurate kinds (NOT 'subagent', NOT skipping to grandparent!)
    assert.deepEqual(graph.parentLinks.get(forkId), { parentId: mainId, kind: 'fork' });
    assert.deepEqual(graph.parentLinks.get(promoted1Id), { parentId: mainId, kind: 'promoted' });
    assert.deepEqual(graph.parentLinks.get(promoted2Id), { parentId: promoted1Id, kind: 'promoted' });

    const promo2Info = buildSessionInfo(promoted2Id, graph);
    assert.equal(promo2Info.kind, 'promoted');
    assert.equal(promo2Info.parentSession?.id, promoted1Id);
    assert.equal(promo2Info.rootTreeTotals?.rootId, mainId);
    assert.equal(promo2Info.rootTreeTotals?.calls, 11);

    const forkInfoSession = buildSessionInfo(forkId, graph);
    assert.equal(forkInfoSession.kind, 'fork');
    assert.equal(forkInfoSession.parentSession?.id, mainId);

    // Auto target selection MUST include promoted & forked main conversations (newest is promoted2Id)
    const picked = pickTargetConversation({
      mode: 'auto',
      explicitConvId: '',
      conversations: convs,
      graph,
      lsSummaries: null,
    });
    assert.equal(picked?.id, promoted2Id);

    // readTelemetry parity for direct fork and promoted Side-Q -> Main
    const forkTel = readTelemetry(join(convDir, `${forkId}.db`), convs);
    assert.equal(forkTel.summary.count, 2);
    assert.equal(forkTel.summary.inheritedCount, 2);
    assert.equal(forkTel.forkInfo?.forkOrigin, 'fork');
    assert.equal(forkTel.forkInfo?.parentCascadeId, mainId);
    assert.equal(forkTel.forkInfo?.forkStepIndex, 5);

    const promo2Tel = readTelemetry(join(convDir, `${promoted2Id}.db`), convs);
    assert.equal(promo2Tel.summary.count, 2);
    assert.equal(promo2Tel.summary.inheritedCount, 5);
    assert.equal(promo2Tel.forkInfo?.forkOrigin, 'promoted_side');
    assert.equal(promo2Tel.forkInfo?.parentCascadeId, promoted1Id);
    assert.equal(promo2Tel.forkInfo?.forkStepIndex, 14);
    assert.equal(promo2Tel.forkInfo?.promotedFromCascadeId, deletedSide2Id);
    assert.equal(promo2Tel.forkInfo?.promotedStepIndex, 18);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


