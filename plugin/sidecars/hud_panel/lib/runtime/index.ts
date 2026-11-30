import { existsSync } from 'node:fs';
import { cpus, hostname, totalmem } from 'node:os';
import { join } from 'node:path';
import type { ContextTaxAudit } from '../context-tax.ts';
import {
  attributeRuntimeToConversations,
  buildLiveSubcommands,
  collectRecentCommandsFromConversations,
} from './commands-probe.ts';
import {
  applyProcessTraffic,
  buildNetworkSummary,
  collectMacNettopTraffic,
  collectSocketsForPids,
  collectSystemProxy,
  getLastDiagnosticsReport,
  readEnvProxyConfig,
  runNetworkDiagnostics,
  warmReverseDnsCache,
} from './network-probe.ts';
import {
  buildAntigravityProcessTree,
  collectAccurateMemoryMap,
  collectAllOsProcesses,
  collectProcessCwds,
  extractSidecarLabel,
  patchLatestRuntimeHistory,
} from './process-probe.ts';
import type {
  NetworkDiagnosticsReport,
  RuntimeAlert,
  RuntimeSnapshot,
} from './types.ts';

export * from './types.ts';
export {
  buildAntigravityProcessTree,
  collectAccurateMemoryMap,
  extractSidecarLabel,
  parseElapsedSec,
  parsePsOutput,
  parseTopMemOutput,
  parseWindowsProcessJson,
  redactCommandLine,
  resetRuntimeProcessState,
} from './process-probe.ts';
export {
  applyProcessTraffic,
  buildNetworkSummary,
  classifyEndpoint,
  parseLsofNetworkOutput,
  parseNettopOutput,
  parseScutilProxyOutput,
  parseSsOutput,
  parseWindowsNetJson,
  resetNetworkProbeState,
  runNetworkDiagnostics,
} from './network-probe.ts';
export {
  attributeRuntimeToConversations,
  buildLiveSubcommands,
  extractCommandTextFromToolArgs,
} from './commands-probe.ts';

const SNAPSHOT_TTL_MS = 2500;
let cachedSnapshot: RuntimeSnapshot | null = null;
let cachedAtMs = 0;
let lastBrowserSessions: Array<{ id: string; title: string; updatedMs: number }> = [];
let inFlightPromise: Promise<RuntimeSnapshot> | null = null;

export interface CollectRuntimeOptions {
  appDataDir?: string;
  contextTax?: ContextTaxAudit | null;
  conversations?: Array<{ id: string; dbPath: string; appDataDir?: string; key?: string; updatedMs?: number }>;
  titleById?: Map<string, string>;
  targetConvId?: string;
  force?: boolean;
}

function fmtMb(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function fmtAgeShort(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0m';
  if (sec < 3600) return `${Math.max(1, Math.floor(sec / 60))}m`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function detectRecentBrowserSandboxSessions(
  conversations: Array<{ id: string; appDataDir?: string; updatedMs?: number }> | undefined,
  titleById: Map<string, string> | undefined,
  defaultAppDataDir = '',
  nowMs = Date.now(),
): Array<{ id: string; title: string; updatedMs: number }> {
  if (!conversations?.length) return [];
  const SIX_HOURS_MS = 6 * 3600 * 1000;
  const out: Array<{ id: string; title: string; updatedMs: number }> = [];
  for (const c of conversations.slice(0, 18)) {
    const updatedMs = Number(c.updatedMs || 0);
    if (updatedMs > 0 && nowMs - updatedMs > SIX_HOURS_MS) continue;
    const root = c.appDataDir || defaultAppDataDir;
    if (!root) continue;
    try {
      if (existsSync(join(root, 'brain', c.id, 'browser_sandbox'))) {
        out.push({
          id: c.id,
          title: titleById?.get(c.id) || c.id.slice(0, 8),
          updatedMs,
        });
      }
    } catch {
      /* ignore */
    }
    if (out.length >= 6) break;
  }
  return out;
}

export function buildSafeKillCommand(pids: number[], platform: NodeJS.Platform = process.platform): string {
  const clean = [...new Set(pids.filter((p) => Number.isInteger(p) && p > 1))];
  if (!clean.length) return '';
  if (platform === 'win32') {
    return `Stop-Process -Id ${clean.join(',')}`;
  }
  return `kill -TERM ${clean.join(' ')}`;
}

export function buildRuntimeAlerts(
  snap: Pick<RuntimeSnapshot, 'totals' | 'mcpGroups' | 'network' | 'processes' | 'platform'>,
  extras?: { recentBrowserSessions?: Array<{ id: string; title: string; updatedMs?: number }> },
): RuntimeAlert[] {
  const alerts: RuntimeAlert[] = [];

  const orphanMcps = snap.mcpGroups.filter((g) => g.orphanCount > 0);
  if (orphanMcps.length > 0) {
    const count = orphanMcps.reduce((s, g) => s + g.orphanCount, 0);
    const rss = orphanMcps.reduce((s, g) => s + g.rssBytes, 0);
    const orphanPids = (snap.processes || [])
      .filter((p) => p.category === 'mcp' && p.isOrphan)
      .map((p) => p.pid);
    alerts.push({
      id: 'orphan-mcp',
      kind: 'orphan_mcp',
      severity: 'bad',
      title: `${count} orphan MCP process${count > 1 ? 'es' : ''}`,
      detail: `${orphanMcps.map((g) => g.server).slice(0, 3).join(', ')} detached from parent`,
      metric: fmtMb(rss),
      ...(orphanPids.length ? { actionCommand: buildSafeKillCommand(orphanPids, snap.platform) } : {}),
    });
  }

  const idleHeavy = snap.mcpGroups.filter((g) => g.idleHeavy);
  if (idleHeavy.length > 0) {
    const rss = idleHeavy.reduce((s, g) => s + g.rssBytes, 0);
    alerts.push({
      id: 'idle-heavy-mcp',
      kind: 'idle_heavy_mcp',
      severity: 'warn',
      title: `${idleHeavy.length} unused MCP server${idleHeavy.length > 1 ? 's' : ''} consuming RAM`,
      detail: `${idleHeavy.map((g) => g.server).slice(0, 3).join(', ')} — 0 calls in 14d`,
      metric: fmtMb(rss),
    });
  }

  const dupMcps = snap.mcpGroups.filter((g) => g.duplicate && g.instances >= 3);
  if (dupMcps.length > 0) {
    const top = dupMcps[0];
    alerts.push({
      id: 'dup-mcp',
      kind: 'duplicate_mcp',
      severity: 'info',
      title: `${top.server} spawned ${top.instances}x`,
      detail: 'Multiple workspace instances running concurrently',
      metric: fmtMb(top.rssBytes),
    });
  }

  if (snap.totals.closeWaitCount >= 4) {
    const leakers = (snap.processes || [])
      .filter((p) => p.closeWaitCount > 0)
      .sort((a, b) => b.closeWaitCount - a.closeWaitCount)
      .slice(0, 2)
      .map((p) => `${p.label}(${p.closeWaitCount})`)
      .join(', ');
    alerts.push({
      id: 'close-wait-leak',
      kind: 'close_wait_leak',
      severity: snap.totals.closeWaitCount >= 12 ? 'bad' : 'warn',
      title: `${snap.totals.closeWaitCount} sockets stuck in CLOSE_WAIT`,
      detail: leakers ? `Potential socket leak in ${leakers}` : 'Unclosed half-open sockets detected',
      metric: `${snap.totals.closeWaitCount}`,
    });
  }

  if (snap.totals.totalRssBytes >= 6 * 1024 * 1024 * 1024 || snap.totals.pctOfSystemMem >= 35) {
    alerts.push({
      id: 'high-memory',
      kind: 'high_memory',
      severity: snap.totals.pctOfSystemMem >= 50 ? 'bad' : 'warn',
      title: `Antigravity stack using ${fmtMb(snap.totals.totalRssBytes)}`,
      detail: `${snap.totals.pctOfSystemMem.toFixed(1)}% of system RAM across ${snap.totals.processCount} processes`,
      metric: `${snap.totals.pctOfSystemMem.toFixed(0)}%`,
    });
  }

  if (snap.network.proxyAudit.proxyMismatch) {
    alerts.push({
      id: 'proxy-mismatch',
      kind: 'proxy_mismatch',
      severity: 'warn',
      title: 'Split proxy routing detected',
      detail: snap.network.proxyAudit.summary,
    });
  }

  if (snap.network.lastDiagnostics?.verdict === 'fail') {
    alerts.push({
      id: 'diag-fail',
      kind: 'diag_fail',
      severity: 'bad',
      title: 'Network diagnostic check failed',
      detail: snap.network.lastDiagnostics.summary,
    });
  }

  // Stale dev servers left running >= 1 hour after agent verification
  const STALE_DEV_SEC = 3600;
  const procs = snap.processes || [];
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const kidsByPpid = new Map<number, number[]>();
  for (const p of procs) {
    const arr = kidsByPpid.get(p.ppid);
    if (arr) arr.push(p.pid);
    else kidsByPpid.set(p.ppid, [p.pid]);
  }
  const staleDevPorts = (snap.network.listenPorts || []).filter((lp) => {
    if (!lp.isDevServer) return false;
    const owner = byPid.get(lp.pid);
    return Boolean(owner && owner.elapsedSec >= STALE_DEV_SEC);
  });
  if (staleDevPorts.length > 0) {
    const stalePidSet = new Set<number>();
    const convRefMap = new Map<string, string>();
    const descParts: string[] = [];
    for (const lp of staleDevPorts) {
      const owner = byPid.get(lp.pid);
      if (!owner) continue;
      descParts.push(`:${lp.port} ${lp.label} (${fmtAgeShort(owner.elapsedSec)})`);
      if (lp.conversationId) {
        convRefMap.set(lp.conversationId, lp.conversationTitle || lp.conversationId.slice(0, 8));
      }
      // Walk up to top subcmd wrapper (e.g. npm/pnpm) & down to child workers (e.g. esbuild)
      let root = owner;
      let guard = 0;
      while (guard++ < 4) {
        const parent = byPid.get(root.ppid);
        if (parent && parent.category === 'subcmd') root = parent;
        else break;
      }
      const stack = [root.pid];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        if (stalePidSet.has(cur)) continue;
        stalePidSet.add(cur);
        for (const kid of kidsByPpid.get(cur) || []) {
          const kp = byPid.get(kid);
          if (kp && kp.category === 'subcmd') stack.push(kid);
        }
      }
    }
    let staleBytes = 0;
    for (const pid of stalePidSet) {
      const p = byPid.get(pid);
      if (p) staleBytes += p.memBytes || p.rssBytes;
    }
    const stalePids = [...stalePidSet];
    const convRefs = [...convRefMap.entries()].slice(0, 3).map(([id, title]) => ({ id, title }));
    alerts.push({
      id: 'stale-dev-server',
      kind: 'stale_dev_server',
      severity: 'warn',
      title: `${staleDevPorts.length} dev server${staleDevPorts.length > 1 ? 's' : ''} running ≥1h`,
      detail: descParts.slice(0, 3).join(', '),
      metric: fmtMb(staleBytes),
      ...(stalePids.length ? { actionCommand: buildSafeKillCommand(stalePids, snap.platform) } : {}),
      ...(convRefs.length ? { conversationRefs: convRefs } : {}),
    });
  }

  // High GPU / WebView load hinting at unclosed built-in verification browser or WebGL tabs
  const gpuProc = procs.find((p) => p.category === 'ui' && (p.label === 'Antigravity GPU' || /gpu/i.test(p.roleDetail)));
  const renderers = procs.filter((p) => p.category === 'ui' && p.label === 'Antigravity Renderer');
  const maxRendererBytes = renderers.reduce((m, p) => Math.max(m, p.memBytes || p.rssBytes), 0);
  const recentBrowserSessions = extras?.recentBrowserSessions || [];
  const highGpuCpu = Boolean(gpuProc && gpuProc.cpuPct >= 25);
  const heavyRendererAndGpu = Boolean(
    gpuProc && gpuProc.cpuPct >= 15 && maxRendererBytes >= 900 * 1024 * 1024 && recentBrowserSessions.length > 0,
  );
  if (gpuProc && (highGpuCpu && (recentBrowserSessions.length > 0 || renderers.length >= 4) || heavyRendererAndGpu)) {
    const refs = recentBrowserSessions.slice(0, 3).map((s) => ({ id: s.id, title: s.title }));
    alerts.push({
      id: 'heavy-webview-gpu',
      kind: 'heavy_webview_gpu',
      severity: gpuProc.cpuPct >= 40 ? 'warn' : 'info',
      title: `High GPU / WebView load (GPU ${gpuProc.cpuPct.toFixed(0)}% · ${renderers.length} renderers)`,
      detail:
        recentBrowserSessions.length > 0
          ? `${recentBrowserSessions.length} recent browser_sandbox chat${recentBrowserSessions.length > 1 ? 's' : ''} — check unclosed verification / WebGL tabs`
          : 'Sustained GPU compositor load — check open WebView / preview tabs',
      metric: `${gpuProc.cpuPct.toFixed(0)}% GPU`,
      ...(refs.length ? { conversationRefs: refs } : {}),
    });
  }

  return alerts;
}

async function collectRuntimeSnapshotUncached(opts: CollectRuntimeOptions): Promise<RuntimeSnapshot> {
  const t0 = Date.now();
  const [allProcs, systemProxy, macTopMem, nettopMap] = await Promise.all([
    collectAllOsProcesses(),
    collectSystemProxy(),
    process.platform === 'darwin' ? collectAccurateMemoryMap() : Promise.resolve({ metric: 'rss' as const, map: new Map<number, number>() }),
    collectMacNettopTraffic(),
  ]);

  let memMetric = macTopMem.metric;
  let memMap = macTopMem.map;

  // On Linux, read PSS only for Antigravity PIDs after initial tree pass
  let tree = buildAntigravityProcessTree(allProcs, {
    appDataDir: opts.appDataDir || '',
    contextTax: opts.contextTax || null,
    memOverrideByPid: memMap.size > 0 ? memMap : undefined,
    memoryMetric: memMetric,
    nowMs: t0,
    recordHistory: process.platform !== 'linux',
  });

  if (process.platform === 'linux') {
    const linuxPss = await collectAccurateMemoryMap(tree.processes.map((p) => p.pid));
    memMetric = linuxPss.metric;
    memMap = linuxPss.map;
    tree = buildAntigravityProcessTree(allProcs, {
      appDataDir: opts.appDataDir || '',
      contextTax: opts.contextTax || null,
      memOverrideByPid: memMap.size > 0 ? memMap : undefined,
      memoryMetric: memMetric,
      nowMs: t0,
      recordHistory: true,
    });
  }

  const targetPids = tree.processes.map((p) => p.pid);
  const cwdTargetPids = tree.processes
    .filter((p) => p.category === 'subcmd' || p.category === 'mcp' || p.category === 'ls' || p.category === 'sidecar')
    .map((p) => p.pid);

  const [sockRes, cwdMap] = await Promise.all([
    collectSocketsForPids(targetPids),
    collectProcessCwds(cwdTargetPids),
  ]);

  const renamedPids = new Map<number, string>();
  for (const p of tree.processes) {
    const cwd = cwdMap.get(p.pid);
    if (cwd) {
      p.cwd = cwd;
      if (p.category === 'sidecar' && !p.isSelf) {
        const refined = extractSidecarLabel(p.commandRedacted, cwd);
        if (refined && refined !== 'Sidecar') {
          p.label = refined;
          renamedPids.set(p.pid, refined);
        }
        if (/[\\/]builtin[\\/]plugins[\\/]/i.test(cwd)) {
          p.roleDetail = 'Built-in Sidecar';
        }
      }
    }
  }
  if (renamedPids.size > 0) {
    for (const [pid, label] of renamedPids.entries()) {
      const chain = tree.parentChainByPid.get(pid);
      if (chain && chain.length > 0) {
        chain[chain.length - 1] = label;
      }
    }
  }

  await warmReverseDnsCache(sockRes.sockets, 150, t0);

  const netSummary = buildNetworkSummary(
    sockRes.sockets,
    tree.processes,
    systemProxy,
    readEnvProxyConfig(),
    Date.now(),
    true,
  );
  const traffic = applyProcessTraffic(tree.processes, nettopMap, t0);
  const enrichedHistory = patchLatestRuntimeHistory({
    rxBytesPerSec: traffic.totalRxBytesPerSec,
    txBytesPerSec: traffic.totalTxBytesPerSec,
    activeSocketCount: netSummary.activeSocketCount,
  });

  const recentCommandsPool = opts.conversations?.length
    ? collectRecentCommandsFromConversations(opts.conversations, opts.titleById, opts.targetConvId, 96)
    : [];
  const recentCommands = recentCommandsPool.slice(0, 24);

  const targetConvId = opts.targetConvId || '';
  const targetConvTitle = targetConvId ? opts.titleById?.get(targetConvId) || '' : '';
  attributeRuntimeToConversations({
    processes: tree.processes,
    mcpGroups: tree.mcpGroups,
    recentCommands: recentCommandsPool,
    listenPorts: netSummary.listenPorts,
    titleById: opts.titleById,
    targetConvId,
    targetConvTitle,
  });

  const liveCommands = buildLiveSubcommands(tree.processes, tree.parentChainByPid);

  const sysMem = totalmem();
  const pctOfSystemMem = sysMem > 0 ? Math.round((tree.totalRssBytes / sysMem) * 1000) / 10 : 0;
  const cpuCores = Math.max(1, cpus().length || 1);
  const cpuNormalizedPct = Math.round((tree.totalCpuPct / cpuCores) * 10) / 10;
  const cpuMetricSource = process.platform === 'win32' ? 'none' : 'ps_pcpu';

  const base: Omit<RuntimeSnapshot, 'alerts' | 'markdownReport'> = {
    available: true,
    collectedAtMs: Date.now(),
    collectDurationMs: Date.now() - t0,
    platform: process.platform,
    hostname: hostname(),
    memoryMetric: tree.memoryMetric,
    ...(targetConvId ? { targetConversation: { id: targetConvId, title: targetConvTitle } } : {}),
    totals: {
      processCount: tree.processes.length,
      totalRssBytes: tree.totalRssBytes,
      totalRawRssBytes: tree.totalRawRssBytes,
      totalCpuPct: tree.totalCpuPct,
      cpuCores,
      cpuNormalizedPct,
      cpuMetricSource,
      systemTotalMemBytes: sysMem,
      pctOfSystemMem,
      externalHostCount: netSummary.externalHostCount,
      activeSocketCount: netSummary.activeSocketCount,
      closeWaitCount: netSummary.closeWaitCount,
      listenPortCount: netSummary.listenPorts.length,
      liveSubcommandCount: liveCommands.length,
      totalBytesIn: traffic.totalBytesIn,
      totalBytesOut: traffic.totalBytesOut,
      totalRxBytesPerSec: traffic.totalRxBytesPerSec,
      totalTxBytesPerSec: traffic.totalTxBytesPerSec,
      trafficAvailable: traffic.trafficAvailable,
    },
    categories: tree.categories,
    processes: tree.processes,
    mcpGroups: tree.mcpGroups,
    history: enrichedHistory.length ? enrichedHistory : tree.history,
    recentExited: tree.recentExited,
    network: {
      available: sockRes.available,
      source: sockRes.source,
      endpoints: netSummary.endpoints,
      listenPorts: netSummary.listenPorts,
      proxyAudit: netSummary.proxyAudit,
      lastDiagnostics: getLastDiagnosticsReport(),
    },
    commands: {
      live: liveCommands,
      recent: recentCommands,
    },
  };

  const recentBrowserSessions = detectRecentBrowserSandboxSessions(
    opts.conversations,
    opts.titleById,
    opts.appDataDir || '',
    t0,
  );
  lastBrowserSessions = recentBrowserSessions;

  const full: RuntimeSnapshot = {
    ...base,
    alerts: buildRuntimeAlerts(base, { recentBrowserSessions }),
  };
  full.markdownReport = formatRuntimeMarkdown(full);
  return full;
}

export async function collectRuntimeSnapshot(opts: CollectRuntimeOptions = {}): Promise<RuntimeSnapshot> {
  const now = Date.now();
  if (!opts.force && cachedSnapshot && now - cachedAtMs < SNAPSHOT_TTL_MS) {
    return cachedSnapshot;
  }
  if (inFlightPromise) return inFlightPromise;
  inFlightPromise = collectRuntimeSnapshotUncached(opts)
    .then((snap) => {
      cachedSnapshot = snap;
      cachedAtMs = Date.now();
      return snap;
    })
    .finally(() => {
      inFlightPromise = null;
    });
  return inFlightPromise;
}

export async function triggerNetworkDiagnostics(): Promise<NetworkDiagnosticsReport> {
  const report = await runNetworkDiagnostics();
  if (cachedSnapshot) {
    cachedSnapshot = {
      ...cachedSnapshot,
      network: {
        ...cachedSnapshot.network,
        lastDiagnostics: report,
      },
    };
    cachedSnapshot.alerts = buildRuntimeAlerts(cachedSnapshot, {
      recentBrowserSessions: lastBrowserSessions,
    });
  }
  return report;
}

export function formatRuntimeMarkdown(snap: RuntimeSnapshot): string {
  const lines: string[] = [];
  const metricLabel = snap.memoryMetric === 'footprint' ? 'Footprint' : snap.memoryMetric === 'pss' ? 'PSS' : 'RSS';
  lines.push(`# AGY-HUD Runtime Inspection (${snap.platform})`);
  lines.push('');
  lines.push(
    `- **Total Memory (${metricLabel})**: ${fmtMb(snap.totals.totalRssBytes)} (${snap.totals.pctOfSystemMem.toFixed(1)}% of ${fmtMb(snap.totals.systemTotalMemBytes)})${snap.memoryMetric !== 'rss' && snap.totals.totalRawRssBytes > 0 ? ` · Raw RSS: ${fmtMb(snap.totals.totalRawRssBytes)}` : ''}`,
  );
  lines.push(
    `- **Processes**: ${snap.totals.processCount} · **CPU**: ${snap.totals.totalCpuPct.toFixed(1)}% (${snap.totals.cpuNormalizedPct.toFixed(1)}% of ${snap.totals.cpuCores} cores, per-core ps %CPU) · **Active Sockets**: ${snap.totals.activeSocketCount} (${snap.totals.externalHostCount} external hosts${snap.totals.closeWaitCount > 0 ? `, ${snap.totals.closeWaitCount} CLOSE_WAIT` : ''}) · **Listen Ports**: ${snap.totals.listenPortCount}`,
  );
  if (snap.totals.trafficAvailable) {
    lines.push(`- **Network I/O**: RX ${fmtMb(snap.totals.totalBytesIn)} · TX ${fmtMb(snap.totals.totalBytesOut)}`);
  }
  lines.push(`- **Proxy Audit**: ${snap.network.proxyAudit.summary}`);
  if (snap.targetConversation?.id) {
    lines.push(`- **Target Conversation**: ${snap.targetConversation.title || snap.targetConversation.id}`);
  }

  if (snap.alerts.length) {
    lines.push('');
    lines.push('## Alerts');
    for (const a of snap.alerts) {
      lines.push(`- [${a.severity.toUpperCase()}] **${a.title}**${a.metric ? ` (${a.metric})` : ''}: ${a.detail}`);
    }
  }

  if (snap.categories.length) {
    lines.push('');
    lines.push('## Memory by Role');
    for (const c of snap.categories) {
      lines.push(`- \`${c.category}\`: ${fmtMb(c.rssBytes)} (${c.pctOfRss.toFixed(1)}%) · ${c.count} procs · ${c.cpuPct.toFixed(1)}% CPU`);
    }
  }

  if (snap.mcpGroups.length) {
    lines.push('');
    lines.push('## MCP Servers (Runtime x Context Tax)');
    for (const g of snap.mcpGroups) {
      const taxPart = g.recentCalls14d !== null
        ? ` · 14d calls: ${g.recentCalls14d}${g.contextTokens ? ` · ${g.contextTokens} tok` : ''}`
        : '';
      const flags = [
        g.idleHeavy ? 'IDLE-HEAVY' : '',
        g.orphanCount > 0 ? `ORPHAN(${g.orphanCount})` : '',
        g.duplicate ? `${g.instances}x` : '',
      ].filter(Boolean).join(', ');
      lines.push(`- **${g.server}**: ${fmtMb(g.rssBytes)} · ${g.cpuPct.toFixed(1)}% CPU${taxPart}${flags ? ` [${flags}]` : ''}`);
    }
  }

  if (snap.network.endpoints.length) {
    lines.push('');
    lines.push('## Active Network Endpoints');
    for (const ep of snap.network.endpoints.slice(0, 15)) {
      const procs = ep.processes.map((p) => `${p.label}(${p.count})`).join(', ');
      lines.push(`- **${ep.host}** [${ep.category}] ports: ${ep.ports.join(',')} · ${ep.establishedCount}/${ep.connectionCount} est · ${procs}`);
    }
  }

  if (snap.network.listenPorts.length) {
    lines.push('');
    lines.push('## Local Listening Ports');
    for (const lp of snap.network.listenPorts.slice(0, 15)) {
      lines.push(`- \`:${lp.port}\` (${lp.protocol}) — ${lp.label} (PID ${lp.pid})`);
    }
  }

  if (snap.network.lastDiagnostics) {
    lines.push('');
    lines.push(`## Network Diagnostics (${snap.network.lastDiagnostics.verdict.toUpperCase()})`);
    lines.push(`> ${snap.network.lastDiagnostics.summary}`);
    for (const c of snap.network.lastDiagnostics.checks) {
      const lat = c.latencyMs !== null ? ` (${c.latencyMs}ms)` : '';
      lines.push(`- [${c.status.toUpperCase()}] \`${c.id}\`${lat}: ${c.detail}`);
    }
  }

  if (snap.commands.live.length || snap.commands.recent.length) {
    lines.push('');
    lines.push('## Subcommands');
    if (snap.commands.live.length) {
      lines.push('### Live Running');
      for (const c of snap.commands.live.slice(0, 10)) {
        lines.push(`- PID ${c.pid} (${fmtMb(c.rssBytes)}, ${c.cpuPct}% CPU): \`${c.commandRedacted}\`${c.cwd ? ` @ ${c.cwd}` : ''}`);
      }
    }
    if (snap.commands.recent.length) {
      lines.push('### Recent Executed');
      for (const c of snap.commands.recent.slice(0, 10)) {
        lines.push(`- [${c.toolName}] \`${c.commandRedacted}\``);
      }
    }
  }

  return lines.join('\n');
}
