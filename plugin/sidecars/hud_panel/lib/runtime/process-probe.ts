import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { ContextTaxAudit } from '../context-tax.ts';
import type {
  MemoryMetricKind,
  RawOsProcess,
  RuntimeCategorySummary,
  RuntimeExitedProcess,
  RuntimeHistoryPoint,
  RuntimeMcpGroup,
  RuntimeProcess,
  RuntimeProcessCategory,
} from './types.ts';

const HISTORY_LIMIT = 36;
const EXITED_LIMIT = 24;

interface TrackedProc {
  pid: number;
  category: RuntimeProcessCategory;
  label: string;
  peakRssBytes: number;
  commandRedacted: string;
  lastSeenMs: number;
}

const memoryHistory: RuntimeHistoryPoint[] = [];
const recentExitedProcs: RuntimeExitedProcess[] = [];
const prevTrackedProcs = new Map<number, TrackedProc>();

export function resetRuntimeProcessState() {
  memoryHistory.length = 0;
  recentExitedProcs.length = 0;
  prevTrackedProcs.clear();
}

export function patchLatestRuntimeHistory(
  patch: Partial<Pick<RuntimeHistoryPoint, 'rxBytesPerSec' | 'txBytesPerSec' | 'activeSocketCount'>>,
): RuntimeHistoryPoint[] {
  if (memoryHistory.length > 0) {
    Object.assign(memoryHistory[memoryHistory.length - 1], patch);
  }
  return [...memoryHistory];
}

export function redactCommandLine(
  raw: string,
  opts: { preserveNewlines?: boolean; maxLen?: number } = {},
): string {
  if (!raw) return '';
  const maxLen = opts.maxLen ?? 32768;
  let out = opts.preserveNewlines
    ? String(raw).replace(/\r\n/g, '\n').trim()
    : String(raw).replace(/\s+/g, ' ').trim();
  // Mask --flag=value or --flag value for sensitive flag names
  out = out.replace(
    /(--?(?:csrf[_-]?token|api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|passwd|token|session[_-]?id|cookie|bearer)[ \t]*[= \t][ \t]*)([^\s'"]+)/gi,
    '$1[REDACTED]',
  );
  // Mask ENV_KEY=value secrets
  out = out.replace(
    /\b([A-Z0-9_]*(?:TOKEN|SECRET|API_KEY|PASSWORD|AUTH|COOKIE|PRIVATE_KEY)[A-Z0-9_]*=)([^\s'"]+)/g,
    '$1[REDACTED]',
  );
  // Mask credentials inside URLs (http://user:pass@host)
  out = out.replace(/(https?|socks5?):\/\/([^/\s:@]+):([^/\s@]+)@/gi, '$1://$2:[REDACTED]@');
  if (maxLen > 0 && out.length > maxLen) out = `${out.slice(0, maxLen - 3)}...`;
  return out;
}

export function parseElapsedSec(etime: string): number {
  const s = String(etime || '').trim();
  if (!s) return 0;
  let days = 0;
  let rest = s;
  const dashIdx = rest.indexOf('-');
  if (dashIdx > 0) {
    days = Number.parseInt(rest.slice(0, dashIdx), 10) || 0;
    rest = rest.slice(dashIdx + 1);
  }
  const parts = rest.split(':').map((p) => Number.parseInt(p, 10) || 0);
  if (parts.length === 3) {
    return days * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  if (parts.length === 2) {
    return days * 86400 + parts[0] * 60 + parts[1];
  }
  if (parts.length === 1) {
    return days * 86400 + parts[0];
  }
  return 0;
}

/**
 * Parse output of `ps -ax -o pid=,ppid=,pcpu=,rss=,etime=,state=,command=` (macOS / Linux).
 * `rss` from `ps` is in KiB -> converted to bytes.
 */
export function parsePsOutput(stdout: string): RawOsProcess[] {
  const out: RawOsProcess[] = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = /^(\d+)\s+(\d+)\s+([0-9]+(?:[.,][0-9]+)?)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const pid = Number.parseInt(m[1], 10);
    const ppid = Number.parseInt(m[2], 10);
    const cpuPct = Number.parseFloat(m[3].replace(',', '.')) || 0;
    const rssKb = Number.parseInt(m[4], 10) || 0;
    if (!Number.isFinite(pid) || pid <= 0) continue;
    out.push({
      pid,
      ppid: Number.isFinite(ppid) ? ppid : 0,
      cpuPct,
      rssBytes: rssKb * 1024,
      elapsedSec: parseElapsedSec(m[5]),
      state: m[6],
      command: m[7].trim(),
    });
  }
  return out;
}

/**
 * Parse JSON output from Windows PowerShell Get-CimInstance Win32_Process.
 */
export function parseWindowsProcessJson(stdout: string, nowMs = Date.now()): RawOsProcess[] {
  const text = String(stdout || '').trim();
  if (!text) return [];
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const arr = Array.isArray(parsed) ? parsed : [parsed];
  const out: RawOsProcess[] = [];
  for (const row of arr) {
    const pid = Number(row?.ProcessId || 0);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const ppid = Number(row?.ParentProcessId || 0) || 0;
    const rssBytes = Number(row?.WorkingSetSize || 0) || 0;
    const cmd = String(row?.CommandLine || row?.Name || '').trim();
    let elapsedSec = 0;
    if (typeof row?.CreationDate === 'string' && row.CreationDate) {
      const msMatch = /\/Date\((\d+)\)\//.exec(row.CreationDate);
      const createdMs = msMatch ? Number(msMatch[1]) : Date.parse(row.CreationDate);
      if (Number.isFinite(createdMs) && createdMs > 0 && nowMs > createdMs) {
        elapsedSec = Math.floor((nowMs - createdMs) / 1000);
      }
    }
    out.push({
      pid,
      ppid,
      cpuPct: 0,
      rssBytes,
      elapsedSec,
      state: 'R',
      command: cmd,
    });
  }
  return out;
}

function readLinuxProcAll(): RawOsProcess[] | null {
  try {
    const entries = readdirSync('/proc');
    const out: RawOsProcess[] = [];
    for (const ent of entries) {
      if (!/^\d+$/.test(ent)) continue;
      const pid = Number.parseInt(ent, 10);
      try {
        const rawCmd = readFileSync(`/proc/${ent}/cmdline`);
        const cmd = rawCmd.toString('utf8').replace(/\0+/g, ' ').trim();
        const statText = readFileSync(`/proc/${ent}/stat`, 'utf8');
        const rparen = statText.lastIndexOf(')');
        if (rparen < 0) continue;
        const comm = statText.slice(statText.indexOf('(') + 1, rparen);
        const rest = statText.slice(rparen + 2).trim().split(/\s+/);
        const state = rest[0] || '';
        const ppid = Number.parseInt(rest[1] || '0', 10) || 0;
        let rssBytes = 0;
        try {
          const status = readFileSync(`/proc/${ent}/status`, 'utf8');
          const vmRss = /^VmRSS:\s*(\d+)\s*kB/m.exec(status);
          if (vmRss) rssBytes = Number.parseInt(vmRss[1], 10) * 1024;
        } catch {
          const rssPages = Number.parseInt(rest[21] || '0', 10) || 0;
          rssBytes = rssPages * 4096;
        }
        out.push({
          pid,
          ppid,
          cpuPct: 0,
          rssBytes,
          elapsedSec: 0,
          state,
          command: cmd || comm,
        });
      } catch {
        /* process exited or not readable */
      }
    }
    return out;
  } catch {
    return null;
  }
}

export function collectAllOsProcesses(): Promise<RawOsProcess[]> {
  if (process.platform === 'linux') {
    const fromProc = readLinuxProcAll();
    if (fromProc && fromProc.length > 0) {
      // Supplement CPU% via ps if available, else return /proc directly
      return new Promise((resolve) => {
        execFile(
          'ps',
          ['-ax', '-o', 'pid=,ppid=,pcpu=,rss=,etime=,state=,command='],
          { encoding: 'utf8', timeout: 1500, maxBuffer: 6 * 1024 * 1024 },
          (err, stdout) => {
            if (!err && stdout) {
              const parsed = parsePsOutput(stdout);
              if (parsed.length > 0) {
                resolve(parsed);
                return;
              }
            }
            resolve(fromProc);
          },
        );
      });
    }
  }
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,CreationDate,CommandLine | ConvertTo-Json -Compress',
        ],
        { encoding: 'utf8', timeout: 3000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
        (err, stdout) => {
          if (err || !stdout) {
            resolve([]);
            return;
          }
          resolve(parseWindowsProcessJson(stdout));
        },
      );
    });
  }
  return new Promise((resolve) => {
    execFile(
      'ps',
      ['-ax', '-o', 'pid=,ppid=,pcpu=,rss=,etime=,state=,command='],
      { encoding: 'utf8', timeout: 1800, maxBuffer: 6 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve([]);
          return;
        }
        resolve(parsePsOutput(stdout));
      },
    );
  });
}

function isAntigravityUiCmd(cmd: string): boolean {
  const low = cmd.toLowerCase();
  return (
    low.includes('/antigravity.app/') ||
    low.includes('\\antigravity\\') ||
    /(?:^|[\s/\\])antigravity(?:\.exe)?(?:\s|$)/i.test(cmd) ||
    /(?:^|[\s/\\])antigravity helper/i.test(cmd)
  );
}

function isLanguageServerCmd(cmd: string): boolean {
  if (/(?:^|[\s/\\])language_server_(?:macos|linux|windows)[a-z0-9_.-]*/i.test(cmd)) {
    return true;
  }
  // Antigravity 2.0 Hub bundles a plain `language_server` binary inside Antigravity.app / bin
  if (/(?:^|[\s/\\])language_server(?:\.exe)?(?:\s|$)/i.test(cmd)) {
    const low = cmd.toLowerCase();
    return (
      low.includes('antigravity') ||
      low.includes('--override_ide_name') ||
      low.includes('--subclient_type') ||
      low.includes('--app_data_dir') ||
      low.includes('--standalone')
    );
  }
  return false;
}

function isSidecarCmd(cmd: string): boolean {
  const low = cmd.toLowerCase();
  return (
    low.includes('/sidecars/') ||
    low.includes('\\sidecars\\') ||
    low.includes('sidecar_sdk/register_loader') ||
    low.includes('sidecar_sdk\\register_loader') ||
    /--import=[^\s]*sidecar_sdk/i.test(cmd)
  );
}

function isAgyCliCmd(cmd: string): boolean {
  return /(?:^|[\s/\\])agy(?:\.exe)?(?:\s|$)/i.test(cmd) && !cmd.toLowerCase().includes('agy-hud') && !cmd.toLowerCase().includes('agy-fast');
}

function isGeminiPluginOrSidecarCmd(cmd: string): boolean {
  return /[\\/]\.gemini[\\/](?:config[\\/]plugins|antigravity|sidecars)[\\/]/i.test(cmd) || isSidecarCmd(cmd);
}

function isMcpCommand(cmd: string): boolean {
  const low = cmd.toLowerCase();
  if (low.includes('mcp-server') || low.includes('mcp_server') || low.includes('/mcp/') || low.includes('\\mcp\\')) {
    return true;
  }
  if (/\bmcp\b/i.test(cmd) && (low.includes('node') || low.includes('npx') || low.includes('uvx') || low.includes('python') || low.includes('bun') || low.includes('deno'))) {
    return true;
  }
  return false;
}

export function extractMcpServerName(cmd: string): string {
  // 1. Plugin path: ~/.gemini/config/plugins/<pluginName>/...
  const pluginMatch = /[\\/]\.gemini[\\/]config[\\/]plugins[\\/]([^\\/]+)/i.exec(cmd);
  if (pluginMatch) return pluginMatch[1];

  // 2. Scoped npm package: @scope/pkg-name
  const scopedMatch = /(@[a-z0-9._-]+\/[a-z0-9._-]+)/i.exec(cmd);
  if (scopedMatch) return scopedMatch[1];

  // 3. mcp-* package or binary token
  const mcpToken = /\b([a-z0-9._-]*mcp[a-z0-9._-]*)\b/i.exec(cmd);
  if (mcpToken && mcpToken[1].toLowerCase() !== 'mcp' && mcpToken[1].toLowerCase() !== 'mcp-server') {
    return mcpToken[1];
  }

  // 4. Fallback to script basename
  const tokens = cmd.split(/\s+/).filter(Boolean);
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.startsWith('-')) continue;
    const base = basename(t).replace(/\.(?:m?js|cjs|ts|py|exe)$/i, '');
    if (base && base !== 'index' && base !== 'server' && base !== 'mcp-server' && base !== 'dist') {
      return base;
    }
    if ((base === 'index' || base === 'server' || base === 'mcp-server') && t.includes('/')) {
      const parts = t.split('/').filter(Boolean);
      const parent = parts.length >= 2 ? parts[parts.length - 2] : base;
      const grand = parts.length >= 3 && (parent === 'dist' || parent === 'build' || parent === 'src')
        ? parts[parts.length - 3]
        : parent;
      if (grand) return grand;
    }
  }
  return 'mcp';
}

export function extractSidecarLabel(cmd: string, cwd = ''): string {
  for (const src of [cwd, cmd]) {
    if (!src) continue;
    const m = /[\\/]plugins[\\/]([^\\/]+)[\\/]sidecars[\\/]([^\\/]+)/i.exec(src);
    if (m) return `${m[1]} · ${m[2]}`;
    // Linked dev repo path: .../<repo>/plugin/sidecars/<sidecar>
    const mRepo = /[\\/]([^\\/]+)[\\/]plugin[\\/]sidecars[\\/]([^\\/]+)/i.exec(src);
    if (mRepo) return `${mRepo[1]} · ${mRepo[2]}`;
    const m2 = /[\\/]sidecars[\\/]([^\\/]+)/i.exec(src);
    if (m2) return m2[1];
  }
  const tokens = cmd.split(/\s+/).filter(Boolean);
  for (let i = tokens.length - 1; i >= 1; i--) {
    const t = tokens[i];
    if (t.startsWith('-')) continue;
    const base = basename(t).replace(/\.(?:m?js|cjs|ts)$/i, '');
    if (base && base !== 'Antigravity' && base !== 'Helper') {
      return `Sidecar · ${base}`;
    }
  }
  return 'Sidecar';
}

function unwrapZombieComm(cmd: string): string | null {
  const m = /^\(([^)]+)\)$/.exec(cmd.trim());
  return m ? m[1].trim() : null;
}

function extractFallbackAppLabel(cmd: string): string {
  // Handle macOS `.app/Contents/MacOS/<App Name>` paths without swallowing trailing script path args
  const macAppMatch = /\/([^/]+)\.app\/Contents\/MacOS\/([^/\s]+(?:\s+(?!\/|-)[^/\s]+){0,3})/i.exec(cmd);
  if (macAppMatch) {
    const bin = macAppMatch[2].trim();
    if (bin) return bin.slice(0, 40);
    return macAppMatch[1].slice(0, 40);
  }
  const firstTok = cmd.split(/\s+/)[0] || 'process';
  return basename(firstTok).replace(/\.exe$/i, '') || 'process';
}

function formatSubcommandLabel(cmd: string): { label: string; roleDetail: string } {
  const tokens = cmd.split(/\s+/).filter(Boolean);
  const firstTok = tokens[0] || '';
  const exe = basename(firstTok).replace(/\.exe$/i, '');
  const exeLow = exe.toLowerCase();

  // Shell wrapper
  if (/^(?:zsh|bash|sh|fish|pwsh|powershell|cmd)$/i.test(exe)) {
    const cMatch = /\s+-c\s+(.+)$/.exec(cmd);
    const inner = cMatch ? cMatch[1].trim().split(/\s+/).slice(0, 3).join(' ') : '';
    return {
      label: inner ? `${exe}: ${inner.slice(0, 32)}` : `${exe} (shell)`,
      roleDetail: 'Agent Shell',
    };
  }

  // Unwrap runtime interpreters (node / python / bun / deno / tsx / uv) when invoking a script/tool
  if (/^(?:node|nodejs|bun|deno|python\d*(?:\.\d+)?|py|ruby)$/i.test(exeLow)) {
    let scriptIdx = -1;
    for (let i = 1; i < tokens.length; i++) {
      if (!tokens[i].startsWith('-')) {
        scriptIdx = i;
        break;
      }
    }
    if (scriptIdx > 0) {
      const scriptTok = tokens[scriptIdx];
      const scriptBase = basename(scriptTok).replace(/\.(?:m?js|cjs|ts|py|rb)$/i, '');
      const restArgs = tokens
        .slice(scriptIdx + 1)
        .filter((t) => !t.startsWith('-'))
        .slice(0, 2)
        .map((t) => basename(t));

      // Extract project folder when running from <proj>/node_modules/...
      const projMatch = /[\\/]([^\\/]+)[\\/]node_modules[\\/]/i.exec(scriptTok);
      const projName = projMatch ? projMatch[1] : '';

      if (/^(?:vite|next|nuxt|astro|webpack|parcel|rollup|turbo|storybook)$/i.test(scriptBase)) {
        const prettyTool = scriptBase.charAt(0).toUpperCase() + scriptBase.slice(1);
        return {
          label: projName ? `${scriptBase} · ${projName}`.slice(0, 40) : scriptBase,
          roleDetail: `Dev Server · ${prettyTool}`,
        };
      }
      if (/^(?:pnpm|npm|yarn|npx|tsx|vitest|jest|mocha|tsc|eslint|prettier|playwright)$/i.test(scriptBase)) {
        const sub = restArgs.join(' ');
        return {
          label: (sub ? `${scriptBase} ${sub}` : scriptBase).slice(0, 40),
          roleDetail: /^(?:pnpm|npm|yarn|npx)$/i.test(scriptBase) ? 'Package Runner' : 'Dev Tool',
        };
      }
      if (scriptBase) {
        const sub = restArgs.join(' ');
        return {
          label: (sub ? `${scriptBase} ${sub}` : scriptBase).slice(0, 40),
          roleDetail: exeLow.startsWith('python') ? 'Python Subcommand' : 'Node Subcommand',
        };
      }
    }
  }

  if (exeLow === 'esbuild' && cmd.includes('--service')) {
    return { label: 'esbuild service', roleDetail: 'Bundler Service' };
  }
  if (/^(?:npm|pnpm|yarn|bun|cargo|go|make|pytest|uv|pip)$/i.test(exeLow)) {
    const sub = tokens
      .slice(1)
      .filter((t) => !t.startsWith('-'))
      .slice(0, 2)
      .map((t) => basename(t))
      .join(' ');
    return {
      label: (sub ? `${exe} ${sub}` : exe).slice(0, 40),
      roleDetail: /^(?:npm|pnpm|yarn|bun)$/i.test(exeLow) ? 'Package Runner' : 'Agent Subcommand',
    };
  }

  const shortArg = tokens
    .slice(1, 3)
    .filter((t) => !t.startsWith('-'))
    .map((t) => basename(t))
    .join(' ');
  return {
    label: shortArg ? `${exe} ${shortArg}`.slice(0, 40) : exe || 'subcommand',
    roleDetail: 'Agent Subcommand',
  };
}

function classifySingleProcess(
  proc: RawOsProcess,
  parentCategory: RuntimeProcessCategory | null,
  parentMcpServer: string | undefined,
  selfPid: number,
  lsPids: Set<number>,
): { category: RuntimeProcessCategory; label: string; roleDetail: string; mcpServer?: string; isZombie?: boolean } {
  const cmd = proc.command.trim();
  const low = cmd.toLowerCase();

  // macOS/BSD `ps` wraps defunct/zombie process names in parentheses, e.g. `(Antigravity Help)`
  const zombieInner = unwrapZombieComm(cmd);
  const isZombie = /^Z/i.test(proc.state) || (Boolean(zombieInner) && proc.rssBytes === 0);
  if (zombieInner) {
    const innerLow = zombieInner.toLowerCase();
    if (innerLow.startsWith('antigravity help')) {
      return {
        category: 'ui',
        label: 'Antigravity Helper',
        roleDetail: isZombie ? 'Defunct / Zombie (awaiting reap)' : 'Electron Helper',
        isZombie,
      };
    }
    if (innerLow.startsWith('antigravity')) {
      return {
        category: 'ui',
        label: zombieInner,
        roleDetail: isZombie ? 'Defunct / Zombie (awaiting reap)' : 'Electron Process',
        isZombie,
      };
    }
    if (innerLow.startsWith('language_server')) {
      return {
        category: 'ls',
        label: 'Language Server',
        roleDetail: isZombie ? 'Defunct / Zombie (awaiting reap)' : 'Language Server',
        isZombie,
      };
    }
    return {
      category: parentCategory === 'ls' || parentCategory === 'subcmd' ? 'subcmd' : 'other',
      label: zombieInner,
      roleDetail: isZombie ? 'Defunct / Zombie (awaiting reap)' : 'Exiting Process',
      isZombie,
    };
  }

  if (proc.pid === selfPid) {
    return {
      category: 'sidecar',
      label: 'agy-hud · hud_panel',
      roleDetail: 'AGY-HUD Sidecar (this panel)',
    };
  }

  if (isLanguageServerCmd(cmd) || lsPids.has(proc.pid)) {
    const wsMatch = /--workspace_id[=\s]+([^\s]+)/i.exec(cmd);
    const subclientMatch = /--subclient_type[=\s]+([^\s]+)/i.exec(cmd);
    const appDirMatch = /--app_data_dir[=\s]+([^\s]+)/i.exec(cmd);
    const detail = wsMatch
      ? `workspace: ${wsMatch[1].slice(0, 32)}`
      : subclientMatch
        ? `${subclientMatch[1].charAt(0).toUpperCase()}${subclientMatch[1].slice(1)}${low.includes('--standalone') ? ' · standalone' : ''}`
        : appDirMatch
          ? basename(appDirMatch[1])
          : 'Core Agent & LSP Engine';
    return { category: 'ls', label: 'Language Server', roleDetail: detail, ...(isZombie ? { isZombie: true } : {}) };
  }

  if (isSidecarCmd(cmd)) {
    const label = extractSidecarLabel(cmd);
    return { category: 'sidecar', label, roleDetail: 'Plugin Sidecar', ...(isZombie ? { isZombie: true } : {}) };
  }

  if (isAntigravityUiCmd(cmd)) {
    if (low.includes('--type=renderer')) {
      const cidMatch = /--renderer-client-id=(\d+)/i.exec(cmd);
      return {
        category: 'ui',
        label: 'Antigravity Renderer',
        roleDetail: cidMatch ? `Window / WebView UI · #${cidMatch[1]}` : 'Window / WebView UI',
        ...(isZombie ? { isZombie: true } : {}),
      };
    }
    if (low.includes('--type=gpu-process') || low.includes('helper (gpu)')) {
      return { category: 'ui', label: 'Antigravity GPU', roleDetail: 'GPU Compositor', ...(isZombie ? { isZombie: true } : {}) };
    }
    if (low.includes('network.mojom.networkservice')) {
      return { category: 'ui', label: 'Antigravity Network', roleDetail: 'Chromium Network Service', ...(isZombie ? { isZombie: true } : {}) };
    }
    if (low.includes('storage.mojom.storageservice')) {
      return { category: 'ui', label: 'Antigravity Storage', roleDetail: 'Chromium Storage Service', ...(isZombie ? { isZombie: true } : {}) };
    }
    if (low.includes('extensionhost') || low.includes('extension-host')) {
      return { category: 'ui', label: 'Extension Host', roleDetail: 'Plugin / Extension Host', ...(isZombie ? { isZombie: true } : {}) };
    }
    if (low.includes('ptyhost') || low.includes('pty-host')) {
      return { category: 'ui', label: 'PTY Host', roleDetail: 'Terminal PTY Host', ...(isZombie ? { isZombie: true } : {}) };
    }
    if (low.includes('filewatcher') || low.includes('watcher')) {
      return { category: 'ui', label: 'File Watcher', roleDetail: 'Workspace File Watcher', ...(isZombie ? { isZombie: true } : {}) };
    }
    if (low.includes('sharedprocess') || low.includes('shared-process')) {
      return { category: 'ui', label: 'Shared Process', roleDetail: 'Electron Shared Process', ...(isZombie ? { isZombie: true } : {}) };
    }
    if (low.includes('helper (plugin)')) {
      return { category: 'ui', label: 'Antigravity Plugin Helper', roleDetail: 'Electron Plugin Helper', ...(isZombie ? { isZombie: true } : {}) };
    }
    if (low.includes('--type=utility')) {
      const subMatch = /--utility-sub-type=([^\s]+)/i.exec(cmd);
      const subShort = subMatch ? subMatch[1].split('.').pop() || '' : '';
      return {
        category: 'ui',
        label: subShort ? `Antigravity ${subShort}` : 'Antigravity Utility',
        roleDetail: subMatch ? subMatch[1] : 'Electron Utility Worker',
        ...(isZombie ? { isZombie: true } : {}),
      };
    }
    if (low.includes('crashpad')) {
      return { category: 'ui', label: 'Crashpad Handler', roleDetail: 'Crash Reporter', ...(isZombie ? { isZombie: true } : {}) };
    }
    if (low.includes('helper')) {
      return { category: 'ui', label: 'Antigravity Helper', roleDetail: 'Electron Helper', ...(isZombie ? { isZombie: true } : {}) };
    }
    return { category: 'ui', label: 'Antigravity Main', roleDetail: 'Electron Main Process', ...(isZombie ? { isZombie: true } : {}) };
  }

  if (isAgyCliCmd(cmd)) {
    return { category: 'ui', label: 'agy CLI', roleDetail: 'Antigravity Terminal CLI', ...(isZombie ? { isZombie: true } : {}) };
  }

  if (
    (low.includes('chromium') || low.includes('chrome') || low.includes('playwright')) &&
    (low.includes('antigravity') || low.includes('browser_sandbox') || parentCategory === 'ls' || parentCategory === 'ui')
  ) {
    return { category: 'browser', label: 'Browser Subagent', roleDetail: 'Headless / WebView Chromium', ...(isZombie ? { isZombie: true } : {}) };
  }

  if (isMcpCommand(cmd)) {
    const server = extractMcpServerName(cmd);
    return { category: 'mcp', label: `MCP · ${server}`, roleDetail: 'MCP Server', mcpServer: server, ...(isZombie ? { isZombie: true } : {}) };
  }

  // Children of an MCP server inherit the parent's MCP server name (never invent fake server names like `run`/`tsc`)
  if (parentCategory === 'mcp') {
    const server = parentMcpServer || extractMcpServerName(cmd);
    const sub = formatSubcommandLabel(cmd);
    return {
      category: 'mcp',
      label: `MCP Worker · ${sub.label}`.slice(0, 44),
      roleDetail: `Child of MCP · ${server}`,
      mcpServer: server,
      ...(isZombie ? { isZombie: true } : {}),
    };
  }

  // Anything spawned under Language Server or subcmd is an Agent Subcommand (or shell wrapper)
  if (parentCategory === 'ls' || parentCategory === 'subcmd') {
    const sub = formatSubcommandLabel(cmd);
    return {
      category: 'subcmd',
      label: sub.label,
      roleDetail: sub.roleDetail,
      ...(isZombie ? { isZombie: true } : {}),
    };
  }

  // Fallback for other Gemini plugin processes (e.g. standalone helper)
  if (isGeminiPluginOrSidecarCmd(cmd)) {
    const server = extractMcpServerName(cmd);
    return { category: 'mcp', label: `Plugin · ${server}`, roleDetail: 'Plugin Helper', mcpServer: server, ...(isZombie ? { isZombie: true } : {}) };
  }

  return {
    category: 'other',
    label: extractFallbackAppLabel(cmd),
    roleDetail: isZombie ? 'Defunct / Zombie (awaiting reap)' : 'Child Process',
    ...(isZombie ? { isZombie: true } : {}),
  };
}

function readDaemonLsPids(appDataDir: string): Set<number> {
  const pids = new Set<number>();
  if (!appDataDir) return pids;
  const daemonDir = join(appDataDir, 'daemon');
  if (!existsSync(daemonDir)) return pids;
  try {
    for (const file of readdirSync(daemonDir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const raw = JSON.parse(readFileSync(join(daemonDir, file), 'utf8'));
        const pid = Number(raw?.pid || 0);
        if (Number.isInteger(pid) && pid > 0) pids.add(pid);
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
  return pids;
}

export interface BuildTreeOptions {
  selfPid?: number;
  appDataDir?: string;
  extraLsPids?: number[];
  contextTax?: ContextTaxAudit | null;
  memOverrideByPid?: Map<number, number>;
  memoryMetric?: MemoryMetricKind;
  nowMs?: number;
  recordHistory?: boolean;
}

export interface BuiltProcessTree {
  processes: RuntimeProcess[];
  categories: RuntimeCategorySummary[];
  mcpGroups: RuntimeMcpGroup[];
  parentChainByPid: Map<number, string[]>;
  memoryMetric: MemoryMetricKind;
  totalRssBytes: number;
  totalRawRssBytes: number;
  totalCpuPct: number;
  history: RuntimeHistoryPoint[];
  recentExited: RuntimeExitedProcess[];
}

export function buildAntigravityProcessTree(
  allProcs: RawOsProcess[],
  opts: BuildTreeOptions = {},
): BuiltProcessTree {
  const selfPid = opts.selfPid ?? process.pid;
  const nowMs = opts.nowMs ?? Date.now();
  const lsPids = readDaemonLsPids(opts.appDataDir || '');
  for (const p of opts.extraLsPids || []) {
    if (Number.isInteger(p) && p > 0) lsPids.add(p);
  }

  const byPid = new Map<number, RawOsProcess>();
  const childrenByPpid = new Map<number, RawOsProcess[]>();
  for (const p of allProcs) {
    byPid.set(p.pid, p);
    const list = childrenByPpid.get(p.ppid);
    if (list) list.push(p);
    else childrenByPpid.set(p.ppid, [p]);
  }

  // 1. Identify seed Antigravity processes
  const seedPids = new Set<number>();
  for (const p of allProcs) {
    if (
      p.pid === selfPid ||
      lsPids.has(p.pid) ||
      isAntigravityUiCmd(p.command) ||
      isLanguageServerCmd(p.command) ||
      isAgyCliCmd(p.command) ||
      isGeminiPluginOrSidecarCmd(p.command)
    ) {
      seedPids.add(p.pid);
    }
  }

  // Walk ancestors of selfPid & lsPids ONLY if ancestor is Antigravity/LS/agy (never pull in launchd/systemd/Terminal!)
  for (const startPid of [selfPid, ...lsPids]) {
    let cur = byPid.get(startPid);
    let guard = 0;
    while (cur && cur.ppid > 1 && guard++ < 10) {
      const parent = byPid.get(cur.ppid);
      if (!parent) break;
      if (isAntigravityUiCmd(parent.command) || isLanguageServerCmd(parent.command) || isAgyCliCmd(parent.command)) {
        seedPids.add(parent.pid);
      }
      cur = parent;
    }
  }

  // 2. Include full descendant subtree of every seed PID (excluding our own short-lived ps/lsof children!)
  const included = new Set<number>();
  const queue = [...seedPids];
  while (queue.length > 0) {
    const pid = queue.shift()!;
    if (included.has(pid)) continue;
    const proc = byPid.get(pid);
    if (!proc) continue;
    // Skip short-lived probe subprocesses spawned by this HUD sidecar itself
    if (proc.ppid === selfPid && /\b(?:ps|lsof|scutil|ss|nettop|top|powershell)\b/i.test(proc.command)) {
      continue;
    }
    included.add(pid);
    const kids = childrenByPpid.get(pid) || [];
    for (const k of kids) {
      if (!included.has(k.pid)) queue.push(k.pid);
    }
  }

  const getMemForSort = (p: RawOsProcess) => {
    const ov = opts.memOverrideByPid?.get(p.pid);
    return typeof ov === 'number' && ov > 0 ? ov : p.rssBytes;
  };

  // 3. Find roots within included set & BFS/DFS in tree order so UI renders crisp parent->child indentation
  const roots = [...included]
    .map((pid) => byPid.get(pid)!)
    .filter((p) => !included.has(p.ppid))
    .sort((a, b) => getMemForSort(b) - getMemForSort(a));

  const processes: RuntimeProcess[] = [];
  const classifiedByPid = new Map<number, RuntimeProcess>();
  const parentChainByPid = new Map<number, string[]>();
  const visited = new Set<number>();

  const walk = (
    raw: RawOsProcess,
    depth: number,
    parentCat: RuntimeProcessCategory | null,
    parentMcpServer: string | undefined,
    chain: string[],
  ) => {
    if (visited.has(raw.pid)) return;
    visited.add(raw.pid);

    const cls = classifySingleProcess(raw, parentCat, parentMcpServer, selfPid, lsPids);
    // An MCP or subcmd whose parent is PID 1 (reparented to init/launchd) or missing while not being a root app/LS/sidecar is flagged as orphan
    const isOrphan =
      (cls.category === 'mcp' || cls.category === 'subcmd') &&
      !included.has(raw.ppid) &&
      (raw.ppid === 1 || !byPid.has(raw.ppid));

    const memOverride = opts.memOverrideByPid?.get(raw.pid);
    const primaryMem = typeof memOverride === 'number' && memOverride > 0 ? memOverride : raw.rssBytes;

    const item: RuntimeProcess = {
      pid: raw.pid,
      ppid: raw.ppid,
      depth,
      category: cls.category,
      label: cls.label,
      roleDetail: cls.roleDetail,
      ...(cls.mcpServer ? { mcpServer: cls.mcpServer } : {}),
      ...(isOrphan ? { isOrphan: true } : {}),
      ...(cls.isZombie ? { isZombie: true } : {}),
      ...(raw.pid === selfPid ? { isSelf: true } : {}),
      cpuPct: Math.round(raw.cpuPct * 10) / 10,
      memBytes: primaryMem,
      rssBytes: raw.rssBytes,
      elapsedSec: raw.elapsedSec,
      state: raw.state,
      commandRedacted: redactCommandLine(raw.command),
      socketCount: 0,
      closeWaitCount: 0,
      listenPorts: [],
    };
    processes.push(item);
    classifiedByPid.set(raw.pid, item);
    const nextChain = [...chain, item.label];
    parentChainByPid.set(raw.pid, nextChain);

    const kids = (childrenByPpid.get(raw.pid) || [])
      .filter((k) => included.has(k.pid) && !visited.has(k.pid))
      .sort((a, b) => getMemForSort(b) - getMemForSort(a));
    for (const kid of kids) {
      walk(kid, depth + 1, item.category, item.mcpServer, nextChain);
    }
  };

  for (const r of roots) {
    walk(r, 0, null, undefined, []);
  }
  // Catch any cycles (unlikely on OS, defensive)
  for (const pid of included) {
    if (!visited.has(pid)) {
      const p = byPid.get(pid);
      if (p) walk(p, 0, null, undefined, []);
    }
  }

  // 4. Category summaries (uses primary memBytes: macOS footprint / Linux PSS / fallback RSS)
  let totalRssBytes = 0;
  let totalRawRssBytes = 0;
  let totalCpuPct = 0;
  let usedOverrideCount = 0;
  const catMap = new Map<RuntimeProcessCategory, { count: number; rssBytes: number; cpuPct: number }>();
  for (const p of processes) {
    if (opts.memOverrideByPid?.has(p.pid)) usedOverrideCount += 1;
    totalRssBytes += p.memBytes;
    totalRawRssBytes += p.rssBytes;
    totalCpuPct += p.cpuPct;
    const prev = catMap.get(p.category) || { count: 0, rssBytes: 0, cpuPct: 0 };
    prev.count += 1;
    prev.rssBytes += p.memBytes;
    prev.cpuPct += p.cpuPct;
    catMap.set(p.category, prev);
  }
  const memoryMetric: MemoryMetricKind =
    usedOverrideCount > 0 && opts.memoryMetric ? opts.memoryMetric : 'rss';
  const catOrder: RuntimeProcessCategory[] = ['ui', 'ls', 'mcp', 'subcmd', 'sidecar', 'browser', 'other'];
  const categories: RuntimeCategorySummary[] = catOrder
    .filter((c) => catMap.has(c))
    .map((c) => {
      const s = catMap.get(c)!;
      return {
        category: c,
        count: s.count,
        rssBytes: s.rssBytes,
        cpuPct: Math.round(s.cpuPct * 10) / 10,
        pctOfRss: totalRssBytes > 0 ? Math.round((s.rssBytes / totalRssBytes) * 1000) / 10 : 0,
      };
    });

  // 5. MCP groups + cross-reference with ContextTaxAudit
  const mcpAgg = new Map<
    string,
    { pids: number[]; serverCount: number; rssBytes: number; cpuPct: number; orphanCount: number }
  >();
  for (const p of processes) {
    if (p.category !== 'mcp') continue;
    const key = p.mcpServer || p.label.replace(/^MCP\s*·\s*/i, '') || 'mcp';
    const cur = mcpAgg.get(key) || { pids: [], serverCount: 0, rssBytes: 0, cpuPct: 0, orphanCount: 0 };
    cur.pids.push(p.pid);
    if (!p.roleDetail.startsWith('Child of MCP')) cur.serverCount += 1;
    cur.rssBytes += p.memBytes;
    cur.cpuPct += p.cpuPct;
    if (p.isOrphan) cur.orphanCount += 1;
    mcpAgg.set(key, cur);
  }

  const taxGroups = opts.contextTax?.available ? opts.contextTax.mcpGroups || [] : [];
  const matchTaxGroup = (server: string) => {
    const norm = server.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!norm) return null;
    for (const tg of taxGroups) {
      const tn = String(tg.server || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      if (!tn) continue;
      if (tn === norm || tn.includes(norm) || norm.includes(tn)) return tg;
    }
    return null;
  };

  const mcpGroups: RuntimeMcpGroup[] = [...mcpAgg.entries()]
    .map(([server, info]) => {
      const tg = matchTaxGroup(server);
      const sessionCalls = tg ? tg.sessionCalls : null;
      const usedInTargetConv = Boolean(tg && tg.sessionCalls > 0);
      const recentCalls14d = tg ? tg.recentCalls14d : null;
      const contextTokens = tg ? tg.totalTokens : null;
      const unusedToolCount = tg ? tg.unusedToolCount : null;
      const idleHeavy = Boolean(
        tg &&
          tg.recentCalls14d === 0 &&
          info.rssBytes >= 40 * 1024 * 1024,
      );
      const instances = Math.max(1, info.serverCount);
      return {
        server,
        instances,
        pids: info.pids,
        rssBytes: info.rssBytes,
        cpuPct: Math.round(info.cpuPct * 10) / 10,
        orphanCount: info.orphanCount,
        duplicate: instances > 1,
        sessionCalls,
        usedInTargetConv,
        recentCalls14d,
        contextTokens,
        unusedToolCount,
        idleHeavy,
      };
    })
    .sort((a, b) => b.rssBytes - a.rssBytes);

  // 6. Update rolling history & Finished Process Recall
  if (opts.recordHistory !== false) {
    memoryHistory.push({
      tsMs: nowMs,
      totalRssBytes,
      cpuPct: Math.round(totalCpuPct * 10) / 10,
      processCount: processes.length,
    });
    if (memoryHistory.length > HISTORY_LIMIT) {
      memoryHistory.splice(0, memoryHistory.length - HISTORY_LIMIT);
    }

    const currentPidSet = new Set(processes.map((p) => p.pid));
    for (const [pid, prev] of prevTrackedProcs.entries()) {
      if (!currentPidSet.has(pid)) {
        recentExitedProcs.unshift({
          pid: prev.pid,
          category: prev.category,
          label: prev.label,
          peakRssBytes: prev.peakRssBytes,
          exitedAtMs: nowMs,
          commandRedacted: prev.commandRedacted,
        });
        prevTrackedProcs.delete(pid);
      }
    }
    if (recentExitedProcs.length > EXITED_LIMIT) {
      recentExitedProcs.length = EXITED_LIMIT;
    }
    for (const p of processes) {
      const existing = prevTrackedProcs.get(p.pid);
      if (existing) {
        existing.peakRssBytes = Math.max(existing.peakRssBytes, p.memBytes);
        existing.lastSeenMs = nowMs;
      } else {
        prevTrackedProcs.set(p.pid, {
          pid: p.pid,
          category: p.category,
          label: p.label,
          peakRssBytes: p.memBytes,
          commandRedacted: p.commandRedacted,
          lastSeenMs: nowMs,
        });
      }
    }
  }

  return {
    processes,
    categories,
    mcpGroups,
    parentChainByPid,
    memoryMetric,
    totalRssBytes,
    totalRawRssBytes,
    totalCpuPct: Math.round(totalCpuPct * 10) / 10,
    history: [...memoryHistory],
    recentExited: [...recentExitedProcs],
  };
}

/**
 * Parse macOS `top -l 1 -stats pid,mem` output into a Map<pid, bytes>.
 * Matches Activity Monitor's Memory column (physical footprint including compressed pages).
 */
export function parseTopMemOutput(stdout: string): Map<number, number> {
  const out = new Map<number, number>();
  let inTable = false;
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (!inTable) {
      if (/^PID\s+MEM\b/i.test(line)) inTable = true;
      continue;
    }
    const m = /^(\d+)\s+([0-9]+(?:\.[0-9]+)?)([BKMGTP])?[+-]?$/i.exec(line);
    if (!m) continue;
    const pid = Number.parseInt(m[1], 10);
    const val = Number.parseFloat(m[2]);
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isFinite(val)) continue;
    const unit = (m[3] || 'B').toUpperCase();
    const mult =
      unit === 'K'
        ? 1024
        : unit === 'M'
          ? 1024 * 1024
          : unit === 'G'
            ? 1024 * 1024 * 1024
            : unit === 'T'
              ? 1024 * 1024 * 1024 * 1024
              : 1;
    out.set(pid, Math.round(val * mult));
  }
  return out;
}

/**
 * Collect accurate per-PID physical memory without sudo:
 * - macOS: `top -l 1 -stats pid,mem` (phys_footprint, matches Activity Monitor)
 * - Linux: `/proc/<pid>/smaps_rollup` (`Pss:`, avoids shared-lib double counting)
 * - Windows: returns empty map (uses WorkingSetSize from Win32_Process)
 */
export function collectAccurateMemoryMap(
  pids?: number[],
): Promise<{ metric: MemoryMetricKind; map: Map<number, number> }> {
  if (process.platform === 'darwin') {
    return new Promise((resolve) => {
      execFile(
        'top',
        ['-l', '1', '-stats', 'pid,mem'],
        { encoding: 'utf8', timeout: 1800, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout) => {
          if (err || !stdout) {
            resolve({ metric: 'rss', map: new Map() });
            return;
          }
          const map = parseTopMemOutput(stdout);
          resolve({ metric: map.size > 0 ? 'footprint' : 'rss', map });
        },
      );
    });
  }

  if (process.platform === 'linux' && pids?.length) {
    const map = new Map<number, number>();
    for (const pid of pids) {
      try {
        const text = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
        const m = /^Pss:\s*(\d+)\s*kB/m.exec(text);
        if (m) map.set(pid, Number.parseInt(m[1], 10) * 1024);
      } catch {
        /* ignore unreadable pids */
      }
    }
    return Promise.resolve({ metric: map.size > 0 ? 'pss' : 'rss', map });
  }

  return Promise.resolve({ metric: 'rss', map: new Map() });
}

/**
 * Resolve CWD for selected PIDs (typically subcommands and MCP servers) without root.
 */
export function collectProcessCwds(pids: number[]): Promise<Map<number, string>> {
  const unique = [...new Set(pids.filter((p) => Number.isInteger(p) && p > 0))].slice(0, 40);
  const result = new Map<number, string>();
  if (!unique.length) return Promise.resolve(result);

  if (process.platform === 'linux') {
    for (const pid of unique) {
      try {
        result.set(pid, readlinkSync(`/proc/${pid}/cwd`));
      } catch {
        /* ignore */
      }
    }
    return Promise.resolve(result);
  }

  if (process.platform === 'darwin') {
    return new Promise((resolve) => {
      execFile(
        'lsof',
        ['-a', '-d', 'cwd', '-p', unique.join(','), '-Fn'],
        { encoding: 'utf8', timeout: 1200, maxBuffer: 1024 * 1024 },
        (_err, stdout) => {
          let curPid = 0;
          for (const line of String(stdout || '').split(/\r?\n/)) {
            if (line.startsWith('p')) {
              curPid = Number.parseInt(line.slice(1), 10) || 0;
            } else if (line.startsWith('n') && curPid > 0) {
              result.set(curPid, line.slice(1));
            }
          }
          resolve(result);
        },
      );
    });
  }

  return Promise.resolve(result);
}
