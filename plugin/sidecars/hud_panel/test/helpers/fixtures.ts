/**
 * Shared protobuf & SQLite fixture builders for AGY-HUD sidecar tests.
 */
import { DatabaseSync } from 'node:sqlite';

export function encodeVarint(value: number | bigint): Buffer {
  let n = BigInt(value);
  const bytes: number[] = [];
  while (n >= 0x80n) {
    bytes.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  bytes.push(Number(n));
  return Buffer.from(bytes);
}

export function vField(fieldNum: number, value: number | bigint): Buffer {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(value)]);
}

export function bField(fieldNum: number, payload: Buffer | Uint8Array | string): Buffer {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  return Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(buf.length), buf]);
}

export function durationMsg(secFloat: number): Buffer {
  const sec = Math.floor(secFloat);
  const nanos = Math.round((secFloat - sec) * 1e9);
  const parts: Buffer[] = [];
  if (sec > 0) parts.push(vField(1, sec));
  if (nanos > 0) parts.push(vField(2, nanos));
  return Buffer.concat(parts);
}

export interface ContextTreeSectionSpec {
  name: string;
  tokens?: number;
  items: { name: string; tokens: number }[];
}

export function buildContextTreeBlob(sections: ContextTreeSectionSpec[], totalTokens?: number): Buffer {
  let computedTotal = 0;
  const parts: Buffer[] = [];
  for (const sec of sections) {
    const secTok = sec.tokens ?? sec.items.reduce((acc, it) => acc + it.tokens, 0);
    computedTotal += secTok;
    const secParts: Buffer[] = [bField(1, sec.name), vField(4, secTok)];
    for (const it of sec.items) {
      secParts.push(bField(5, Buffer.concat([bField(1, it.name), vField(3, it.tokens)])));
    }
    parts.push(bField(1, Buffer.concat(secParts)));
  }
  parts.push(vField(2, totalTokens ?? computedTotal));
  return Buffer.concat(parts);
}

export function buildGenMetadataBlob({
  modelId = 'gemini-4-carbon',
  modelDisplay = 'Gemini 4 Carbon',
  modelEnum = 1037,
  cached = 100_000,
  newIn = 5_000,
  output = 244,
  thinking = 88,
  candidate = 156,
  reportedCtx = 105_000,
  ctxLimit = 256_000,
  ttftSec = 2.0,
  genSec = 4.0,
  contextTree = null,
  extraKv = [],
  retryAttempts = [],
  topError = '',
}: {
  modelId?: string;
  modelDisplay?: string;
  modelEnum?: number;
  cached?: number;
  newIn?: number;
  output?: number;
  thinking?: number;
  candidate?: number;
  reportedCtx?: number;
  ctxLimit?: number;
  ttftSec?: number;
  genSec?: number;
  contextTree?: Buffer | null;
  extraKv?: [string, string][];
  retryAttempts?: Array<{ error?: string; outcome?: number; waitSec?: number; traceId?: string; includeUsage?: boolean }>;
  topError?: string;
} = {}): Buffer {
  const usage = Buffer.concat([
    vField(2, newIn),
    vField(3, output),
    vField(5, cached),
    vField(9, thinking),
    vField(10, candidate),
  ]);
  const ctxInnerParts = [vField(1, reportedCtx), vField(4, ctxLimit)];
  if (contextTree) ctxInnerParts.push(bField(3, contextTree));
  const ctxInner = Buffer.concat(ctxInnerParts);
  const ctxOuter = bField(10, ctxInner);
  const innerParts: Buffer[] = [
    vField(3, modelEnum),
    bField(4, usage),
    bField(9, ctxOuter),
    bField(11, durationMsg(ttftSec)),
    bField(12, durationMsg(genSec)),
    bField(19, modelId),
    bField(21, modelDisplay),
  ];
  for (const att of retryAttempts || []) {
    const attParts: Buffer[] = [bField(2, att.includeUsage ? usage : vField(1, modelEnum))];
    if (att.error) attParts.push(bField(3, att.error));
    if (att.traceId) attParts.push(bField(4, att.traceId));
    if (typeof att.outcome === 'number') attParts.push(vField(5, att.outcome));
    if (typeof att.waitSec === 'number' && att.waitSec > 0) attParts.push(bField(7, durationMsg(att.waitSec)));
    innerParts.push(bField(17, Buffer.concat(attParts)));
  }
  for (const [k, v] of extraKv) {
    innerParts.push(bField(20, Buffer.concat([bField(1, k), bField(2, v)])));
  }
  const inner = Buffer.concat(innerParts);
  const topParts: Buffer[] = [bField(1, inner)];
  if (topError) topParts.push(bField(5, topError));
  return Buffer.concat(topParts);
}

export function buildApiErrorStepPayload(message: string): Buffer {
  return bField(24, bField(3, bField(2, message)));
}

export function buildStepMetadata({
  createdSec = 0,
  startedSec = 0,
  streamStartSec = 0,
  completedSec = 0,
  endSec = 0,
  modelEnum = null,
  toolName = '',
  gmIdx = null,
}: {
  createdSec?: number;
  startedSec?: number;
  streamStartSec?: number;
  completedSec?: number;
  endSec?: number;
  modelEnum?: number | null;
  toolName?: string;
  gmIdx?: number | null;
} = {}): Buffer {
  const parts: Buffer[] = [];
  if (createdSec > 0) parts.push(bField(1, durationMsg(createdSec)));
  if (toolName) parts.push(bField(4, bField(2, toolName)));
  if (streamStartSec > 0) parts.push(bField(6, durationMsg(streamStartSec)));
  if (completedSec > 0) parts.push(bField(7, durationMsg(completedSec)));
  if (endSec > 0) parts.push(bField(8, durationMsg(endSec)));
  if (modelEnum !== null) parts.push(vField(11, modelEnum));
  if (gmIdx !== null) parts.push(bField(20, vField(3, gmIdx)));
  if (startedSec > 0) parts.push(bField(32, durationMsg(startedSec)));
  return Buffer.concat(parts);
}

export function buildPlannerStepPayload({
  thinking = '',
  reply = '',
  toolCalls = [],
}: {
  thinking?: string;
  reply?: string;
  toolCalls?: { name: string; args?: string }[];
} = {}): Buffer {
  const parts: Buffer[] = [];
  if (reply) parts.push(bField(1, reply));
  if (thinking) parts.push(bField(3, thinking));
  for (const tc of toolCalls) {
    parts.push(bField(7, Buffer.concat([bField(2, tc.name), bField(3, tc.args || '')])));
  }
  return bField(20, Buffer.concat(parts));
}

export function createSchema(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    CREATE TABLE steps (
      idx INTEGER PRIMARY KEY,
      step_type INTEGER,
      status INTEGER,
      metadata BLOB,
      step_payload BLOB
    );
    CREATE TABLE parent_references (idx INTEGER PRIMARY KEY, data BLOB);
    CREATE TABLE trajectory_meta (trajectory_type INTEGER);
  `);
  return db;
}
