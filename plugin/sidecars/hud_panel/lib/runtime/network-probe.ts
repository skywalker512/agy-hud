import { execFile } from 'node:child_process';
import { promises as dnsPromises } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { isLoopbackHost, normalizeLsBaseUrl } from '../ls-client.ts';
import { redactCommandLine } from './process-probe.ts';
import type {
  EndpointCategory,
  NetworkDiagnosticCheck,
  NetworkDiagnosticsReport,
  RawSocketEntry,
  RuntimeEndpointGroup,
  RuntimeListenPort,
  RuntimeProcess,
  RuntimeProxyAudit,
  RuntimeSocketProcessRef,
  SystemProxyInfo,
} from './types.ts';

const COMMON_PROXY_PORTS = new Set([
  1080, 1081, 1086, 1087, 6152, 6153, 7890, 7891, 7897, 8080, 8118, 8888, 9090, 9091,
  10808, 10809, 20170, 20171, 33210, 33211,
]);

const DNS_CACHE_TTL_MS = 5 * 60_000;
const reverseDnsCache = new Map<string, { name: string; atMs: number }>();
const reverseDnsInFlight = new Set<string>();
const prevTrafficByPid = new Map<number, { bytesIn: number; bytesOut: number; tsMs: number }>();
let lastDiagnosticsReport: NetworkDiagnosticsReport | null = null;

export function getLastDiagnosticsReport(): NetworkDiagnosticsReport | null {
  return lastDiagnosticsReport;
}

export function resetNetworkProbeState() {
  reverseDnsCache.clear();
  reverseDnsInFlight.clear();
  prevTrafficByPid.clear();
  lastDiagnosticsReport = null;
}

/**
 * Parse macOS `nettop -n -P -L 1 -x -J bytes_in,bytes_out` (~15ms, no sudo).
 * Example lines:
 *   ,bytes_in,bytes_out,
 *   language_server.1234,525381,211403,
 */
export function parseNettopOutput(stdout: string): Map<number, { bytesIn: number; bytesOut: number }> {
  const out = new Map<number, { bytesIn: number; bytesOut: number }>();
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(',bytes_in')) continue;
    const parts = line.split(',');
    if (parts.length < 3) continue;
    const procCol = parts[0].trim();
    const dotIdx = procCol.lastIndexOf('.');
    if (dotIdx < 0) continue;
    const pid = Number.parseInt(procCol.slice(dotIdx + 1), 10);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const bytesIn = Number.parseInt(parts[1], 10) || 0;
    const bytesOut = Number.parseInt(parts[2], 10) || 0;
    out.set(pid, { bytesIn, bytesOut });
  }
  return out;
}

export function collectMacNettopTraffic(): Promise<Map<number, { bytesIn: number; bytesOut: number }>> {
  if (process.platform !== 'darwin') {
    return Promise.resolve(new Map());
  }
  return new Promise((resolve) => {
    execFile(
      'nettop',
      ['-n', '-P', '-L', '1', '-x', '-J', 'bytes_in,bytes_out'],
      { encoding: 'utf8', timeout: 1200, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(new Map());
          return;
        }
        resolve(parseNettopOutput(stdout));
      },
    );
  });
}

export function applyProcessTraffic(
  processes: RuntimeProcess[],
  trafficMap: Map<number, { bytesIn: number; bytesOut: number }>,
  nowMs = Date.now(),
): {
  trafficAvailable: boolean;
  totalBytesIn: number;
  totalBytesOut: number;
  totalRxBytesPerSec: number;
  totalTxBytesPerSec: number;
} {
  let totalBytesIn = 0;
  let totalBytesOut = 0;
  let totalRxBytesPerSec = 0;
  let totalTxBytesPerSec = 0;
  let matched = 0;

  const activePids = new Set<number>();
  for (const p of processes) {
    activePids.add(p.pid);
    const t = trafficMap.get(p.pid);
    if (!t) continue;
    matched += 1;
    p.bytesIn = t.bytesIn;
    p.bytesOut = t.bytesOut;
    totalBytesIn += t.bytesIn;
    totalBytesOut += t.bytesOut;

    const prev = prevTrafficByPid.get(p.pid);
    if (prev && nowMs > prev.tsMs) {
      const dtSec = (nowMs - prev.tsMs) / 1000;
      if (dtSec >= 0.25 && dtSec <= 60) {
        const dIn = Math.max(0, t.bytesIn - prev.bytesIn);
        const dOut = Math.max(0, t.bytesOut - prev.bytesOut);
        p.rxBytesPerSec = Math.round(dIn / dtSec);
        p.txBytesPerSec = Math.round(dOut / dtSec);
        totalRxBytesPerSec += p.rxBytesPerSec;
        totalTxBytesPerSec += p.txBytesPerSec;
      }
    }
    prevTrafficByPid.set(p.pid, { bytesIn: t.bytesIn, bytesOut: t.bytesOut, tsMs: nowMs });
  }

  for (const pid of prevTrafficByPid.keys()) {
    if (!activePids.has(pid)) prevTrafficByPid.delete(pid);
  }

  return {
    trafficAvailable: trafficMap.size > 0 && matched > 0,
    totalBytesIn,
    totalBytesOut,
    totalRxBytesPerSec,
    totalTxBytesPerSec,
  };
}

function splitHostPort(token: string): { addr: string; port: number } | null {
  const s = String(token || '').trim();
  if (!s) return null;
  if (s.startsWith('[')) {
    const close = s.indexOf(']');
    if (close < 0) return null;
    const addr = s.slice(1, close);
    const portStr = s.slice(close + 2);
    const port = portStr === '*' ? 0 : Number.parseInt(portStr, 10);
    return { addr, port: Number.isFinite(port) ? port : 0 };
  }
  const lastColon = s.lastIndexOf(':');
  if (lastColon < 0) return null;
  const addr = s.slice(0, lastColon);
  const portStr = s.slice(lastColon + 1);
  const port = portStr === '*' ? 0 : Number.parseInt(portStr, 10);
  return { addr, port: Number.isFinite(port) ? port : 0 };
}

/**
 * Parse output of `lsof -nP -i -a -p <pids>` (macOS / Linux).
 * Example lines:
 *   language_ 1234 sky 42u IPv4 0x... 0t0 TCP 127.0.0.1:51234 (LISTEN)
 *   node      5678 sky 18u IPv4 0x... 0t0 TCP 192.168.1.5:59012->142.250.190.10:443 (ESTABLISHED)
 *   node      5678 sky 19u IPv6 0x... 0t0 TCP [::1]:54321->[::1]:7890 (ESTABLISHED)
 */
export function parseLsofNetworkOutput(stdout: string): RawSocketEntry[] {
  const out: RawSocketEntry[] = [];
  const lines = String(stdout || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('COMMAND ')) continue;
    const protoMatch = /\s(TCP|UDP)\s+(.+)$/.exec(line);
    if (!protoMatch) continue;
    const prefixCols = line.slice(0, protoMatch.index).trim().split(/\s+/);
    const pid = Number.parseInt(prefixCols[1] || '0', 10);
    if (!Number.isInteger(pid) || pid <= 0) continue;

    const protocol = protoMatch[1].toLowerCase() as 'tcp' | 'udp';
    let rest = protoMatch[2].trim();
    let state = protocol === 'udp' ? 'UDP' : '';
    const stateMatch = /\s+\(([A-Z_]+)\)\s*$/.exec(rest);
    if (stateMatch) {
      state = stateMatch[1];
      rest = rest.slice(0, stateMatch.index).trim();
    }

    const arrowIdx = rest.indexOf('->');
    if (arrowIdx >= 0) {
      const local = splitHostPort(rest.slice(0, arrowIdx));
      const remote = splitHostPort(rest.slice(arrowIdx + 2));
      if (!local || !remote) continue;
      out.push({
        pid,
        protocol,
        localAddr: local.addr,
        localPort: local.port,
        remoteAddr: remote.addr,
        remotePort: remote.port,
        state: state || 'CONNECTED',
      });
    } else {
      const local = splitHostPort(rest);
      if (!local) continue;
      out.push({
        pid,
        protocol,
        localAddr: local.addr,
        localPort: local.port,
        remoteAddr: '',
        remotePort: 0,
        state: state || (protocol === 'udp' ? 'LISTEN' : 'LISTEN'),
      });
    }
  }
  return out;
}

/**
 * Parse output of Linux `ss -tunp` filtered to target PIDs.
 */
export function parseSsOutput(stdout: string, allowedPids?: Set<number>): RawSocketEntry[] {
  const out: RawSocketEntry[] = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('Netid')) continue;
    const pidMatch = /pid=(\d+)/.exec(line);
    if (!pidMatch) continue;
    const pid = Number.parseInt(pidMatch[1], 10);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (allowedPids && !allowedPids.has(pid)) continue;

    const cols = line.split(/\s+/);
    if (cols.length < 6) continue;
    const proto = cols[0].toLowerCase().startsWith('udp') ? 'udp' : 'tcp';
    const rawState = cols[1].toUpperCase();
    const state = rawState === 'ESTAB' ? 'ESTABLISHED' : rawState === 'UNCONN' ? 'LISTEN' : rawState;
    const local = splitHostPort(cols[4]);
    const remote = splitHostPort(cols[5]);
    if (!local) continue;
    const isListen = state === 'LISTEN' || !remote || remote.addr === '*' || remote.addr === '0.0.0.0' || remote.addr === '::';
    out.push({
      pid,
      protocol: proto,
      localAddr: local.addr,
      localPort: local.port,
      remoteAddr: isListen ? '' : remote!.addr,
      remotePort: isListen ? 0 : remote!.port,
      state,
    });
  }
  return out;
}

/**
 * Parse JSON output from Windows `Get-NetTCPConnection`.
 */
export function parseWindowsNetJson(stdout: string, allowedPids?: Set<number>): RawSocketEntry[] {
  const text = String(stdout || '').trim();
  if (!text) return [];
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const arr = Array.isArray(parsed) ? parsed : [parsed];
  const out: RawSocketEntry[] = [];
  for (const row of arr) {
    const pid = Number(row?.OwningProcess || 0);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (allowedPids && !allowedPids.has(pid)) continue;
    const state = String(row?.State || '').toUpperCase();
    const isListen = state === 'LISTEN';
    out.push({
      pid,
      protocol: 'tcp',
      localAddr: String(row?.LocalAddress || ''),
      localPort: Number(row?.LocalPort || 0) || 0,
      remoteAddr: isListen ? '' : String(row?.RemoteAddress || ''),
      remotePort: isListen ? 0 : Number(row?.RemotePort || 0) || 0,
      state: state || 'ESTABLISHED',
    });
  }
  return out;
}

/**
 * Parse macOS `scutil --proxy` output.
 */
export function parseScutilProxyOutput(stdout: string): SystemProxyInfo {
  const text = String(stdout || '');
  const getVal = (key: string) => {
    const m = new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, 'm').exec(text);
    return m ? m[1].trim() : '';
  };
  return {
    httpEnabled: getVal('HTTPEnable') === '1',
    httpHost: getVal('HTTPProxy'),
    httpPort: Number.parseInt(getVal('HTTPPort'), 10) || 0,
    httpsEnabled: getVal('HTTPSEnable') === '1',
    httpsHost: getVal('HTTPSProxy'),
    httpsPort: Number.parseInt(getVal('HTTPSPort'), 10) || 0,
    socksEnabled: getVal('SOCKSEnable') === '1',
    socksHost: getVal('SOCKSProxy'),
    socksPort: Number.parseInt(getVal('SOCKSPort'), 10) || 0,
    pacEnabled: getVal('ProxyAutoConfigEnable') === '1',
    pacUrl: getVal('ProxyAutoConfigURLString'),
    source: text.includes('<dictionary>') ? 'scutil' : 'none',
  };
}

export function collectSystemProxy(): Promise<SystemProxyInfo> {
  const empty: SystemProxyInfo = {
    httpEnabled: false,
    httpHost: '',
    httpPort: 0,
    httpsEnabled: false,
    httpsHost: '',
    httpsPort: 0,
    socksEnabled: false,
    socksHost: '',
    socksPort: 0,
    pacEnabled: false,
    pacUrl: '',
    source: 'none',
  };

  if (process.platform === 'darwin') {
    return new Promise((resolve) => {
      execFile('scutil', ['--proxy'], { encoding: 'utf8', timeout: 1000 }, (err, stdout) => {
        if (err || !stdout) {
          resolve(empty);
          return;
        }
        resolve(parseScutilProxyOutput(stdout));
      });
    });
  }

  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings' | Select-Object ProxyEnable,ProxyServer,AutoConfigURL | ConvertTo-Json -Compress",
        ],
        { encoding: 'utf8', timeout: 1800, windowsHide: true },
        (err, stdout) => {
          if (err || !stdout) {
            resolve(empty);
            return;
          }
          try {
            const p = JSON.parse(stdout.trim());
            const enabled = Number(p?.ProxyEnable) === 1;
            const server = String(p?.ProxyServer || '').trim();
            const split = server.includes(':') ? splitHostPort(server) : null;
            resolve({
              ...empty,
              httpEnabled: enabled && Boolean(split),
              httpHost: split?.addr || '',
              httpPort: split?.port || 0,
              httpsEnabled: enabled && Boolean(split),
              httpsHost: split?.addr || '',
              httpsPort: split?.port || 0,
              pacEnabled: Boolean(p?.AutoConfigURL),
              pacUrl: String(p?.AutoConfigURL || ''),
              source: 'winreg',
            });
          } catch {
            resolve(empty);
          }
        },
      );
    });
  }

  return Promise.resolve(empty);
}

export function collectSocketsForPids(
  pids: number[],
): Promise<{ available: boolean; source: 'lsof' | 'ss' | 'netstat' | 'powershell' | 'none'; sockets: RawSocketEntry[] }> {
  const unique = [...new Set(pids.filter((p) => Number.isInteger(p) && p > 0))].slice(0, 120);
  if (!unique.length) {
    return Promise.resolve({ available: true, source: 'none', sockets: [] });
  }
  const pidSet = new Set(unique);

  if (process.platform === 'darwin') {
    return new Promise((resolve) => {
      execFile(
        'lsof',
        ['-nP', '-i', '-a', '-p', unique.join(',')],
        { encoding: 'utf8', timeout: 1800, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout) => {
          // lsof exits 1 when none of the selected PIDs have open internet sockets; still treat as available
          if (err && !stdout && (err as any)?.code === 'ENOENT') {
            resolve({ available: false, source: 'none', sockets: [] });
            return;
          }
          resolve({
            available: true,
            source: 'lsof',
            sockets: parseLsofNetworkOutput(stdout || ''),
          });
        },
      );
    });
  }

  if (process.platform === 'linux') {
    return new Promise((resolve) => {
      execFile(
        'ss',
        ['-tunp'],
        { encoding: 'utf8', timeout: 1800, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout) => {
          if (!err && stdout) {
            resolve({ available: true, source: 'ss', sockets: parseSsOutput(stdout, pidSet) });
            return;
          }
          execFile(
            'lsof',
            ['-nP', '-i', '-a', '-p', unique.join(',')],
            { encoding: 'utf8', timeout: 1800, maxBuffer: 4 * 1024 * 1024 },
            (err2, stdout2) => {
              if (err2 && !stdout2 && (err2 as any)?.code === 'ENOENT') {
                resolve({ available: false, source: 'none', sockets: [] });
                return;
              }
              resolve({ available: true, source: 'lsof', sockets: parseLsofNetworkOutput(stdout2 || '') });
            },
          );
        },
      );
    });
  }

  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-NetTCPConnection | Select-Object OwningProcess,LocalAddress,LocalPort,RemoteAddress,RemotePort,State | ConvertTo-Json -Compress',
        ],
        { encoding: 'utf8', timeout: 2500, maxBuffer: 6 * 1024 * 1024, windowsHide: true },
        (err, stdout) => {
          if (err || !stdout) {
            resolve({ available: false, source: 'none', sockets: [] });
            return;
          }
          resolve({
            available: true,
            source: 'powershell',
            sockets: parseWindowsNetJson(stdout, pidSet),
          });
        },
      );
    });
  }

  return Promise.resolve({ available: false, source: 'none', sockets: [] });
}

function isPrivateIp(ip: string): boolean {
  if (!ip) return false;
  if (ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('169.254.')) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) return true; // CGNAT / Tailscale
  if (/^(?:fc|fd|fe80:)/i.test(ip)) return true;
  return false;
}

export function classifyEndpoint(
  ip: string,
  resolvedName: string,
  ports: number[],
  configuredProxyPorts: Set<number>,
): EndpointCategory {
  const cleanIp = String(ip || '').replace(/^\[|\]$/g, '');
  const name = String(resolvedName || '').toLowerCase();

  if (isLoopbackHost(cleanIp) || cleanIp === '0.0.0.0' || cleanIp === '::' || cleanIp === '*') {
    if (ports.some((p) => configuredProxyPorts.has(p) || COMMON_PROXY_PORTS.has(p))) {
      return 'local_proxy';
    }
    return 'local_ipc';
  }

  if (
    name.endsWith('.1e100.net') ||
    name.endsWith('.googleapis.com') ||
    name.endsWith('.google.com') ||
    name.endsWith('.googleusercontent.com') ||
    name.endsWith('.gstatic.com') ||
    name.endsWith('.gvt1.com') ||
    name.endsWith('.gvt2.com') ||
    /^142\.25[01]\.|^172\.217\.|^216\.58\.|^64\.233\.|^74\.125\.|^173\.194\.|^209\.85\.|^34\.(?:[0-9]|[1-9]\d|1[01]\d|12[0-7])\.|^35\.(?:18[4-9]|19\d|2[0-4]\d|25[0-5])\./.test(cleanIp)
  ) {
    return 'google_ai';
  }

  if (
    name.endsWith('.cloudflare.com') ||
    name.endsWith('.workers.dev') ||
    /^104\.(1[6-9]|2\d|3[01])\.|^172\.(6[4-9]|7[01])\.|^162\.15[89]\./.test(cleanIp)
  ) {
    return 'cloudflare';
  }

  if (name.endsWith('.github.com') || name.endsWith('.githubusercontent.com') || /^140\.82\.1[12]\d\./.test(cleanIp)) {
    return 'github';
  }

  if (name.includes('anthropic') || name.includes('openai')) {
    return 'ai_provider';
  }

  if (isPrivateIp(cleanIp)) {
    if (ports.some((p) => configuredProxyPorts.has(p))) return 'local_proxy';
    return 'lan';
  }

  return 'external';
}

function getCachedReverseDns(ip: string, nowMs: number): string {
  const clean = ip.replace(/^\[|\]$/g, '');
  if (!clean || isLoopbackHost(clean) || clean === '*' || clean === '0.0.0.0' || clean === '::') {
    return '';
  }
  const cached = reverseDnsCache.get(clean);
  if (cached && nowMs - cached.atMs < DNS_CACHE_TTL_MS) {
    return cached.name;
  }
  // Fire-and-forget bounded background reverse lookup so the next poll has friendly hostnames without ever blocking
  if (!reverseDnsInFlight.has(clean) && reverseDnsInFlight.size < 12) {
    reverseDnsInFlight.add(clean);
    dnsPromises
      .reverse(clean)
      .then((hosts) => {
        reverseDnsCache.set(clean, { name: hosts?.[0] || '', atMs: Date.now() });
      })
      .catch(() => {
        reverseDnsCache.set(clean, { name: '', atMs: Date.now() });
      })
      .finally(() => {
        reverseDnsInFlight.delete(clean);
      });
  }
  return cached?.name || '';
}

/**
 * Bounded best-effort reverse DNS warm-up so even the very first snapshot displays
 * human-readable hostnames (e.g. `*.1e100.net`, `*.googleusercontent.com`) without blocking.
 */
export async function warmReverseDnsCache(
  sockets: RawSocketEntry[],
  maxWaitMs = 150,
  nowMs = Date.now(),
): Promise<void> {
  const uncached: string[] = [];
  const seen = new Set<string>();
  for (const s of sockets) {
    if (!s.remoteAddr || s.state === 'LISTEN') continue;
    const clean = s.remoteAddr.replace(/^\[|\]$/g, '');
    if (!clean || seen.has(clean) || isLoopbackHost(clean) || isPrivateIp(clean) || clean === '*' || clean === '0.0.0.0' || clean === '::') {
      continue;
    }
    seen.add(clean);
    const cached = reverseDnsCache.get(clean);
    if (cached && nowMs - cached.atMs < DNS_CACHE_TTL_MS) continue;
    uncached.push(clean);
    if (uncached.length >= 8) break;
  }
  if (!uncached.length) return;
  const lookups = uncached.map((ip) => {
    if (reverseDnsInFlight.has(ip)) return Promise.resolve();
    reverseDnsInFlight.add(ip);
    return dnsPromises
      .reverse(ip)
      .then((hosts) => {
        reverseDnsCache.set(ip, { name: hosts?.[0] || '', atMs: Date.now() });
      })
      .catch(() => {
        reverseDnsCache.set(ip, { name: '', atMs: Date.now() });
      })
      .finally(() => {
        reverseDnsInFlight.delete(ip);
      });
  });
  await Promise.race([
    Promise.allSettled(lookups),
    new Promise<void>((resolve) => setTimeout(resolve, maxWaitMs)),
  ]);
}

function extractProxyPortsFromConfig(systemProxy: SystemProxyInfo, envProxy: RuntimeProxyAudit['envProxy']): Set<number> {
  const ports = new Set<number>();
  if (systemProxy.httpEnabled && systemProxy.httpPort > 0) ports.add(systemProxy.httpPort);
  if (systemProxy.httpsEnabled && systemProxy.httpsPort > 0) ports.add(systemProxy.httpsPort);
  if (systemProxy.socksEnabled && systemProxy.socksPort > 0) ports.add(systemProxy.socksPort);
  for (const val of [envProxy.httpProxy, envProxy.httpsProxy, envProxy.allProxy]) {
    if (!val) continue;
    try {
      const u = new URL(val.includes('://') ? val : `http://${val}`);
      const p = Number.parseInt(u.port, 10);
      if (p > 0) ports.add(p);
    } catch {
      /* ignore */
    }
  }
  return ports;
}

export function readEnvProxyConfig(): RuntimeProxyAudit['envProxy'] {
  return {
    httpProxy: redactCommandLine(process.env.HTTP_PROXY || process.env.http_proxy || ''),
    httpsProxy: redactCommandLine(process.env.HTTPS_PROXY || process.env.https_proxy || ''),
    allProxy: redactCommandLine(process.env.ALL_PROXY || process.env.all_proxy || ''),
    noProxy: String(process.env.NO_PROXY || process.env.no_proxy || '').trim(),
  };
}

export interface BuiltNetworkSummary {
  endpoints: RuntimeEndpointGroup[];
  listenPorts: RuntimeListenPort[];
  proxyAudit: RuntimeProxyAudit;
  activeSocketCount: number;
  closeWaitCount: number;
  externalHostCount: number;
}

export function buildNetworkSummary(
  sockets: RawSocketEntry[],
  processes: RuntimeProcess[],
  systemProxy: SystemProxyInfo,
  envProxy: RuntimeProxyAudit['envProxy'] = readEnvProxyConfig(),
  nowMs = Date.now(),
  resolveDns = true,
): BuiltNetworkSummary {
  const procByPid = new Map<number, RuntimeProcess>();
  for (const p of processes) {
    procByPid.set(p.pid, p);
  }
  const configuredProxyPorts = extractProxyPortsFromConfig(systemProxy, envProxy);

  const listenPorts: RuntimeListenPort[] = [];
  const listenDedup = new Set<string>();
  const endpointMap = new Map<
    string,
    {
      ip: string;
      resolvedName: string;
      ports: Set<number>;
      states: Set<string>;
      connectionCount: number;
      establishedCount: number;
      procMap: Map<number, { proc: RuntimeProcess; ports: Set<number>; states: Set<string>; count: number }>;
    }
  >();

  let activeSocketCount = 0;
  let closeWaitCount = 0;

  for (const s of sockets) {
    const proc = procByPid.get(s.pid);
    if (!proc) continue;
    proc.socketCount += 1;

    if (s.state === 'LISTEN' || (!s.remoteAddr && s.localPort > 0)) {
      if (s.localPort > 0) {
        if (!proc.listenPorts.includes(s.localPort)) proc.listenPorts.push(s.localPort);
        const key = `${s.protocol}:${s.localPort}:${s.pid}`;
        if (!listenDedup.has(key)) {
          listenDedup.add(key);
          listenPorts.push({
            port: s.localPort,
            protocol: s.protocol,
            bindAddr: s.localAddr || '*',
            pid: s.pid,
            label: proc.label,
            category: proc.category,
            ...(proc.category === 'subcmd' ? { isDevServer: true, elapsedSec: proc.elapsedSec } : {}),
          });
        }
      }
      continue;
    }

    if (!s.remoteAddr) continue;
    activeSocketCount += 1;
    if (s.state === 'CLOSE_WAIT') {
      closeWaitCount += 1;
      proc.closeWaitCount += 1;
    }

    const ip = s.remoteAddr.replace(/^\[|\]$/g, '');
    const resolvedName = resolveDns ? getCachedReverseDns(ip, nowMs) : '';
    let entry = endpointMap.get(ip);
    if (!entry) {
      entry = {
        ip,
        resolvedName,
        ports: new Set<number>(),
        states: new Set<string>(),
        connectionCount: 0,
        establishedCount: 0,
        procMap: new Map(),
      };
      endpointMap.set(ip, entry);
    }
    if (!entry.resolvedName && resolvedName) entry.resolvedName = resolvedName;
    if (s.remotePort > 0) entry.ports.add(s.remotePort);
    if (s.state) entry.states.add(s.state);
    entry.connectionCount += 1;
    if (s.state === 'ESTABLISHED') entry.establishedCount += 1;

    let pref = entry.procMap.get(proc.pid);
    if (!pref) {
      pref = { proc, ports: new Set<number>(), states: new Set<string>(), count: 0 };
      entry.procMap.set(proc.pid, pref);
    }
    if (s.remotePort > 0) pref.ports.add(s.remotePort);
    if (s.state) pref.states.add(s.state);
    pref.count += 1;
  }

  for (const p of processes) {
    p.listenPorts.sort((a, b) => a - b);
  }
  listenPorts.sort((a, b) => a.port - b.port);

  const endpoints: RuntimeEndpointGroup[] = [];
  let observedProxyConnections = 0;
  let observedDirectExternalConnections = 0;
  let externalHostCount = 0;

  const knownListenPorts = new Set(listenPorts.map((lp) => lp.port));

  for (const entry of endpointMap.values()) {
    const ports = [...entry.ports].sort((a, b) => a - b);
    const states = [...entry.states].sort();
    const category = classifyEndpoint(entry.ip, entry.resolvedName, ports, configuredProxyPorts);
    // For loopback IPC, surface actual listening service ports ahead of random ephemeral client ports
    const sortedPorts =
      category === 'local_ipc'
        ? [...ports].sort((a, b) => {
            const aL = knownListenPorts.has(a) ? 0 : 1;
            const bL = knownListenPorts.has(b) ? 0 : 1;
            return aL - bL || a - b;
          })
        : ports;

    if (category === 'local_proxy') {
      observedProxyConnections += entry.connectionCount;
    } else if (category !== 'local_ipc' && category !== 'lan') {
      observedDirectExternalConnections += entry.connectionCount;
      externalHostCount += 1;
    }

    const procRefs: RuntimeSocketProcessRef[] = [...entry.procMap.values()]
      .map((pr) => ({
        pid: pr.proc.pid,
        label: pr.proc.label,
        category: pr.proc.category,
        ports: [...pr.ports].sort((a, b) => a - b),
        states: [...pr.states].sort(),
        count: pr.count,
      }))
      .sort((a, b) => b.count - a.count);

    endpoints.push({
      host: entry.resolvedName || entry.ip,
      ip: entry.ip,
      resolvedName: entry.resolvedName,
      category,
      connectionCount: entry.connectionCount,
      establishedCount: entry.establishedCount,
      ports: sortedPorts,
      states,
      processes: procRefs,
    });
  }

  // Sort: external/google/proxy first, then by active connections desc
  const catWeight: Record<EndpointCategory, number> = {
    google_ai: 0,
    ai_provider: 1,
    local_proxy: 2,
    external: 3,
    cloudflare: 4,
    github: 5,
    lan: 6,
    local_ipc: 7,
  };
  endpoints.sort(
    (a, b) =>
      catWeight[a.category] - catWeight[b.category] ||
      b.establishedCount - a.establishedCount ||
      b.connectionCount - a.connectionCount,
  );

  const hasSysProxy = systemProxy.httpEnabled || systemProxy.httpsEnabled || systemProxy.socksEnabled || systemProxy.pacEnabled;
  const hasEnvProxy = Boolean(envProxy.httpProxy || envProxy.httpsProxy || envProxy.allProxy);
  const proxyMismatch =
    (hasSysProxy !== hasEnvProxy && (observedProxyConnections > 0 || observedDirectExternalConnections > 0)) ||
    ((hasSysProxy || hasEnvProxy) && observedProxyConnections > 0 && observedDirectExternalConnections > 0);

  let summary = 'Direct network (no proxy configured)';
  if (hasSysProxy || hasEnvProxy) {
    if (proxyMismatch) {
      summary = `Split routing: ${observedProxyConnections} via proxy, ${observedDirectExternalConnections} direct`;
    } else if (observedProxyConnections > 0) {
      summary = `Proxy active (${observedProxyConnections} proxy sockets)`;
    } else {
      summary = hasSysProxy && !hasEnvProxy
        ? 'System proxy enabled (no shell env proxy)'
        : 'Proxy configured';
    }
  } else if (observedProxyConnections > 0) {
    summary = `Local proxy sockets detected (${observedProxyConnections})`;
  }

  return {
    endpoints,
    listenPorts,
    proxyAudit: {
      systemProxy,
      envProxy,
      observedProxyConnections,
      observedDirectExternalConnections,
      proxyMismatch,
      summary,
    },
    activeSocketCount,
    closeWaitCount,
    externalHostCount,
  };
}

/**
 * On-demand active network diagnostics (Cursor-inspired, strictly opt-in via button/CLI).
 */
export async function runNetworkDiagnostics(systemProxy?: SystemProxyInfo): Promise<NetworkDiagnosticsReport> {
  const ranAtMs = Date.now();
  const sysProxy = systemProxy || (await collectSystemProxy());
  const envProxy = readEnvProxyConfig();

  const checkLocalLs = async (): Promise<NetworkDiagnosticCheck> => {
    const rawAddr = process.env.ANTIGRAVITY_LS_ADDRESS || '';
    if (!rawAddr) {
      return {
        id: 'local_ls',
        status: 'skip',
        latencyMs: null,
        detail: 'ANTIGRAVITY_LS_ADDRESS not set in this context',
      };
    }
    const norm = normalizeLsBaseUrl(rawAddr);
    let url: URL;
    try {
      url = new URL(norm);
    } catch {
      return { id: 'local_ls', status: 'fail', latencyMs: null, detail: `Invalid LS URL: ${rawAddr}` };
    }
    const host = url.hostname;
    const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
    const t0 = Date.now();
    return new Promise((resolve) => {
      const sock = net.connect({ host, port, timeout: 1500 }, () => {
        const ms = Date.now() - t0;
        sock.destroy();
        resolve({
          id: 'local_ls',
          status: ms > 200 ? 'warn' : 'ok',
          latencyMs: ms,
          detail: `${host}:${port} reachable`,
          meta: { host, port },
        });
      });
      sock.on('timeout', () => {
        sock.destroy();
        resolve({ id: 'local_ls', status: 'fail', latencyMs: Date.now() - t0, detail: `${host}:${port} timed out` });
      });
      sock.on('error', (err) => {
        resolve({ id: 'local_ls', status: 'fail', latencyMs: Date.now() - t0, detail: err.message });
      });
    });
  };

  const checkDns = async (): Promise<NetworkDiagnosticCheck> => {
    const host = 'generativelanguage.googleapis.com';
    const t0 = Date.now();
    try {
      const res = await Promise.race([
        dnsPromises.lookup(host, { all: true }),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('DNS timeout')), 3000)),
      ]);
      const ms = Date.now() - t0;
      const ips = res.slice(0, 3).map((r) => r.address).join(', ');
      return {
        id: 'dns',
        status: ms > 400 ? 'warn' : 'ok',
        latencyMs: ms,
        detail: `${host} -> ${ips}`,
        meta: { host, count: res.length },
      };
    } catch (err: any) {
      return {
        id: 'dns',
        status: 'fail',
        latencyMs: Date.now() - t0,
        detail: `${host}: ${err?.message || 'DNS failed'}`,
      };
    }
  };

  const checkTlsAlpn = async (): Promise<NetworkDiagnosticCheck> => {
    const host = 'generativelanguage.googleapis.com';
    const t0 = Date.now();
    return new Promise((resolve) => {
      const sock = tls.connect(
        {
          host,
          port: 443,
          servername: host,
          ALPNProtocols: ['h2', 'http/1.1'],
          timeout: 3500,
        },
        () => {
          const ms = Date.now() - t0;
          const alpn = sock.alpnProtocol || 'http/1.1';
          const proto = sock.getProtocol() || 'TLS';
          const cert = sock.getPeerCertificate();
          const issuerOrg = String(cert?.issuer?.O || cert?.issuer?.CN || '');
          const isGoogleIssuer = /google|gts|wr\d/i.test(issuerOrg);
          sock.end();
          const status = !isGoogleIssuer ? 'warn' : alpn !== 'h2' ? 'warn' : ms > 800 ? 'warn' : 'ok';
          const issuerNote = isGoogleIssuer ? '' : ` · issuer: ${issuerOrg || 'custom CA (TLS proxy?)'}`;
          resolve({
            id: 'tls_alpn',
            status,
            latencyMs: ms,
            detail: `${proto} · ALPN ${alpn}${issuerNote}`,
            meta: { alpn, tlsVersion: proto, issuer: issuerOrg, customCa: !isGoogleIssuer },
          });
        },
      );
      sock.on('timeout', () => {
        sock.destroy();
        resolve({
          id: 'tls_alpn',
          status: 'fail',
          latencyMs: Date.now() - t0,
          detail: 'TLS handshake timed out (direct 443 blocked or proxy required)',
        });
      });
      sock.on('error', (err) => {
        resolve({
          id: 'tls_alpn',
          status: 'fail',
          latencyMs: Date.now() - t0,
          detail: err.message,
        });
      });
    });
  };

  const checkProxy = async (): Promise<NetworkDiagnosticCheck> => {
    let host = '';
    let port = 0;
    let label = '';
    if (sysProxy.httpsEnabled && sysProxy.httpsHost && sysProxy.httpsPort) {
      host = sysProxy.httpsHost;
      port = sysProxy.httpsPort;
      label = 'system HTTPS';
    } else if (sysProxy.httpEnabled && sysProxy.httpHost && sysProxy.httpPort) {
      host = sysProxy.httpHost;
      port = sysProxy.httpPort;
      label = 'system HTTP';
    } else if (sysProxy.socksEnabled && sysProxy.socksHost && sysProxy.socksPort) {
      host = sysProxy.socksHost;
      port = sysProxy.socksPort;
      label = 'system SOCKS';
    } else {
      const raw = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || process.env.ALL_PROXY || process.env.all_proxy || '';
      if (raw) {
        try {
          const u = new URL(raw.includes('://') ? raw : `http://${raw}`);
          host = u.hostname;
          port = Number.parseInt(u.port, 10) || (u.protocol === 'https:' ? 443 : 80);
          label = 'env proxy';
        } catch {
          /* ignore */
        }
      }
    }

    if (!host || !port) {
      return {
        id: 'proxy',
        status: 'skip',
        latencyMs: null,
        detail: 'No system or env proxy configured',
      };
    }

    const t0 = Date.now();
    return new Promise((resolve) => {
      const sock = net.connect({ host, port, timeout: 2000 }, () => {
        const ms = Date.now() - t0;
        sock.destroy();
        resolve({
          id: 'proxy',
          status: ms > 250 ? 'warn' : 'ok',
          latencyMs: ms,
          detail: `${label} ${host}:${port} reachable`,
          meta: { host, port, label },
        });
      });
      sock.on('timeout', () => {
        sock.destroy();
        resolve({ id: 'proxy', status: 'fail', latencyMs: Date.now() - t0, detail: `${label} ${host}:${port} timed out` });
      });
      sock.on('error', (err) => {
        resolve({ id: 'proxy', status: 'fail', latencyMs: Date.now() - t0, detail: `${label} ${host}:${port}: ${err.message}` });
      });
    });
  };

  const checkCloudHttp = async (): Promise<NetworkDiagnosticCheck> => {
    const t0 = Date.now();
    return new Promise((resolve) => {
      const req = https.request(
        {
          hostname: 'www.gstatic.com',
          port: 443,
          path: '/generate_204',
          method: 'HEAD',
          timeout: 3500,
        },
        (res) => {
          const ms = Date.now() - t0;
          res.resume();
          const ok = (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 400;
          resolve({
            id: 'cloud_http',
            status: !ok ? 'fail' : ms > 1200 ? 'warn' : 'ok',
            latencyMs: ms,
            detail: `HTTP ${res.statusCode || 0} (gstatic 204)`,
            meta: { statusCode: res.statusCode || 0 },
          });
        },
      );
      req.on('timeout', () => {
        req.destroy(new Error('timeout'));
      });
      req.on('error', (err) => {
        resolve({
          id: 'cloud_http',
          status: 'fail',
          latencyMs: Date.now() - t0,
          detail: err.message,
        });
      });
      req.end();
    });
  };

  const checks = await Promise.all([
    checkLocalLs(),
    checkDns(),
    checkTlsAlpn(),
    checkProxy(),
    checkCloudHttp(),
  ]);

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');
  const verdict = hasFail ? 'fail' : hasWarn ? 'warn' : 'ok';

  const tlsCheck = checks.find((c) => c.id === 'tls_alpn');
  const proxyCheck = checks.find((c) => c.id === 'proxy');
  let summary = 'Local network & TLS healthy';
  if (proxyCheck?.status === 'fail') {
    summary = 'Configured proxy is unreachable';
  } else if (hasFail && proxyCheck?.status === 'ok') {
    summary = 'Direct egress failed; traffic relies on proxy';
  } else if (hasFail) {
    summary = 'Network reachability issue detected';
  } else if (tlsCheck?.meta?.customCa) {
    summary = 'TLS inspection / corporate CA detected';
  } else if (hasWarn) {
    summary = 'Elevated local latency or HTTP/1.1 fallback';
  } else if (tlsCheck?.latencyMs != null) {
    summary = `Local network healthy (TLS ${tlsCheck.latencyMs}ms, ${tlsCheck.meta?.alpn || 'h2'})`;
  }

  lastDiagnosticsReport = { ranAtMs, verdict, checks, summary };
  return lastDiagnosticsReport;
}

// Keep unused http import referenced cleanly if needed for future HTTP proxy tunnel check
void http;
