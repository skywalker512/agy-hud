import { DatabaseSync } from 'node:sqlite';
import { iterFields, parseStepMetadata } from '../protobuf.ts';
import { redactCommandLine } from './process-probe.ts';
import type {
  RuntimeCommandLive,
  RuntimeCommandRecent,
  RuntimeListenPort,
  RuntimeMcpGroup,
  RuntimeProcess,
} from './types.ts';

const COMMAND_TOOL_RE = /^(?:run_command|bash|shell|terminal|execute_command|exec|mcp_.*run_checks|run_checks)$/i;
const CONV_UUID_RE = /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;
const RECENT_CMD_LIMIT = 24;

interface CachedDbCommands {
  mtimeKey: string;
  items: RuntimeCommandRecent[];
}

const dbCmdCache = new Map<string, CachedDbCommands>();

export function extractCommandTextFromToolArgs(toolName: string, rawArgs: string): string[] {
  const text = String(rawArgs || '').trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed?.CommandLine === 'string' && parsed.CommandLine.trim()) {
      return [parsed.CommandLine.trim()];
    }
    if (typeof parsed?.command === 'string' && parsed.command.trim()) {
      return [parsed.command.trim()];
    }
    if (typeof parsed?.cmd === 'string' && parsed.cmd.trim()) {
      return [parsed.cmd.trim()];
    }
    if (Array.isArray(parsed?.commands)) {
      return parsed.commands
        .map((c: any) => (typeof c === 'string' ? c : typeof c?.command === 'string' ? c.command : ''))
        .filter((s: string) => s.trim().length > 0);
    }
    if (typeof parsed?.Script === 'string' && parsed.Script.trim()) {
      return [`${toolName}: ${parsed.Script.trim().slice(0, 120)}`];
    }
  } catch {
    // Fallback regex extraction if JSON was clipped by DETAIL_TOOL_ARGS_MAX (closing quote may be missing)
    const m = /"(?:CommandLine|command|cmd)"\s*:\s*"((?:[^"\\]|\\.)+)(?:"|$)/.exec(text);
    if (m) {
      return [m[1].replace(/\\"/g, '"').replace(/\\n/g, ' ')];
    }
    const multi = [...text.matchAll(/"command"\s*:\s*"((?:[^"\\]|\\.)+)(?:"|$)/g)]
      .map((x) => x[1].replace(/\\"/g, '"').replace(/\\n/g, ' ').trim())
      .filter(Boolean);
    if (multi.length) return multi;
  }
  return [];
}

function extractRawPlannerToolCalls(payloadBuf: Uint8Array | null | undefined): Array<{ name: string; args: string }> {
  if (!payloadBuf) return [];
  const f20 = iterFields(payloadBuf).find((f): f is [number, 2, Uint8Array] => f[0] === 20 && f[1] === 2);
  if (!f20) return [];
  const out: Array<{ name: string; args: string }> = [];
  for (const [fnum, wtype, val] of iterFields(f20[2])) {
    if (fnum !== 7 || wtype !== 2) continue;
    let name = '';
    let args = '';
    for (const [tf, tw, tv] of iterFields(val)) {
      if (tw !== 2) continue;
      if (tf === 2) name = Buffer.from(tv).toString('utf8');
      else if (tf === 3) args = Buffer.from(tv).toString('utf8');
    }
    if (name) out.push({ name, args });
  }
  return out;
}

function scanDbRecentCommands(
  dbPath: string,
  mtimeKey: string,
  conversationId: string,
  conversationTitle: string,
): RuntimeCommandRecent[] {
  const cached = dbCmdCache.get(dbPath);
  if (cached && cached.mtimeKey === mtimeKey) return cached.items;

  const items: RuntimeCommandRecent[] = [];
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 1000 });
  } catch {
    return [];
  }

  try {
    const rows: any[] = db
      .prepare(
        'SELECT idx, metadata, step_payload FROM steps WHERE step_type = 15 AND step_payload IS NOT NULL ORDER BY idx DESC LIMIT 80',
      )
      .all();
    for (const row of rows) {
      const toolCalls = extractRawPlannerToolCalls(row.step_payload);
      if (!toolCalls.length) continue;
      const meta = row.metadata ? parseStepMetadata(row.metadata) : null;
      const tsMs = meta?.createdAtMs || meta?.startedAtMs || 0;
      const durationMs =
        meta?.startedAtMs && meta?.completedAtMs && meta.completedAtMs >= meta.startedAtMs
          ? Math.round(meta.completedAtMs - meta.startedAtMs)
          : null;
      for (const tc of toolCalls) {
        if (!COMMAND_TOOL_RE.test(tc.name)) continue;
        const cmds = extractCommandTextFromToolArgs(tc.name, tc.args);
        for (const cmd of cmds) {
          items.push({
            commandRedacted: redactCommandLine(cmd, { preserveNewlines: true }),
            toolName: tc.name,
            tsMs,
            durationMs,
            conversationId,
            conversationTitle,
          });
        }
      }
      if (items.length >= RECENT_CMD_LIMIT) break;
    }
  } catch {
    /* ignore malformed or locked db */
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
  }

  dbCmdCache.set(dbPath, { mtimeKey, items });
  if (dbCmdCache.size > 40) {
    const firstKey = dbCmdCache.keys().next().value;
    if (firstKey) dbCmdCache.delete(firstKey);
  }
  return items;
}

export function buildLiveSubcommands(
  processes: RuntimeProcess[],
  parentChainByPid: Map<number, string[]>,
): RuntimeCommandLive[] {
  return processes
    .filter((p) => p.category === 'subcmd')
    .map((p) => ({
      pid: p.pid,
      ppid: p.ppid,
      label: p.label,
      parentChain: parentChainByPid.get(p.pid) || [p.label],
      cwd: p.cwd || '',
      commandRedacted: p.commandRedacted,
      elapsedSec: p.elapsedSec,
      rssBytes: p.memBytes,
      cpuPct: p.cpuPct,
      listenPorts: p.listenPorts,
      isOrphan: Boolean(p.isOrphan),
      ...(p.conversationId ? { conversationId: p.conversationId } : {}),
      ...(p.conversationTitle ? { conversationTitle: p.conversationTitle } : {}),
      ...(p.attributionKind ? { attributionKind: p.attributionKind } : {}),
    }))
    .sort((a, b) => b.rssBytes - a.rssBytes);
}

function normalizeCmdForMatch(raw: string): string {
  return String(raw || '')
    .split(/<<|\r?\n/)[0]
    .replace(/^(?:\/[^\s]*\/)?(?:zsh|bash|sh|fish|pwsh|powershell|cmd)(?:\.exe)?\s+(?:-[a-z]+\s+)*/i, '')
    .replace(/^(?:\/[^\s]*\/)?(?:node|nodejs|python\d*(?:\.\d+)?|bun|deno)(?:\.exe)?\s+(?:\/[^\s]*\/)?([^\s/]+)(?=\s|$)/i, '$1')
    .replace(/^\/[^\s]*\/([^\s/]+)(?=\s|$)/, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function scoreCommandMatch(osCmd: string, recentCmd: string): number {
  const a = normalizeCmdForMatch(osCmd);
  const b = normalizeCmdForMatch(recentCmd);
  if (!a || !b || a.length < 3 || b.length < 3) return 0;
  if (a === b) return 100;
  if (b.includes(a) || a.includes(b)) {
    const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
    if (ratio >= 0.35 || Math.min(a.length, b.length) >= 12) return 80;
  }
  const tokA = new Set(a.split(/[\s/\\|&;=]+/).filter((t) => t.length >= 3 && !t.startsWith('--')));
  const tokB = new Set(b.split(/[\s/\\|&;=]+/).filter((t) => t.length >= 3 && !t.startsWith('--')));
  if (!tokA.size || !tokB.size) return 0;
  let overlap = 0;
  for (const t of tokA) {
    if (tokB.has(t)) overlap += 1;
  }
  const minSize = Math.min(tokA.size, tokB.size);
  const maxSize = Math.max(tokA.size, tokB.size);
  const overlapRatio = overlap / minSize;
  const jaccard = overlap / maxSize;
  if (overlap >= 3 && overlapRatio >= 0.6) return Math.round(overlapRatio * 75);
  return overlap >= 2 && jaccard >= 0.4 ? Math.round(jaccard * 70) : 0;
}

/**
 * Attribute live OS processes, subcommands, MCPs, and listening ports back to Antigravity conversations:
 * 1. Exact UUID match in command line or cwd (e.g. brain/<uuid>) -> `exact`
 * 2. Live subcommand matched against recent SQLite `run_command`/`run_checks` steps -> `matched`
 * 3. Propagates parent process attribution down to child processes & listening ports
 * 4. Marks MCP servers invoked in the target conversation -> `used_in_chat`; shared host -> `shared`
 */
export function attributeRuntimeToConversations(params: {
  processes: RuntimeProcess[];
  mcpGroups: RuntimeMcpGroup[];
  recentCommands: RuntimeCommandRecent[];
  listenPorts: RuntimeListenPort[];
  titleById?: Map<string, string>;
  targetConvId?: string;
  targetConvTitle?: string;
}) {
  const { processes, mcpGroups, recentCommands, listenPorts, titleById, targetConvId, targetConvTitle } = params;
  const byPid = new Map<number, RuntimeProcess>();
  for (const p of processes) byPid.set(p.pid, p);

  const usedMcpPids = new Set<number>();
  for (const g of mcpGroups) {
    if (g.usedInTargetConv) {
      for (const pid of g.pids) usedMcpPids.add(pid);
    }
  }

  // Pass 1: Exact UUID in cmd/cwd, or command text match for subcmds, or MCP used_in_chat
  for (const p of processes) {
    const uuidMatch = CONV_UUID_RE.exec(p.commandRedacted) || (p.cwd ? CONV_UUID_RE.exec(p.cwd) : null);
    if (uuidMatch) {
      const cid = uuidMatch[1].toLowerCase();
      p.conversationId = cid;
      p.conversationTitle = titleById?.get(cid) || (cid === targetConvId ? targetConvTitle || '' : '');
      p.attributionKind = 'exact';
      continue;
    }

    if (p.category === 'subcmd' && recentCommands.length > 0) {
      let bestScore = 0;
      let best: RuntimeCommandRecent | null = null;
      for (const rc of recentCommands) {
        const sc = scoreCommandMatch(p.commandRedacted, rc.commandRedacted);
        if (sc > bestScore) {
          bestScore = sc;
          best = rc;
        }
      }
      if (best && bestScore >= 40) {
        p.conversationId = best.conversationId;
        p.conversationTitle = best.conversationTitle || titleById?.get(best.conversationId) || '';
        p.attributionKind = 'matched';
        continue;
      }
    }

    if (p.category === 'mcp' && usedMcpPids.has(p.pid) && targetConvId) {
      p.conversationId = targetConvId;
      p.conversationTitle = targetConvTitle || titleById?.get(targetConvId) || '';
      p.attributionKind = 'used_in_chat';
      continue;
    }

    if (p.category === 'ui' || p.category === 'ls' || p.category === 'sidecar' || p.category === 'mcp') {
      p.attributionKind = 'shared';
    }
  }

  // Pass 2: Inherit exact/matched conversation attribution from parent to descendant subcommands
  for (const p of processes) {
    if (p.conversationId || p.category !== 'subcmd') continue;
    let cur = byPid.get(p.ppid);
    let guard = 0;
    while (cur && guard++ < 6) {
      if (cur.conversationId && (cur.attributionKind === 'exact' || cur.attributionKind === 'matched')) {
        p.conversationId = cur.conversationId;
        p.conversationTitle = cur.conversationTitle;
        p.attributionKind = cur.attributionKind;
        break;
      }
      cur = byPid.get(cur.ppid);
    }
  }

  // Pass 3: Propagate conversation attribution onto listening ports
  for (const lp of listenPorts) {
    const owner = byPid.get(lp.pid);
    if (owner?.conversationId) {
      lp.conversationId = owner.conversationId;
      lp.conversationTitle = owner.conversationTitle;
    }
  }
}

export function collectRecentCommandsFromConversations(
  conversations: Array<{ id: string; dbPath: string; key?: string; updatedMs?: number }>,
  titleById?: Map<string, string>,
  targetConvId?: string,
  limit = RECENT_CMD_LIMIT,
): RuntimeCommandRecent[] {
  const ordered = [...conversations];
  if (targetConvId) {
    ordered.sort((a, b) => (a.id === targetConvId ? -1 : b.id === targetConvId ? 1 : (b.updatedMs || 0) - (a.updatedMs || 0)));
  }
  const all: RuntimeCommandRecent[] = [];
  for (const conv of ordered.slice(0, 12)) {
    if (!conv.dbPath) continue;
    const mtimeKey = conv.key || String(conv.updatedMs || 0);
    const title = titleById?.get(conv.id) || '';
    all.push(...scanDbRecentCommands(conv.dbPath, mtimeKey, conv.id, title));
    if (all.length >= Math.max(limit * 2, 120)) break;
  }
  return all
    .sort((a, b) => b.tsMs - a.tsMs)
    .slice(0, limit);
}
