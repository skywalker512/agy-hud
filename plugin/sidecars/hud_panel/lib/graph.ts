/**
 * Conversation SQLite summarization, parent/subagent/Side-Q graph assembly,
 * target conversation selection, and multi-store account spend & activity heatmap.
 *
 * Quota budget estimation & decoration live in ./quota-budget.mjs and are re-exported
 * below for backwards compatibility.
 */
import { basename, dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import {
  ACTIVE_STEP_STATUSES,
  clipText,
  KNOWN_MODEL_ENUMS,
  localDayKey,
  parseIsoMs,
  statSafe,
  SYNC_GRAPH_WARM_LIMIT,
  TERMINAL_STEP_STATUSES,
  UUID_RE,
} from './constants.ts';
import type { AppDataRoot } from './constants.ts';
import { isCascadeStatusActive } from './ls-client.ts';
import {
  buildChildHealthAlert,
  inspectMediaPayload,
  isTimeoutLikeError,
  type ChildHealthAlert,
  type MediaPayloadSummary,
} from './media-payload.ts';
import { computeCallCost, resolveModelPricing } from './pricing.ts';
import { computeBaseReferenceUSD, resolveModelFamily } from './quota-solver.ts';
import {
  CACHE_EXPIRED_MISS_MIN_GAP_SEC,
  CACHE_HIT_RETENTION_THRESHOLD,
  CACHE_MIN_PREV_PROMPT_TOKENS,
  isSameModelVariant,
} from './cache-ttl.ts';
import type { CacheGapSample, RevertCacheSample, SideColdStartSample } from './cache-ttl.ts';
import {
  iterFields,
  parseAnnotationPbtxt,
  parseApiErrorStepPayload,
  parseGenRow,
  parseParentReference,
  parseStepMetadata,
  parseUserPromptPayload,
  resolveParentLineage,
} from './protobuf.ts';
import type { ForkOrigin, ParentReference, UsageSubmsg } from './protobuf.ts';
import { loadSwarmIndex } from './swarm.ts';

export {
  attachGraphQuotaSummaries,
  attachQuotaBudgetEstimates,
  attachTelemetryQuotaPredictions,
  computeSummaryQuotaUsage,
  extractActivePoolWindows,
} from './quota-budget.ts';
export { buildSessionInfo, getConversationSwarmMeta } from './graph/session-info.ts';
export { buildAccountHistory, type DailyHeatmapDay } from './graph/account-history.ts';

const convSummaryCache = new Map();
const pendingBgSummaries = new Map();
const priorityBgIds = new Set<string>();
const failedConvBackoff = new Map<string, { key: string; retryAfterMs: number; stub?: any }>();
const FAILED_CONV_BACKOFF_MS = 30_000;
const BG_WARM_DELAY_MS = 20;
const BG_WARM_SLICE_BUDGET_MS = 12;
const BG_WARM_MAX_PER_SLICE = 4;
const BG_WARM_SEQ_BATCH = 24;
const MAX_SYNC_REL_EXPANSIONS = 6;
const MAX_SYNC_REL_BUDGET_MS = 25;
let bgSummaryWarmScheduled = false;
let bgSummaryWarmSeq = 0;
let bgWarmedSinceSeqBump = 0;
let lastKnownConvIds: Set<string> | undefined;

function isMissingSchemaError(err: any): boolean {
  const msg = String(err?.message || err || '');
  return /no such table|no such column/i.test(msg);
}

export function getBgSummaryWarmSeq() {
  return bgSummaryWarmSeq;
}

export function cleanFallbackPromptTitle(raw: string, maxLen = 96): string {
  if (!raw || typeof raw !== 'string') return '';
  let text = raw
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, ' ')
    .replace(/<\/?[A-Z_]+>/g, ' ')
    .trim();
  if (!text) return '';
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    if (/^[-*_]{3,}$/.test(line)) continue;
    line = line
      .replace(/^#+\s+/, '')
      .replace(/^[-*•>]\s+/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (line) return clipText(line, maxLen);
  }
  return '';
}

export function summarizeConversationDb(conv, existingConvIds?: Set<string>) {
  const anno = conv.annoPath ? parseAnnotationPbtxt(conv.annoPath) : { title: '', sideQuestionIds: [], sideQuestionTitles: {} };
  const parentIds = new Set<string>();
  const fallbackParentIds = new Set<string>();
  let trajectoryType = 0;
  let dbSourceCode = null;
  let subagentType = '';
  let subagentRole = '';
  let fallbackTitle = '';
  let calls = 0;
  let outputTokens = 0;
  let newInput = 0;
  let cachedInput = 0;
  let costUSD = 0;
  let savedUSD = 0;
  let pricedCount = 0;
  let unpricedCount = 0;
  let stepLatestTsMs = 0;
  let latestTsMs = 0;
  let hasActiveGenStep = false;
  let activeGenStepStartMs = 0;
  let hasActiveStep = false;
  let activeStepStartMs = 0;
  let activeStepKind: '' | 'gen' | 'compact' | 'tool' = '';
  let hasActiveBgTool = false;
  let activeBgToolStartMs = 0;
  let activeBgToolName = '';
  let latestTtftSec = 0;
  let lastCompactStepIdx = -1;
  let trailingError: {
    attemptCount: number;
    summary: string;
    category: string | null;
    rawError: string;
    lastAttemptAtMs: number;
  } | null = null;
  let resolvedSource = (conv.source && conv.source !== 'app') ? conv.source : 'app';
  const dayBuckets: Record<string, any> = Object.create(null);
  const familyUsage: Record<string, any> = Object.create(null);
  const recentCutoffMs = Date.now() - 30 * 86_400_000;
  const recentCalls: any[] = [];
  const cachePairs: CacheGapSample[] = [];
  const sideColdStarts: SideColdStartSample[] = [];
  const revertCacheEvents: RevertCacheSample[] = [];
  let inheritedCalls = 0;
  let forkOrigin: ForkOrigin | null = null;
  let forkStepIndex: number | null = null;
  let promotedFromCascadeId = '';
  let promotedStepIndex: number | null = null;
  let promotedSourceExisted = false;
  let ownedCascadeIds = new Set<string>(conv.id ? [conv.id] : []);
  let firstOwnCacheHitPct: number | null = null;
  let sideColdCostUSD = 0;
  const selfRevertStepSet = new Set<number>();

  let db;
  let dbReadFailed = false;
  try {
    db = new DatabaseSync(conv.dbPath, { readOnly: true, timeout: 1000 });
    try {
      let tm;
      try {
        tm = db.prepare('SELECT trajectory_type, source FROM trajectory_meta LIMIT 1').get();
      } catch {
        tm = db.prepare('SELECT trajectory_type FROM trajectory_meta LIMIT 1').get();
      }
      if (tm && Number.isFinite(tm.trajectory_type)) trajectoryType = tm.trajectory_type;
      if (tm && Number.isFinite(tm.source)) dbSourceCode = tm.source;
    } catch (err) {
      if (!isMissingSchemaError(err)) dbReadFailed = true;
    }

    if (resolvedSource === 'app' && dbSourceCode === 17) {
      resolvedSource = 'cli';
    }

    try {
      const prRows: any[] = db.prepare('SELECT data FROM parent_references ORDER BY idx ASC').all();
      const parsedRefs: ParentReference[] = [];
      for (const pr of prRows) {
        if (!pr?.data) continue;
        parsedRefs.push(parseParentReference(pr.data));
      }
      const dbDir = conv.dbPath ? dirname(conv.dbPath) : '';
      const doesConvExist = (id: string) => {
        if (existingConvIds) return existingConvIds.has(id);
        return dbDir ? statSafe(join(dbDir, `${id}.db`)).size > 0 : false;
      };
      const lineage = resolveParentLineage(parsedRefs, conv.id, trajectoryType, doesConvExist);
      for (const pid of lineage.orderedParentIds) parentIds.add(pid);
      for (const rs of lineage.selfRevertSteps) selfRevertStepSet.add(rs);
      forkOrigin = lineage.forkOrigin;
      forkStepIndex = lineage.forkStepIndex;
      promotedFromCascadeId = lineage.promotedFromCascadeId;
      promotedStepIndex = lineage.promotedStepIndex;
      promotedSourceExisted = lineage.promotedSourceExisted;
      ownedCascadeIds = lineage.ownedCascadeIds;
    } catch (err) {
      if (!isMissingSchemaError(err)) dbReadFailed = true;
    }

    // Fallback parent linkage for run_workflow child conversations whose parent_references table is empty:
    // trajectory_metadata_blob stores parent cascade ID at field 6 and origin tool invocation at field 12.1.{1,3.2}.
    try {
      const tmbRow: any = db.prepare('SELECT data FROM trajectory_metadata_blob LIMIT 1').get();
      if (tmbRow?.data) {
        let tmbParentId = '';
        let tmbRootId = '';
        let tmbOriginParentId = '';
        let tmbToolName = '';
        let tmbSubagentType = '';
        let tmbSubagentRole = '';
        for (const [fn, wt, val] of iterFields(tmbRow.data)) {
          if (fn === 5 && wt === 2) {
            const pid = Buffer.from(val).toString('utf8');
            if (UUID_RE.test(pid) && pid !== conv.id) tmbParentId = pid;
          } else if (fn === 6 && wt === 2) {
            const pid = Buffer.from(val).toString('utf8');
            if (UUID_RE.test(pid) && pid !== conv.id) tmbRootId = pid;
          } else if (fn === 8 && wt === 2) {
            for (const [f8, w8, v8] of iterFields(val)) {
              if (w8 !== 2) continue;
              if (f8 === 1 && v8.length > 0 && v8.length < 120) {
                tmbSubagentType = Buffer.from(v8).toString('utf8').trim();
              } else if (f8 === 2 && v8.length > 0 && v8.length < 240) {
                tmbSubagentRole = Buffer.from(v8).toString('utf8').trim();
              }
            }
          } else if (fn === 12 && wt === 2) {
            for (const [f12, w12, v12] of iterFields(val)) {
              if (f12 !== 1 || w12 !== 2) continue;
              for (const [f1, w1, v1] of iterFields(v12)) {
                if (f1 === 1 && w1 === 2) {
                  const pid = Buffer.from(v1).toString('utf8');
                  if (UUID_RE.test(pid) && pid !== conv.id) tmbOriginParentId = pid;
                } else if (f1 === 3 && w1 === 2) {
                  for (const [f3, w3, v3] of iterFields(v1)) {
                    if (f3 === 2 && w3 === 2) {
                      tmbToolName = Buffer.from(v3).toString('utf8');
                    }
                  }
                }
              }
            }
          }
        }
        if (tmbParentId) fallbackParentIds.add(tmbParentId);
        if (tmbOriginParentId) fallbackParentIds.add(tmbOriginParentId);
        if (tmbRootId) fallbackParentIds.add(tmbRootId);
        if (tmbSubagentType && !subagentType) subagentType = tmbSubagentType;
        if (tmbSubagentRole && !subagentRole) subagentRole = tmbSubagentRole;
        if (tmbToolName === 'run_workflow' && !subagentType) {
          subagentType = 'workflow';
        }
      }
    } catch (err) {
      if (!isMissingSchemaError(err)) dbReadFailed = true;
    }

    const stepTimeByGmIdx = new Map<number, number>();
    const stepTimeByBotId = new Map<string, number>();
    const stepTimeByIdx = new Map<number, number>();
    const stepStartByGmIdx = new Map<number, number>();
    const stepStartByBotId = new Map<string, number>();
    const stepStartByIdx = new Map<number, number>();
    const firstToolCreatedByGmIdx = new Map<number, number>();
    const compactionMetas: { stepIdx: number; ts: number; usage: UsageSubmsg }[] = [];
    const compactionSpans: { stepIdx: number; gmIdx: number | null; ts: number }[] = [];
    try {
      const firstPromptRow: any = db.prepare('SELECT step_payload FROM steps WHERE step_type = 14 AND step_payload IS NOT NULL ORDER BY idx ASC LIMIT 1').get();
      if (firstPromptRow?.step_payload) {
        const prompt = parseUserPromptPayload(firstPromptRow.step_payload);
        const rawPrompt = prompt?.full || prompt?.preview || '';
        if (rawPrompt) fallbackTitle = cleanFallbackPromptTitle(rawPrompt) || prompt.preview;
      }
      let stRows: any[];
      if (forkStepIndex !== null) {
        const prevPlanner: any = db.prepare(
          'SELECT idx FROM steps WHERE step_type = 15 AND idx <= ? ORDER BY idx DESC LIMIT 1'
        ).get(forkStepIndex);
        const scanFromIdx = prevPlanner && Number.isFinite(prevPlanner.idx)
          ? Math.min(prevPlanner.idx, forkStepIndex)
          : Math.max(0, forkStepIndex - 4);
        stRows = db.prepare(
          'SELECT idx, step_type, status, metadata FROM steps WHERE step_type IN (14, 15, 17, 23, 132) AND metadata IS NOT NULL AND idx >= ? ORDER BY idx ASC'
        ).all(scanFromIdx);
        const prevCompactRow: any = db.prepare(
          'SELECT MAX(idx) AS max_idx FROM steps WHERE step_type = 23 AND idx < ?'
        ).get(scanFromIdx);
        if (prevCompactRow && Number.isFinite(prevCompactRow.max_idx) && prevCompactRow.max_idx > lastCompactStepIdx) {
          lastCompactStepIdx = prevCompactRow.max_idx;
        }
      } else {
        stRows = db.prepare('SELECT idx, step_type, status, metadata FROM steps WHERE step_type IN (14, 15, 17, 23, 132) AND metadata IS NOT NULL ORDER BY idx ASC').all();
      }
      let lastPlannerGmIdx: number | null = null;
      for (const s of stRows) {
        const meta = parseStepMetadata(s.metadata);
        if (s.step_type === 17) {
          const finTs = meta.completedAtMs || meta.endAtMs || meta.createdAtMs || 0;
          if (finTs > stepLatestTsMs) stepLatestTsMs = finTs;
          continue;
        }
        if (s.step_type === 132) {
          const gm = meta.gmIdx !== null ? meta.gmIdx : lastPlannerGmIdx;
          if (gm !== null && meta.createdAtMs > 0) {
            const prev = firstToolCreatedByGmIdx.get(gm) || 0;
            if (!prev || meta.createdAtMs < prev) firstToolCreatedByGmIdx.set(gm, meta.createdAtMs);
          }
          const toolDone = TERMINAL_STEP_STATUSES.has(s.status) || meta.endAtMs > 0;
          if (!toolDone && ACTIVE_STEP_STATUSES.has(s.status)) {
            hasActiveBgTool = true;
            const bgStart = meta.startedAtMs || meta.createdAtMs || conv.updatedMs || 0;
            if (bgStart > activeBgToolStartMs) activeBgToolStartMs = bgStart;
            if (meta.toolName) activeBgToolName = meta.toolName;
          }
          continue;
        }
        if (s.step_type === 15 && meta.gmIdx !== null) {
          lastPlannerGmIdx = meta.gmIdx;
        }
        // On planner steps (step_type=15), fn=1 (createdAtMs) is the true request start while fn=32 tracks completion.
        const startTs = s.step_type === 15
          ? (meta.createdAtMs || meta.startedAtMs || 0)
          : (meta.startedAtMs || meta.createdAtMs || 0);
        const ts = meta.completedAtMs || meta.endAtMs || meta.createdAtMs || 0;
        if (startTs > 0) {
          stepStartByIdx.set(s.idx, startTs);
          if (meta.gmIdx !== null && (s.step_type === 15 || !stepStartByGmIdx.has(meta.gmIdx))) {
            stepStartByGmIdx.set(meta.gmIdx, startTs);
          }
          if (meta.botId && (s.step_type === 15 || !stepStartByBotId.has(meta.botId))) {
            stepStartByBotId.set(meta.botId, startTs);
          }
        }
        if (ts > 0) {
          if (ts > stepLatestTsMs) stepLatestTsMs = ts;
          stepTimeByIdx.set(s.idx, ts);
          if (meta.gmIdx !== null && (s.step_type === 15 || !stepTimeByGmIdx.has(meta.gmIdx))) {
            stepTimeByGmIdx.set(meta.gmIdx, ts);
          }
          if (meta.botId && (s.step_type === 15 || !stepTimeByBotId.has(meta.botId))) {
            stepTimeByBotId.set(meta.botId, ts);
          }
        }
        if (s.step_type === 23) {
          compactionSpans.push({ stepIdx: s.idx, gmIdx: meta.gmIdx, ts });
          const isDone = TERMINAL_STEP_STATUSES.has(s.status) || meta.endAtMs > 0 || meta.completedAtMs > 0;
          if (isDone) {
            if (s.idx > lastCompactStepIdx) lastCompactStepIdx = s.idx;
            if (meta.usage) {
              compactionMetas.push({ stepIdx: s.idx, ts, usage: meta.usage });
            }
          }
        }
      }
      // Inspect tail steps to see if an LLM generation / compaction / tool step is currently in-flight.
      for (let i = stRows.length - 1; i >= 0; i--) {
        const s = stRows[i];
        if (s.step_type === 17) break;
        const meta = parseStepMetadata(s.metadata);
        const isDone = s.step_type === 132
          ? (TERMINAL_STEP_STATUSES.has(s.status) || meta.endAtMs > 0)
          : (TERMINAL_STEP_STATUSES.has(s.status) || meta.endAtMs > 0 || meta.completedAtMs > 0);
        if (!isDone && (ACTIVE_STEP_STATUSES.has(s.status) || s.status > 0)) {
          const startMs = s.step_type === 15
            ? (meta.createdAtMs || meta.startedAtMs || conv.updatedMs || 0)
            : (meta.startedAtMs || meta.createdAtMs || conv.updatedMs || 0);
          hasActiveStep = true;
          activeStepStartMs = startMs;
          if (s.step_type === 23) {
            activeStepKind = 'compact';
            hasActiveGenStep = true;
            activeGenStepStartMs = startMs;
          } else if (s.step_type === 15) {
            activeStepKind = 'gen';
            hasActiveGenStep = true;
            activeGenStepStartMs = startMs;
          } else if (s.step_type === 132) {
            activeStepKind = 'tool';
          }
          break;
        }
        if (s.step_type === 14 || s.step_type === 15 || s.step_type === 23) {
          break;
        }
      }
      // Collect trailing API error / timeout steps (step_type = 17) when the conversation ended or stalled on errors.
      if (!hasActiveStep && stRows.length > 0 && stRows[stRows.length - 1].step_type === 17) {
        const trailingErrIdxs: number[] = [];
        const trailingErrTs = new Map<number, number>();
        for (let i = stRows.length - 1; i >= 0; i--) {
          const s = stRows[i];
          if (s.step_type !== 17) break;
          trailingErrIdxs.push(s.idx);
          const meta = parseStepMetadata(s.metadata);
          const ts = meta.completedAtMs || meta.endAtMs || meta.createdAtMs || 0;
          if (ts > 0) trailingErrTs.set(s.idx, ts);
        }
        if (trailingErrIdxs.length > 0) {
          trailingErrIdxs.reverse();
          const placeholders = trailingErrIdxs.map(() => '?').join(',');
          const errPayloadRows: any[] = db
            .prepare(`SELECT idx, step_payload FROM steps WHERE idx IN (${placeholders}) ORDER BY idx ASC`)
            .all(...trailingErrIdxs);
          const parsedCluster: Array<{ idx: number; attempt: number | null; summary: string; category: string | null; rawError: string; ts: number }> = [];
          for (const er of errPayloadRows) {
            const p = parseApiErrorStepPayload(er.step_payload);
            if (!p) continue;
            if (
              p.isRetryAttempt
              || isTimeoutLikeError(p.summary, p.rawError)
              || p.category === 'capacity'
              || p.category === 'rate_limit'
            ) {
              parsedCluster.push({
                idx: er.idx,
                attempt: p.attempt,
                summary: p.summary,
                category: p.category,
                rawError: p.rawError,
                ts: trailingErrTs.get(er.idx) || conv.updatedMs || 0,
              });
            }
          }
          if (parsedCluster.length > 0) {
            const lastErr = parsedCluster[parsedCluster.length - 1];
            const maxAttempt = parsedCluster.reduce((m, x) => Math.max(m, x.attempt || 0), 0);
            trailingError = {
              attemptCount: Math.max(parsedCluster.length, maxAttempt || parsedCluster.length),
              summary: lastErr.summary,
              category: lastErr.category,
              rawError: lastErr.rawError,
              lastAttemptAtMs: lastErr.ts,
            };
          }
        }
      }
    } catch (err) {
      if (!isMissingSchemaError(err)) dbReadFailed = true;
    }

    latestTsMs = stepLatestTsMs;

    const recordSpend = ({ modelId, modelDisplay, model, newIn, cachedIn, outTok, ts, genUncertainStartTs = ts, countStats, ttftSec = 0, genTps = 0, botId = '' }) => {
      const cost = computeCallCost(modelId, modelDisplay, model, newIn, cachedIn, outTok, ts);
      if (countStats) {
        calls += 1;
        outputTokens += outTok;
        newInput += newIn;
        cachedInput += cachedIn;
        if (ttftSec > 0) latestTtftSec = ttftSec;
      }
      if (cost.priced) {
        pricedCount += 1;
        costUSD += cost.costUSD;
        savedUSD += cost.cacheSavedUSD;
      } else {
        unpricedCount += 1;
      }
      const ref = computeBaseReferenceUSD(modelId, modelDisplay, model, newIn, cachedIn, outTok);
      if (ref.baseUSD > 0 && ref.poolKey !== 'other') {
        if (!familyUsage[ref.family]) {
          familyUsage[ref.family] = { poolKey: ref.poolKey, baseUSD: 0, inM: 0, caM: 0, outM: 0, calls: 0 };
        }
        const fu = familyUsage[ref.family];
        fu.baseUSD += ref.baseUSD;
        fu.inM += (newIn || 0) / 1e6;
        fu.caM += (cachedIn || 0) / 1e6;
        fu.outM += (outTok || 0) / 1e6;
        fu.calls += 1;
      }
      if (ts >= recentCutoffMs) {
        recentCalls.push({
          ts,
          genUncertainStartTs,
          source: resolvedSource,
          poolKey: ref.poolKey,
          family: ref.family,
          newInput: newIn,
          cachedInput: cachedIn,
          outputTokens: outTok,
          baseUSD: ref.baseUSD,
          costUSD: cost.costUSD,
          ...(cost.priced && cost.cacheSavedUSD > 0 ? { cacheSavedUSD: cost.cacheSavedUSD } : {}),
          priced: cost.priced,
          ...(botId ? { botId } : {}),
          ...(ttftSec > 0 ? { ttftSec } : {}),
          ...(genTps > 0 ? { genTps } : {}),
        });
      }
      const dk = localDayKey(ts);
      if (dk) {
        if (!dayBuckets[dk]) {
          dayBuckets[dk] = {
            calls: 0,
            outputTokens: 0,
            newTokens: 0,
            cachedTokens: 0,
            costUSD: 0,
            savedUSD: 0,
            pricedCount: 0,
            unpricedCount: 0,
          };
        }
        const b = dayBuckets[dk];
        if (countStats) {
          b.calls += 1;
          b.outputTokens += outTok;
        }
        b.newTokens += Math.max(0, newIn || 0) + Math.max(0, outTok || 0);
        b.cachedTokens += Math.max(0, cachedIn || 0);
        if (cost.priced) {
          b.pricedCount += 1;
          b.costUSD += cost.costUSD;
          b.savedUSD += cost.cacheSavedUSD;
        } else {
          b.unpricedCount += 1;
        }
      }
    };

    const localEnumMap = new Map();
    const resolveEnumInfo = (enumId) => (
      enumId !== null
        ? (localEnumMap.get(enumId) || KNOWN_MODEL_ENUMS.get(enumId) || null)
        : null
    );

    try {
      const gmRows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC').all();
      const sortedRevertSteps = [...selfRevertStepSet].sort((a, b) => a - b);
      let prevCacheInv: {
        idx: number;
        stepIdx: number | null;
        botId: string;
        sessionId: string;
        family: string;
        modelEnum: number | null;
        modelId: string;
        modelDisplay: string;
        model: string;
        totalPrompt: number;
        completedTs: number;
        isInherited: boolean;
      } | null = null;
      let seenFirstOwnCall = false;
      for (const row of gmRows) {
        const parsed = parseGenRow(row.idx, row.data);
        if (!parsed) continue;
        if (parsed.parentCascadeId && parsed.parentCascadeId !== conv.id) {
          parentIds.add(parsed.parentCascadeId);
        }
        if (parsed.rootCascadeId && parsed.rootCascadeId !== conv.id) {
          fallbackParentIds.add(parsed.rootCascadeId);
        }
        if (parsed.subagentType && !subagentType) subagentType = parsed.subagentType;

        if (parsed.modelEnum !== null) {
          const fb = resolveEnumInfo(parsed.modelEnum);
          if (fb) {
            if (!parsed.modelId && fb.modelId) parsed.modelId = fb.modelId;
            if (!parsed.modelDisplay && fb.modelDisplay) parsed.modelDisplay = fb.modelDisplay;
            if ((!parsed.model || parsed.model === 'Unknown Model') && fb.model) parsed.model = fb.model;
          }
          if (parsed.modelId || parsed.modelDisplay || (parsed.model && parsed.model !== 'Unknown Model')) {
            const prev = localEnumMap.get(parsed.modelEnum);
            localEnumMap.set(parsed.modelEnum, {
              model: (parsed.model && parsed.model !== 'Unknown Model' ? parsed.model : prev?.model) || '',
              modelId: parsed.modelId || prev?.modelId || '',
              modelDisplay: parsed.modelDisplay || prev?.modelDisplay || '',
            });
          }
        }

        const stepIdx = parsed.lastStepIndex !== null ? parsed.lastStepIndex + 1 : null;
        const stepStartTs = stepStartByGmIdx.get(row.idx)
          || (parsed.botId ? stepStartByBotId.get(parsed.botId) : 0)
          || (stepIdx !== null ? stepStartByIdx.get(stepIdx) : 0)
          || 0;
        const stepTs = stepTimeByGmIdx.get(row.idx)
          || (parsed.botId ? stepTimeByBotId.get(parsed.botId) : 0)
          || (stepIdx !== null ? stepTimeByIdx.get(stepIdx) : 0)
          || 0;
        if (stepTs > stepLatestTsMs) stepLatestTsMs = stepTs;
        const completedTs = stepTs || conv.dbMtimeMs || conv.updatedMs || 0;
        if (completedTs > latestTsMs) latestTsMs = completedTs;
        const firstToolMs = firstToolCreatedByGmIdx.get(row.idx) || 0;
        let genUncertainStartTs = completedTs;
        if (firstToolMs > 0 && firstToolMs < genUncertainStartTs) genUncertainStartTs = firstToolMs;
        if (stepStartTs > 0 && stepStartTs < genUncertainStartTs) genUncertainStartTs = stepStartTs;

        const currFamily = resolveModelFamily(parsed.modelId, parsed.modelDisplay, parsed.model);
        const currTotalPrompt = parsed.totalPromptTokens || (parsed.cachedInput + parsed.newInput);

        const isInherited = forkStepIndex !== null && (
          (stepIdx !== null && stepIdx <= forkStepIndex)
          || Boolean(parsed.cascadeId && !ownedCascadeIds.has(parsed.cascadeId))
        );

        if (isInherited) {
          inheritedCalls += 1;
          prevCacheInv = {
            idx: row.idx,
            stepIdx,
            botId: parsed.botId || '',
            sessionId: parsed.sessionId || '',
            family: currFamily,
            modelEnum: parsed.modelEnum,
            modelId: parsed.modelId || '',
            modelDisplay: parsed.modelDisplay || '',
            model: parsed.model || '',
            totalPrompt: currTotalPrompt,
            completedTs: stepTs || stepStartTs || 0,
            isInherited: true,
          };
          continue;
        }

        const isFirstOwnAfterFork = Boolean(forkStepIndex !== null && !seenFirstOwnCall && prevCacheInv?.isInherited);
        if (!seenFirstOwnCall && currTotalPrompt > 0) {
          seenFirstOwnCall = true;
          firstOwnCacheHitPct = parsed.cacheHitPct;
        }

        if (isFirstOwnAfterFork && prevCacheInv) {
          if (
            currFamily !== 'unknown'
            && prevCacheInv.family === currFamily
            && isSameModelVariant(prevCacheInv, parsed)
            && prevCacheInv.totalPrompt >= CACHE_MIN_PREV_PROMPT_TOKENS
            && currTotalPrompt >= prevCacheInv.totalPrompt * 0.9
          ) {
            const retention = parsed.cachedInput / prevCacheInv.totalPrompt;
            const rawGapSec = (stepStartTs > 0 && prevCacheInv.completedTs > 0)
              ? (stepStartTs - prevCacheInv.completedTs) / 1000
              : 0;
            const idleGapSec = Math.max(0, rawGapSec);
            if (retention < CACHE_HIT_RETENTION_THRESHOLD) {
              const rates = resolveModelPricing(parsed.modelId, parsed.modelDisplay, parsed.model, completedTs);
              const uncachedPrefix = Math.max(0, prevCacheInv.totalPrompt - parsed.cachedInput);
              const coldCostUSD = rates
                ? (uncachedPrefix * Math.max(0, rates.input - rates.cached)) / 1e6
                : 0;
              sideColdCostUSD += coldCostUSD;
              const sysPrefixOnly = parsed.cachedInput > 0 && parsed.cachedInput <= 20_000;
              const sessionChanged = Boolean(
                prevCacheInv.sessionId && parsed.sessionId && prevCacheInv.sessionId !== parsed.sessionId,
              );
              const scKey = parsed.botId
                ? `side:${parsed.botId}`
                : `side:${conv.id}:${row.idx}:${currTotalPrompt}`;
              sideColdStarts.push({
                key: scKey,
                family: currFamily,
                idleGapSec: Number(idleGapSec.toFixed(1)),
                prevPromptTokens: prevCacheInv.totalPrompt,
                cachedInput: parsed.cachedInput,
                totalPromptTokens: currTotalPrompt,
                sysPrefixOnly,
                sessionChanged,
                coldCostUSD: Number(coldCostUSD.toFixed(5)),
                ts: stepStartTs || completedTs,
              });
            }
          }
        } else if (
          prevCacheInv
          && !prevCacheInv.isInherited
          && prevCacheInv.completedTs > 0
          && stepStartTs > 0
          && currFamily !== 'unknown'
          && prevCacheInv.family === currFamily
          && isSameModelVariant(prevCacheInv, parsed)
          && prevCacheInv.totalPrompt >= CACHE_MIN_PREV_PROMPT_TOKENS
          && currTotalPrompt >= prevCacheInv.totalPrompt * 0.9
        ) {
          const sessionSwitched = Boolean(
            prevCacheInv.sessionId && parsed.sessionId && prevCacheInv.sessionId !== parsed.sessionId,
          );
          const compactedBetween = compactionSpans.some((cp) => (
            (cp.gmIdx !== null && cp.gmIdx > prevCacheInv!.idx && cp.gmIdx <= row.idx)
            || (prevCacheInv!.stepIdx !== null && stepIdx !== null && cp.stepIdx > prevCacheInv!.stepIdx && cp.stepIdx < stepIdx)
            || (cp.ts > prevCacheInv!.completedTs && cp.ts < stepStartTs)
          ));
          const rawGapSec = (stepStartTs - prevCacheInv.completedTs) / 1000;
          if (!compactedBetween && !sessionSwitched && rawGapSec >= -5) {
            const idleGapSec = Math.max(0, rawGapSec);
            const retention = parsed.cachedInput / prevCacheInv.totalPrompt;
            const hit = retention >= CACHE_HIT_RETENTION_THRESHOLD;
            let missCostUSD = 0;
            if (!hit && idleGapSec >= CACHE_EXPIRED_MISS_MIN_GAP_SEC) {
              const rates = resolveModelPricing(parsed.modelId, parsed.modelDisplay, parsed.model, completedTs);
              if (rates) {
                const uncachedPrefix = Math.max(0, prevCacheInv.totalPrompt - parsed.cachedInput);
                missCostUSD = (uncachedPrefix * Math.max(0, rates.input - rates.cached)) / 1e6;
              }
            }
            const pairKey = (prevCacheInv.botId && parsed.botId)
              ? `${prevCacheInv.botId}->${parsed.botId}`
              : `${currFamily}:${prevCacheInv.completedTs}:${stepStartTs}:${currTotalPrompt}`;
            cachePairs.push({
              key: pairKey,
              family: currFamily,
              idleGapSec: Number(idleGapSec.toFixed(1)),
              prevPromptTokens: prevCacheInv.totalPrompt,
              cachedInput: parsed.cachedInput,
              retention: Number(retention.toFixed(4)),
              hit,
              missCostUSD: Number(missCostUSD.toFixed(5)),
              ts: stepStartTs,
            });
          }

          // Check if an in-conversation revert occurred right between prevCacheInv and this call
          if (sortedRevertSteps.length > 0 && prevCacheInv.stepIdx !== null && stepIdx !== null && !compactedBetween) {
            const crossedRev = sortedRevertSteps.find((rs) => prevCacheInv!.stepIdx! <= rs && stepIdx > rs);
            if (crossedRev !== undefined) {
              const idleGapSec = Math.max(0, rawGapSec);
              const retention = parsed.cachedInput / prevCacheInv.totalPrompt;
              const revKey = `${conv.id}:rev:${crossedRev}`;
              revertCacheEvents.push({
                key: revKey,
                family: currFamily,
                revStep: crossedRev,
                idleGapSec: Number(idleGapSec.toFixed(1)),
                prevPromptTokens: prevCacheInv.totalPrompt,
                cachedInput: parsed.cachedInput,
                totalPromptTokens: currTotalPrompt,
                retention: Number(retention.toFixed(4)),
                hit: retention >= 0.8,
                sessionKept: !sessionSwitched,
                ts: stepStartTs || completedTs,
              });
            }
          }
        }

        prevCacheInv = {
          idx: row.idx,
          stepIdx,
          botId: parsed.botId || '',
          sessionId: parsed.sessionId || '',
          family: currFamily,
          modelEnum: parsed.modelEnum,
          modelId: parsed.modelId || '',
          modelDisplay: parsed.modelDisplay || '',
          model: parsed.model || '',
          totalPrompt: currTotalPrompt,
          completedTs: stepTs || stepStartTs || 0,
          isInherited: false,
        };

        recordSpend({
          modelId: parsed.modelId,
          modelDisplay: parsed.modelDisplay,
          model: parsed.model,
          newIn: parsed.newInput,
          cachedIn: parsed.cachedInput,
          outTok: parsed.outputTokens,
          ts: completedTs,
          genUncertainStartTs,
          countStats: true,
          ttftSec: parsed.ttftSec || 0,
          genTps: parsed.isBuffered ? 0 : (parsed.genTps || 0),
          botId: parsed.botId || '',
        });
      }
    } catch (err) {
      if (!isMissingSchemaError(err)) dbReadFailed = true;
    }

    for (const cm of compactionMetas) {
      if (forkStepIndex !== null && cm.stepIdx <= forkStepIndex) continue;
      const u = cm.usage;
      const resolved = resolveEnumInfo(u.modelEnum);
      const outTok = u.outputTokens || (u.thinkingTokens + u.candidateTokens);
      const ts = cm.ts || conv.dbMtimeMs || conv.updatedMs || 0;
      if (ts > latestTsMs) latestTsMs = ts;
      recordSpend({
        modelId: resolved?.modelId || '',
        modelDisplay: resolved?.modelDisplay || '',
        model: resolved?.model || '',
        newIn: u.newInput,
        cachedIn: u.cachedInput,
        outTok,
        ts,
        countStats: false,
      });
    }
  } catch {
    /* db unreadable / transiently locked */
    dbReadFailed = true;
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }

  const totalOwnPrompt = cachedInput + newInput;
  const ownCacheHitPct = totalOwnPrompt > 0 ? (cachedInput / totalOwnPrompt) * 100 : null;
  const mediaPayload: MediaPayloadSummary = inspectMediaPayload(conv.dbPath, conv.id, lastCompactStepIdx);
  const healthAlert: ChildHealthAlert | null = buildChildHealthAlert({
    mediaPayload,
    latestTtftSec,
    trailingError,
  });

  return {
    id: conv.id,
    source: resolvedSource,
    key: `${conv.key}|${conv.annoKey}`,
    ...(dbReadFailed ? { readFailed: true } : {}),
    updatedMs: conv.updatedMs,
    stepLatestTsMs,
    latestTsMs: latestTsMs || conv.updatedMs,
    hasActiveGenStep,
    activeGenStepStartMs,
    hasActiveStep,
    activeStepStartMs,
    activeStepKind,
    hasActiveBgTool,
    activeBgToolStartMs,
    activeBgToolName,
    title: subagentRole || anno.title || fallbackTitle || '',
    annoTitle: anno.title || '',
    subagentRole,
    sideQuestionIds: anno.sideQuestionIds,
    sideQuestionTitles: anno.sideQuestionTitles,
    trajectoryType,
    parentIds: [...parentIds, ...[...fallbackParentIds].filter((pid) => !parentIds.has(pid))],
    subagentType,
    calls,
    inheritedCalls,
    forkOrigin,
    forkStepIndex,
    promotedFromCascadeId,
    promotedStepIndex,
    promotedSourceExisted,
    ownCacheHitPct,
    firstOwnCacheHitPct,
    sideColdCostUSD: Number(sideColdCostUSD.toFixed(5)),
    outputTokens,
    newInput,
    cachedInput,
    costUSD,
    savedUSD,
    pricedCount,
    unpricedCount,
    dayBuckets,
    familyUsage,
    recentCalls,
    cachePairs,
    sideColdStarts,
    revertCacheEvents,
    latestTtftSec: Number(latestTtftSec.toFixed(2)),
    ...(mediaPayload.totalFiles > 0 ? { mediaPayload } : {}),
    ...(healthAlert ? { healthAlert } : {}),
  };
}

function pickNextPendingBgSummary(): [string, any, boolean] | null {
  for (const pid of priorityBgIds) {
    priorityBgIds.delete(pid);
    const conv = pendingBgSummaries.get(pid);
    if (conv) {
      pendingBgSummaries.delete(pid);
      return [pid, conv, true];
    }
  }
  const first = pendingBgSummaries.entries().next();
  if (first.done) return null;
  const [id, conv] = first.value;
  pendingBgSummaries.delete(id);
  return [id, conv, false];
}

function scheduleBgSummaryWarm() {
  if (bgSummaryWarmScheduled || pendingBgSummaries.size === 0) return;
  bgSummaryWarmScheduled = true;
  const step = setTimeout(() => {
    bgSummaryWarmScheduled = false;
    const sliceStart = performance.now();
    let processed = 0;
    let warmedPriority = false;
    while (processed < BG_WARM_MAX_PER_SLICE) {
      const next = pickNextPendingBgSummary();
      if (!next) break;
      const [id, conv, isPriority] = next;
      const cacheKey = `${conv.key}|${conv.annoKey}`;
      const existing = convSummaryCache.get(id);
      if (!existing || existing.key !== cacheKey) {
        const sum = summarizeConversationDb(conv, lastKnownConvIds);
        if (!sum.readFailed) {
          convSummaryCache.set(id, sum);
          failedConvBackoff.delete(id);
          bgWarmedSinceSeqBump += 1;
          if (isPriority) warmedPriority = true;
        } else {
          failedConvBackoff.set(id, { key: cacheKey, retryAfterMs: Date.now() + FAILED_CONV_BACKOFF_MS });
        }
      }
      processed += 1;
      if (performance.now() - sliceStart >= BG_WARM_SLICE_BUDGET_MS) break;
    }
    if (warmedPriority || bgWarmedSinceSeqBump >= BG_WARM_SEQ_BATCH || (pendingBgSummaries.size === 0 && bgWarmedSinceSeqBump > 0)) {
      bgSummaryWarmSeq += 1;
      bgWarmedSinceSeqBump = 0;
    }
    if (pendingBgSummaries.size > 0) {
      scheduleBgSummaryWarm();
    }
  }, BG_WARM_DELAY_MS);
  step.unref?.();
}

export function getConversationGraph(
  conversations: any[],
  optsOrRequiredId: string | {
    requiredConvId?: string;
    syncAll?: boolean;
    appDataRoots?: (string | AppDataRoot)[];
  } = '',
  syncAllArg = false,
) {
  const requiredConvId = typeof optsOrRequiredId === 'object' && optsOrRequiredId !== null
    ? String(optsOrRequiredId.requiredConvId || '')
    : String(optsOrRequiredId || '');
  const syncAll = typeof optsOrRequiredId === 'object' && optsOrRequiredId !== null
    ? Boolean(optsOrRequiredId.syncAll)
    : Boolean(syncAllArg);
  const explicitAppDataRoots = typeof optsOrRequiredId === 'object' && optsOrRequiredId !== null && Array.isArray(optsOrRequiredId.appDataRoots)
    ? optsOrRequiredId.appDataRoots
    : [];
  const summaries: any[] = [];
  const byId = new Map<string, any>();
  const convById = new Map<string, any>(conversations.map((c) => [c.id, c]));
  const existingConvIds = new Set<string>(convById.keys());
  lastKnownConvIds = existingConvIds;

  // Prune deleted conversations from in-memory caches so long-running processes stay bounded.
  if (convSummaryCache.size > conversations.length + 32) {
    for (const id of convSummaryCache.keys()) {
      if (!convById.has(id)) convSummaryCache.delete(id);
    }
    for (const id of pendingBgSummaries.keys()) {
      if (!convById.has(id)) pendingBgSummaries.delete(id);
    }
    for (const id of priorityBgIds) {
      if (!convById.has(id)) priorityBgIds.delete(id);
    }
    for (const id of failedConvBackoff.keys()) {
      if (!convById.has(id)) failedConvBackoff.delete(id);
    }
  }

  const nowMs = Date.now();
  const isBackingOff = (id: string, cacheKey: string): boolean => {
    const entry = failedConvBackoff.get(id);
    return Boolean(entry && entry.key === cacheKey && nowMs < entry.retryAfterMs);
  };
  const isSummaryFresh = (existing: any, cacheKey: string): boolean => {
    if (!existing || existing.key !== cacheKey) return false;
    if (existing.promotedFromCascadeId && Boolean(existing.promotedSourceExisted) !== existingConvIds.has(existing.promotedFromCascadeId)) {
      return false;
    }
    return true;
  };

  const ensureSynced = (conv) => {
    const cacheKey = `${conv.key}|${conv.annoKey}`;
    const existing = convSummaryCache.get(conv.id);
    if (isSummaryFresh(existing, cacheKey)) return existing;
    if (isBackingOff(conv.id, cacheKey)) {
      const backoffEntry = failedConvBackoff.get(conv.id);
      if (existing) return existing;
      if (backoffEntry?.stub) return backoffEntry.stub;
    }
    const sum = summarizeConversationDb(conv, existingConvIds);
    pendingBgSummaries.delete(conv.id);
    if (!sum.readFailed) {
      convSummaryCache.set(conv.id, sum);
      failedConvBackoff.delete(conv.id);
      return sum;
    }
    failedConvBackoff.set(conv.id, { key: cacheKey, retryAfterMs: Date.now() + FAILED_CONV_BACKOFF_MS, stub: sum });
    return existing || sum;
  };

  for (let i = 0; i < conversations.length; i++) {
    const conv = conversations[i];
    const cacheKey = `${conv.key}|${conv.annoKey}`;
    const cached = convSummaryCache.get(conv.id);
    if (isSummaryFresh(cached, cacheKey)) {
      summaries.push(cached);
      byId.set(conv.id, cached);
      continue;
    }
    if (syncAll || i < SYNC_GRAPH_WARM_LIMIT || conv.id === requiredConvId) {
      const sum = ensureSynced(conv);
      summaries.push(sum);
      byId.set(conv.id, sum);
    } else {
      if (!isBackingOff(conv.id, cacheKey)) {
        pendingBgSummaries.set(conv.id, conv);
      }
      if (cached) {
        summaries.push(cached);
        byId.set(conv.id, cached);
      }
    }
  }

  const queuePriorityBg = (conv: any) => {
    if (!conv || !conv.id) return;
    const cacheKey = `${conv.key}|${conv.annoKey}`;
    if (isBackingOff(conv.id, cacheKey)) return;
    pendingBgSummaries.set(conv.id, conv);
    priorityBgIds.add(conv.id);
  };

  let syncRelReads = 0;
  const syncRelStart = performance.now();
  const canSyncExpandRel = () =>
    syncAll || (syncRelReads < MAX_SYNC_REL_EXPANSIONS && performance.now() - syncRelStart < MAX_SYNC_REL_BUDGET_MS);

  const expandSeedIds = new Set<string>();
  if (requiredConvId) expandSeedIds.add(requiredConvId);
  for (const c of conversations.slice(0, 3)) {
    if (c?.id) expandSeedIds.add(c.id);
  }

  for (const s of [...summaries]) {
    const isSeed = syncAll || expandSeedIds.has(s.id);
    const relIds = [...(s.parentIds || []), ...(s.sideQuestionIds || [])];
    for (const relId of relIds) {
      if (byId.has(relId) || !convById.has(relId)) continue;
      const relConv = convById.get(relId);
      const relKey = `${relConv.key}|${relConv.annoKey}`;
      const relCached = convSummaryCache.get(relId);
      if (isSummaryFresh(relCached, relKey)) {
        summaries.push(relCached);
        byId.set(relId, relCached);
        continue;
      }
      if (isSeed && canSyncExpandRel()) {
        const relSum = ensureSynced(relConv);
        syncRelReads += 1;
        summaries.push(relSum);
        byId.set(relId, relSum);
      } else {
        queuePriorityBg(relConv);
        if (relCached) {
          summaries.push(relCached);
          byId.set(relId, relCached);
        }
      }
    }
  }

  // Discover native AGY Swarms across explicit roots + conversation appDataDirs
  const swarmRootDirs: (string | AppDataRoot)[] = [...explicitAppDataRoots];
  for (const conv of conversations) {
    if (conv?.appDataDir) {
      swarmRootDirs.push(conv.appDataDir);
    } else if (typeof conv?.dbPath === 'string' && conv.dbPath) {
      const parentDir = dirname(conv.dbPath);
      if (basename(parentDir) === 'conversations') {
        swarmRootDirs.push(dirname(parentDir));
      }
    }
  }
  const prioritySwarmConvIds: string[] = [];
  if (requiredConvId) prioritySwarmConvIds.push(requiredConvId);
  for (const c of conversations.slice(0, 15)) {
    if (c?.id) prioritySwarmConvIds.push(c.id);
  }
  const swarmIndex = loadSwarmIndex(
    swarmRootDirs,
    conversations.map((c) => c.id),
    prioritySwarmConvIds,
  );

  // Ensure swarm coordinator & worker DBs are synced for any discovered swarm tied to requiredConvId or recent summaries
  const ensureSwarmRelatedSynced = (coordId: string, allowSync: boolean) => {
    const swarm = swarmIndex.swarmsByCoordinator.get(coordId);
    if (!swarm) return;
    const idsToLoad = [coordId];
    for (const member of swarm.members.values()) {
      if (member.conversationId) idsToLoad.push(member.conversationId);
    }
    for (const mid of idsToLoad) {
      if (!mid || byId.has(mid) || !convById.has(mid)) continue;
      const mConv = convById.get(mid);
      const mKey = `${mConv.key}|${mConv.annoKey}`;
      const mCached = convSummaryCache.get(mid);
      if (isSummaryFresh(mCached, mKey)) {
        summaries.push(mCached);
        byId.set(mid, mCached);
        continue;
      }
      if (allowSync && canSyncExpandRel()) {
        const mSum = ensureSynced(mConv);
        syncRelReads += 1;
        summaries.push(mSum);
        byId.set(mid, mSum);
      } else {
        queuePriorityBg(mConv);
        if (mCached) {
          summaries.push(mCached);
          byId.set(mid, mCached);
        }
      }
    }
  };
  if (requiredConvId) {
    if (swarmIndex.swarmsByCoordinator.has(requiredConvId)) {
      ensureSwarmRelatedSynced(requiredConvId, true);
    } else {
      const wLookup = swarmIndex.memberLookup.get(requiredConvId);
      if (wLookup) ensureSwarmRelatedSynced(wLookup.coordinatorConvId, true);
    }
  }
  for (const s of [...summaries]) {
    const allowSync = syncAll || expandSeedIds.has(s.id);
    if (swarmIndex.swarmsByCoordinator.has(s.id)) {
      ensureSwarmRelatedSynced(s.id, allowSync);
    } else {
      const wLookup = swarmIndex.memberLookup.get(s.id);
      if (wLookup) ensureSwarmRelatedSynced(wLookup.coordinatorConvId, allowSync);
    }
  }

  if (pendingBgSummaries.size > 0) {
    scheduleBgSummaryWarm();
  }

  const parentLinks = new Map();
  const childrenByParent = new Map();
  const sqTitleOverrides = new Map();

  for (const s of summaries) {
    for (const sqId of s.sideQuestionIds || []) {
      if (!byId.has(sqId) || sqId === s.id) continue;
      if (!parentLinks.has(sqId)) parentLinks.set(sqId, { parentId: s.id, kind: 'side_question' });
      if (s.sideQuestionTitles?.[sqId]) sqTitleOverrides.set(sqId, s.sideQuestionTitles[sqId]);
    }
  }

  for (const s of summaries) {
    if (!parentLinks.has(s.id) && s.parentIds.length) {
      const validParent = s.parentIds.find((pid) => byId.has(pid) && pid !== s.id);
      if (validParent) {
        const kind = s.trajectoryType === 22
          ? 'side_question'
          : s.forkOrigin === 'promoted_side'
            ? 'promoted'
            : s.forkOrigin === 'fork'
              ? 'fork'
              : 'subagent';
        parentLinks.set(s.id, {
          parentId: validParent,
          kind,
        });
      }
    }
  }

  // Swarm reverse-lookup: link every swarm worker to its coordinator even if SQLite parent_references is missing
  for (const [workerConvId, lookup] of swarmIndex.memberLookup) {
    if (!parentLinks.has(workerConvId) && workerConvId !== lookup.coordinatorConvId) {
      parentLinks.set(workerConvId, {
        parentId: lookup.coordinatorConvId,
        kind: 'subagent',
      });
    }
  }

  for (const s of summaries) {
    const link = parentLinks.get(s.id);
    if (!link) continue;
    const swarmLookup = swarmIndex.memberLookup.get(s.id);
    if (!childrenByParent.has(link.parentId)) childrenByParent.set(link.parentId, []);
    childrenByParent.get(link.parentId).push({
      id: s.id,
      kind: link.kind,
      subagentType: s.subagentType || (swarmLookup ? 'worker' : ''),
      ...(s.subagentRole ? { subagentRole: s.subagentRole } : {}),
      title: sqTitleOverrides.get(s.id) || s.subagentRole || s.title || swarmLookup?.member.meta.taskTitle || '',
      calls: s.calls,
      inheritedCalls: s.inheritedCalls || 0,
      ownCacheHitPct: s.ownCacheHitPct ?? null,
      firstOwnCacheHitPct: s.firstOwnCacheHitPct ?? null,
      sideColdCostUSD: s.sideColdCostUSD || 0,
      outputTokens: s.outputTokens,
      costUSD: s.costUSD,
      savedUSD: s.savedUSD,
      pricedCount: s.pricedCount,
      unpricedCount: s.unpricedCount,
      updatedMs: s.updatedMs,
      latestTsMs: s.latestTsMs,
      key: s.key,
      ...(s.latestTtftSec > 0 ? { latestTtftSec: s.latestTtftSec } : {}),
      ...(s.mediaPayload ? { mediaPayload: s.mediaPayload } : {}),
      ...(s.healthAlert ? { healthAlert: s.healthAlert } : {}),
      ...(swarmLookup ? { swarm: swarmLookup.member.meta } : {}),
    });
  }

  // Ensure every swarm worker in members.json appears under its coordinator (including newly spawned 0-call workers)
  for (const swarm of swarmIndex.swarmsByCoordinator.values()) {
    if (!childrenByParent.has(swarm.coordinatorConvId)) {
      childrenByParent.set(swarm.coordinatorConvId, []);
    }
    const list = childrenByParent.get(swarm.coordinatorConvId);
    const existingIds = new Set(list.map((c) => c.id));
    for (const member of swarm.members.values()) {
      if (member.role === 'coordinator' || member.conversationId === swarm.coordinatorConvId) continue;
      const memberId = member.conversationId || `swarm:${swarm.swarmId}:${member.rosterName}`;
      if (existingIds.has(memberId)) continue;
      const sum = member.conversationId ? byId.get(member.conversationId) : null;
      const fallbackMs = parseIsoMs(member.meta.lastPostTime) || parseIsoMs(swarm.createdAt) || 0;
      list.push({
        id: memberId,
        kind: 'subagent',
        subagentType: sum?.subagentType || 'worker',
        title: (sum && (sqTitleOverrides.get(sum.id) || sum.title)) || member.meta.taskTitle || `@${member.rosterName}`,
        calls: sum?.calls || 0,
        outputTokens: sum?.outputTokens || 0,
        costUSD: sum?.costUSD || 0,
        savedUSD: sum?.savedUSD || 0,
        pricedCount: sum?.pricedCount || 0,
        unpricedCount: sum?.unpricedCount || 0,
        updatedMs: sum?.updatedMs || fallbackMs,
        latestTsMs: sum?.latestTsMs || fallbackMs,
        key: sum?.key || `swarm:${member.rosterName}:${member.state}`,
        ...(sum?.latestTtftSec > 0 ? { latestTtftSec: sum.latestTtftSec } : {}),
        ...(sum?.mediaPayload ? { mediaPayload: sum.mediaPayload } : {}),
        ...(sum?.healthAlert ? { healthAlert: sum.healthAlert } : {}),
        swarm: member.meta,
      });
      existingIds.add(memberId);
    }
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => (b.updatedMs - a.updatedMs) || String(a.swarm?.rosterName || a.id).localeCompare(String(b.swarm?.rosterName || b.id)));
  }

  const sourceCounts = { app: 0, cli: 0, ide: 0 };
  const nowForFlight = Date.now();
  let inFlightCount = 0;
  for (const conv of conversations) {
    const sum = byId.get(conv.id);
    const rawSrc = sum?.source || conv.source;
    const src = rawSrc === 'cli' || rawSrc === 'ide' ? rawSrc : 'app';
    sourceCounts[src] += 1;
    if (sum?.hasActiveGenStep && sum.activeGenStepStartMs > 0 && nowForFlight - sum.activeGenStepStartMs < 600_000) {
      inFlightCount += 1;
    }
  }

  return {
    summaries,
    byId,
    parentLinks,
    childrenByParent,
    sqTitleOverrides,
    sourceCounts,
    swarmIndex,
    inFlightCount,
    indexing: pendingBgSummaries.size > 0,
    totalDbFiles: conversations.length,
  };
}

export function conversationEffectiveMs(conv, graph, lsSummaries, nowMs = Date.now()) {
  const sum = graph?.byId?.get(conv.id);
  const lsSum = lsSummaries?.[conv.id];
  const stepMs = sum?.stepLatestTsMs || 0;
  const lsMs = parseIsoMs(lsSum?.lastModifiedTime) || parseIsoMs(lsSum?.createdTime) || 0;
  if (stepMs > 0 || lsMs > 0) {
    return Math.max(stepMs, lsMs);
  }
  const isActive = isCascadeStatusActive(lsSum?.status);
  if (isActive || (sum && sum.calls === 0 && nowMs - conv.updatedMs < 120_000)) {
    return conv.updatedMs;
  }
  return conv.dbMtimeMs || conv.updatedMs || 0;
}

export function pickTargetConversation({
  mode = 'auto',
  explicitConvId = '',
  conversations = [],
  graph = null,
  lsSummaries = null,
  prevAutoTargetId = '',
  nowMs = Date.now(),
}: {
  mode?: string;
  explicitConvId?: string;
  conversations?: any[];
  graph?: any;
  lsSummaries?: Record<string, any> | null;
  prevAutoTargetId?: string;
  nowMs?: number;
}) {
  if (mode === 'auto' && explicitConvId) {
    const matched = conversations.find((c) => c.id === explicitConvId);
    // Never fall back to an older/previous conversation when the pane explicitly
    // targets a specific (e.g. newly opened) conversation whose DB does not exist yet.
    return matched || null;
  }
  if (!conversations.length) return null;

  const metas = conversations.map((c) => {
    const sum = graph?.byId?.get(c.id);
    const link = graph?.parentLinks?.get(c.id);
    const kind = link
      ? link.kind
      : (sum?.trajectoryType === 22
          ? 'side_question'
          : sum?.forkOrigin === 'promoted_side'
            ? 'promoted'
            : sum?.forkOrigin === 'fork'
              ? 'fork'
              : 'main');
    const lsSum = lsSummaries?.[c.id];
    const isActive = isCascadeStatusActive(lsSum?.status);
    const effectiveMs = conversationEffectiveMs(c, graph, lsSummaries, nowMs);
    return { conv: c, kind, isActive, effectiveMs };
  });

  const nonSubagent = metas.filter((m) => m.kind !== 'subagent');
  const basePool = nonSubagent.length ? nonSubagent : metas;

  const mainPool = basePool.filter((m) => m.kind === 'main' || m.kind === 'fork' || m.kind === 'promoted');
  const activeSq = basePool.filter((m) => m.kind === 'side_question' && m.isActive);
  const anyMainActive = mainPool.some((m) => m.isActive);

  let pool = mainPool.length ? mainPool : basePool;
  if (activeSq.length && !anyMainActive) {
    pool = [...activeSq, ...pool];
  }

  const activePool = pool.filter((m) => m.isActive);
  if (activePool.length) {
    if (mode !== 'latest' && prevAutoTargetId) {
      const sticky = activePool.find((m) => m.conv.id === prevAutoTargetId);
      if (sticky) return sticky.conv;
    }
    activePool.sort((a, b) => (b.effectiveMs - a.effectiveMs) || (b.conv.updatedMs - a.conv.updatedMs));
    return activePool[0].conv;
  }

  pool.sort((a, b) => {
    if (b.effectiveMs !== a.effectiveMs) return b.effectiveMs - a.effectiveMs;
    if (prevAutoTargetId) {
      if (a.conv.id === prevAutoTargetId) return -1;
      if (b.conv.id === prevAutoTargetId) return 1;
    }
    return b.conv.updatedMs - a.conv.updatedMs;
  });
  return pool[0].conv;
}

