import { readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ACTIVE_STEP_STATUSES,
  clipText,
  inferAppDataSource,
  KNOWN_MODEL_ENUMS,
  mergeIntervalDurationSec,
  statSafe,
  STEP_STATUS_NAMES,
  TERMINAL_STEP_STATUSES,
  UUID_RE,
} from './constants.ts';
import { classifyModelTransition } from './cache-ttl.ts';
import { getLsModelCatalogVersion } from './ls-client.ts';
import {
  createEmptyMediaPayload,
  inspectMediaPayload,
  isTimeoutLikeError,
  type MediaPayloadSummary,
} from './media-payload.ts';
import { computeCallCost, resolveModelPricing } from './pricing.ts';
import {
  classifyStepError,
  cleanErrorReasonText,
  parseApiErrorStepPayload,
  parseCompactPayload,
  parseContextBreakdown,
  parseErrorStepPayload,
  parseExecutorMetadata,
  parseGenRow,
  parseParentReference,
  parsePlannerPayload,
  parseStepMetadata,
  parseUserPromptPayload,
  resolveParentLineage,
  type ForkOrigin,
  type ParentReference,
  type ParsedApiErrorStep,
  type ParsedExecutorMetadata,
  type RetryErrorCategory,
  type StepErrorKind,
} from './protobuf.ts';

export interface PlanExecuteModelRef {
  modelEnum: number;
  model: string;
  modelId: string;
  modelDisplay: string;
}

export interface PlanExecuteInfo {
  planModel: PlanExecuteModelRef | null;
  executionModel: PlanExecuteModelRef;
  activePhase: 'plan' | 'execute';
}

export interface RetryContextInfo {
  kind: StepErrorKind;
  blockedCount: number;
  attemptNumber: number;
  maxRetries: number | null;
  retriesRemaining: number | null;
  firstBlockedAtMs: number;
  lastBlockedAtMs: number;
  wastedSec: number;
  wastedCostUSD: number;
  message: string;
  shortMessage: string;
}

export interface LatestTurnSafetySummary {
  turnIndex: number | null;
  blockedCount: number;
  wastedSec: number;
  wastedCostUSD: number;
  recovered: boolean;
  retriesExhausted: boolean;
  retriesRemaining: number | null;
  lastBlockedAtMs: number;
  shortMessage: string;
}

export interface TrailingRetryState {
  stepIdx: number;
  turnIndex: number | null;
  attemptCount: number;
  firstAttemptAtMs: number;
  lastAttemptAtMs: number;
  error: string;
  summary: string;
  category: RetryErrorCategory;
  httpStatus: number | null;
  model: string;
  modelId: string;
  modelDisplay: string;
}

export type CacheDiagKind =
  | 'side_cold'
  | 'effort_switch'
  | 'sys_prefix_only'
  | 'partial_prefix'
  | 'ttl_expired'
  | 'revert_kept'
  | 'revert_miss'
  | 'gemini_2k_floor';

export interface CacheDiagInfo {
  kind: CacheDiagKind;
  idleGapSec?: number;
  prevPromptTokens?: number;
  missCostUSD?: number;
  sysPrefixOnly?: boolean;
  sessionChanged?: boolean;
  revertStepIdx?: number;
  fromEffort?: string;
  toEffort?: string;
}

export interface RevertEvent {
  stepIdx: number;
  count: number;
  afterGmIdx: number | null;
  turnIndex: number | null;
  timestampMs: number;
  idleGapSec: number | null;
  cacheHitPct: number | null;
  cacheKept: boolean | null;
  sessionKept: boolean | null;
}

export interface ForkInfo {
  parentCascadeId: string;
  forkOrigin?: ForkOrigin;
  forkStepIndex: number;
  promotedFromCascadeId?: string;
  promotedStepIndex?: number | null;
  promotedSourceExisted?: boolean;
  inheritedCalls: number;
  ownCalls: number;
  firstOwnGmIdx: number | null;
  firstOwnCacheHitPct: number | null;
  firstOwnCachedInput: number;
  firstOwnTotalPrompt: number;
  firstOwnColdCostUSD: number;
  sysPrefixOnly: boolean;
  sessionChanged: boolean;
}

const globalModelEnumCache = new Map<number, { model: string; modelId: string; modelDisplay: string }>();
let lastCatalogScanMs = 0;
let listConvCache: { sig: string; atMs: number; items: any[] } = { sig: '', atMs: 0, items: [] };

export function listConversations(dirOrRoots, annotationsDir = '', maxAgeMs = 180) {
  const roots = Array.isArray(dirOrRoots)
    ? dirOrRoots.map((r) => (typeof r === 'string'
      ? {
          appDataDir: r,
          conversationsDir: join(r, 'conversations'),
          annotationsDir: join(r, 'annotations'),
          source: inferAppDataSource(r),
        }
      : r))
    : [{
        appDataDir: annotationsDir ? dirname(annotationsDir) : dirname(String(dirOrRoots || '')),
        conversationsDir: String(dirOrRoots || ''),
        annotationsDir: String(annotationsDir || ''),
        source: inferAppDataSource(annotationsDir ? dirname(annotationsDir) : dirname(String(dirOrRoots || ''))),
      }];

  const sig = roots.map((r) => `${r?.conversationsDir || ''}|${r?.annotationsDir || ''}`).join(';');
  const now = Date.now();
  if (maxAgeMs > 0 && listConvCache.sig === sig && now - listConvCache.atMs < maxAgeMs) {
    return listConvCache.items;
  }

  const byId = new Map();
  for (const root of roots) {
    const dir = root?.conversationsDir;
    const annoDir = root?.annotationsDir || '';
    const appDataDir = root?.appDataDir || (dir ? dirname(dir) : '');
    const source = root?.source || inferAppDataSource(appDataDir);
    if (!dir) continue;
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!name.endsWith('.db')) continue;
      const id = name.slice(0, -3);
      if (!UUID_RE.test(id)) continue;
      const dbPath = join(dir, name);
      const dbStat = statSafe(dbPath);
      const walStat = statSafe(`${dbPath}-wal`);
      const annoPath = annoDir ? join(annoDir, `${id}.pbtxt`) : '';
      const annoStat = annoPath ? statSafe(annoPath) : { mtimeMs: 0, size: 0 };
      const updatedMs = Math.max(dbStat.mtimeMs, walStat.mtimeMs);
      const dbSize = dbStat.size + walStat.size;
      const item = {
        id,
        dbPath,
        annoPath,
        appDataDir,
        source,
        dbMtimeMs: dbStat.mtimeMs,
        walMtimeMs: walStat.mtimeMs,
        dbSize,
        updatedMs,
        key: `${dbStat.mtimeMs}:${dbStat.size}:${walStat.mtimeMs}:${walStat.size}`,
        annoKey: `${annoStat.mtimeMs}:${annoStat.size}`,
      };
      const prev = byId.get(id);
      if (!prev || item.updatedMs > prev.updatedMs || (item.updatedMs === prev.updatedMs && item.dbSize > prev.dbSize)) {
        byId.set(id, item);
      }
    }
  }

  const items = [...byId.values()];
  items.sort((a, b) => b.updatedMs - a.updatedMs);
  listConvCache = { sig, atMs: now, items };
  return items;
}

function findTurnForStep(turns, stepIdx) {
  if (stepIdx === null || stepIdx === undefined || !turns.length) return null;
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].stepIdx <= stepIdx) return turns[i];
  }
  return null;
}

function upsertEnumModel(map, modelEnum, info) {
  if (modelEnum === null || modelEnum === undefined || !info) return;
  const known = KNOWN_MODEL_ENUMS.get(modelEnum);
  const existing = map.get(modelEnum);
  const modelId = info.modelId || existing?.modelId || known?.modelId || '';
  const modelDisplay = info.modelDisplay || existing?.modelDisplay || known?.modelDisplay || '';
  const model = modelId || info.model || existing?.model || modelDisplay || known?.model || '';
  if (!model || model === 'Unknown Model') return;
  map.set(modelEnum, { model, modelId, modelDisplay });
}

function refreshGlobalModelCatalog(conversations, force = false) {
  const now = Date.now();
  if (!force && now - lastCatalogScanMs < 15_000 && globalModelEnumCache.size > 0) return;
  lastCatalogScanMs = now;
  for (const conv of conversations.slice(0, 15)) {
    let db;
    try {
      db = new DatabaseSync(conv.dbPath, { readOnly: true, timeout: 1000 });
      const rows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx DESC LIMIT 12').all();
      for (const row of rows) {
        const parsed = parseGenRow(row.idx, row.data);
        if (parsed && parsed.modelEnum !== null && parsed.model !== 'Unknown Model') {
          upsertEnumModel(globalModelEnumCache, parsed.modelEnum, {
            model: parsed.model,
            modelId: parsed.modelId,
            modelDisplay: parsed.modelDisplay,
          });
        }
      }
    } catch {
      /* ignore */
    } finally {
      try { db?.close(); } catch { /* ignore */ }
    }
  }
}

function resolveEnumModel(modelEnum, localEnumMap, conversations) {
  if (modelEnum === null || modelEnum === undefined) return null;
  const known = KNOWN_MODEL_ENUMS.get(modelEnum);
  let found = localEnumMap.get(modelEnum) || globalModelEnumCache.get(modelEnum) || null;
  if (!found || (!found.modelId && !known?.modelId)) {
    refreshGlobalModelCatalog(conversations, false);
    found = localEnumMap.get(modelEnum) || globalModelEnumCache.get(modelEnum) || found;
  }
  if (found && known) {
    const modelId = found.modelId || known.modelId || '';
    const modelDisplay = found.modelDisplay || known.modelDisplay || '';
    return {
      model: modelId || found.model || modelDisplay || known.model,
      modelId,
      modelDisplay,
    };
  }
  return found || known || {
    model: `enum:${modelEnum}`,
    modelId: '',
    modelDisplay: `Model #${modelEnum}`,
  };
}

export function readTelemetry(dbPath: string, conversations: any[] = [], fallbackTsMs = 0) {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 1000 });
    const gmRows: any[] = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC').all();
    const stepRows: any[] = db.prepare(
      'SELECT idx, step_type, status, metadata, length(step_payload) AS payload_bytes, CASE WHEN step_type IN (14, 15, 17, 23) OR status IN (1, 2) THEN step_payload ELSE NULL END AS step_payload FROM steps ORDER BY idx ASC'
    ).all();

    let trajectoryType = 0;
    let ownCascadeId = '';
    const baseName = basename(String(dbPath || ''), '.db');
    if (UUID_RE.test(baseName)) ownCascadeId = baseName;
    try {
      let tm: any;
      try {
        tm = db.prepare('SELECT trajectory_type, cascade_id FROM trajectory_meta LIMIT 1').get();
      } catch {
        tm = db.prepare('SELECT trajectory_type FROM trajectory_meta LIMIT 1').get();
      }
      if (tm && Number.isFinite(tm.trajectory_type)) trajectoryType = tm.trajectory_type;
      if (tm && typeof tm.cascade_id === 'string' && UUID_RE.test(tm.cascade_id)) {
        ownCascadeId = tm.cascade_id;
      }
    } catch { /* table missing */ }

    let forkParentCascadeId = '';
    let forkOrigin: ForkOrigin | null = null;
    let forkStepIndex: number | null = null;
    let promotedFromCascadeId = '';
    let promotedStepIndex: number | null = null;
    let promotedSourceExisted = false;
    let ownedCascadeIds = new Set<string>(ownCascadeId ? [ownCascadeId] : []);
    let rawRevertCounts = new Map<number, number>();
    try {
      const prRows: any[] = db.prepare('SELECT data FROM parent_references ORDER BY idx ASC').all();
      const parsedRefs: ParentReference[] = [];
      for (const pr of prRows) {
        if (!pr?.data) continue;
        parsedRefs.push(parseParentReference(pr.data));
      }
      const existingIds = conversations.length > 0 ? new Set<string>(conversations.map((c) => c.id)) : null;
      const dbDir = dbPath ? dirname(dbPath) : '';
      const doesConvExist = (id: string) => {
        if (existingIds) return existingIds.has(id);
        return dbDir ? statSafe(join(dbDir, `${id}.db`)).size > 0 : false;
      };
      const lineage = resolveParentLineage(parsedRefs, ownCascadeId, trajectoryType, doesConvExist);
      forkOrigin = lineage.forkOrigin;
      forkParentCascadeId = lineage.forkParentCascadeId;
      forkStepIndex = lineage.forkStepIndex;
      promotedFromCascadeId = lineage.promotedFromCascadeId;
      promotedStepIndex = lineage.promotedStepIndex;
      promotedSourceExisted = lineage.promotedSourceExisted;
      ownedCascadeIds = lineage.ownedCascadeIds;
      rawRevertCounts = lineage.selfRevertCounts;
    } catch { /* table missing */ }

    const plannerByStepIdx = new Map<number, any>();
    const plannerByGmIdx = new Map<number, any>();
    const plannerByBotId = new Map<string, any>();
    const toolStepsByGmIdx = new Map<number, any[]>();
    const rawToolSteps: any[] = [];
    const compactionRows: any[] = [];
    const errorStepByStepIdx = new Map<number, any>();
    const turns: any[] = [];
    const stepMetaList: any[] = [];
    const apiErrorByStepIdx = new Map<number, { stepIdx: number; meta: any; parsed: ParsedApiErrorStep }>();
    const toolIntervals: [number, number][] = [];
    let userTurns = 0;
    let toolStepCount = 0;
    let lastPlannerEntry: any = null;
    let pendingCompactRaw: { idx: number; createdAtMs: number; startedAtMs: number } | null = null;

    for (const s of stepRows) {
      const meta = s.metadata ? parseStepMetadata(s.metadata) : {
        createdAtMs: 0,
        startedAtMs: 0,
        streamStartMs: 0,
        completedAtMs: 0,
        endAtMs: 0,
        modelEnum: null,
        toolName: '',
        gmIdx: null,
        botId: '',
        usage: null,
      };
      stepMetaList.push({ s, meta });
      if (s.step_type === 14) {
        userTurns += 1;
        const prompt = parseUserPromptPayload(s.step_payload);
        turns.push({
          turnIndex: userTurns,
          stepIdx: s.idx,
          timestampMs: meta.createdAtMs || 0,
          promptPreview: prompt.preview,
          promptFull: prompt.full,
          isCompact: Boolean(prompt.isCompact),
          isInherited: forkStepIndex !== null && s.idx <= forkStepIndex,
          compactCount: 0,
          callCount: 0,
          outputTokens: 0,
          totalSec: 0,
        });
        if (prompt.isCompact) {
          pendingCompactRaw = {
            idx: s.idx,
            createdAtMs: meta.createdAtMs || 0,
            startedAtMs: meta.startedAtMs || meta.createdAtMs || 0,
          };
        }
      } else if (s.step_type === 101) {
        if (pendingCompactRaw && meta.createdAtMs > 0) {
          pendingCompactRaw.startedAtMs = meta.createdAtMs;
        }
      } else if (s.step_type === 15) {
        pendingCompactRaw = null;
        const content = s.step_payload ? parsePlannerPayload(s.step_payload, false) : null;
        const errorKind = classifyStepError(content?.errorMessage || '', content?.stopReason ?? null, s.status);
        const entry = {
          stepIdx: s.idx,
          status: s.status,
          meta,
          content,
          stopReason: content?.stopReason ?? null,
          errorKind,
          errorMessage: content?.errorMessage || '',
          retriesRemaining: null as number | null,
          retryMessage: '',
        };
        lastPlannerEntry = entry;
        plannerByStepIdx.set(s.idx, entry);
        if (meta.gmIdx !== null) plannerByGmIdx.set(meta.gmIdx, entry);
        if (meta.botId) plannerByBotId.set(meta.botId, entry);
      } else if (s.step_type === 17) {
        pendingCompactRaw = null;
        const errInfo = parseErrorStepPayload(s.step_payload);
        if (errInfo) {
          errorStepByStepIdx.set(s.idx, { stepIdx: s.idx, meta, ...errInfo });
          if (
            lastPlannerEntry
            && lastPlannerEntry.stepIdx < s.idx
            && (lastPlannerEntry.status === 7 || lastPlannerEntry.errorKind || errInfo.errorKind === 'safety_filter')
          ) {
            lastPlannerEntry.retriesRemaining = errInfo.retriesRemaining;
            if (!lastPlannerEntry.errorKind && errInfo.errorKind) {
              lastPlannerEntry.errorKind = errInfo.errorKind;
            }
            if (!lastPlannerEntry.errorMessage && errInfo.message) {
              lastPlannerEntry.errorMessage = errInfo.message;
            }
            lastPlannerEntry.retryMessage = errInfo.message;
          }
        }
        const parsedErr = parseApiErrorStepPayload(s.step_payload);
        if (parsedErr) {
          apiErrorByStepIdx.set(s.idx, { stepIdx: s.idx, meta, parsed: parsedErr });
        }
      } else if (s.step_type === 23) {
        const isDone = TERMINAL_STEP_STATUSES.has(s.status) || meta.endAtMs > 0 || meta.completedAtMs > 0;
        if (isDone) {
          pendingCompactRaw = null;
          compactionRows.push({
            stepIdx: s.idx,
            meta,
            summaryPreview: parseCompactPayload(s.step_payload),
          });
        }
      } else if (s.step_type === 132) {
        toolStepCount += 1;
        const resolvedGmIdx = meta.gmIdx !== null
          ? meta.gmIdx
          : (lastPlannerEntry?.meta?.gmIdx ?? null);
        const toolEntry = { stepIdx: s.idx, status: s.status, meta, gmIdx: resolvedGmIdx, fallbackPlanner: lastPlannerEntry };
        rawToolSteps.push(toolEntry);
        if (resolvedGmIdx !== null) {
          if (!toolStepsByGmIdx.has(resolvedGmIdx)) toolStepsByGmIdx.set(resolvedGmIdx, []);
          toolStepsByGmIdx.get(resolvedGmIdx)!.push(toolEntry);
        }
      }
    }

    for (const te of rawToolSteps) {
      if (te.status !== 3 && te.status !== 6 && te.status !== 7) continue;
      const parentPlanner = (te.gmIdx !== null ? plannerByGmIdx.get(te.gmIdx) : null) || te.fallbackPlanner;
      const plannerDoneMs = parentPlanner?.meta?.completedAtMs || parentPlanner?.meta?.endAtMs || 0;
      const rawStartMs = te.meta.streamStartMs || te.meta.createdAtMs;
      const startMs = plannerDoneMs > 0 ? Math.max(rawStartMs, plannerDoneMs) : rawStartMs;
      const endMs = te.meta.endAtMs || te.meta.completedAtMs;
      if (startMs > 0 && endMs >= startMs) {
        toolIntervals.push([startMs, endMs]);
      }
    }

    let activeStepRaw: any = null;
    let activeStepListIdx = -1;
    for (let i = stepMetaList.length - 1; i >= 0; i--) {
      const { s, meta } = stepMetaList[i];
      const isCheckpointRunning = s.step_type === 23
        && !TERMINAL_STEP_STATUSES.has(s.status)
        && !meta.endAtMs
        && !meta.completedAtMs;
      const isRunning = isCheckpointRunning || ((
        ACTIVE_STEP_STATUSES.has(s.status)
        || (s.status > 0 && !TERMINAL_STEP_STATUSES.has(s.status))
      ) && !meta.endAtMs);
      if (isRunning) {
        const liveContent = s.step_type === 15 && s.step_payload ? parsePlannerPayload(s.step_payload, true) : null;
        activeStepListIdx = i;
        activeStepRaw = {
          idx: s.idx,
          stepType: s.step_type,
          status: s.status || 2,
          statusName: s.step_type === 23 ? 'COMPACTING' : (STEP_STATUS_NAMES[s.status] || 'RUNNING'),
          createdAtMs: s.step_type === 15 ? (meta.createdAtMs || meta.startedAtMs) : (meta.startedAtMs || meta.createdAtMs),
          streamStartMs: meta.streamStartMs,
          modelEnum: meta.modelEnum,
          toolName: meta.toolName,
          thinkingPreview: liveContent?.thinking || '',
          thinkingChars: liveContent?.thinkingChars || 0,
          thinkingTruncated: Boolean(liveContent?.thinkingTruncated),
          replyPreview: liveContent?.reply || '',
          replyChars: liveContent?.replyChars || 0,
          replyTruncated: Boolean(liveContent?.replyTruncated),
          toolCalls: liveContent?.toolCalls || [],
        };
        break;
      }
      if (s.step_type === 14 || s.step_type === 15 || s.step_type === 17 || s.step_type === 23) {
        break;
      }
    }

    const collectRetryClusterBefore = (endExclusive: number) => {
      const cluster: Array<{ stepIdx: number; meta: any; parsed: ParsedApiErrorStep }> = [];
      for (let i = endExclusive - 1; i >= 0; i--) {
        const { s } = stepMetaList[i];
        if (s.step_type === 17) {
          const entry = apiErrorByStepIdx.get(s.idx);
          if (
            entry
            && (
              entry.parsed.isRetryAttempt
              || isTimeoutLikeError(entry.parsed.summary, entry.parsed.rawError)
              || entry.parsed.category === 'capacity'
              || entry.parsed.category === 'rate_limit'
            )
          ) {
            cluster.push(entry);
            continue;
          }
          break;
        }
        if (s.step_type === 101) continue;
        break;
      }
      if (!cluster.length) return null;
      cluster.reverse();
      const first = cluster[0];
      const last = cluster[cluster.length - 1];
      const attemptCount = Math.max(cluster.length, last.parsed.attempt || cluster.length);
      return {
        stepIdx: last.stepIdx,
        attemptCount,
        firstAttemptAtMs: first.meta.createdAtMs || last.meta.createdAtMs || 0,
        lastAttemptAtMs: last.meta.createdAtMs || 0,
        error: last.parsed.rawError,
        summary: last.parsed.summary,
        category: last.parsed.category,
        httpStatus: last.parsed.httpStatus,
        modelEnum: last.meta.modelEnum ?? first.meta.modelEnum ?? null,
      };
    };

    const trailingRetryRaw = !activeStepRaw
      ? collectRetryClusterBefore(stepMetaList.length)
      : null;
    const activePriorRetryRaw = activeStepRaw && activeStepRaw.stepType === 15 && activeStepListIdx > 0
      ? collectRetryClusterBefore(activeStepListIdx)
      : null;

    const invocations: any[] = [];
    const startMsByInvIdx = new Map<number, number>();
    const localEnumMap = new Map<number, { model: string; modelId: string; modelDisplay: string }>();
    for (const row of gmRows) {
      const parsed = parseGenRow(row.idx, row.data);
      if (!parsed) continue;
      if (parsed.modelEnum !== null) {
        const fb = localEnumMap.get(parsed.modelEnum)
          || globalModelEnumCache.get(parsed.modelEnum)
          || KNOWN_MODEL_ENUMS.get(parsed.modelEnum);
        if (fb) {
          if (!parsed.modelId && fb.modelId) parsed.modelId = fb.modelId;
          if (!parsed.modelDisplay && fb.modelDisplay) parsed.modelDisplay = fb.modelDisplay;
          if ((!parsed.model || parsed.model === 'Unknown Model') && fb.model) parsed.model = fb.model;
        }
        if (parsed.model && parsed.model !== 'Unknown Model') {
          const info = {
            model: parsed.model,
            modelId: parsed.modelId,
            modelDisplay: parsed.modelDisplay,
          };
          upsertEnumModel(localEnumMap, parsed.modelEnum, info);
          upsertEnumModel(globalModelEnumCache, parsed.modelEnum, info);
        }
      }
      const stepIdx = parsed.lastStepIndex !== null ? parsed.lastStepIndex + 1 : null;
      const linked = plannerByGmIdx.get(row.idx)
        || (parsed.botId ? plannerByBotId.get(parsed.botId) : null)
        || (stepIdx !== null ? plannerByStepIdx.get(stepIdx) : null);
      const resolvedStepIdx = linked?.stepIdx ?? stepIdx;
      const turn = findTurnForStep(turns, resolvedStepIdx);
      if (turn) {
        turn.callCount += 1;
        turn.outputTokens += parsed.outputTokens;
        turn.totalSec += parsed.totalSec;
      }
      const times = linked?.meta;
      const content = linked?.content;
      const timestampMs = times?.completedAtMs || times?.createdAtMs || 0;
      // On planner steps (step_type=15), fn=1 (createdAtMs) is the true request start while fn=32 tracks completion.
      const startMs = times?.createdAtMs
        || (timestampMs > 0 && parsed.totalSec > 0 ? Math.max(0, timestampMs - parsed.totalSec * 1000) : timestampMs);
      if (startMs > 0) startMsByInvIdx.set(row.idx, startMs);
      const cost = computeCallCost(
        parsed.modelId,
        parsed.modelDisplay,
        parsed.model,
        parsed.newInput,
        parsed.cachedInput,
        parsed.outputTokens,
        timestampMs || fallbackTsMs,
      );

      let thinkSec = 0;
      let toolGenSec = 0;
      const linkedToolSteps = toolStepsByGmIdx.get(row.idx) || [];
      if (linkedToolSteps.length > 0 && times?.streamStartMs > 0) {
        let firstToolCreatedMs = 0;
        for (const ts of linkedToolSteps) {
          if (ts.meta.createdAtMs > 0 && (firstToolCreatedMs === 0 || ts.meta.createdAtMs < firstToolCreatedMs)) {
            firstToolCreatedMs = ts.meta.createdAtMs;
          }
        }
        const streamEndMs = times.completedAtMs || times.endAtMs || 0;
        if (firstToolCreatedMs >= times.streamStartMs && streamEndMs >= firstToolCreatedMs) {
          thinkSec = (firstToolCreatedMs - times.streamStartMs) / 1000;
          toolGenSec = (streamEndMs - firstToolCreatedMs) / 1000;
        }
      }
      const nonThinkTokens = Math.max(1, parsed.candidateTokens || Math.max(0, parsed.outputTokens - parsed.thinkingTokens));
      const isToolStall = Boolean(
        !parsed.isBuffered
        && toolGenSec >= 4.0
        && parsed.genTps > 0
        && parsed.genTps < 22
        && (nonThinkTokens / toolGenSec) < 15
      );

      const isInherited = forkStepIndex !== null && (
        (resolvedStepIdx !== null && resolvedStepIdx <= forkStepIndex)
        || Boolean(parsed.cascadeId && ownedCascadeIds.size > 0 && !ownedCascadeIds.has(parsed.cascadeId))
      );

      const errorMessage = linked?.retryMessage || linked?.errorMessage || '';
      const errorKind: StepErrorKind | undefined = linked?.errorKind || undefined;
      const isSafetyBlocked = errorKind === 'safety_filter';
      const errorSummary = errorMessage ? clipText(cleanErrorReasonText(errorMessage), 180) : '';

      invocations.push({
        ...parsed,
        stepIdx: resolvedStepIdx,
        stepStatus: linked?.status ?? null,
        stopReason: linked?.stopReason ?? null,
        errorKind,
        isSafetyBlocked,
        retriesRemaining: linked?.retriesRemaining ?? undefined,
        errorSummary,
        errorMessage,
        turnIndex: turn ? turn.turnIndex : null,
        timestampMs,
        isInherited,
        ...cost,
        thinkSec,
        toolGenSec,
        stepToolCount: linkedToolSteps.length,
        isToolStall,
        thinkingPreview: content?.thinking || '',
        thinkingChars: content?.thinkingChars || 0,
        replyPreview: content?.reply || '',
        replyChars: content?.replyChars || 0,
        toolCalls: content?.toolCalls || [],
      });
    }

    let contextBreakdown: ReturnType<typeof parseContextBreakdown> = null;
    for (let i = gmRows.length - 1; i >= 0; i--) {
      contextBreakdown = parseContextBreakdown(gmRows[i].data);
      if (contextBreakdown) break;
    }

    const gmDataByIdx = new Map<number, Uint8Array>(gmRows.map((r) => [r.idx, r.data]));
    const invByIdx = new Map<number, any>(invocations.map((inv) => [inv.idx, inv]));
    const firstInv = invocations.length ? invocations[0] : null;
    let lastVerifiedBaseOverhead = 0;

    const compactions: any[] = [];
    for (const c of compactionRows) {
      const { meta, stepIdx, summaryPreview } = c;
      const resolved = resolveEnumModel(meta.modelEnum, localEnumMap, conversations);
      const u = meta.usage || { cachedInput: 0, newInput: 0, outputTokens: 0, thinkingTokens: 0, candidateTokens: 0 };
      const outTok = u.outputTokens || (u.thinkingTokens + u.candidateTokens);
      const summaryTok = u.candidateTokens
        || Math.max(0, outTok - (u.thinkingTokens || 0))
        || outTok
        || (summaryPreview ? Math.round(summaryPreview.length / 3.2) : 0);

      let beforeCtx = meta.gmIdx !== null ? (invByIdx.get(meta.gmIdx - 1)?.totalContext || 0) : 0;
      if (!beforeCtx) {
        for (let i = invocations.length - 1; i >= 0; i--) {
          const inv = invocations[i];
          const isBefore = (inv.stepIdx !== null && inv.stepIdx < stepIdx)
            || (meta.gmIdx !== null && inv.idx < meta.gmIdx);
          if (isBefore && inv.totalContext > 0) {
            beforeCtx = inv.totalContext;
            break;
          }
        }
      }
      if (!beforeCtx && (u.cachedInput + u.newInput) > 0) {
        beforeCtx = u.cachedInput + u.newInput;
      }

      const exactAfter = meta.gmIdx !== null ? (invByIdx.get(meta.gmIdx)?.totalContext || 0) : 0;
      let afterCtx = exactAfter;
      let afterCtxEstimated = false;

      if (exactAfter > 0) {
        if (summaryTok > 0 && exactAfter > summaryTok) {
          lastVerifiedBaseOverhead = Math.max(0, exactAfter - summaryTok);
        }
      } else if (beforeCtx > 0 || summaryTok > 0) {
        let baseOverhead = 0;
        if (lastVerifiedBaseOverhead > 0) {
          baseOverhead = lastVerifiedBaseOverhead;
        } else {
          const prevRaw = meta.gmIdx !== null ? gmDataByIdx.get(meta.gmIdx - 1) : null;
          const bd = (prevRaw ? parseContextBreakdown(prevRaw) : null) || contextBreakdown;
          if (bd && (bd.systemPrompt + bd.toolsSchema) > 0) {
            baseOverhead = bd.systemPrompt + bd.toolsSchema + (bd.sysMsg || 1000);
          } else if (firstInv && firstInv.totalContext > 0) {
            const excessFirst = Math.max(0, (firstInv.totalPromptTokens || 0) - 16_000);
            baseOverhead = Math.max(8_000, firstInv.totalContext - excessFirst);
          } else {
            baseOverhead = 21_500;
          }
        }
        let estAfter = baseOverhead + summaryTok;
        if (beforeCtx > 0 && estAfter >= beforeCtx) {
          if (summaryTok > 0 && summaryTok < beforeCtx * 0.8) {
            estAfter = Math.min(estAfter, Math.round(beforeCtx * 0.85));
          } else {
            estAfter = 0;
          }
        }
        afterCtx = estAfter;
        afterCtxEstimated = estAfter > 0;
      }

      const durationSec = meta.endAtMs > meta.createdAtMs && meta.createdAtMs > 0
        ? (meta.endAtMs - meta.createdAtMs) / 1000
        : 0;
      const timestampMs = meta.endAtMs || meta.completedAtMs || meta.createdAtMs || 0;
      const model = resolved?.model || '';
      const modelId = resolved?.modelId || '';
      const modelDisplay = resolved?.modelDisplay || '';
      const cost = computeCallCost(
        modelId,
        modelDisplay,
        model,
        u.newInput,
        u.cachedInput,
        outTok,
        timestampMs || fallbackTsMs,
      );
      const turn = findTurnForStep(turns, stepIdx);
      if (turn) {
        turn.compactCount = (turn.compactCount || 0) + 1;
        turn.outputTokens += outTok;
        turn.totalSec += durationSec;
      }
      compactions.push({
        stepIdx,
        turnIndex: turn ? turn.turnIndex : null,
        afterGmIdx: meta.gmIdx,
        timestampMs,
        durationSec,
        model,
        modelId,
        modelDisplay,
        cachedInput: u.cachedInput,
        newInput: u.newInput,
        outputTokens: outTok,
        thinkingTokens: u.thinkingTokens,
        candidateTokens: u.candidateTokens,
        beforeCtx,
        afterCtx,
        afterCtxEstimated,
        ...cost,
        summaryPreview,
      });
    }

    // Detect trailing safety-filter / error retry streak in the current turn
    const invByStepIdx = new Map<number, any>();
    for (const inv of invocations) {
      if (inv.stepIdx !== null && inv.stepIdx !== undefined) {
        invByStepIdx.set(inv.stepIdx, inv);
      }
    }

    let activeRetry: RetryContextInfo | null = null;
    {
      let blockedCount = 0;
      let retriesRemaining: number | null = null;
      let firstBlockedAtMs = 0;
      let lastBlockedAtMs = 0;
      let wastedSec = 0;
      let wastedCostUSD = 0;
      let latestMessage = '';
      let streakKind: StepErrorKind | null = null;
      const countedStepIdxs = new Set<number>();

      for (let i = stepMetaList.length - 1; i >= 0; i--) {
        const { s, meta } = stepMetaList[i];
        if (activeStepRaw && s.idx === activeStepRaw.idx) continue;
        if (s.step_type === 14 || s.step_type === 23) break;
        if (s.step_type === 17) {
          const errStep = errorStepByStepIdx.get(s.idx);
          if (!errStep || (!errStep.errorKind && errStep.retriesRemaining === null)) break;
          if (streakKind !== 'safety_filter' && errStep.errorKind) {
            streakKind = errStep.errorKind;
          }
          if (retriesRemaining === null && errStep.retriesRemaining !== null) {
            retriesRemaining = errStep.retriesRemaining;
          }
          if (!latestMessage && errStep.message) {
            latestMessage = errStep.message;
          }
          const ts = meta.completedAtMs || meta.endAtMs || meta.createdAtMs || 0;
          if (ts > 0) {
            if (!lastBlockedAtMs || ts > lastBlockedAtMs) lastBlockedAtMs = ts;
            if (!firstBlockedAtMs || ts < firstBlockedAtMs) firstBlockedAtMs = ts;
          }
          continue;
        }
        if (s.step_type === 15) {
          const pEntry = plannerByStepIdx.get(s.idx);
          const isFailed = Boolean(pEntry && (pEntry.errorKind || pEntry.status === 7));
          if (!isFailed) break;
          if (!countedStepIdxs.has(s.idx)) {
            countedStepIdxs.add(s.idx);
            blockedCount += 1;
            const inv = invByStepIdx.get(s.idx);
            if (inv) {
              wastedSec += Number(inv.totalSec || 0);
              if (inv.priced) wastedCostUSD += Number(inv.costUSD || 0);
            }
          }
          if (streakKind !== 'safety_filter' && pEntry.errorKind) {
            streakKind = pEntry.errorKind;
          }
          if (retriesRemaining === null && pEntry.retriesRemaining !== null && pEntry.retriesRemaining !== undefined) {
            retriesRemaining = pEntry.retriesRemaining;
          }
          if (!latestMessage && (pEntry.retryMessage || pEntry.errorMessage)) {
            latestMessage = pEntry.retryMessage || pEntry.errorMessage;
          }
          const startTs = meta.createdAtMs || meta.startedAtMs || 0;
          const endTs = meta.completedAtMs || meta.endAtMs || startTs;
          if (startTs > 0 && (!firstBlockedAtMs || startTs < firstBlockedAtMs)) firstBlockedAtMs = startTs;
          if (endTs > 0 && (!lastBlockedAtMs || endTs > lastBlockedAtMs)) lastBlockedAtMs = endTs;
          continue;
        }
        // Any other completed non-error step (e.g. tool call) ends the retry streak
        break;
      }

      if ((blockedCount > 0 || retriesRemaining !== null) && streakKind) {
        const effBlocked = Math.max(1, blockedCount);
        const maxRetries = retriesRemaining !== null ? effBlocked + retriesRemaining : null;
        activeRetry = {
          kind: streakKind,
          blockedCount: effBlocked,
          attemptNumber: effBlocked + 1,
          maxRetries,
          retriesRemaining,
          firstBlockedAtMs,
          lastBlockedAtMs,
          wastedSec: Number(wastedSec.toFixed(2)),
          wastedCostUSD: Number(wastedCostUSD.toFixed(5)),
          message: latestMessage,
          shortMessage: latestMessage ? clipText(cleanErrorReasonText(latestMessage), 180) : '',
        };
      }
    }

    let activeStep: any = null;
    if (activeStepRaw) {
      const resolved = resolveEnumModel(activeStepRaw.modelEnum, localEnumMap, conversations);
      const turn = findTurnForStep(turns, activeStepRaw.idx) || (turns.length ? turns[turns.length - 1] : null);
      activeStep = {
        ...activeStepRaw,
        ...(activeStepRaw.stepType === 15 && activeRetry ? { retryInfo: activeRetry } : {}),
        turnIndex: turn ? turn.turnIndex : null,
        model: resolved?.model || '',
        modelId: resolved?.modelId || '',
        modelDisplay: resolved?.modelDisplay || '',
        ...(activePriorRetryRaw
          ? {
              retryAttempt: activePriorRetryRaw.attemptCount,
              retryError: activePriorRetryRaw.error,
              retrySummary: activePriorRetryRaw.summary,
              retryCategory: activePriorRetryRaw.category,
              retryHttpStatus: activePriorRetryRaw.httpStatus,
              firstRetryAtMs: activePriorRetryRaw.firstAttemptAtMs,
            }
          : {}),
      };
    }

    let trailingRetry: TrailingRetryState | null = null;
    if (trailingRetryRaw) {
      const lastInvModel = invocations.length ? invocations[invocations.length - 1] : null;
      const resolved = resolveEnumModel(trailingRetryRaw.modelEnum, localEnumMap, conversations);
      const turn = findTurnForStep(turns, trailingRetryRaw.stepIdx) || (turns.length ? turns[turns.length - 1] : null);
      trailingRetry = {
        stepIdx: trailingRetryRaw.stepIdx,
        turnIndex: turn ? turn.turnIndex : null,
        attemptCount: trailingRetryRaw.attemptCount,
        firstAttemptAtMs: trailingRetryRaw.firstAttemptAtMs,
        lastAttemptAtMs: trailingRetryRaw.lastAttemptAtMs,
        error: trailingRetryRaw.error,
        summary: trailingRetryRaw.summary,
        category: trailingRetryRaw.category,
        httpStatus: trailingRetryRaw.httpStatus,
        model: resolved?.model || lastInvModel?.model || '',
        modelId: resolved?.modelId || lastInvModel?.modelId || '',
        modelDisplay: resolved?.modelDisplay || lastInvModel?.modelDisplay || '',
      };
    }

    // Attach per-call cache diagnostics, build in-conversation revert markers, and fork metadata
    const sortedRevertEntries = [...rawRevertCounts.entries()].sort((a, b) => a[0] - b[0]);
    const revertAfterInvIdx = new Map<number, { revStep: number; count: number; beforeInv: any; afterInv: any }>();
    const reverts: RevertEvent[] = [];

    for (const [revStep, count] of sortedRevertEntries) {
      let beforeInv: any = null;
      let afterInv: any = null;
      for (const inv of invocations) {
        if (inv.stepIdx !== null && inv.stepIdx <= revStep) {
          beforeInv = inv;
        } else if (inv.stepIdx !== null && inv.stepIdx > revStep) {
          afterInv = inv;
          break;
        }
      }
      const afterStartMs = afterInv ? (startMsByInvIdx.get(afterInv.idx) || afterInv.timestampMs) : 0;
      const idleGapSec = (beforeInv?.timestampMs && afterStartMs && afterStartMs >= beforeInv.timestampMs - 5_000)
        ? Math.max(0, Math.round((afterStartMs - beforeInv.timestampMs) / 1000))
        : null;
      const cacheHitPct = afterInv && afterInv.totalPromptTokens > 0 ? afterInv.cacheHitPct : null;
      const cacheKept = cacheHitPct !== null ? cacheHitPct >= 80 : null;
      const sessionKept = (beforeInv?.sessionId && afterInv?.sessionId)
        ? beforeInv.sessionId === afterInv.sessionId
        : null;
      const turn = findTurnForStep(turns, afterInv?.stepIdx ?? revStep);
      reverts.push({
        stepIdx: revStep,
        count,
        afterGmIdx: afterInv ? afterInv.idx : null,
        turnIndex: turn ? turn.turnIndex : null,
        timestampMs: afterInv?.timestampMs || beforeInv?.timestampMs || 0,
        idleGapSec,
        cacheHitPct,
        cacheKept,
        sessionKept,
      });
      if (afterInv) {
        revertAfterInvIdx.set(afterInv.idx, { revStep, count, beforeInv, afterInv });
      }
    }

    const computeMissExtraUSD = (inv: any, prevPromptTokens: number) => {
      const rates = resolveModelPricing(inv.modelId, inv.modelDisplay, inv.model, inv.timestampMs || fallbackTsMs);
      if (!rates) return 0;
      const uncached = Math.max(0, prevPromptTokens - (inv.cachedInput || 0));
      return Number(((uncached * Math.max(0, rates.input - rates.cached)) / 1e6).toFixed(4));
    };

    let forkInfo: ForkInfo | null = null;
    let firstOwnAfterForkIdx: number | null = null;
    if (forkStepIndex !== null) {
      const inheritedList = invocations.filter((x) => x.isInherited);
      const ownList = invocations.filter((x) => !x.isInherited);
      const lastInherited = inheritedList.length ? inheritedList[inheritedList.length - 1] : null;
      const firstOwn = ownList.find((x) => x.totalPromptTokens > 0) || ownList[0] || null;
      let coldCost = 0;
      let sysPrefixOnly = false;
      let sessionChanged = false;
      if (firstOwn && lastInherited && lastInherited.totalPromptTokens > 2_000) {
        firstOwnAfterForkIdx = firstOwn.idx;
        const retention = firstOwn.cachedInput / lastInherited.totalPromptTokens;
        sysPrefixOnly = firstOwn.cachedInput > 0 && firstOwn.cachedInput <= 20_000 && retention < 0.5;
        sessionChanged = Boolean(lastInherited.sessionId && firstOwn.sessionId && lastInherited.sessionId !== firstOwn.sessionId);
        if (retention < 0.5) {
          coldCost = computeMissExtraUSD(firstOwn, lastInherited.totalPromptTokens);
        }
      }
      forkInfo = {
        parentCascadeId: forkParentCascadeId,
        ...(forkOrigin ? { forkOrigin } : {}),
        forkStepIndex,
        ...(promotedFromCascadeId ? { promotedFromCascadeId } : {}),
        ...(promotedStepIndex !== null ? { promotedStepIndex } : {}),
        ...(promotedFromCascadeId ? { promotedSourceExisted } : {}),
        inheritedCalls: inheritedList.length,
        ownCalls: ownList.length,
        firstOwnGmIdx: firstOwn ? firstOwn.idx : null,
        firstOwnCacheHitPct: firstOwn ? firstOwn.cacheHitPct : null,
        firstOwnCachedInput: firstOwn?.cachedInput || 0,
        firstOwnTotalPrompt: firstOwn?.totalPromptTokens || 0,
        firstOwnColdCostUSD: coldCost,
        sysPrefixOnly,
        sessionChanged,
      };
    }

    for (let i = 0; i < invocations.length; i++) {
      const inv = invocations[i];
      if (inv.totalPromptTokens <= 0) continue;
      const prev = i > 0 ? invocations[i - 1] : null;
      const prevTotal = prev?.totalPromptTokens || 0;
      const currStartMs = startMsByInvIdx.get(inv.idx) || inv.timestampMs;
      const rawIdleGapSec = (prev?.timestampMs && currStartMs)
        ? (currStartMs - prev.timestampMs) / 1000
        : undefined;
      const idleGapSec = rawIdleGapSec !== undefined && rawIdleGapSec >= -5
        ? Math.max(0, Math.round(rawIdleGapSec))
        : undefined;
      const transition = prev ? classifyModelTransition(prev, inv) : { kind: 'model_switch' as const };
      const sameModel = transition.kind === 'same';
      const compactedBetween = Boolean(prev && compactions.some((cp) => (
        (cp.afterGmIdx !== null && cp.afterGmIdx > prev.idx && cp.afterGmIdx <= inv.idx)
        || (prev.stepIdx !== null && inv.stepIdx !== null && cp.stepIdx > prev.stepIdx && cp.stepIdx < inv.stepIdx)
      )));

      // 1. Side conversation first call after fork
      if (firstOwnAfterForkIdx !== null && inv.idx === firstOwnAfterForkIdx && prev && prevTotal > 2_000) {
        const retention = inv.cachedInput / prevTotal;
        if (retention < 0.5) {
          const sysPrefixOnly = inv.cachedInput > 0 && inv.cachedInput <= 20_000;
          const sessionChanged = Boolean(prev.sessionId && inv.sessionId && prev.sessionId !== inv.sessionId);
          inv.cacheDiag = {
            kind: 'side_cold',
            idleGapSec,
            prevPromptTokens: prevTotal,
            missCostUSD: computeMissExtraUSD(inv, prevTotal),
            sysPrefixOnly,
            sessionChanged,
          };
          continue;
        }
      }

      // 2. First call right after an in-conversation revert
      const revHit = revertAfterInvIdx.get(inv.idx);
      if (revHit && !compactedBetween) {
        const revPrevTotal = revHit.beforeInv?.totalPromptTokens || prevTotal;
        if (inv.cacheHitPct !== null && inv.cacheHitPct >= 80) {
          inv.cacheDiag = {
            kind: 'revert_kept',
            idleGapSec,
            prevPromptTokens: revPrevTotal,
            revertStepIdx: revHit.revStep,
          };
          continue;
        }
        if (revPrevTotal > 2_000) {
          inv.cacheDiag = {
            kind: 'revert_miss',
            idleGapSec,
            prevPromptTokens: revPrevTotal,
            missCostUSD: computeMissExtraUSD(inv, revPrevTotal),
            revertStepIdx: revHit.revStep,
          };
          continue;
        }
      }

      // 2.5. Thinking effort switch within the same model family (e.g. High -> XHigh)
      if (prev && prevTotal > 2_000 && !compactedBetween && transition.kind === 'effort_switch') {
        const retention = inv.cachedInput / prevTotal;
        if (retention < 0.5) {
          inv.cacheDiag = {
            kind: 'effort_switch',
            idleGapSec,
            prevPromptTokens: prevTotal,
            missCostUSD: computeMissExtraUSD(inv, prevTotal),
            sysPrefixOnly: inv.cachedInput > 0 && inv.cachedInput <= 20_000,
            fromEffort: transition.fromEffort,
            toEffort: transition.toEffort,
          };
        }
        continue;
      }

      if (!prev || prevTotal <= 2_000 || !sameModel || compactedBetween) continue;
      const retention = inv.cachedInput / prevTotal;
      const sessionChanged = Boolean(prev.sessionId && inv.sessionId && prev.sessionId !== inv.sessionId);

      // 3. Global system+tools prefix only (~16.9K) when history missed
      if (prevTotal > 25_000 && inv.cachedInput > 0 && inv.cachedInput <= 20_000 && retention < 0.5) {
        inv.cacheDiag = {
          kind: 'sys_prefix_only',
          idleGapSec,
          prevPromptTokens: prevTotal,
          missCostUSD: computeMissExtraUSD(inv, prevTotal),
          sysPrefixOnly: true,
          sessionChanged,
        };
        continue;
      }

      // 4. TTL expired (full miss after >= 60s idle, same model & session)
      if (inv.cachedInput === 0 && !sessionChanged && idleGapSec !== undefined && idleGapSec >= 60) {
        inv.cacheDiag = {
          kind: 'ttl_expired',
          idleGapSec,
          prevPromptTokens: prevTotal,
          missCostUSD: computeMissExtraUSD(inv, prevTotal),
        };
        continue;
      }

      // 5. Prefix-tree partial fallback (hit > 20K but dropped < 80% of prev prompt)
      if (prevTotal > 25_000 && inv.cachedInput > 20_000 && retention < 0.8) {
        inv.cacheDiag = {
          kind: 'partial_prefix',
          idleGapSec,
          prevPromptTokens: prevTotal,
          missCostUSD: computeMissExtraUSD(inv, prevTotal),
        };
        continue;
      }

      // 6. Gemini ~2,048-token implicit cache tail floor (delta ≈ -2049 on short follow-ups)
      const isGemini = /gemini|neon|helium|hydrogen|carbon|argon|flash/i.test(`${inv.modelId} ${inv.modelDisplay} ${inv.model}`);
      const deltaFromPrev = inv.cachedInput - prevTotal;
      const promptGrowth = inv.totalPromptTokens - prevTotal;
      if (
        isGemini
        && !sessionChanged
        && inv.cachedInput > 0
        && promptGrowth >= 0
        && promptGrowth < 2_050
        && deltaFromPrev <= -800
        && deltaFromPrev >= -2_200
        && inv.newInput >= 2_040
        && inv.cacheHitPct !== null
        && inv.cacheHitPct < 93
      ) {
        inv.cacheDiag = {
          kind: 'gemini_2k_floor',
          idleGapSec,
          prevPromptTokens: prevTotal,
        };
      }
    }

    const summaryInvocations = forkStepIndex !== null
      ? invocations.filter((x) => !x.isInherited)
      : invocations;
    const summaryCompactions = forkStepIndex !== null
      ? compactions.filter((c) => c.stepIdx > forkStepIndex!)
      : compactions;
    const summaryUserTurns = forkStepIndex !== null
      ? turns.filter((t) => !t.isInherited).length
      : userTurns;
    const inheritedCount = forkStepIndex !== null
      ? invocations.length - summaryInvocations.length
      : 0;

    let totalOutput = 0;
    let totalThinking = 0;
    let totalCandidate = 0;
    let totalCachedInput = 0;
    let totalNewInput = 0;
    let totalTtftSec = 0;
    let totalE2eSec = 0;
    let sustainedOutput = 0;
    let sustainedGenSec = 0;
    let totalCostUSD = 0;
    let totalSavedUSD = 0;
    let pricedCount = 0;
    let unpricedCount = 0;
    let latestCallMs = 0;
    let peakGenTps = 0;
    let latestSustained: any = null;
    let safetyBlockedCount = 0;
    let safetyWastedSec = 0;
    let safetyWastedCostUSD = 0;
    let retryCallCount = 0;
    let totalRetries = 0;
    let totalRetryWaitSec = 0;
    let failedCallCount = 0;
    let canceledCallCount = 0;

    for (const inv of summaryInvocations) {
      totalOutput += inv.outputTokens;
      totalThinking += inv.thinkingTokens;
      totalCandidate += inv.candidateTokens;
      totalCachedInput += inv.cachedInput;
      totalNewInput += inv.newInput;
      totalTtftSec += inv.ttftSec;
      totalE2eSec += inv.totalSec;
      if ((inv.retryCount || 0) > 0) {
        retryCallCount += 1;
        totalRetries += inv.retryCount;
      }
      if ((inv.retryWaitSec || 0) > 0) {
        totalRetryWaitSec += inv.retryWaitSec;
      }
      if (inv.callFailed) {
        if (inv.callCanceled) canceledCallCount += 1;
        else failedCallCount += 1;
      }
      if (inv.priced) {
        pricedCount += 1;
        totalCostUSD += inv.costUSD;
        totalSavedUSD += inv.cacheSavedUSD;
      } else {
        unpricedCount += 1;
      }
      if (inv.isSafetyBlocked) {
        safetyBlockedCount += 1;
        safetyWastedSec += inv.totalSec || 0;
        if (inv.priced) safetyWastedCostUSD += inv.costUSD || 0;
      }
      if (inv.timestampMs > latestCallMs) latestCallMs = inv.timestampMs;
      if (!inv.isBuffered && !inv.isSafetyBlocked) {
        latestSustained = inv;
        sustainedOutput += inv.outputTokens;
        sustainedGenSec += inv.genSec;
        if (inv.genTps > peakGenTps) peakGenTps = inv.genTps;
      }
    }
    for (const c of summaryCompactions) {
      if (c.priced) {
        pricedCount += 1;
        totalCostUSD += c.costUSD;
        totalSavedUSD += c.cacheSavedUSD;
      }
      if (c.timestampMs > latestCallMs) latestCallMs = c.timestampMs;
    }

    if (peakGenTps === 0 && summaryInvocations.length) {
      peakGenTps = Math.max(...summaryInvocations.map((i) => i.e2eTps));
    }
    const avgE2eTps = totalE2eSec > 0 ? totalOutput / totalE2eSec : 0;
    const avgGenTps = sustainedGenSec > 0 ? (sustainedOutput / sustainedGenSec) : avgE2eTps;

    const totalPrompt = totalCachedInput + totalNewInput;
    const avgCacheHitPct = totalPrompt > 0 ? (totalCachedInput / totalPrompt) * 100 : null;
    const totalToolSec = mergeIntervalDurationSec(toolIntervals);
    const latest = summaryInvocations.length
      ? summaryInvocations[summaryInvocations.length - 1]
      : (invocations.length ? invocations[invocations.length - 1] : null);
    const lastCompactStepIdx = compactions.length ? compactions[compactions.length - 1].stepIdx : -1;
    const trailingCutoffIdx = Math.max(latest?.stepIdx ?? -1, lastCompactStepIdx);
    let trailingPayloadBytes = 0;
    if (trailingCutoffIdx >= 0) {
      for (let i = stepMetaList.length - 1; i >= 0; i--) {
        const { s } = stepMetaList[i];
        if (s.idx <= trailingCutoffIdx) break;
        if (s.step_type === 15 || s.step_type === 23) continue;
        const pBytes = Number(s.payload_bytes || 0);
        if (pBytes > 0) trailingPayloadBytes += pBytes;
      }
    }
    if (!latestCallMs && stepMetaList.length) {
      for (let i = stepMetaList.length - 1; i >= 0; i--) {
        const m = stepMetaList[i].meta;
        const ts = m.completedAtMs || m.endAtMs || m.createdAtMs || 0;
        if (ts > 0) {
          latestCallMs = ts;
          break;
        }
      }
    }

    const currentModel = (activeStep && (activeStep.modelDisplay || activeStep.model))
      ? {
          model: activeStep.model,
          modelId: activeStep.modelId,
          modelDisplay: activeStep.modelDisplay,
          isActive: true,
          stepType: activeStep.stepType,
          toolName: activeStep.toolName,
          statusName: activeStep.statusName,
        }
      : (latest
          ? {
              model: latest.model,
              modelId: latest.modelId,
              modelDisplay: latest.modelDisplay,
              isActive: false,
              stepType: null,
              toolName: '',
            }
          : null);

    let latestTurnSafety: LatestTurnSafetySummary | null = null;
    if (latest) {
      const targetTurnIdx = latest.turnIndex;
      const turnSafetyInvs = summaryInvocations.filter((inv) => (
        inv.isSafetyBlocked && (targetTurnIdx !== null ? inv.turnIndex === targetTurnIdx : inv.idx === latest.idx)
      ));
      if (turnSafetyInvs.length > 0) {
        const lastBlocked = turnSafetyInvs[turnSafetyInvs.length - 1];
        const tWastedSec = turnSafetyInvs.reduce((acc, x) => acc + Number(x.totalSec || 0), 0);
        const tWastedCost = turnSafetyInvs.reduce((acc, x) => acc + (x.priced ? Number(x.costUSD || 0) : 0), 0);
        latestTurnSafety = {
          turnIndex: targetTurnIdx ?? null,
          blockedCount: turnSafetyInvs.length,
          wastedSec: Number(tWastedSec.toFixed(2)),
          wastedCostUSD: Number(tWastedCost.toFixed(5)),
          recovered: !latest.isSafetyBlocked,
          retriesExhausted: Boolean(latest.isSafetyBlocked && latest.retriesRemaining === 0),
          retriesRemaining: lastBlocked.retriesRemaining ?? null,
          lastBlockedAtMs: lastBlocked.timestampMs || 0,
          shortMessage: lastBlocked.errorSummary || '',
        };
      }
    }

    const mediaPayload: MediaPayloadSummary = inspectMediaPayload(
      dbPath,
      ownCascadeId || baseName,
      lastCompactStepIdx,
    );

    let planExecute: PlanExecuteInfo | null = null;
    try {
      const emRows: any[] = db.prepare('SELECT idx, data FROM executor_metadata ORDER BY idx ASC').all();
      const parsedEm: ParsedExecutorMetadata[] = [];
      for (const em of emRows) {
        if (!em?.data) continue;
        const parsed = parseExecutorMetadata(em.data);
        if (parsed) parsedEm.push(parsed);
      }
      if (parsedEm.length > 0) {
        const latestEm = parsedEm[parsedEm.length - 1];
        if (latestEm.executionModelEnum !== null) {
          const execEnum = latestEm.executionModelEnum;
          let planEnum: number | null =
            latestEm.plannerModelEnum !== null && latestEm.plannerModelEnum !== execEnum
              ? latestEm.plannerModelEnum
              : null;
          if (planEnum === null) {
            for (let i = parsedEm.length - 2; i >= 0; i--) {
              const prev = parsedEm[i];
              if (prev.executionModelEnum !== execEnum) break;
              if (prev.plannerModelEnum !== null && prev.plannerModelEnum !== execEnum) {
                planEnum = prev.plannerModelEnum;
                break;
              }
            }
          }
          const execResolved = resolveEnumModel(execEnum, localEnumMap, conversations);
          const planResolved = planEnum !== null
            ? resolveEnumModel(planEnum, localEnumMap, conversations)
            : null;
          const activeEnum = activeStep?.modelEnum ?? latestEm.plannerModelEnum ?? latest?.modelEnum ?? null;
          const activePhase: 'plan' | 'execute' = activeEnum === execEnum ? 'execute' : 'plan';
          if (execResolved) {
            planExecute = {
              planModel: planEnum !== null && planResolved
                ? {
                    modelEnum: planEnum,
                    model: planResolved.model,
                    modelId: planResolved.modelId,
                    modelDisplay: planResolved.modelDisplay,
                  }
                : null,
              executionModel: {
                modelEnum: execEnum,
                model: execResolved.model,
                modelId: execResolved.modelId,
                modelDisplay: execResolved.modelDisplay,
              },
              activePhase,
            };
          }
        }
      }
    } catch { /* executor_metadata table missing */ }

    return {
      invocations,
      latest,
      latestSustained,
      currentModel,
      planExecute,
      summary: {
        count: summaryInvocations.length,
        inheritedCount,
        userTurns: summaryUserTurns,
        totalSteps: stepRows.length,
        toolStepCount,
        totalOutput,
        totalThinking,
        totalCandidate,
        totalCachedInput,
        totalNewInput,
        avgCacheHitPct,
        avgTtftSec: summaryInvocations.length > 0 ? totalTtftSec / summaryInvocations.length : 0,
        totalModelSec: totalE2eSec,
        totalToolSec,
        avgGenTps,
        avgE2eTps,
        peakGenTps,
        totalCostUSD,
        totalSavedUSD,
        pricedCount,
        unpricedCount,
        latestCallMs,
        safetyBlockedCount,
        safetyWastedSec: Number(safetyWastedSec.toFixed(2)),
        safetyWastedCostUSD: Number(safetyWastedCostUSD.toFixed(5)),
        retryCallCount,
        totalRetries,
        totalRetryWaitSec: Number(totalRetryWaitSec.toFixed(3)),
        failedCallCount,
        canceledCallCount,
      },
      activeStep,
      activeRetry,
      latestTurnSafety,
      trailingRetry,
      pendingCompact: pendingCompactRaw
        ? {
            stepIdx: pendingCompactRaw.idx,
            createdAtMs: pendingCompactRaw.startedAtMs || pendingCompactRaw.createdAtMs || 0,
          }
        : null,
      trailingPayloadBytes,
      compactions,
      reverts,
      forkInfo,
      turns,
      contextBreakdown,
      mediaPayload,
    };
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

const telemetryCache = new Map();
const TELEMETRY_CACHE_MAX = 8;

export function getTelemetryCached(target, conversations) {
  const cacheKey = `${target.id}|${target.dbPath || ''}|${target.key}|${getLsModelCatalogVersion()}`;
  const slotKey = target.id || cacheKey;
  const hit = telemetryCache.get(slotKey);
  const promotedId = hit?.telemetry?.forkInfo?.promotedFromCascadeId || '';
  const promotedChanged = Boolean(
    promotedId
    && Array.isArray(conversations)
    && conversations.length > 0
    && Boolean(hit.telemetry.forkInfo.promotedSourceExisted) !== conversations.some((c) => c.id === promotedId),
  );
  if (hit && hit.cacheKey === cacheKey && !promotedChanged) {
    const lastCompactStepIdx = hit.telemetry?.compactions?.length
      ? hit.telemetry.compactions[hit.telemetry.compactions.length - 1].stepIdx
      : -1;
    hit.telemetry.mediaPayload = inspectMediaPayload(target.dbPath, target.id, lastCompactStepIdx);
    telemetryCache.delete(slotKey);
    telemetryCache.set(slotKey, hit);
    return hit;
  }
  const fallbackTsMs = target.dbMtimeMs || target.updatedMs || 0;
  const telemetry = readTelemetry(target.dbPath, conversations, fallbackTsMs);
  const detailIndex = {
    inv: new Map(),
    compact: new Map(),
    turn: new Map(),
  };
  for (const inv of telemetry.invocations || []) {
    detailIndex.inv.set(inv.idx, {
      thinkingPreview: inv.thinkingPreview || '',
      thinkingChars: inv.thinkingChars || 0,
      replyPreview: inv.replyPreview || '',
      replyChars: inv.replyChars || 0,
      toolCalls: inv.toolCalls || [],
      errorMessage: inv.errorMessage || '',
      errorSummary: inv.errorSummary || '',
      errorKind: inv.errorKind || null,
      stopReason: inv.stopReason ?? null,
      retriesRemaining: inv.retriesRemaining ?? null,
    });
  }
  for (const c of telemetry.compactions || []) {
    detailIndex.compact.set(c.stepIdx, {
      summaryPreview: c.summaryPreview || '',
    });
  }
  for (const t of telemetry.turns || []) {
    detailIndex.turn.set(t.turnIndex, {
      promptFull: t.promptFull || t.promptPreview || '',
    });
  }
  const entry = { cacheKey, telemetry, detailIndex };
  telemetryCache.delete(slotKey);
  telemetryCache.set(slotKey, entry);
  if (telemetryCache.size > TELEMETRY_CACHE_MAX) {
    const oldestKey = telemetryCache.keys().next().value;
    if (oldestKey) telemetryCache.delete(oldestKey);
  }
  return entry;
}

export function stripInvocationDetails(inv) {
  if (!inv) return inv;
  const { thinkingPreview, replyPreview, toolCalls, errorMessage, ...rest } = inv;
  const toolArrCount = Array.isArray(toolCalls) ? toolCalls.length : 0;
  return {
    ...rest,
    hasThinking: Boolean(thinkingPreview),
    hasReply: Boolean(replyPreview),
    hasError: Boolean(errorMessage || inv.errorKind),
    toolCount: Math.max(toolArrCount, inv.stepToolCount || 0),
  };
}

export function createEmptyTelemetry() {
  return {
    invocations: [],
    latest: null,
    latestSustained: null,
    currentModel: null,
    planExecute: null,
    summary: {
      count: 0,
      inheritedCount: 0,
      userTurns: 0,
      totalSteps: 0,
      toolStepCount: 0,
      totalOutput: 0,
      totalThinking: 0,
      totalCandidate: 0,
      totalCachedInput: 0,
      totalNewInput: 0,
      avgCacheHitPct: null,
      avgTtftSec: 0,
      totalModelSec: 0,
      totalToolSec: 0,
      avgGenTps: 0,
      avgE2eTps: 0,
      peakGenTps: 0,
      totalCostUSD: 0,
      totalSavedUSD: 0,
      pricedCount: 0,
      unpricedCount: 0,
      latestCallMs: 0,
      safetyBlockedCount: 0,
      safetyWastedSec: 0,
      safetyWastedCostUSD: 0,
      retryCallCount: 0,
      totalRetries: 0,
      totalRetryWaitSec: 0,
      failedCallCount: 0,
      canceledCallCount: 0,
    },
    activeStep: null,
    activeRetry: null,
    latestTurnSafety: null,
    trailingRetry: null,
    pendingCompact: null,
    trailingPayloadBytes: 0,
    compactions: [],
    reverts: [],
    forkInfo: null,
    turns: [],
    contextBreakdown: null,
    mediaPayload: createEmptyMediaPayload(),
  };
}

export function toLightTelemetryPayload(telemetry) {
  return {
    ...telemetry,
    invocations: (telemetry.invocations || []).map(stripInvocationDetails),
    latest: stripInvocationDetails(telemetry.latest),
    latestSustained: stripInvocationDetails(telemetry.latestSustained),
    compactions: (telemetry.compactions || []).map((c) => {
      const { summaryPreview, ...rest } = c;
      return { ...rest, hasSummary: Boolean(summaryPreview) };
    }),
    turns: (telemetry.turns || []).map((t) => {
      const { promptFull, ...rest } = t;
      return { ...rest, hasFullPrompt: Boolean(promptFull && promptFull !== t.promptPreview) };
    }),
  };
}
