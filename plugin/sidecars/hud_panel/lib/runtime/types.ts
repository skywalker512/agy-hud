export type RuntimeProcessCategory =
  | 'ui'
  | 'ls'
  | 'mcp'
  | 'sidecar'
  | 'subcmd'
  | 'browser'
  | 'other';

export interface RawOsProcess {
  pid: number;
  ppid: number;
  cpuPct: number;
  rssBytes: number;
  elapsedSec: number;
  state: string;
  command: string;
}

export type AttributionKind = 'exact' | 'matched' | 'used_in_chat' | 'shared';

export type MemoryMetricKind = 'footprint' | 'pss' | 'rss';

export interface RuntimeProcess {
  pid: number;
  ppid: number;
  depth: number;
  category: RuntimeProcessCategory;
  label: string;
  roleDetail: string;
  mcpServer?: string;
  isOrphan?: boolean;
  isZombie?: boolean;
  isSelf?: boolean;
  cpuPct: number;
  /** Primary memory figure: macOS phys_footprint (top MEM) or Linux PSS when available, else RSS */
  memBytes: number;
  rssBytes: number;
  elapsedSec: number;
  state: string;
  cwd?: string;
  commandRedacted: string;
  socketCount: number;
  closeWaitCount: number;
  listenPorts: number[];
  bytesIn?: number;
  bytesOut?: number;
  rxBytesPerSec?: number;
  txBytesPerSec?: number;
  conversationId?: string;
  conversationTitle?: string;
  attributionKind?: AttributionKind;
}

export interface RuntimeCategorySummary {
  category: RuntimeProcessCategory;
  count: number;
  rssBytes: number;
  cpuPct: number;
  pctOfRss: number;
}

export interface RuntimeMcpGroup {
  server: string;
  instances: number;
  pids: number[];
  rssBytes: number;
  cpuPct: number;
  orphanCount: number;
  duplicate: boolean;
  /** Cross-referenced from ContextTaxAudit when available */
  sessionCalls: number | null;
  usedInTargetConv: boolean;
  recentCalls14d: number | null;
  contextTokens: number | null;
  unusedToolCount: number | null;
  idleHeavy: boolean;
}

export interface RuntimeHistoryPoint {
  tsMs: number;
  totalRssBytes: number;
  cpuPct: number;
  processCount: number;
  rxBytesPerSec?: number;
  txBytesPerSec?: number;
  activeSocketCount?: number;
}

export interface RuntimeExitedProcess {
  pid: number;
  category: RuntimeProcessCategory;
  label: string;
  peakRssBytes: number;
  exitedAtMs: number;
  commandRedacted: string;
}

export type EndpointCategory =
  | 'google_ai'
  | 'local_proxy'
  | 'local_ipc'
  | 'cloudflare'
  | 'github'
  | 'ai_provider'
  | 'lan'
  | 'external';

export interface RawSocketEntry {
  pid: number;
  protocol: 'tcp' | 'udp';
  localAddr: string;
  localPort: number;
  remoteAddr: string;
  remotePort: number;
  state: string;
}

export interface RuntimeSocketProcessRef {
  pid: number;
  label: string;
  category: RuntimeProcessCategory;
  ports: number[];
  states: string[];
  count: number;
}

export interface RuntimeEndpointGroup {
  host: string;
  ip: string;
  resolvedName: string;
  category: EndpointCategory;
  connectionCount: number;
  establishedCount: number;
  ports: number[];
  states: string[];
  processes: RuntimeSocketProcessRef[];
}

export interface RuntimeListenPort {
  port: number;
  protocol: 'tcp' | 'udp';
  bindAddr: string;
  pid: number;
  label: string;
  category: RuntimeProcessCategory;
  isDevServer?: boolean;
  elapsedSec?: number;
  conversationId?: string;
  conversationTitle?: string;
}

export interface SystemProxyInfo {
  httpEnabled: boolean;
  httpHost: string;
  httpPort: number;
  httpsEnabled: boolean;
  httpsHost: string;
  httpsPort: number;
  socksEnabled: boolean;
  socksHost: string;
  socksPort: number;
  pacEnabled: boolean;
  pacUrl: string;
  source: 'scutil' | 'env' | 'winreg' | 'none';
}

export interface RuntimeProxyAudit {
  systemProxy: SystemProxyInfo;
  envProxy: {
    httpProxy: string;
    httpsProxy: string;
    allProxy: string;
    noProxy: string;
  };
  observedProxyConnections: number;
  observedDirectExternalConnections: number;
  proxyMismatch: boolean;
  summary: string;
}

export type DiagnosticCheckStatus = 'ok' | 'warn' | 'fail' | 'skip';

export interface NetworkDiagnosticCheck {
  id: 'local_ls' | 'dns' | 'tls_alpn' | 'proxy' | 'cloud_http';
  status: DiagnosticCheckStatus;
  latencyMs: number | null;
  detail: string;
  meta?: Record<string, string | number | boolean>;
}

export interface NetworkDiagnosticsReport {
  ranAtMs: number;
  verdict: 'ok' | 'warn' | 'fail';
  checks: NetworkDiagnosticCheck[];
  summary: string;
}

export interface RuntimeCommandLive {
  pid: number;
  ppid: number;
  label: string;
  parentChain: string[];
  cwd: string;
  commandRedacted: string;
  elapsedSec: number;
  rssBytes: number;
  cpuPct: number;
  listenPorts: number[];
  isOrphan: boolean;
  conversationId?: string;
  conversationTitle?: string;
  attributionKind?: AttributionKind;
}

export interface RuntimeCommandRecent {
  commandRedacted: string;
  toolName: string;
  tsMs: number;
  durationMs: number | null;
  conversationId: string;
  conversationTitle: string;
}

export interface RuntimeAlert {
  id: string;
  kind:
    | 'orphan_mcp'
    | 'duplicate_mcp'
    | 'idle_heavy_mcp'
    | 'high_memory'
    | 'proxy_mismatch'
    | 'close_wait_leak'
    | 'stale_dev_server'
    | 'heavy_webview_gpu'
    | 'diag_fail';
  severity: 'warn' | 'bad' | 'info';
  title: string;
  detail: string;
  metric?: string;
  /** Optional safe copyable shell command (read-only UI never auto-executes) */
  actionCommand?: string;
  /** Optional related conversations for one-click jump in UI */
  conversationRefs?: Array<{ id: string; title: string }>;
}

export interface RuntimeSnapshot {
  available: boolean;
  collectedAtMs: number;
  collectDurationMs: number;
  platform: NodeJS.Platform;
  hostname: string;
  memoryMetric: MemoryMetricKind;
  targetConversation?: {
    id: string;
    title: string;
  };
  totals: {
    processCount: number;
    totalRssBytes: number;
    totalRawRssBytes: number;
    /** Sum of per-core %CPU across all Antigravity processes (100% = 1 full logical core, matching macOS Activity Monitor / ps) */
    totalCpuPct: number;
    /** Logical CPU cores on this host */
    cpuCores: number;
    /** Normalized total CPU share across all cores: totalCpuPct / cpuCores (0–100%) */
    cpuNormalizedPct: number;
    cpuMetricSource: 'ps_pcpu' | 'none';
    systemTotalMemBytes: number;
    pctOfSystemMem: number;
    externalHostCount: number;
    activeSocketCount: number;
    closeWaitCount: number;
    listenPortCount: number;
    liveSubcommandCount: number;
    totalBytesIn: number;
    totalBytesOut: number;
    totalRxBytesPerSec: number;
    totalTxBytesPerSec: number;
    trafficAvailable: boolean;
  };
  categories: RuntimeCategorySummary[];
  processes: RuntimeProcess[];
  mcpGroups: RuntimeMcpGroup[];
  history: RuntimeHistoryPoint[];
  recentExited: RuntimeExitedProcess[];
  network: {
    available: boolean;
    source: 'lsof' | 'ss' | 'netstat' | 'powershell' | 'none';
    endpoints: RuntimeEndpointGroup[];
    listenPorts: RuntimeListenPort[];
    proxyAudit: RuntimeProxyAudit;
    lastDiagnostics: NetworkDiagnosticsReport | null;
  };
  commands: {
    live: RuntimeCommandLive[];
    recent: RuntimeCommandRecent[];
  };
  alerts: RuntimeAlert[];
  markdownReport?: string;
  error?: string;
}
