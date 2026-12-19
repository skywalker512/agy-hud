/**
 * Agent-First Context Tax Audit for AGY-HUD.
 *
 * Audits fixed context overhead (System Prompt, Skills, Rules, Tool Defs / MCP schemas)
 * across the current conversation + recent local sessions (14d, up to 30 DBs, mtime-cached),
 * pairing each loaded tool schema with its actual invocation count from `steps` (`step_type = 15`)
 * and computing honest cached + cold-start API-equivalent costs:
 *
 *   honestCostUSD = (tokens * calls * cachedRate + tokens * coldStarts * (inputRate - cachedRate)) / 1e6
 */

import { DatabaseSync } from 'node:sqlite';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

import {
  inferAppDataSource,
  resolveAllAppDataDirs,
  resolveAppDataDir,
} from './constants.ts';
import { getConversationGraph, pickTargetConversation } from './graph.ts';
import { resolveModelPricing } from './pricing.ts';
import { parseContextBreakdown, parsePlannerPayload } from './protobuf.ts';
import { listConversations, readTelemetry } from './telemetry.ts';

export interface ContextTaxToolItem {
  name: string;
  group: string; // 'builtin' | 'mcp:<server>'
  tokens: number;
  pctOfContext: number;
  loadedSessions: number;
  sessionCalls: number;
  recentCalls14d: number;
  neverCalled: boolean;
  honestSessionCostUSD: number;
  honest14dCostUSD: number;
}

export interface ContextTaxMcpGroup {
  server: string;
  toolCount: number;
  unusedToolCount: number;
  totalTokens: number;
  pctOfContext: number;
  loadedSessions: number;
  sessionCalls: number;
  recentCalls14d: number;
  honestSessionCostUSD: number;
  honest14dCostUSD: number;
}

export interface ContextTaxOverheadSummary {
  systemPromptTokens: number;
  skillsTokens: number;
  rulesTokens: number;
  toolsSchemaTokens: number;
  mcpToolsTokens: number;
  totalFixedTokens: number;
  contextLimit: number;
  reportedTotal: number;
  pctOfLimit: number;
  pctOfUsed: number;
  systemPromptItems: { name: string; tokens: number }[];
}

export interface ContextTaxAudit {
  available: boolean;
  generatedAtMs: number;
  windowDays: number;
  auditedSessions: number;
  auditedSessionsWithSchema: number;
  conversationId: string;
  modelDisplay: string;
  pricingInputPerM: number;
  pricingCachedPerM: number;
  sessionCalls: number;
  sessionColdStarts: number;
  recent14dCalls: number;
  recent14dColdStarts: number;
  overhead: ContextTaxOverheadSummary;
  unusedToolCount: number;
  unusedToolsTokens: number;
  unusedTools14dCostUSD: number;
  mcpGroups: ContextTaxMcpGroup[];
  tools: ContextTaxToolItem[];
}

interface CachedConvTaxScan {
  key: string;
  updatedMs: number;
  hasSchema: boolean;
  calls: number;
  coldStarts: number;
  schemaTokensByTool: Record<string, number>;
  toolCallCounts: Record<string, number>;
}

const MAX_CACHE_ENTRIES = 120;
const convTaxCache = new Map<string, CachedConvTaxScan>();
const pendingBgTaxScans = new Map<string, { conv: { id: string; dbPath: string; key?: string; updatedMs?: number }; graphSummary?: any }>();
const BG_TAX_DELAY_MS = 25;
const BG_TAX_SLICE_BUDGET_MS = 10;
const BG_TAX_MAX_PER_SLICE = 3;
let bgTaxWarmScheduled = false;
let bgTaxWarmSeq = 0;

export function getContextTaxWarmSeq(): number {
  return bgTaxWarmSeq;
}

export function clearContextTaxCache(): void {
  convTaxCache.clear();
  pendingBgTaxScans.clear();
}

function scheduleBgTaxWarm(): void {
  if (bgTaxWarmScheduled || pendingBgTaxScans.size === 0) return;
  bgTaxWarmScheduled = true;
  const step = setTimeout(() => {
    bgTaxWarmScheduled = false;
    const sliceStart = performance.now();
    let processed = 0;
    for (const [id, item] of pendingBgTaxScans) {
      pendingBgTaxScans.delete(id);
      scanConversationForContextTax(item.conv, item.graphSummary);
      processed += 1;
      if (processed >= BG_TAX_MAX_PER_SLICE || performance.now() - sliceStart >= BG_TAX_SLICE_BUDGET_MS) {
        break;
      }
    }
    if (pendingBgTaxScans.size === 0 && processed > 0) {
      bgTaxWarmSeq += 1;
    } else if (pendingBgTaxScans.size > 0) {
      scheduleBgTaxWarm();
    }
  }, BG_TAX_DELAY_MS);
  step.unref?.();
}

export function classifyToolGroup(toolName: string): string {
  if (!toolName) return 'builtin';
  if (toolName.startsWith('mcp__')) {
    const rest = toolName.slice(5);
    const idx = rest.indexOf('__');
    const server = idx > 0 ? rest.slice(0, idx) : rest.split('_')[0] || 'mcp';
    return `mcp:${server}`;
  }
  if (toolName.startsWith('mcp:')) {
    const rest = toolName.slice(4);
    const idx = rest.indexOf(':');
    const server = idx > 0 ? rest.slice(0, idx) : rest || 'mcp';
    return `mcp:${server}`;
  }
  if (toolName.startsWith('mcp_')) {
    const rest = toolName.slice(4);
    const idx = rest.indexOf('_');
    const server = idx > 0 ? rest.slice(0, idx) : rest || 'mcp';
    return `mcp:${server}`;
  }
  return 'builtin';
}

export function computeHonestSchemaCostUSD(
  tokens: number,
  calls: number,
  coldStarts: number,
  inputPerM: number,
  cachedPerM: number,
): number {
  if (!(tokens > 0) || (!(calls > 0) && !(coldStarts > 0))) return 0;
  const effCalls = Math.max(calls, coldStarts);
  const effCold = Math.min(effCalls, Math.max(0, coldStarts));
  const cachedReadCost = (tokens * effCalls * Math.max(0, cachedPerM)) / 1_000_000;
  const coldDeltaCost = (tokens * effCold * Math.max(0, inputPerM - cachedPerM)) / 1_000_000;
  return cachedReadCost + coldDeltaCost;
}

function scanConversationForContextTax(
  conv: { id: string; dbPath: string; key?: string; updatedMs?: number },
  graphSummary?: any,
): CachedConvTaxScan {
  const key = conv.key || `${conv.dbPath}:${conv.updatedMs || 0}`;
  const cached = convTaxCache.get(conv.id);
  if (cached && cached.key === key) {
    return cached;
  }

  const schemaTokensByTool: Record<string, number> = {};
  const toolCallCounts: Record<string, number> = {};
  let hasSchema = false;
  let calls = Number(graphSummary?.calls || 0);
  let coldStarts = 1;

  if (Array.isArray(graphSummary?.cacheIntervals)) {
    const expiredMisses = graphSummary.cacheIntervals.filter((iv: any) => iv && iv.hit === false).length;
    coldStarts = Math.max(1, 1 + expiredMisses);
  }

  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(conv.dbPath, { readOnly: true, timeout: 1000 });
    if (!(calls > 0)) {
      const cntRow: any = db.prepare('SELECT COUNT(*) AS cnt FROM gen_metadata').get();
      calls = Number(cntRow?.cnt || 0);
    }

    // Read up to last 6 gen_metadata rows to locate latest context breakdown tree
    const gmRows: any[] = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx DESC LIMIT 6').all();
    for (const row of gmRows) {
      if (!row?.data) continue;
      const bd = parseContextBreakdown(row.data);
      if (bd && Array.isArray(bd.toolSchemaItems) && bd.toolSchemaItems.length > 0) {
        hasSchema = true;
        for (const item of bd.toolSchemaItems) {
          if (!item?.name) continue;
          const tok = Number(item.tokens || 0);
          if (tok > 0) {
            schemaTokensByTool[item.name] = Math.max(schemaTokensByTool[item.name] || 0, tok);
          }
        }
        break;
      }
    }

    // Tally actual tool invocations from planner steps (`step_type = 15`)
    const stepRows: any[] = db
      .prepare('SELECT step_payload FROM steps WHERE step_type = 15 AND step_payload IS NOT NULL')
      .all();
    for (const s of stepRows) {
      if (!s?.step_payload) continue;
      const parsed = parsePlannerPayload(s.step_payload, false);
      if (!parsed?.toolCalls?.length) continue;
      for (const tc of parsed.toolCalls) {
        const nm = String(tc?.name || '').trim();
        if (!nm) continue;
        toolCallCounts[nm] = (toolCallCounts[nm] || 0) + 1;
      }
    }
  } catch {
    // Read-only resilient fallback on locked/corrupt DB
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
  }

  const entry: CachedConvTaxScan = {
    key,
    updatedMs: Number(conv.updatedMs || 0),
    hasSchema,
    calls,
    coldStarts: calls > 0 ? Math.min(calls, Math.max(1, coldStarts)) : 0,
    schemaTokensByTool,
    toolCallCounts,
  };

  if (convTaxCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = convTaxCache.keys().next().value;
    if (oldestKey) convTaxCache.delete(oldestKey);
  }
  convTaxCache.set(conv.id, entry);
  return entry;
}

export interface BuildContextTaxInput {
  conversations: { id: string; dbPath: string; key?: string; updatedMs?: number }[];
  targetConvId: string;
  telemetry: any;
  graph?: { byId?: Map<string, any> } | null;
  nowMs?: number;
  maxSessions?: number;
  windowDays?: number;
  progressive?: boolean;
}

export function buildContextTaxAudit(input: BuildContextTaxInput): ContextTaxAudit {
  const nowMs = input.nowMs ?? Date.now();
  const windowDays = input.windowDays ?? 14;
  const maxSessions = input.maxSessions ?? 30;
  const cutoffMs = nowMs - windowDays * 86_400_000;

  const bd = input.telemetry?.contextBreakdown || null;
  const latest = input.telemetry?.latest || null;
  const curModel = input.telemetry?.currentModel || latest || null;
  const modelId = curModel?.modelId || latest?.modelId || '';
  const modelDisplay = curModel?.modelDisplay || latest?.modelDisplay || curModel?.model || 'Unknown';
  const modelName = curModel?.model || latest?.model || '';

  const rates =
    resolveModelPricing(modelId, modelDisplay, modelName, latest?.timestampMs || nowMs) ||
    resolveModelPricing('gemini-4-neon', 'Gemini 4 Neon', 'gemini-4-neon', nowMs) || {
      input: 2.0,
      cached: 0.2,
      output: 12.0,
    };

  const inputPerM = Math.max(0, Number(rates.input || 0));
  const cachedPerM = Math.max(0, Number(rates.cached || 0));

  // Select up to maxSessions recent conversations within windowDays (always include targetConvId)
  const sortedConvs = [...(input.conversations || [])]
    .filter((c) => c && c.id && c.dbPath)
    .sort((a, b) => (b.updatedMs || 0) - (a.updatedMs || 0));

  const picked: typeof sortedConvs = [];
  const seenIds = new Set<string>();
  const targetConv = sortedConvs.find((c) => c.id === input.targetConvId);
  if (targetConv) {
    picked.push(targetConv);
    seenIds.add(targetConv.id);
  }
  for (const c of sortedConvs) {
    if (picked.length >= maxSessions) break;
    if (seenIds.has(c.id)) continue;
    if ((c.updatedMs || 0) > 0 && (c.updatedMs || 0) < cutoffMs) continue;
    picked.push(c);
    seenIds.add(c.id);
  }

  let auditedSessionsWithSchema = 0;
  let recent14dCalls = 0;
  let recent14dColdStarts = 0;

  const loadedSessionsByTool = new Map<string, number>();
  const recentCallsByTool = new Map<string, number>();
  const exposureCallsByTool = new Map<string, number>();
  const exposureColdStartsByTool = new Map<string, number>();
  const maxTokensByTool = new Map<string, number>();

  let sessionScan: CachedConvTaxScan | null = null;
  let auditedSessionsCount = 0;

  for (const conv of picked) {
    const gSum = input.graph?.byId?.get(conv.id);
    if (input.progressive && conv.id !== input.targetConvId) {
      const key = conv.key || `${conv.dbPath}:${conv.updatedMs || 0}`;
      const cached = convTaxCache.get(conv.id);
      if (!cached || cached.key !== key) {
        pendingBgTaxScans.set(conv.id, { conv, graphSummary: gSum });
        continue;
      }
    }
    const scan = scanConversationForContextTax(conv, gSum);
    auditedSessionsCount += 1;
    if (conv.id === input.targetConvId) {
      sessionScan = scan;
    }
    recent14dCalls += scan.calls;
    recent14dColdStarts += scan.coldStarts;
    if (scan.hasSchema) auditedSessionsWithSchema += 1;

    for (const [toolName, tok] of Object.entries(scan.schemaTokensByTool)) {
      loadedSessionsByTool.set(toolName, (loadedSessionsByTool.get(toolName) || 0) + 1);
      exposureCallsByTool.set(toolName, (exposureCallsByTool.get(toolName) || 0) + scan.calls);
      exposureColdStartsByTool.set(toolName, (exposureColdStartsByTool.get(toolName) || 0) + scan.coldStarts);
      maxTokensByTool.set(toolName, Math.max(maxTokensByTool.get(toolName) || 0, tok));
    }
    for (const [toolName, cnt] of Object.entries(scan.toolCallCounts)) {
      recentCallsByTool.set(toolName, (recentCallsByTool.get(toolName) || 0) + cnt);
    }
  }
  if (pendingBgTaxScans.size > 0) {
    scheduleBgTaxWarm();
  }

  const sessionCalls = Math.max(
    Number(input.telemetry?.summary?.count || 0),
    sessionScan?.calls || 0,
  );
  const sessionColdStarts = sessionScan?.coldStarts || (sessionCalls > 0 ? 1 : 0);

  // Build current session tool schema map (falls back to scanned target or recent schemas)
  const currentSchemaMap = new Map<string, number>();
  if (bd && Array.isArray(bd.toolSchemaItems)) {
    for (const item of bd.toolSchemaItems) {
      if (!item?.name) continue;
      const tok = Number(item.tokens || 0);
      if (tok > 0) currentSchemaMap.set(item.name, tok);
    }
  }
  if (currentSchemaMap.size === 0 && sessionScan) {
    for (const [name, tok] of Object.entries(sessionScan.schemaTokensByTool)) {
      if (tok > 0) currentSchemaMap.set(name, tok);
    }
  }

  const reportedTotal = Math.max(
    0,
    Number(bd?.reportedTotal || latest?.totalPromptTokens || latest?.totalContext || 0),
  );
  const contextLimit = Math.max(
    0,
    Number(bd?.contextLimit || latest?.contextLimit || input.telemetry?.summary?.contextLimit || 0),
  );
  const pctDenom = reportedTotal > 0 ? reportedTotal : contextLimit > 0 ? contextLimit : 1;

  // Build tool rows for all tools present in current session schema (or top scanned tools if current has none)
  const toolNames = currentSchemaMap.size > 0
    ? [...currentSchemaMap.keys()]
    : [...maxTokensByTool.keys()];

  const tools: ContextTaxToolItem[] = [];
  for (const name of toolNames) {
    const tokens = currentSchemaMap.get(name) ?? maxTokensByTool.get(name) ?? 0;
    if (!(tokens > 0)) continue;
    const loadedSessions = Math.max(currentSchemaMap.has(name) ? 1 : 0, loadedSessionsByTool.get(name) || 0);
    const sessionCallsCnt = sessionScan?.toolCallCounts[name] || 0;
    const recentCallsCnt = recentCallsByTool.get(name) || sessionCallsCnt;
    const expCalls = Math.max(sessionCalls, exposureCallsByTool.get(name) || 0);
    const expCold = Math.max(sessionColdStarts, exposureColdStartsByTool.get(name) || 0);
    const honestSessionCostUSD = computeHonestSchemaCostUSD(
      tokens,
      sessionCalls,
      sessionColdStarts,
      inputPerM,
      cachedPerM,
    );
    const honest14dCostUSD = computeHonestSchemaCostUSD(
      tokens,
      expCalls,
      expCold,
      inputPerM,
      cachedPerM,
    );
    const neverCalled = loadedSessions >= 2 && recentCallsCnt === 0;
    tools.push({
      name,
      group: classifyToolGroup(name),
      tokens,
      pctOfContext: Number(((tokens / pctDenom) * 100).toFixed(2)),
      loadedSessions,
      sessionCalls: sessionCallsCnt,
      recentCalls14d: recentCallsCnt,
      neverCalled,
      honestSessionCostUSD: Number(honestSessionCostUSD.toFixed(5)),
      honest14dCostUSD: Number(honest14dCostUSD.toFixed(4)),
    });
  }

  tools.sort((a, b) => b.tokens - a.tokens);

  // Aggregate MCP server groups
  const mcpMap = new Map<string, ContextTaxMcpGroup>();
  for (const t of tools) {
    if (!t.group.startsWith('mcp:')) continue;
    const server = t.group.slice(4);
    const prev = mcpMap.get(server) || {
      server,
      toolCount: 0,
      unusedToolCount: 0,
      totalTokens: 0,
      pctOfContext: 0,
      loadedSessions: 0,
      sessionCalls: 0,
      recentCalls14d: 0,
      honestSessionCostUSD: 0,
      honest14dCostUSD: 0,
    };
    prev.toolCount += 1;
    if (t.neverCalled) prev.unusedToolCount += 1;
    prev.totalTokens += t.tokens;
    prev.loadedSessions = Math.max(prev.loadedSessions, t.loadedSessions);
    prev.sessionCalls += t.sessionCalls;
    prev.recentCalls14d += t.recentCalls14d;
    prev.honestSessionCostUSD += t.honestSessionCostUSD;
    prev.honest14dCostUSD += t.honest14dCostUSD;
    mcpMap.set(server, prev);
  }
  const mcpGroups = [...mcpMap.values()]
    .map((g) => ({
      ...g,
      pctOfContext: Number(((g.totalTokens / pctDenom) * 100).toFixed(2)),
      honestSessionCostUSD: Number(g.honestSessionCostUSD.toFixed(4)),
      honest14dCostUSD: Number(g.honest14dCostUSD.toFixed(4)),
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const systemPromptTokens = Number(bd?.systemPrompt || 0);
  const skillsTokens = Number(bd?.skills || 0);
  const rulesTokens = Number(bd?.rules || 0);
  const toolsSchemaTokens = Number(bd?.toolsSchema || 0) || tools.reduce((s, x) => s + x.tokens, 0);
  const mcpToolsTokens = Number(bd?.mcpTools || 0) || mcpGroups.reduce((s, g) => s + g.totalTokens, 0);
  const totalFixedTokens = systemPromptTokens + toolsSchemaTokens;

  const unusedTools = tools.filter((t) => t.neverCalled);
  const unusedToolsTokens = unusedTools.reduce((s, x) => s + x.tokens, 0);
  const unusedTools14dCostUSD = Number(
    unusedTools.reduce((s, x) => s + x.honest14dCostUSD, 0).toFixed(4),
  );

  const systemPromptItems = Array.isArray(bd?.systemPromptItems)
    ? bd.systemPromptItems
        .filter((x: any) => x?.name && Number(x?.tokens || 0) > 0)
        .slice(0, 12)
        .map((x: any) => ({ name: String(x.name), tokens: Number(x.tokens) }))
    : [];

  const available = tools.length > 0 || totalFixedTokens > 0;

  return {
    available,
    generatedAtMs: nowMs,
    windowDays,
    auditedSessions: auditedSessionsCount,
    auditedSessionsWithSchema,
    conversationId: input.targetConvId,
    modelDisplay,
    pricingInputPerM: inputPerM,
    pricingCachedPerM: cachedPerM,
    sessionCalls,
    sessionColdStarts,
    recent14dCalls,
    recent14dColdStarts,
    overhead: {
      systemPromptTokens,
      skillsTokens,
      rulesTokens,
      toolsSchemaTokens,
      mcpToolsTokens,
      totalFixedTokens,
      contextLimit,
      reportedTotal,
      pctOfLimit: contextLimit > 0 ? Number(((totalFixedTokens / contextLimit) * 100).toFixed(2)) : 0,
      pctOfUsed: reportedTotal > 0 ? Number(((totalFixedTokens / reportedTotal) * 100).toFixed(2)) : 0,
      systemPromptItems,
    },
    unusedToolCount: unusedTools.length,
    unusedToolsTokens,
    unusedTools14dCostUSD,
    mcpGroups,
    tools: tools.slice(0, 40),
  };
}

export async function buildContextTaxReport(options: {
  appDataDir?: string;
  conversationId?: string;
  maxSessions?: number;
  windowDays?: number;
  nowMs?: number;
} = {}): Promise<ContextTaxAudit> {
  const nowMs = options.nowMs ?? Date.now();
  const baseAppDataDir = options.appDataDir ? resolve(options.appDataDir) : resolveAppDataDir();
  const roots = options.appDataDir
    ? [
        {
          appDataDir: baseAppDataDir,
          conversationsDir: join(baseAppDataDir, 'conversations'),
          annotationsDir: join(baseAppDataDir, 'annotations'),
          source: inferAppDataSource(baseAppDataDir),
        },
      ]
    : resolveAllAppDataDirs(baseAppDataDir, { discoverExternal: false });

  const conversations = listConversations(roots, '', 0);
  if (!conversations.length) {
    return buildContextTaxAudit({
      conversations: [],
      targetConvId: '',
      telemetry: null,
      nowMs,
      maxSessions: options.maxSessions,
      windowDays: options.windowDays,
    });
  }

  const graph = getConversationGraph(conversations, {
    requiredConvId: options.conversationId || '',
    appDataRoots: roots,
  });
  const target = pickTargetConversation({
    mode: options.conversationId ? 'auto' : 'latest',
    explicitConvId: options.conversationId || '',
    conversations,
    graph,
  }) || conversations[0];

  const telemetry = readTelemetry(target.dbPath, conversations, target.updatedMs);

  return buildContextTaxAudit({
    conversations,
    targetConvId: target.id,
    telemetry,
    graph,
    nowMs,
    maxSessions: options.maxSessions,
    windowDays: options.windowDays,
  });
}

function fmtTok(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return `${Math.round(n)}`;
}

function fmtUsd(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '$0.00';
  if (v < 0.01) return `$${v.toFixed(4)}`;
  if (v < 10) return `$${v.toFixed(2)}`;
  return `$${v.toFixed(1)}`;
}

export function formatContextTaxMarkdown(r: ContextTaxAudit): string {
  if (!r.available) {
    return '# AGY-HUD Context Tax Audit\n\nNo context breakdown schema data found in recent conversations yet.';
  }

  const lines: string[] = [];
  lines.push('# AGY-HUD Context Tax Audit');
  lines.push(
    `- **Scope**: Current session \`${r.conversationId}\` + last ${r.windowDays}d (${r.auditedSessionsWithSchema}/${r.auditedSessions} sessions with schema breakdown)`,
  );
  lines.push(
    `- **Pricing Basis (Honest Cached + Cold-Start)**: ${r.modelDisplay} — cached \`$${r.pricingCachedPerM}/M\`, uncached \`$${r.pricingInputPerM}/M\` (formula: \`tok × calls × cached + tok × coldStarts × (input - cached)\`)`,
  );
  lines.push('');

  const oh = r.overhead;
  lines.push('## Fixed Context Overhead');
  lines.push(
    `- **Total Fixed Prefix**: \`${fmtTok(oh.totalFixedTokens)}\` tok (${oh.pctOfLimit.toFixed(1)}% of ${fmtTok(oh.contextLimit)} window · ${oh.pctOfUsed.toFixed(1)}% of current context)`,
  );
  lines.push(
    `- **Split**: System Prompt \`${fmtTok(oh.systemPromptTokens)}\` (Skills \`${fmtTok(oh.skillsTokens)}\` · Rules \`${fmtTok(oh.rulesTokens)}\`) · Tool Schemas \`${fmtTok(oh.toolsSchemaTokens)}\` (MCP \`${fmtTok(oh.mcpToolsTokens)}\`)`,
  );
  if (r.unusedToolCount > 0) {
    lines.push(
      `- **Zero-Call Tools (loaded ≥2 sessions, 0 calls in ${r.windowDays}d)**: ${r.unusedToolCount} tools · \`${fmtTok(r.unusedToolsTokens)}\` tok · honest ${r.windowDays}d cost \`${fmtUsd(r.unusedTools14dCostUSD)}\``,
    );
  }
  lines.push('');

  if (r.mcpGroups.length > 0) {
    lines.push('## MCP Server Footprint');
    lines.push('| MCP Server | Tools | Unused | Tokens | % Ctx | 14d Calls / Loaded | Honest 14d Cost |');
    lines.push('| :--- | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const g of r.mcpGroups) {
      lines.push(
        `| \`${g.server}\` | ${g.toolCount} | ${g.unusedToolCount} | ${fmtTok(g.totalTokens)} | ${g.pctOfContext.toFixed(1)}% | ${g.recentCalls14d} / ${g.loadedSessions}s | ${fmtUsd(g.honest14dCostUSD)} |`,
      );
    }
    lines.push('');
  }

  if (r.tools.length > 0) {
    lines.push('## Top Loaded Tool Schemas');
    lines.push('| Tool | Group | Tokens | % Ctx | Session Calls | 14d Calls / Loaded | Honest 14d Cost |');
    lines.push('| :--- | :--- | ---: | ---: | ---: | ---: | ---: |');
    for (const t of r.tools.slice(0, 20)) {
      const tag = t.neverCalled ? ' *(0 calls)*' : '';
      lines.push(
        `| \`${t.name}\`${tag} | ${t.group} | ${fmtTok(t.tokens)} | ${t.pctOfContext.toFixed(1)}% | ${t.sessionCalls} | ${t.recentCalls14d} / ${t.loadedSessions}s | ${fmtUsd(t.honest14dCostUSD)} |`,
      );
    }
    lines.push('');
  }

  return lines.join('\n');
}
