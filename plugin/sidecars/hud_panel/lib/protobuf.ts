import { readFileSync } from 'node:fs';
import {
  clipLiveStreamText,
  clipText,
  DETAIL_COMPACT_MAX,
  DETAIL_CONTENT_MAX,
  DETAIL_PROMPT_MAX,
  DETAIL_TOOL_ARGS_MAX,
  LIVE_STREAM_PREVIEW_MAX,
  UUID_RE,
} from './constants.ts';
import { resolveLimitFallback } from './pricing.ts';

export type ProtoField =
  | [fieldNum: number, wireType: 0, val: bigint]
  | [fieldNum: number, wireType: 1 | 2 | 5, val: Uint8Array];

export interface UsageSubmsg {
  modelEnum: number | null;
  newInput: number;
  cachedInput: number;
  outputTokens: number;
  thinkingTokens: number;
  candidateTokens: number;
  botId: string;
  sessionId: string;
}

export type RetryErrorCategory =
  | 'capacity'
  | 'rate_limit'
  | 'network'
  | 'canceled'
  | 'auth'
  | 'bad_request'
  | 'server'
  | 'other';

export interface RetryAttemptInfo {
  attempt: number;
  error: string;
  summary: string;
  category: RetryErrorCategory;
  httpStatus: number | null;
  retryable: boolean;
  waitSec: number;
}

export interface ParsedApiErrorStep {
  attempt: number | null;
  isRetryAttempt: boolean;
  rawError: string;
  summary: string;
  category: RetryErrorCategory;
  httpStatus: number | null;
}

export interface ParsedExecutorMetadata {
  plannerModelEnum: number | null;
  executionModelEnum: number | null;
}

export function classifyApiError(rawError: string): {
  summary: string;
  category: RetryErrorCategory;
  httpStatus: number | null;
} {
  const clean = String(rawError || '')
    .replace(/^API error\s*\(attempt\s+\d+\)\s*:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const statusMatch = /\b(?:HTTP|code|status)\s*[:=]?\s*(\d{3})\b/i.exec(clean);
  const httpStatus = statusMatch ? Number(statusMatch[1]) : null;

  if (/context canceled|canceled by user|cancelled|aborted/i.test(clean)) {
    return {
      summary: /by user/i.test(clean) ? 'Canceled by user' : 'Request canceled',
      category: 'canceled',
      httpStatus,
    };
  }
  if (httpStatus === 503 || /no capacity|overloaded|\bunavailable\b/i.test(clean)) {
    const code = httpStatus || 503;
    return {
      summary: /no capacity/i.test(clean) ? `${code} No capacity` : `${code} Unavailable`,
      category: 'capacity',
      httpStatus: code,
    };
  }
  if (httpStatus === 429 || /resource_exhausted|rate limit|too many requests|quota exceeded/i.test(clean)) {
    const code = httpStatus || 429;
    return {
      summary: `${code} Rate limit`,
      category: 'rate_limit',
      httpStatus: code,
    };
  }
  if (httpStatus === 403 || httpStatus === 401 || /permission_denied|unauthenticated/i.test(clean)) {
    const code = httpStatus || (/unauthenticated/i.test(clean) ? 401 : 403);
    return {
      summary: code === 401 ? '401 Unauthenticated' : '403 Permission denied',
      category: 'auth',
      httpStatus: code,
    };
  }
  if (httpStatus === 400 || /invalid_argument|malformed function call/i.test(clean)) {
    return {
      summary: /malformed function call/i.test(clean)
        ? 'Malformed tool call'
        : `${httpStatus || 400} Invalid argument`,
      category: 'bad_request',
      httpStatus: httpStatus || (/invalid_argument/i.test(clean) ? 400 : null),
    };
  }
  if (
    (httpStatus !== null && httpStatus >= 500)
    || /\binternal\b|deadline_exceeded|gateway timeout|bad gateway/i.test(clean)
  ) {
    return {
      summary: httpStatus ? `${httpStatus} Server error` : 'Server error',
      category: 'server',
      httpStatus,
    };
  }
  if (
    /connection reset|unexpected eof|eof|stream reading error|stream was interrupted|broken pipe|tls|dial tcp|i\/o timeout|timed out|request failed|transport error/i.test(clean)
  ) {
    if (/connection reset/i.test(clean)) {
      return { summary: 'Connection reset', category: 'network', httpStatus };
    }
    if (/unexpected eof|\beof\b/i.test(clean)) {
      return { summary: 'Stream EOF', category: 'network', httpStatus };
    }
    if (/stream was interrupted/i.test(clean)) {
      return { summary: 'Stream interrupted', category: 'network', httpStatus };
    }
    if (/stream idle timeout/i.test(clean)) {
      return { summary: 'Stream idle timeout', category: 'network', httpStatus };
    }
    if (/timeout|timed out/i.test(clean)) {
      return { summary: 'Network timeout', category: 'network', httpStatus };
    }
    return {
      summary: httpStatus ? `${httpStatus} Transport error` : 'Network error',
      category: 'network',
      httpStatus,
    };
  }
  return {
    summary: clean ? clipText(clean, 48) : 'API error',
    category: 'other',
    httpStatus,
  };
}

export interface ParentReference {
  parentTrajectoryId: string;
  stepIndex: number | null;
  parentTrajectoryType: number | null;
  isResetToStart: boolean;
  parentCascadeId: string;
}

export type ForkOrigin = 'side_question' | 'fork' | 'promoted_side';

export interface ResolvedParentLineage {
  orderedParentIds: string[];
  selfRevertSteps: number[];
  selfRevertCounts: Map<number, number>;
  forkOrigin: ForkOrigin | null;
  forkParentCascadeId: string;
  forkStepIndex: number | null;
  promotedFromCascadeId: string;
  promotedStepIndex: number | null;
  promotedSourceExisted: boolean;
  ownedCascadeIds: Set<string>;
}

export function unescapePbtxtString(raw: string): string {
  if (!raw || !raw.includes('\\')) return raw || '';
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const cp = raw.codePointAt(i);
    if (cp === undefined) break;
    const ch = String.fromCodePoint(cp);
    if (cp > 0xffff) i++;
    if (ch !== '\\' || i + 1 >= raw.length) {
      bytes.push(...Buffer.from(ch, 'utf8'));
      continue;
    }
    const next = raw[i + 1];
    if (next >= '0' && next <= '7') {
      let oct = next;
      if (i + 2 < raw.length && raw[i + 2] >= '0' && raw[i + 2] <= '7') {
        oct += raw[i + 2];
        if (i + 3 < raw.length && raw[i + 3] >= '0' && raw[i + 3] <= '7') oct += raw[i + 3];
      }
      bytes.push(parseInt(oct, 8) & 0xff);
      i += oct.length;
    } else if (next === 'n') {
      bytes.push(10);
      i++;
    } else if (next === 'r') {
      bytes.push(13);
      i++;
    } else if (next === 't') {
      bytes.push(9);
      i++;
    } else {
      bytes.push(...Buffer.from(next, 'utf8'));
      i++;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function extractPbtxtField(text: string, fieldName: string): string[] {
  const re = new RegExp(`(?:^|\\s)${fieldName}:\\s*"((?:[^"\\\\]|\\\\.)*)"`, 'g');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.push(unescapePbtxtString(m[1]));
  return out;
}

export function parseAnnotationPbtxt(annoPath: string) {
  try {
    const raw = readFileSync(annoPath, 'utf8');
    const title = extractPbtxtField(raw, 'title')[0] || '';
    const sideQuestionIds = extractPbtxtField(raw, 'side_question_cascade_ids').filter((id) => UUID_RE.test(id));
    const sideQuestionTitles: Record<string, string> = {};
    const mapRe = /side_question_titles:\s*\{\s*key:\s*"((?:[^"\\]|\\.)*)"\s*value:\s*"((?:[^"\\]|\\.)*)"\s*\}/g;
    let m: RegExpExecArray | null;
    while ((m = mapRe.exec(raw)) !== null) {
      const k = unescapePbtxtString(m[1]);
      if (UUID_RE.test(k)) sideQuestionTitles[k] = unescapePbtxtString(m[2]);
    }
    return { title, sideQuestionIds, sideQuestionTitles };
  } catch {
    return { title: '', sideQuestionIds: [] as string[], sideQuestionTitles: {} as Record<string, string> };
  }
}

export function readVarint(buf: Uint8Array, pos: number): [bigint, number] {
  let val = 0n;
  let shift = 0n;
  for (let n = 0; n < 10 && pos < buf.length; n++) {
    const b = buf[pos++];
    val |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7n;
  }
  return [val, pos];
}

export function iterFields(buf: Uint8Array): ProtoField[] {
  const fields: ProtoField[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const [key, p1] = readVarint(buf, pos);
    pos = p1;
    const fnum = Number(key >> 3n);
    const wtype = Number(key & 7n);
    if (wtype === 0) {
      const [v, p2] = readVarint(buf, pos);
      pos = p2;
      fields.push([fnum, wtype, v]);
    } else if (wtype === 2) {
      const [lenBig, p2] = readVarint(buf, pos);
      const len = Number(lenBig);
      pos = p2;
      if (len < 0 || pos + len > buf.length) break;
      fields.push([fnum, wtype, buf.subarray(pos, pos + len)]);
      pos += len;
    } else if (wtype === 1) {
      if (pos + 8 > buf.length) break;
      fields.push([fnum, wtype, buf.subarray(pos, pos + 8)]);
      pos += 8;
    } else if (wtype === 5) {
      if (pos + 4 > buf.length) break;
      fields.push([fnum, wtype, buf.subarray(pos, pos + 4)]);
      pos += 4;
    } else {
      break;
    }
  }
  return fields;
}

export function readDurationSec(buf: Uint8Array): number {
  let sec = 0;
  let nanos = 0;
  for (const [fn, wt, val] of iterFields(buf)) {
    if (wt !== 0) continue;
    const signed = Number(BigInt.asIntN(64, val as bigint));
    if (fn === 1) sec = signed;
    else if (fn === 2) nanos = signed;
  }
  return sec + nanos / 1e9;
}

export function parseUsageSubmsg(buf: Uint8Array): UsageSubmsg {
  const out: UsageSubmsg = {
    modelEnum: null,
    newInput: 0,
    cachedInput: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    candidateTokens: 0,
    botId: '',
    sessionId: '',
  };
  for (const [fn, wt, val] of iterFields(buf)) {
    if (wt === 2 && fn === 7) {
      out.botId = Buffer.from(val).toString('utf8');
      continue;
    }
    if (wt === 2 && fn === 8) {
      let k = '';
      let v = '';
      for (const [sf, sw, sv] of iterFields(val)) {
        if (sw !== 2) continue;
        if (sf === 1) k = Buffer.from(sv).toString('utf8');
        else if (sf === 2) v = Buffer.from(sv).toString('utf8');
      }
      if (k === 'sessionID' && v) out.sessionId = v;
      continue;
    }
    if (wt !== 0) continue;
    const n = Number(val);
    if (fn === 1) out.modelEnum = n > 0 ? n : null;
    else if (fn === 2) out.newInput = n;
    else if (fn === 3) out.outputTokens = n;
    else if (fn === 5) out.cachedInput = n;
    else if (fn === 9) out.thinkingTokens = n;
    else if (fn === 10) out.candidateTokens = n;
  }
  return out;
}

const PARENT_REF_MAX_VALID_STEP = 1_000_000_000n;

export function parseParentReference(buf: Uint8Array): ParentReference {
  let parentTrajectoryId = '';
  let stepIndex: number | null = null;
  let parentTrajectoryType: number | null = null;
  let isResetToStart = false;
  let parentCascadeId = '';

  for (const [fn, wt, val] of iterFields(buf)) {
    if (wt === 2 && fn === 1) {
      const s = Buffer.from(val).toString('utf8');
      if (UUID_RE.test(s)) parentTrajectoryId = s;
    } else if (wt === 0 && fn === 2) {
      if (val <= PARENT_REF_MAX_VALID_STEP) {
        stepIndex = Number(val);
      } else {
        isResetToStart = true;
      }
    } else if (wt === 0 && fn === 3) {
      parentTrajectoryType = Number(val);
    } else if (wt === 2 && fn === 6) {
      const s = Buffer.from(val).toString('utf8');
      if (UUID_RE.test(s)) parentCascadeId = s;
    }
  }

  return {
    parentTrajectoryId,
    stepIndex,
    parentTrajectoryType,
    isResetToStart,
    parentCascadeId,
  };
}

/**
 * Resolve conversation lineage from SQLite `parent_references` rows (ordered by `idx ASC`).
 *
 * Handles:
 *  - In-conversation self-reverts (`parentCascadeId === ownCascadeId`)
 *  - Side Questions (`trajectoryType === 22`)
 *  - Direct Main Forks (`trajectoryType !== 22`, last external ref has `stepIndex >= 0` & `parentTrajectoryType !== 22`)
 *  - Promoted Side Questions -> Main (`trajectoryType !== 22`, last external ref has `parentTrajectoryType === 22`):
 *    when the old Side-Q DB was deleted on promotion, its steps are absorbed as owned calls and
 *    `forkStepIndex` falls back to the surviving parent ref prior to the promoted Side-Q so zero
 *    calls are lost and zero ancestor calls are double-counted.
 *  - Legacy/synthetic subagents whose `parent_references` contain only `parentCascadeId` (no `stepIndex`).
 */
export function resolveParentLineage(
  refs: ParentReference[],
  ownCascadeId: string,
  trajectoryType: number,
  doesConvExist?: (id: string) => boolean,
): ResolvedParentLineage {
  const selfRevertCounts = new Map<number, number>();
  const externalRefs: ParentReference[] = [];
  const ownedCascadeIds = new Set<string>();
  if (ownCascadeId) ownedCascadeIds.add(ownCascadeId);

  for (const ref of refs) {
    if (!ref?.parentCascadeId) continue;
    if (ownCascadeId && ref.parentCascadeId === ownCascadeId) {
      if (ref.stepIndex !== null && ref.stepIndex >= 0) {
        selfRevertCounts.set(ref.stepIndex, (selfRevertCounts.get(ref.stepIndex) || 0) + 1);
      }
    } else {
      externalRefs.push(ref);
    }
  }

  const selfRevertSteps = [...selfRevertCounts.keys()].sort((a, b) => a - b);
  if (!externalRefs.length) {
    return {
      orderedParentIds: [],
      selfRevertSteps,
      selfRevertCounts,
      forkOrigin: null,
      forkParentCascadeId: '',
      forkStepIndex: null,
      promotedFromCascadeId: '',
      promotedStepIndex: null,
      promotedSourceExisted: false,
      ownedCascadeIds,
    };
  }

  // Most-recent external parent first so graph linkage binds to direct parent rather than root ancestor
  const orderedParentIds: string[] = [];
  const seenParents = new Set<string>();
  for (let i = externalRefs.length - 1; i >= 0; i--) {
    const pid = externalRefs[i].parentCascadeId;
    if (pid && !seenParents.has(pid)) {
      seenParents.add(pid);
      orderedParentIds.push(pid);
    }
  }

  let lastForkIdx = -1;
  for (let i = externalRefs.length - 1; i >= 0; i--) {
    if (externalRefs[i].stepIndex !== null && externalRefs[i].stepIndex! >= 0) {
      lastForkIdx = i;
      break;
    }
  }

  if (lastForkIdx < 0) {
    return {
      orderedParentIds,
      selfRevertSteps,
      selfRevertCounts,
      forkOrigin: null,
      forkParentCascadeId: '',
      forkStepIndex: null,
      promotedFromCascadeId: '',
      promotedStepIndex: null,
      promotedSourceExisted: false,
      ownedCascadeIds,
    };
  }

  const lastFork = externalRefs[lastForkIdx];
  if (trajectoryType === 22) {
    return {
      orderedParentIds,
      selfRevertSteps,
      selfRevertCounts,
      forkOrigin: 'side_question',
      forkParentCascadeId: lastFork.parentCascadeId,
      forkStepIndex: lastFork.stepIndex,
      promotedFromCascadeId: '',
      promotedStepIndex: null,
      promotedSourceExisted: false,
      ownedCascadeIds,
    };
  }

  if (lastFork.parentTrajectoryType === 22) {
    const promotedFromCascadeId = lastFork.parentCascadeId;
    const promotedStepIndex = lastFork.stepIndex;
    const promotedExists = doesConvExist ? Boolean(doesConvExist(promotedFromCascadeId)) : false;

    if (promotedExists) {
      return {
        orderedParentIds,
        selfRevertSteps,
        selfRevertCounts,
        forkOrigin: 'promoted_side',
        forkParentCascadeId: promotedFromCascadeId,
        forkStepIndex: promotedStepIndex,
        promotedFromCascadeId,
        promotedStepIndex,
        promotedSourceExisted: true,
        ownedCascadeIds,
      };
    }

    // Old Side-Q DB was deleted on promotion: absorb trailing absent Side-Q ref(s) into ownedCascadeIds
    // and anchor forkStepIndex to the immediate ancestor before the promoted Side-Q.
    let baseRef: ParentReference | null = null;
    for (let i = lastForkIdx; i >= 0; i--) {
      const r = externalRefs[i];
      if (r.parentTrajectoryType === 22 && !(doesConvExist && doesConvExist(r.parentCascadeId))) {
        ownedCascadeIds.add(r.parentCascadeId);
        continue;
      }
      if (r.stepIndex !== null && r.stepIndex >= 0) {
        baseRef = r;
        break;
      }
    }

    const forkParentCascadeId = baseRef?.parentCascadeId || promotedFromCascadeId;
    const forkStepIndex = baseRef ? baseRef.stepIndex : null;
    if (baseRef?.parentCascadeId && orderedParentIds[0] !== baseRef.parentCascadeId) {
      const idx = orderedParentIds.indexOf(baseRef.parentCascadeId);
      if (idx > 0) orderedParentIds.splice(idx, 1);
      orderedParentIds.unshift(baseRef.parentCascadeId);
    }

    return {
      orderedParentIds,
      selfRevertSteps,
      selfRevertCounts,
      forkOrigin: 'promoted_side',
      forkParentCascadeId,
      forkStepIndex,
      promotedFromCascadeId,
      promotedStepIndex,
      promotedSourceExisted: false,
      ownedCascadeIds,
    };
  }

  return {
    orderedParentIds,
    selfRevertSteps,
    selfRevertCounts,
    forkOrigin: 'fork',
    forkParentCascadeId: lastFork.parentCascadeId,
    forkStepIndex: lastFork.stepIndex,
    promotedFromCascadeId: '',
    promotedStepIndex: null,
    promotedSourceExisted: false,
    ownedCascadeIds,
  };
}

export function parseGenRow(idx: number, raw: Uint8Array) {
  const topFields = iterFields(raw);
  const f1 = topFields.find((f): f is [number, 2, Uint8Array] => f[0] === 1 && f[1] === 2);
  if (!f1) return null;
  const f5Top = topFields.find((f): f is [number, 2, Uint8Array] => f[0] === 5 && f[1] === 2);
  const topError = f5Top ? Buffer.from(f5Top[2]).toString('utf8').replace(/\s+/g, ' ').trim() : '';

  let modelEnum: number | null = null;
  let modelId = '';
  let modelDisplay = '';
  let modelEnumName = '';
  let primaryUsage: UsageSubmsg | null = null;
  let legacyUsage: UsageSubmsg | null = null;
  let ttftSec = 0;
  let genSec = 0;
  let contextReported = 0;
  let contextLimit = 0;
  let lastStepIndex: number | null = null;
  let cascadeId = '';
  let trajectoryId = '';
  let parentCascadeId = '';
  let rootCascadeId = '';
  let subagentType = '';
  const retryAttempts: RetryAttemptInfo[] = [];
  let attemptSeq = 0;
  let hasSuccessfulAttempt = false;

  for (const [fn, wt, val] of iterFields(f1[2])) {
    if (wt === 0 && fn === 3) {
      modelEnum = Number(val);
      continue;
    }
    if (wt !== 2) continue;
    if (fn === 19) modelId = Buffer.from(val).toString('utf8');
    else if (fn === 21) modelDisplay = Buffer.from(val).toString('utf8');
    else if (fn === 4) primaryUsage = parseUsageSubmsg(val);
    else if (fn === 11) ttftSec = readDurationSec(val);
    else if (fn === 12) genSec = readDurationSec(val);
    else if (fn === 9) {
      for (const [bf, bw, bv] of iterFields(val)) {
        if (bf === 10 && bw === 2) {
          for (const [cf, cw, cv] of iterFields(bv)) {
            if (cw !== 0) continue;
            if (cf === 1) contextReported = Number(cv);
            else if (cf === 4) contextLimit = Number(cv);
          }
        }
      }
    } else if (fn === 17) {
      attemptSeq += 1;
      let attUsage: UsageSubmsg | null = null;
      let attErr = '';
      let attTraceId = '';
      let attOutcome: number | null = null;
      let attWaitSec = 0;
      for (const [af, aw, av] of iterFields(val)) {
        if (aw === 2 && af === 2) attUsage = parseUsageSubmsg(av);
        else if (aw === 2 && af === 3) attErr = Buffer.from(av).toString('utf8').replace(/\s+/g, ' ').trim();
        else if (aw === 2 && af === 4) attTraceId = Buffer.from(av).toString('utf8').trim();
        else if (aw === 0 && af === 5) attOutcome = Number(av);
        else if (aw === 2 && af === 7) attWaitSec = readDurationSec(av);
      }
      if (attUsage && (attUsage.cachedInput || attUsage.newInput || attUsage.outputTokens)) {
        legacyUsage = attUsage;
        hasSuccessfulAttempt = true;
      } else if (attUsage && !legacyUsage) {
        legacyUsage = attUsage;
      }
      if (attTraceId && !attErr) {
        hasSuccessfulAttempt = true;
      }
      if (attErr) {
        const cls = classifyApiError(attErr);
        retryAttempts.push({
          attempt: attemptSeq,
          error: clipText(attErr, 280),
          summary: cls.summary,
          category: cls.category,
          httpStatus: cls.httpStatus,
          retryable: attOutcome === 1 || attWaitSec > 0,
          waitSec: attWaitSec > 0 ? Number(attWaitSec.toFixed(3)) : 0,
        });
      }
    } else if (fn === 20) {
      let k = '';
      let v = '';
      for (const [kf, kw, kv] of iterFields(val)) {
        if (kw !== 2) continue;
        if (kf === 1) k = Buffer.from(kv).toString('utf8');
        else if (kf === 2) v = Buffer.from(kv).toString('utf8');
      }
      if (k === 'last_step_index' && v !== '') {
        const parsed = Number(v);
        if (Number.isFinite(parsed)) lastStepIndex = parsed;
      } else if (k === 'model_enum' && v) {
        modelEnumName = v;
      } else if (k === 'cascade_id' && UUID_RE.test(v)) {
        cascadeId = v;
      } else if (k === 'trajectory_id' && UUID_RE.test(v)) {
        trajectoryId = v;
      } else if (k === 'parent_cascade_id' && UUID_RE.test(v)) {
        parentCascadeId = v;
      } else if (k === 'root_cascade_id' && UUID_RE.test(v)) {
        rootCascadeId = v;
      } else if (k === 'subagent_type' && v) {
        subagentType = v;
      }
    }
  }

  const u = (primaryUsage && (primaryUsage.cachedInput || primaryUsage.newInput || primaryUsage.outputTokens))
    ? primaryUsage
    : (legacyUsage || { modelEnum: null, newInput: 0, cachedInput: 0, outputTokens: 0, thinkingTokens: 0, candidateTokens: 0 });
  if (modelEnum === null && u.modelEnum) {
    modelEnum = u.modelEnum;
  }
  const outputTokens = u.outputTokens || (u.thinkingTokens + u.candidateTokens);
  const model = modelId || modelDisplay || modelEnumName || 'Unknown Model';
  const totalPromptTokens = u.cachedInput + u.newInput;
  const cacheHitPct = totalPromptTokens > 0 ? (u.cachedInput / totalPromptTokens) * 100 : null;
  const totalContext = contextReported > 0 ? contextReported : totalPromptTokens;
  const limit = contextLimit > 0 ? contextLimit : resolveLimitFallback(`${modelId} ${modelDisplay}`);
  const totalSec = ttftSec + genSec;
  const genTps = genSec > 0 ? outputTokens / genSec : 0;
  const e2eTps = totalSec > 0 ? outputTokens / totalSec : 0;
  // Flag single-packet or short (<1s) buffered burst flushes (>800 tok/s, e.g. Opus 9s TTFT + 0.76s flush)
  const isBuffered = genSec < 0.5 || (genSec < 1.0 && genTps > 800);

  const hasUsageTokens = totalPromptTokens > 0 || outputTokens > 0;
  if (!hasUsageTokens && !hasSuccessfulAttempt && topError && retryAttempts.length === 0) {
    const cls = classifyApiError(topError);
    retryAttempts.push({
      attempt: 1,
      error: clipText(topError, 280),
      summary: cls.summary,
      category: cls.category,
      httpStatus: cls.httpStatus,
      retryable: false,
      waitSec: 0,
    });
  }
  const callFailed = !hasUsageTokens && !hasSuccessfulAttempt && (retryAttempts.length > 0 || Boolean(topError));
  const lastRetryAttempt = retryAttempts.length > 0 ? retryAttempts[retryAttempts.length - 1] : null;
  const callCanceled = Boolean(
    callFailed && (lastRetryAttempt?.category === 'canceled' || /context canceled|canceled by user/i.test(topError)),
  );
  const retryCount = callFailed
    ? retryAttempts.filter((a) => a.retryable).length
    : retryAttempts.length;
  const retryWaitSec = retryAttempts.reduce((acc, a) => acc + (a.waitSec > 0 ? a.waitSec : 0), 0);
  const retryErrorSummary = lastRetryAttempt?.summary || '';
  const retryErrorCategory = lastRetryAttempt?.category || null;
  const retryHttpStatus = lastRetryAttempt?.httpStatus ?? null;

  return {
    idx,
    lastStepIndex,
    botId: (primaryUsage && primaryUsage.botId) || (legacyUsage && legacyUsage.botId) || '',
    sessionId: (primaryUsage && primaryUsage.sessionId) || (legacyUsage && legacyUsage.sessionId) || '',
    cascadeId,
    trajectoryId,
    modelEnum,
    model,
    modelId,
    modelDisplay,
    parentCascadeId,
    rootCascadeId,
    subagentType,
    newInput: u.newInput,
    cachedInput: u.cachedInput,
    totalPromptTokens,
    cacheHitPct,
    outputTokens,
    thinkingTokens: u.thinkingTokens,
    candidateTokens: u.candidateTokens,
    ttftSec,
    genSec,
    totalSec,
    isBuffered,
    genTps,
    e2eTps,
    totalContext,
    contextLimit: limit,
    contextPct: limit > 0 ? Math.min(100, (totalContext / limit) * 100) : 0,
    ...(retryCount > 0 ? { retryCount } : {}),
    ...(retryWaitSec > 0 ? { retryWaitSec: Number(retryWaitSec.toFixed(3)) } : {}),
    ...(retryErrorSummary ? { retryErrorSummary } : {}),
    ...(retryErrorCategory ? { retryErrorCategory } : {}),
    ...(retryHttpStatus !== null ? { retryHttpStatus } : {}),
    ...(callFailed ? { callFailed: true } : {}),
    ...(callCanceled ? { callCanceled: true } : {}),
    ...(retryAttempts.length > 0 ? { retryAttempts } : {}),
  };
}

function addTokenCount(map: Map<string, number>, key: string, tokens: number) {
  if (!key || !(tokens > 0)) return;
  map.set(key, (map.get(key) || 0) + tokens);
}

function mapToSortedList(map: Map<string, number>) {
  return Array.from(map.entries())
    .map(([name, tokens]) => ({ name, tokens }))
    .sort((a, b) => b.tokens - a.tokens);
}

const MCP_TOOL_NAME_RE = /^mcp[_:]/i;
const SKILL_SECTION_RE = /^(?:(?:user|workspace|project|custom|global|agent)_)?skills?$|^skill[_:]/i;
const RULE_SECTION_RE = /^(?:(?:user|workspace|project|custom|global|agent|system)_)?rules?$|^rule[_:]/i;

export function parseContextBreakdown(raw: Uint8Array) {
  const f1 = iterFields(raw).find((f): f is [number, 2, Uint8Array] => f[0] === 1 && f[1] === 2);
  if (!f1) return null;

  let treeBuf: Uint8Array | null = null;
  let contextReported = 0;
  let contextLimit = 0;
  const msgBufs: Uint8Array[] = [];

  for (const [fn, wt, val] of iterFields(f1[2])) {
    if (wt !== 2) continue;
    if (fn === 2) {
      msgBufs.push(val);
    } else if (fn === 9) {
      for (const [bf, bw, bv] of iterFields(val)) {
        if (bf === 10 && bw === 2) {
          for (const [cf, cw, cv] of iterFields(bv)) {
            if (cw === 0 && cf === 1) contextReported = Number(cv);
            else if (cw === 0 && cf === 4) contextLimit = Number(cv);
            else if (cw === 2 && cf === 3) treeBuf = cv;
          }
        }
      }
    }
  }

  if (!treeBuf) return null;

  let treeTotal = 0;
  let systemPrompt = 0;
  let toolsSchema = 0;
  let chatMessages = 0;
  let userInput = 0;
  let assistant = 0;
  let toolResults = 0;
  let checkpoint = 0;
  let sysMsg = 0;
  let otherChat = 0;

  const sysPromptMap = new Map<string, number>();
  const toolSchemaMap = new Map<string, number>();

  for (const [tf, tw, tv] of iterFields(treeBuf)) {
    if (tw === 0 && tf === 2) {
      treeTotal = Number(tv);
      continue;
    }
    if (tw !== 2 || tf !== 1) continue;

    let secName = '';
    let secTok = 0;
    const items: { name: string; tokens: number }[] = [];
    for (const [sf, sw, sv] of iterFields(tv)) {
      if (sw === 2 && sf === 1) secName = Buffer.from(sv).toString('utf8');
      else if (sw === 0 && sf === 4) secTok = Number(sv);
      else if (sw === 2 && sf === 5) {
        let itemName = '';
        let itemTok = 0;
        for (const [itf, itw, itv] of iterFields(sv)) {
          if (itw === 2 && itf === 1) itemName = Buffer.from(itv).toString('utf8');
          else if (itw === 0 && itf === 3) itemTok = Number(itv);
        }
        items.push({ name: itemName, tokens: itemTok });
      }
    }

    if (secName === 'System Prompt') {
      systemPrompt += secTok;
      for (const it of items) addTokenCount(sysPromptMap, it.name, it.tokens);
    } else if (secName === 'Tools') {
      toolsSchema += secTok;
      for (const it of items) addTokenCount(toolSchemaMap, it.name, it.tokens);
    } else {
      chatMessages += secTok;
      for (const it of items) {
        if (it.name.endsWith('USER_INPUT')) userInput += it.tokens;
        else if (it.name.endsWith('PLANNER_RESPONSE')) assistant += it.tokens;
        else if (it.name.endsWith('GENERIC')) toolResults += it.tokens;
        else if (it.name.includes('CHECKPOINT')) checkpoint += it.tokens;
        else if (it.name.includes('SYSTEM_MESSAGE')) sysMsg += it.tokens;
        else otherChat += it.tokens;
      }
    }
  }

  const callToTool = new Map<string, string>();
  const toolMsgs: { callId: string; tok: number }[] = [];
  for (const mb of msgBufs) {
    let role = 0;
    let tok = 0;
    let callId = '';
    for (const [mf, mw, mv] of iterFields(mb)) {
      if (mw === 0 && mf === 2) role = Number(mv);
      else if (mw === 0 && mf === 4) tok = Number(mv);
      else if (mw === 2 && mf === 6) {
        let cid = '';
        let tname = '';
        for (const [cf, cw, cv] of iterFields(mv)) {
          if (cw === 2 && cf === 1) cid = Buffer.from(cv).toString('utf8');
          else if (cw === 2 && cf === 2) tname = Buffer.from(cv).toString('utf8');
        }
        if (cid && tname) callToTool.set(cid, tname);
      } else if (mw === 2 && mf === 7) {
        callId = Buffer.from(mv).toString('utf8');
      }
    }
    if (role === 4 || callId) {
      toolMsgs.push({ callId, tok });
    }
  }

  const toolResultsMap = new Map<string, number>();
  let toolMsgSum = 0;
  for (const tm of toolMsgs) {
    toolMsgSum += tm.tok;
    const name = callToTool.get(tm.callId) || 'other';
    addTokenCount(toolResultsMap, name, tm.tok);
  }
  if (toolResults === 0 && toolMsgSum > 0) toolResults = toolMsgSum;

  const reportedTotal = treeTotal || contextReported || (systemPrompt + toolsSchema + chatMessages);
  if (reportedTotal <= 0) return null;

  let mcpTools = 0;
  for (const [name, tokens] of toolSchemaMap) {
    if (MCP_TOOL_NAME_RE.test(name)) mcpTools += tokens;
  }

  let skills = 0;
  let rules = 0;
  for (const [name, tokens] of sysPromptMap) {
    if (SKILL_SECTION_RE.test(name)) skills += tokens;
    else if (RULE_SECTION_RE.test(name)) rules += tokens;
  }

  return {
    reportedTotal,
    contextLimit,
    systemPrompt,
    toolsSchema,
    chatMessages,
    userInput,
    assistant,
    toolResults,
    checkpoint,
    sysMsg,
    otherChat,
    userAndOther: userInput + checkpoint + sysMsg + otherChat,
    mcpTools,
    skills,
    rules,
    checkpointTokens: checkpoint,
    systemPromptItems: mapToSortedList(sysPromptMap),
    toolSchemaItems: mapToSortedList(toolSchemaMap),
    toolResultsByTool: mapToSortedList(toolResultsMap),
  };
}

export function parseStepMetadata(metaBuf: Uint8Array) {
  let createdAtMs = 0;
  let startedAtMs = 0;
  let streamStartMs = 0;
  let completedAtMs = 0;
  let endAtMs = 0;
  let modelEnum: number | null = null;
  let toolName = '';
  let gmIdx: number | null = null;
  let botId = '';
  let usage: UsageSubmsg | null = null;

  for (const [fn, wt, val] of iterFields(metaBuf)) {
    if (wt === 0 && fn === 11) {
      modelEnum = Number(val);
      continue;
    }
    if (wt !== 2) continue;
    if (fn === 1) createdAtMs = readDurationSec(val) * 1000;
    else if (fn === 6) streamStartMs = readDurationSec(val) * 1000;
    else if (fn === 7) completedAtMs = readDurationSec(val) * 1000;
    else if (fn === 8) endAtMs = readDurationSec(val) * 1000;
    else if (fn === 32) startedAtMs = readDurationSec(val) * 1000;
    else if (fn === 4) {
      for (const [sf, sw, sv] of iterFields(val)) {
        if (sf === 2 && sw === 2 && sv.length > 0 && sv.length <= 80) {
          const text = Buffer.from(sv).toString('utf8');
          if (/^[\x20-\x7e]+$/.test(text)) toolName = text;
        }
      }
    } else if (fn === 9) {
      usage = parseUsageSubmsg(val);
      if (usage.botId) botId = usage.botId;
    } else if (fn === 20) {
      for (const [sf, sw, sv] of iterFields(val)) {
        if (sf === 3 && sw === 0) gmIdx = Number(sv);
      }
    }
  }
  if (!createdAtMs && startedAtMs) {
    createdAtMs = startedAtMs;
  }
  if (modelEnum === null && usage?.modelEnum) {
    modelEnum = usage.modelEnum;
  }
  return {
    createdAtMs,
    startedAtMs,
    streamStartMs,
    completedAtMs,
    endAtMs,
    modelEnum,
    toolName,
    gmIdx,
    botId,
    usage,
  };
}

export function isCompactPromptText(text) {
  return /^\s*\/compact(?:\s|$)/i.test(String(text || ''));
}

export function parseUserPromptPayload(payloadBuf: Uint8Array | null | undefined) {
  if (!payloadBuf) return { preview: '', full: '', isCompact: false };
  const f19 = iterFields(payloadBuf).find((f): f is [number, 2, Uint8Array] => f[0] === 19 && f[1] === 2);
  if (!f19) return { preview: '', full: '', isCompact: false };
  let text = '';
  let itemText = '';
  let hasCompactCmdItem = false;

  for (const [fn, wt, val] of iterFields(f19[2])) {
    if (wt !== 2) continue;
    if (fn === 2 && !text) {
      text = Buffer.from(val).toString('utf8');
    } else if (fn === 3) {
      for (const [sf, sw, sv] of iterFields(val)) {
        if (sw !== 2) continue;
        if (sf === 1 && !itemText) {
          itemText = Buffer.from(sv).toString('utf8');
        } else if (sf === 2) {
          const subStr = Buffer.from(sv).toString('utf8');
          if (subStr.includes('collapse_all') || /(?:^|[\x00-\x1f])compact(?:$|[\x00-\x1f])/i.test(subStr)) {
            hasCompactCmdItem = true;
          }
        }
      }
    }
  }

  const finalText = text || itemText;
  const isCompact = hasCompactCmdItem || isCompactPromptText(finalText);
  const singleLine = finalText.replace(/\s+/g, ' ').trim() || (isCompact ? '/compact' : '');
  return {
    preview: clipText(singleLine, 44),
    full: clipText(finalText || singleLine, DETAIL_PROMPT_MAX),
    isCompact,
  };
}

export type StepErrorKind = 'safety_filter' | 'error';

export function cleanErrorReasonText(raw: string): string {
  return String(raw || '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractRetriesRemaining(text: string): number | null {
  const m = String(text || '').match(/Retries\s+remaining:\s*(\d+)/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function classifyStepError(
  errorMessage: string,
  stopReason: number | null | undefined,
  status?: number,
): StepErrorKind | null {
  const msg = String(errorMessage || '');
  if (
    stopReason === 11
    || /content safety filter|prohibited use policy|blocked by .*safety/i.test(msg)
  ) {
    return 'safety_filter';
  }
  if (status === 7 || msg.trim().length > 0) {
    return 'error';
  }
  return null;
}

export function parseStepTopError(payloadBuf: Uint8Array | null | undefined): string {
  if (!payloadBuf) return '';
  const f31 = iterFields(payloadBuf).find((f): f is [number, 2, Uint8Array] => f[0] === 31 && f[1] === 2);
  if (!f31) return '';
  for (const [sf, sw, sv] of iterFields(f31[2])) {
    if (sf === 2 && sw === 2 && sv.length > 0) {
      return clipText(Buffer.from(sv).toString('utf8').trim(), 2_000);
    }
  }
  return '';
}

export function parseErrorStepPayload(payloadBuf: Uint8Array | null | undefined) {
  if (!payloadBuf) return null;
  const topFields = iterFields(payloadBuf);
  let message = '';
  let shouldRetry = false;

  const f24 = topFields.find((f): f is [number, 2, Uint8Array] => f[0] === 24 && f[1] === 2);
  if (f24) {
    for (const [fn, wt, val] of iterFields(f24[2])) {
      if (fn === 3 && wt === 2) {
        for (const [sf, sw, sv] of iterFields(val)) {
          if (sf === 2 && sw === 2 && sv.length > 0) {
            message = Buffer.from(sv).toString('utf8').trim();
          }
        }
      } else if (fn === 4 && wt === 0) {
        shouldRetry = Number(val) === 1;
      }
    }
  }
  if (!message) {
    message = parseStepTopError(payloadBuf);
  }
  if (!message) return null;

  const clipped = clipText(message, 2_000);
  const retriesRemaining = extractRetriesRemaining(clipped);
  const errorKind = classifyStepError(clipped, null, undefined);
  return {
    message: clipped,
    shortMessage: clipText(cleanErrorReasonText(clipped), 180),
    retriesRemaining,
    shouldRetry,
    errorKind,
  };
}

export function parsePlannerPayload(payloadBuf: Uint8Array | null | undefined, liveMode = false) {
  if (!payloadBuf) return null;
  const topFields = iterFields(payloadBuf);
  const f20 = topFields.find((f): f is [number, 2, Uint8Array] => f[0] === 20 && f[1] === 2);
  const f31 = topFields.find((f): f is [number, 2, Uint8Array] => f[0] === 31 && f[1] === 2);
  if (!f20 && !f31) return null;

  let thinking = '';
  let reply = '';
  let replyAlt = '';
  let stopReason: number | null = null;
  let errorMessage = '';
  const toolCalls: { name: string; args: string }[] = [];

  if (f20) {
    for (const [fn, wt, val] of iterFields(f20[2])) {
      if (wt === 0 && fn === 12) {
        stopReason = Number(val);
        continue;
      }
      if (wt !== 2) continue;
      if (fn === 3) thinking = Buffer.from(val).toString('utf8');
      else if (fn === 1) reply = Buffer.from(val).toString('utf8');
      else if (fn === 8) replyAlt = Buffer.from(val).toString('utf8');
      else if (fn === 7) {
        let name = '';
        let args = '';
        for (const [tf, tw, tv] of iterFields(val)) {
          if (tw !== 2) continue;
          if (tf === 2) name = Buffer.from(tv).toString('utf8');
          else if (tf === 3) args = Buffer.from(tv).toString('utf8');
        }
        if (name) toolCalls.push({ name, args: clipText(args, DETAIL_TOOL_ARGS_MAX) });
      }
    }
  }

  if (f31) {
    for (const [sf, sw, sv] of iterFields(f31[2])) {
      if (sf === 2 && sw === 2 && sv.length > 0) {
        errorMessage = clipText(Buffer.from(sv).toString('utf8').trim(), 2_000);
      }
    }
  }

  const rawReply = reply || replyAlt;
  if (liveMode) {
    const tLive = clipLiveStreamText(thinking, LIVE_STREAM_PREVIEW_MAX);
    const rLive = clipLiveStreamText(rawReply, LIVE_STREAM_PREVIEW_MAX);
    return {
      thinking: tLive.text,
      thinkingChars: tLive.totalChars,
      thinkingTruncated: tLive.truncatedHead,
      reply: rLive.text,
      replyChars: rLive.totalChars,
      replyTruncated: rLive.truncatedHead,
      toolCalls,
      stopReason,
      errorMessage,
    };
  }

  const cleanThinking = thinking.trim();
  const cleanReply = rawReply.trim();
  return {
    thinking: clipText(cleanThinking, DETAIL_CONTENT_MAX),
    thinkingChars: cleanThinking.length,
    reply: clipText(cleanReply, DETAIL_CONTENT_MAX),
    replyChars: cleanReply.length,
    toolCalls,
    stopReason,
    errorMessage,
  };
}

export function parseCompactPayload(payloadBuf: Uint8Array | null | undefined): string {
  if (!payloadBuf) return '';
  const f30 = iterFields(payloadBuf).find((f): f is [number, 2, Uint8Array] => f[0] === 30 && f[1] === 2);
  if (!f30) return '';
  const f5 = iterFields(f30[2]).find((f): f is [number, 2, Uint8Array] => f[0] === 5 && f[1] === 2);
  if (!f5) return '';
  return clipText(Buffer.from(f5[2]).toString('utf8'), DETAIL_COMPACT_MAX);
}

export function parseApiErrorStepPayload(payloadBuf: Uint8Array | null | undefined): ParsedApiErrorStep | null {
  if (!payloadBuf) return null;
  const f24 = iterFields(payloadBuf).find((f): f is [number, 2, Uint8Array] => f[0] === 24 && f[1] === 2);
  if (!f24) return null;
  let message = '';
  for (const [, wt, val] of iterFields(f24[2])) {
    if (wt !== 2) continue;
    for (const [ifn, iwt, ival] of iterFields(val)) {
      if (iwt === 2 && (ifn === 2 || ifn === 1)) {
        const str = Buffer.from(ival).toString('utf8').replace(/\s+/g, ' ').trim();
        if (str.length > message.length) message = str;
      }
    }
  }
  if (!message) return null;
  const m = /^API error\s*\(attempt\s+(\d+)\)\s*:\s*/i.exec(message);
  const attempt = m ? Number(m[1]) : null;
  const isRetryAttempt = Boolean(m && attempt !== null && Number.isFinite(attempt) && attempt >= 1);
  const cls = classifyApiError(message);
  return {
    attempt,
    isRetryAttempt,
    rawError: clipText(message, 280),
    summary: cls.summary,
    category: cls.category,
    httpStatus: cls.httpStatus,
  };
}

/**
 * Parse a SQLite `executor_metadata.data` protobuf blob to extract the configured
 * planner model enum (`f17.1.1`) and optional Plan/Execute execution model enum
 * (`f17.1.60.1`, `PlanExecuteConfig.execution_model`).
 */
export function parseExecutorMetadata(raw: Uint8Array | null | undefined): ParsedExecutorMetadata | null {
  if (!raw || !raw.length) return null;
  const f17 = iterFields(raw).find((f): f is [number, 2, Uint8Array] => f[0] === 17 && f[1] === 2);
  if (!f17) return null;
  const f17_1 = iterFields(f17[2]).find((f): f is [number, 2, Uint8Array] => f[0] === 1 && f[1] === 2);
  if (!f17_1) return null;

  let plannerModelEnum: number | null = null;
  let executionModelEnum: number | null = null;
  for (const [fn, wt, val] of iterFields(f17_1[2])) {
    if (fn === 1 && wt === 0) {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) plannerModelEnum = n;
    } else if (fn === 60 && wt === 2) {
      for (const [sf, sw, sv] of iterFields(val)) {
        if (sf === 1 && sw === 0) {
          const n = Number(sv);
          if (Number.isFinite(n) && n > 0) executionModelEnum = n;
        }
      }
    }
  }
  if (plannerModelEnum === null && executionModelEnum === null) return null;
  return { plannerModelEnum, executionModelEnum };
}
