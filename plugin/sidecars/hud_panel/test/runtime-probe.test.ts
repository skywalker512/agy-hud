import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyProcessTraffic,
  attributeRuntimeToConversations,
  buildAntigravityProcessTree,
  buildLiveSubcommands,
  buildNetworkSummary,
  buildRuntimeAlerts,
  buildSafeKillCommand,
  classifyEndpoint,
  extractCommandTextFromToolArgs,
  extractSidecarLabel,
  formatRuntimeMarkdown,
  parseElapsedSec,
  parseLsofNetworkOutput,
  parseNettopOutput,
  parsePsOutput,
  parseScutilProxyOutput,
  parseSsOutput,
  parseTopMemOutput,
  parseWindowsNetJson,
  parseWindowsProcessJson,
  redactCommandLine,
  resetNetworkProbeState,
  resetRuntimeProcessState,
} from '../lib/runtime/index.ts';

test('parseElapsedSec handles MM:SS, HH:MM:SS, and D-HH:MM:SS', () => {
  assert.equal(parseElapsedSec('02:35'), 155);
  assert.equal(parseElapsedSec('01:10:05'), 4205);
  assert.equal(parseElapsedSec('2-03:04:05'), 2 * 86400 + 3 * 3600 + 4 * 60 + 5);
  assert.equal(parseElapsedSec(''), 0);
});

test('redactCommandLine masks tokens, env secrets, and proxy credentials', () => {
  const raw =
    '/opt/ls --csrf_token=secret123 --api-key sk-abc999 API_KEY=xyz789 https://alice:hunter2@proxy.corp:8080';
  const redacted = redactCommandLine(raw);
  assert.ok(!redacted.includes('secret123'));
  assert.ok(!redacted.includes('sk-abc999'));
  assert.ok(!redacted.includes('xyz789'));
  assert.ok(!redacted.includes('hunter2'));
  assert.ok(redacted.includes('[REDACTED]'));

  const longScript = `python3 - << 'EOF'\n${'print("hello world")\n'.repeat(30)}EOF`;
  const redactedLong = redactCommandLine(longScript, { preserveNewlines: true });
  assert.ok(redactedLong.length > 500);
  assert.ok(redactedLong.includes('\n'));
  assert.ok(!redactedLong.endsWith('...'));
});

test('parsePsOutput and parseWindowsProcessJson parse process rows accurately', () => {
  const macPs = [
    '  100     1  12.4 512000 01:20:00 S  /Applications/Antigravity.app/Contents/MacOS/Antigravity',
    '  200   100   3.5 256000 10:05    R  /Users/me/.antigravity/language_server_macos_arm64 --csrf_token=tok1',
    '  300   200   0.4  65536 05:10    S  node /Users/me/.gemini/config/plugins/agy-fast/dist/mcp-server.mjs',
  ].join('\n');
  const parsed = parsePsOutput(macPs);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].pid, 100);
  assert.equal(parsed[0].rssBytes, 512000 * 1024);
  assert.equal(parsed[1].ppid, 100);
  assert.equal(parsed[1].cpuPct, 3.5);
  assert.equal(parsed[2].elapsedSec, 310);

  const winJson = JSON.stringify([
    {
      ProcessId: 4200,
      ParentProcessId: 1000,
      Name: 'language_server_windows_x64.exe',
      WorkingSetSize: 104857600,
      CreationDate: '/Date(1700000000000)/',
      CommandLine: 'C:\\Antigravity\\language_server_windows_x64.exe --port=9999',
    },
  ]);
  const winParsed = parseWindowsProcessJson(winJson, 1700000120000);
  assert.equal(winParsed.length, 1);
  assert.equal(winParsed[0].pid, 4200);
  assert.equal(winParsed[0].rssBytes, 104857600);
  assert.equal(winParsed[0].elapsedSec, 120);
});

test('buildAntigravityProcessTree classifies roles, detects orphan/duplicate/idle-heavy MCPs, and tracks exited recall', () => {
  resetRuntimeProcessState();
  const sample = parsePsOutput(
    [
      '    1     0   0.0  10000 5-00:00:00 S  /sbin/launchd',
      '   50     1   1.0 100000 02:00:00 S  /Applications/Safari.app/Contents/MacOS/Safari',
      '  100     1   8.0 400000 01:00:00 S  /Applications/Antigravity.app/Contents/MacOS/Antigravity',
      '  101   100   4.0 300000 01:00:00 S  /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper.app/Contents/MacOS/Antigravity Helper --type=renderer',
      '  200   100   5.0 500000 00:50:00 S  /opt/antigravity/language_server_macos_arm64 --workspace_id=demo',
      '  300   200   0.5 120000 00:40:00 S  node /Users/me/.gemini/config/plugins/agy-fast/dist/mcp-server.mjs',
      '  301   200   0.2  80000 00:35:00 S  node /Users/me/.gemini/config/plugins/agy-fast/dist/mcp-server.mjs',
      '  302     1   0.1  90000 04:00:00 S  node /Users/me/.gemini/config/plugins/idle-mcp/dist/mcp-server.mjs',
      '  400   200   2.0  40000 00:02:00 R  /bin/zsh -c npm run test',
      '  401   400   9.0  70000 00:01:50 R  node /usr/local/bin/vitest run',
      '  500   200   0.3  35000 00:50:00 S  node /Users/me/.gemini/config/plugins/agy-hud/sidecars/hud_panel/server.ts',
    ].join('\n'),
  );

  const mockContextTax: any = {
    available: true,
    mcpGroups: [
      { server: 'agy-fast', sessionCalls: 5, recentCalls14d: 42, totalTokens: 1800, unusedToolCount: 0 },
      { server: 'idle-mcp', sessionCalls: 0, recentCalls14d: 0, totalTokens: 3200, unusedToolCount: 5 },
    ],
  };

  const tree = buildAntigravityProcessTree(sample, {
    selfPid: 500,
    contextTax: mockContextTax,
    nowMs: 1_000_000,
  });

  // Safari and launchd must be excluded
  assert.ok(!tree.processes.some((p) => p.pid === 1 || p.pid === 50));
  assert.equal(tree.processes.length, 9);

  const orphan = tree.processes.find((p) => p.pid === 302);
  assert.equal(orphan?.category, 'mcp');
  assert.equal(orphan?.isOrphan, true);

  const idleGroup = tree.mcpGroups.find((g) => g.server === 'idle-mcp');
  assert.ok(idleGroup);
  assert.equal(idleGroup.idleHeavy, true);
  assert.equal(idleGroup.orphanCount, 1);
  assert.equal(idleGroup.recentCalls14d, 0);

  const fastGroup = tree.mcpGroups.find((g) => g.server === 'agy-fast');
  assert.ok(fastGroup);
  assert.equal(fastGroup.duplicate, true);
  assert.equal(fastGroup.instances, 2);
  assert.equal(fastGroup.idleHeavy, false);

  const liveCmds = buildLiveSubcommands(tree.processes, tree.parentChainByPid);
  assert.equal(liveCmds.length, 2);
  const vitestCmd = liveCmds.find((c) => c.pid === 401);
  assert.ok(vitestCmd);
  assert.ok(vitestCmd.parentChain.includes('Language Server'));

  // Simulate vitest (pid 401) exiting on next poll -> Finished Process Recall
  const nextSample = sample.filter((p) => p.pid !== 401);
  const tree2 = buildAntigravityProcessTree(nextSample, {
    selfPid: 500,
    nowMs: 1_004_000,
  });
  assert.equal(tree2.recentExited.length, 1);
  assert.equal(tree2.recentExited[0].pid, 401);
  assert.equal(tree2.recentExited[0].peakRssBytes, 70000 * 1024);
});

test('network parsers (lsof, ss, windows, scutil) and proxy mismatch audit work end-to-end', () => {
  resetNetworkProbeState();

  const lsofOut = [
    'COMMAND   PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME',
    'language_ 200  sky   42u  IPv4 0x111       0t0  TCP 127.0.0.1:51234 (LISTEN)',
    'language_ 200  sky   43u  IPv4 0x112       0t0  TCP 127.0.0.1:59100->127.0.0.1:7890 (ESTABLISHED)',
    'node      300  sky   18u  IPv4 0x113       0t0  TCP 192.168.1.9:59200->142.250.190.10:443 (ESTABLISHED)',
  ].join('\n');
  const sockets = parseLsofNetworkOutput(lsofOut);
  assert.equal(sockets.length, 3);
  assert.equal(sockets[0].state, 'LISTEN');
  assert.equal(sockets[0].localPort, 51234);
  assert.equal(sockets[1].remotePort, 7890);
  assert.equal(sockets[2].remoteAddr, '142.250.190.10');

  const ssOut = [
    'Netid State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process',
    'tcp   ESTAB  0      0      10.0.0.2:41234     142.250.190.10:443 users:(("node",pid=300,fd=18))',
    'tcp   LISTEN 0      128    127.0.0.1:51234    0.0.0.0:*          users:(("ls",pid=200,fd=12))',
  ].join('\n');
  const ssParsed = parseSsOutput(ssOut, new Set([200, 300]));
  assert.equal(ssParsed.length, 2);
  assert.equal(ssParsed[0].state, 'ESTABLISHED');
  assert.equal(ssParsed[1].state, 'LISTEN');

  const winNet = parseWindowsNetJson(
    JSON.stringify([
      { OwningProcess: 200, LocalAddress: '127.0.0.1', LocalPort: 51234, RemoteAddress: '0.0.0.0', RemotePort: 0, State: 'Listen' },
      { OwningProcess: 300, LocalAddress: '10.0.0.2', LocalPort: 55111, RemoteAddress: '142.250.190.10', RemotePort: 443, State: 'Established' },
    ]),
    new Set([200, 300]),
  );
  assert.equal(winNet.length, 2);

  const scutilOut = [
    '<dictionary> {',
    '  HTTPEnable : 1',
    '  HTTPProxy : 127.0.0.1',
    '  HTTPPort : 7890',
    '  HTTPSEnable : 1',
    '  HTTPSProxy : 127.0.0.1',
    '  HTTPSPort : 7890',
    '}',
  ].join('\n');
  const sysProxy = parseScutilProxyOutput(scutilOut);
  assert.equal(sysProxy.httpsEnabled, true);
  assert.equal(sysProxy.httpsPort, 7890);

  const procs: any[] = [
    { pid: 200, ppid: 100, depth: 1, category: 'ls', label: 'Language Server', roleDetail: 'LS', cpuPct: 1, memBytes: 1e8, rssBytes: 1e8, elapsedSec: 10, state: 'S', commandRedacted: 'ls', socketCount: 0, closeWaitCount: 0, listenPorts: [] },
    { pid: 300, ppid: 200, depth: 2, category: 'mcp', label: 'MCP · agy-fast', roleDetail: 'MCP', cpuPct: 1, memBytes: 5e7, rssBytes: 5e7, elapsedSec: 10, state: 'S', commandRedacted: 'node mcp', socketCount: 0, closeWaitCount: 0, listenPorts: [] },
  ];

  const net = buildNetworkSummary(
    sockets,
    procs,
    sysProxy,
    { httpProxy: '', httpsProxy: '', allProxy: '', noProxy: '' },
    Date.now(),
    false,
  );
  assert.equal(net.listenPorts.length, 1);
  assert.equal(net.listenPorts[0].port, 51234);
  assert.equal(net.endpoints.length, 2);
  assert.equal(net.proxyAudit.observedProxyConnections, 1);
  assert.equal(net.proxyAudit.observedDirectExternalConnections, 1);
  assert.equal(net.proxyAudit.proxyMismatch, true);

  assert.equal(classifyEndpoint('142.250.190.10', '', [443], new Set()), 'google_ai');
  assert.equal(classifyEndpoint('127.0.0.1', '', [7890], new Set([7890])), 'local_proxy');
  assert.equal(classifyEndpoint('127.0.0.1', '', [51234], new Set([7890])), 'local_ipc');
  assert.equal(classifyEndpoint('104.18.10.2', '', [443], new Set()), 'cloudflare');

  const totals = {
    processCount: 2,
    totalRssBytes: 150_000_000,
    totalRawRssBytes: 180_000_000,
    totalCpuPct: 2,
    cpuCores: 12,
    cpuNormalizedPct: 0.2,
    cpuMetricSource: 'ps_pcpu' as const,
    systemTotalMemBytes: 16e9,
    pctOfSystemMem: 1,
    externalHostCount: 1,
    activeSocketCount: 2,
    closeWaitCount: 5,
    listenPortCount: 1,
    liveSubcommandCount: 0,
    totalBytesIn: 2_000_000,
    totalBytesOut: 500_000,
    totalRxBytesPerSec: 12_000,
    totalTxBytesPerSec: 3_000,
    trafficAvailable: true,
  };

  const alerts = buildRuntimeAlerts({
    platform: 'darwin',
    processes: procs,
    totals,
    mcpGroups: [
      {
        server: 'orphan-mcp',
        instances: 1,
        pids: [300],
        rssBytes: 50_000_000,
        cpuPct: 0.1,
        orphanCount: 1,
        duplicate: false,
        sessionCalls: 0,
        usedInTargetConv: false,
        recentCalls14d: 0,
        contextTokens: 1000,
        unusedToolCount: 2,
        idleHeavy: true,
      },
    ],
    network: {
      available: true,
      source: 'lsof',
      endpoints: net.endpoints,
      listenPorts: net.listenPorts,
      proxyAudit: net.proxyAudit,
      lastDiagnostics: null,
    },
  });
  assert.ok(alerts.some((a) => a.kind === 'proxy_mismatch'));
  assert.ok(alerts.some((a) => a.kind === 'close_wait_leak'));

  const md = formatRuntimeMarkdown({
    available: true,
    collectedAtMs: Date.now(),
    collectDurationMs: 12,
    platform: 'darwin',
    hostname: 'devbox',
    memoryMetric: 'footprint',
    totals,
    categories: [{ category: 'ls', count: 1, rssBytes: 1e8, cpuPct: 1, pctOfRss: 66.7 }],
    processes: procs,
    mcpGroups: [],
    history: [],
    recentExited: [],
    network: {
      available: true,
      source: 'lsof',
      endpoints: net.endpoints,
      listenPorts: net.listenPorts,
      proxyAudit: net.proxyAudit,
      lastDiagnostics: null,
    },
    commands: { live: [], recent: [] },
    alerts,
  });
  assert.ok(md.includes('# AGY-HUD Runtime Inspection'));
  assert.ok(md.includes('Footprint'));
  assert.ok(md.includes('Split routing'));
});

test('parseTopMemOutput, parseNettopOutput, and applyProcessTraffic compute footprint & live RX/TX rates', () => {
  resetNetworkProbeState();
  const topOut = [
    'Processes: 500 total',
    'PID    MEM  ',
    '100    512M+',
    '200    1.5G ',
    '300    8192K-',
  ].join('\n');
  const memMap = parseTopMemOutput(topOut);
  assert.equal(memMap.get(100), 512 * 1024 * 1024);
  assert.equal(memMap.get(200), Math.round(1.5 * 1024 * 1024 * 1024));
  assert.equal(memMap.get(300), 8192 * 1024);

  const net1 = parseNettopOutput(',bytes_in,bytes_out,\nlanguage_server.200,100000,20000,\nnode.300,5000,1000,');
  assert.equal(net1.get(200)?.bytesIn, 100000);
  const procs: any[] = [
    { pid: 200, ppid: 100, depth: 1, category: 'ls', label: 'LS', roleDetail: '', cpuPct: 1, memBytes: 1e8, rssBytes: 1e8, elapsedSec: 10, state: 'S', commandRedacted: 'ls', socketCount: 0, closeWaitCount: 0, listenPorts: [] },
  ];
  const r1 = applyProcessTraffic(procs, net1, 10000);
  assert.equal(r1.trafficAvailable, true);
  assert.equal(r1.totalBytesIn, 100000);

  const net2 = parseNettopOutput(',bytes_in,bytes_out,\nlanguage_server.200,140000,30000,');
  const r2 = applyProcessTraffic(procs, net2, 14000); // 4 seconds later -> 10KB/s RX, 2.5KB/s TX
  assert.equal(r2.totalRxBytesPerSec, 10000);
  assert.equal(r2.totalTxBytesPerSec, 2500);
  assert.equal(procs[0].rxBytesPerSec, 10000);
});

test('attributeRuntimeToConversations maps exact UUIDs, matched subcommands, dev ports, and used MCPs', () => {
  const convA = '11111111-2222-3333-4444-555555555555';
  const convB = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const procs: any[] = [
    { pid: 100, ppid: 1, depth: 0, category: 'ls', label: 'Language Server', roleDetail: '', cpuPct: 1, memBytes: 1e8, rssBytes: 1e8, elapsedSec: 10, state: 'S', commandRedacted: 'language_server', socketCount: 0, closeWaitCount: 0, listenPorts: [] },
    { pid: 300, ppid: 100, depth: 1, category: 'mcp', label: 'MCP · agy-fast', mcpServer: 'agy-fast', roleDetail: '', cpuPct: 0.2, memBytes: 4e7, rssBytes: 4e7, elapsedSec: 10, state: 'S', commandRedacted: 'node mcp-server.mjs', socketCount: 0, closeWaitCount: 0, listenPorts: [] },
    { pid: 400, ppid: 100, depth: 1, category: 'subcmd', label: 'zsh: npm run dev', roleDetail: '', cpuPct: 1, memBytes: 2e7, rssBytes: 2e7, elapsedSec: 10, state: 'S', commandRedacted: '/bin/zsh -c npm run dev -- --port 5173', socketCount: 0, closeWaitCount: 0, listenPorts: [] },
    { pid: 401, ppid: 400, depth: 2, category: 'subcmd', label: 'node vite', roleDetail: '', cpuPct: 2, memBytes: 8e7, rssBytes: 8e7, elapsedSec: 9, state: 'S', commandRedacted: 'node ./node_modules/.bin/vite --port 5173', socketCount: 1, closeWaitCount: 0, listenPorts: [5173] },
    { pid: 402, ppid: 100, depth: 1, category: 'browser', label: 'Browser Subagent', roleDetail: '', cpuPct: 3, memBytes: 2e8, rssBytes: 2e8, elapsedSec: 5, state: 'S', commandRedacted: `chromium --user-data-dir=/tmp/brain/${convB}/browser_sandbox`, socketCount: 0, closeWaitCount: 0, listenPorts: [] },
  ];
  const listenPorts: any[] = [
    { port: 5173, protocol: 'tcp', bindAddr: '127.0.0.1', pid: 401, label: 'node vite', category: 'subcmd', isDevServer: true },
  ];
  const mcpGroups: any[] = [
    { server: 'agy-fast', instances: 1, pids: [300], rssBytes: 4e7, cpuPct: 0.2, orphanCount: 0, duplicate: false, sessionCalls: 3, usedInTargetConv: true, recentCalls14d: 20, contextTokens: 1500, unusedToolCount: 0, idleHeavy: false },
  ];
  const recentCommands: any[] = [
    { commandRedacted: 'npm run dev -- --port 5173', toolName: 'run_command', tsMs: Date.now() - 5000, durationMs: 1200, conversationId: convA, conversationTitle: 'Polish Vite UI' },
  ];

  attributeRuntimeToConversations({
    processes: procs,
    mcpGroups,
    recentCommands,
    listenPorts,
    titleById: new Map([[convA, 'Polish Vite UI'], [convB, 'Browse docs']]),
    targetConvId: convA,
    targetConvTitle: 'Polish Vite UI',
  });

  // LS is shared, MCP used in target chat is used_in_chat, subcmd & child vite matched to convA, browser exact to convB
  assert.equal(procs[0].attributionKind, 'shared');
  assert.equal(procs[1].attributionKind, 'used_in_chat');
  assert.equal(procs[1].conversationId, convA);
  assert.equal(procs[2].attributionKind, 'matched');
  assert.equal(procs[2].conversationId, convA);
  assert.equal(procs[3].attributionKind, 'matched');
  assert.equal(procs[3].conversationId, convA);
  assert.equal(procs[4].attributionKind, 'exact');
  assert.equal(procs[4].conversationId, convB);
  assert.equal(listenPorts[0].conversationId, convA);

  assert.equal(buildSafeKillCommand([302, 418], 'darwin'), 'kill -TERM 302 418');
  assert.equal(buildSafeKillCommand([302, 418], 'win32'), 'Stop-Process -Id 302,418');
});

test('macOS defunct zombie `(Antigravity Help)` and Electron utility subtypes classify cleanly', () => {
  resetRuntimeProcessState();
  const macSample = parsePsOutput(
    [
      '93601     1   5.0 300000 02:10:00 S  /Applications/Antigravity.app/Contents/MacOS/Antigravity',
      '99500 93601   0.0      0 00:00    Z  (Antigravity Help)',
      '99501 93601   0.5  80000 01:00:00 S  /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper.app/Contents/MacOS/Antigravity Helper --type=utility --utility-sub-type=storage.mojom.StorageService',
      '99502 93601   0.2  40000 01:00:00 S  /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper (Plugin).app/Contents/MacOS/Antigravity Helper (Plugin)',
    ].join('\n'),
  );
  const tree = buildAntigravityProcessTree(macSample, { selfPid: 999999, recordHistory: false });
  const z = tree.processes.find((p) => p.pid === 99500);
  assert.ok(z);
  assert.equal(z.category, 'ui');
  assert.equal(z.label, 'Antigravity Helper');
  assert.equal(z.isZombie, true);

  const storage = tree.processes.find((p) => p.pid === 99501);
  assert.equal(storage?.label, 'Antigravity Storage');

  const pluginHelper = tree.processes.find((p) => p.pid === 99502);
  assert.equal(pluginHelper?.label, 'Antigravity Plugin Helper');
});

test('extractCommandTextFromToolArgs handles run_command, run_checks, and truncated JSON payloads', () => {
  assert.deepEqual(
    extractCommandTextFromToolArgs('run_command', JSON.stringify({ CommandLine: 'npm test', WaitMsBeforeAsync: 5000 })),
    ['npm test'],
  );
  assert.deepEqual(
    extractCommandTextFromToolArgs(
      'mcp_agy-fast_fast_run_checks',
      JSON.stringify({ commands: [{ command: 'npm run lint' }, { command: 'npm test' }] }),
    ),
    ['npm run lint', 'npm test'],
  );
  // Clipped long command without closing quote
  assert.deepEqual(
    extractCommandTextFromToolArgs('run_command', '{"CommandLine":"node -e \\"console.log(1)\\" --very-long-truncated'),
    ['node -e "console.log(1)" --very-long-truncated'],
  );
});

test('Antigravity 2.0 Hub language_server, sidecar_sdk helpers, smart subcommand labels, and GCP/IPC endpoints', () => {
  resetRuntimeProcessState();
  const hubSample = parsePsOutput(
    [
      '17216     1   1.0 300000 04:00:00 S  /Applications/Antigravity.app/Contents/MacOS/Antigravity',
      '17618 17216   5.0 800000 03:59:00 S  /Applications/Antigravity.app/Contents/Resources/bin/language_server --standalone --override_ide_name antigravity --subclient_type hub',
      '17629 17618   0.2  80000 03:58:00 S  /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper.app/Contents/MacOS/Antigravity Helper --import=file:///Users/dev/.gemini/antigravity/lib/node_modules/sidecar_sdk/register_loader.js main.mjs',
      '77484 17618   0.1 100000 00:30:00 S  node /Users/dev/.nvm/versions/node/v24.0.0/bin/pnpm dev --port 5173',
      '77508 77484   0.4 120000 00:29:50 S  node /Users/dev/co/3d-r/node_modules/.bin/../vite/bin/vite.js --port 5173',
      '77659 77508   0.0  20000 00:29:48 S  /Users/dev/co/3d-r/node_modules/@esbuild/darwin-arm64/bin/esbuild --service=0.25.12 --ping',
      '79678 17618   0.0  90000 00:15:00 S  /opt/homebrew/Cellar/python@3.15/3.15.2/Frameworks/Python.framework/Versions/3.15/Resources/Python.app/Contents/MacOS/Python /Users/dev/.local/bin/colab exec -s a100-4d --timeout 90',
    ].join('\n'),
  );

  const tree = buildAntigravityProcessTree(hubSample, { selfPid: 999999, recordHistory: false });
  const ls = tree.processes.find((p) => p.pid === 17618);
  assert.equal(ls?.category, 'ls');
  assert.equal(ls?.label, 'Language Server');
  assert.equal(ls?.roleDetail, 'Hub · standalone');

  const sidecar = tree.processes.find((p) => p.pid === 17629);
  assert.equal(sidecar?.category, 'sidecar');
  assert.equal(
    extractSidecarLabel(sidecar!.commandRedacted, '/Users/dev/.gemini/antigravity/builtin/plugins/swarm/sidecars/swarm_board'),
    'swarm · swarm_board',
  );
  assert.equal(
    extractSidecarLabel('server.ts', '/Users/dev/co/github/agy-hud/plugin/sidecars/hud_panel'),
    'agy-hud · hud_panel',
  );

  const pnpm = tree.processes.find((p) => p.pid === 77484);
  const vite = tree.processes.find((p) => p.pid === 77508);
  const esbuild = tree.processes.find((p) => p.pid === 77659);
  const colab = tree.processes.find((p) => p.pid === 79678);
  assert.equal(pnpm?.category, 'subcmd');
  assert.equal(pnpm?.label, 'pnpm dev 5173');
  assert.equal(vite?.category, 'subcmd');
  assert.equal(vite?.label, 'vite · 3d-r');
  assert.equal(esbuild?.category, 'subcmd');
  assert.equal(esbuild?.label, 'esbuild service');
  assert.equal(colab?.category, 'subcmd');
  assert.equal(colab?.label, 'colab exec a100-4d');

  // Verify heredoc command matches live Python subcommand
  const convId = 'aaaaaaaa-1111-2222-3333-444444444444';
  attributeRuntimeToConversations({
    processes: tree.processes,
    mcpGroups: [],
    recentCommands: [
      {
        commandRedacted: "/Users/dev/.local/bin/colab exec -s a100-4d --timeout 60 << 'EOF' import torch; print(1)",
        toolName: 'run_command',
        tsMs: 1_700_000_000_000,
        durationMs: 1200,
        conversationId: convId,
        conversationTitle: 'V3 4DGS Bug Fixing',
      },
    ],
    listenPorts: [],
    titleById: new Map([[convId, 'V3 4DGS Bug Fixing']]),
  });
  assert.equal(colab?.attributionKind, 'matched');
  assert.equal(colab?.conversationId, convId);

  // Verify GCP IP classification
  assert.equal(classifyEndpoint('34.50.156.23', '', [443], new Set()), 'google_ai');
  assert.equal(classifyEndpoint('35.201.10.5', '', [443], new Set()), 'google_ai');
});

test('buildRuntimeAlerts flags stale dev servers (>=1h) with subtree kill command and high GPU WebView load', () => {
  const mb = 1024 * 1024;
  const convId = 'bbbbbbbb-1111-2222-3333-444444444444';
  const procs: any[] = [
    { pid: 100, ppid: 1, depth: 0, category: 'ui', label: 'Antigravity Main', roleDetail: 'Electron Main Process', cpuPct: 1, memBytes: 120 * mb, rssBytes: 120 * mb, elapsedSec: 18000, state: 'S', commandRedacted: 'Antigravity', socketCount: 0, closeWaitCount: 0, listenPorts: [] },
    { pid: 101, ppid: 100, depth: 1, category: 'ui', label: 'Antigravity GPU', roleDetail: 'GPU Compositor', cpuPct: 48.5, memBytes: 290 * mb, rssBytes: 290 * mb, elapsedSec: 18000, state: 'S', commandRedacted: 'Antigravity Helper --type=gpu-process', socketCount: 0, closeWaitCount: 0, listenPorts: [] },
    { pid: 102, ppid: 100, depth: 1, category: 'ui', label: 'Antigravity Renderer', roleDetail: 'Window / WebView UI', cpuPct: 18, memBytes: 1100 * mb, rssBytes: 1100 * mb, elapsedSec: 18000, state: 'S', commandRedacted: 'Antigravity Helper --type=renderer', socketCount: 0, closeWaitCount: 0, listenPorts: [] },
    { pid: 200, ppid: 100, depth: 1, category: 'ls', label: 'Language Server', roleDetail: 'Hub', cpuPct: 2, memBytes: 500 * mb, rssBytes: 500 * mb, elapsedSec: 18000, state: 'S', commandRedacted: 'language_server', socketCount: 0, closeWaitCount: 0, listenPorts: [] },
    { pid: 300, ppid: 200, depth: 2, category: 'subcmd', label: 'pnpm dev 5173', roleDetail: 'Package Runner', cpuPct: 0, memBytes: 80 * mb, rssBytes: 80 * mb, elapsedSec: 7500, state: 'S', commandRedacted: 'pnpm dev --port 5173', socketCount: 0, closeWaitCount: 0, listenPorts: [] },
    { pid: 301, ppid: 300, depth: 3, category: 'subcmd', label: 'vite · 3d-r', roleDetail: 'Dev Server · Vite', cpuPct: 0.2, memBytes: 120 * mb, rssBytes: 120 * mb, elapsedSec: 7500, state: 'S', commandRedacted: 'vite --port 5173', socketCount: 1, closeWaitCount: 0, listenPorts: [5173], conversationId: convId, conversationTitle: 'V3 4DGS Bug Fixing' },
    { pid: 302, ppid: 301, depth: 4, category: 'subcmd', label: 'esbuild service', roleDetail: 'Bundler Service', cpuPct: 0, memBytes: 25 * mb, rssBytes: 25 * mb, elapsedSec: 7500, state: 'S', commandRedacted: 'esbuild --service', socketCount: 0, closeWaitCount: 0, listenPorts: [] },
  ];
  const alerts = buildRuntimeAlerts(
    {
      platform: 'darwin',
      processes: procs,
      mcpGroups: [],
      totals: {
        processCount: procs.length,
        totalRssBytes: 2235 * mb,
        totalRawRssBytes: 2235 * mb,
        totalCpuPct: 69.7,
        cpuCores: 12,
        cpuNormalizedPct: 5.8,
        cpuMetricSource: 'ps_pcpu',
        systemTotalMemBytes: 36 * 1024 * mb,
        pctOfSystemMem: 6.1,
        externalHostCount: 0,
        activeSocketCount: 1,
        closeWaitCount: 0,
        listenPortCount: 1,
        liveSubcommandCount: 3,
        totalBytesIn: 0,
        totalBytesOut: 0,
        totalRxBytesPerSec: 0,
        totalTxBytesPerSec: 0,
        trafficAvailable: false,
      },
      network: {
        available: true,
        source: 'lsof',
        endpoints: [],
        listenPorts: [
          { port: 5173, protocol: 'tcp', bindAddr: '::1', pid: 301, label: 'vite · 3d-r', category: 'subcmd', isDevServer: true, elapsedSec: 7500, conversationId: convId, conversationTitle: 'V3 4DGS Bug Fixing' },
        ],
        proxyAudit: {
          systemProxy: { httpEnabled: false, httpHost: '', httpPort: 0, httpsEnabled: false, httpsHost: '', httpsPort: 0, socksEnabled: false, socksHost: '', socksPort: 0, pacEnabled: false, pacUrl: '', source: 'scutil' },
          envProxy: { httpProxy: '', httpsProxy: '', allProxy: '', noProxy: '' },
          observedProxyConnections: 0,
          observedDirectExternalConnections: 0,
          proxyMismatch: false,
          summary: 'Direct',
        },
        lastDiagnostics: null,
      },
    },
    { recentBrowserSessions: [{ id: convId, title: 'V3 4DGS Bug Fixing', updatedMs: Date.now() - 120_000 }] },
  );

  const stale = alerts.find((a) => a.kind === 'stale_dev_server');
  assert.ok(stale);
  assert.equal(stale.actionCommand, 'kill -TERM 300 301 302');
  assert.equal(stale.conversationRefs?.[0]?.id, convId);

  const gpu = alerts.find((a) => a.kind === 'heavy_webview_gpu');
  assert.ok(gpu);
  assert.equal(gpu.severity, 'warn');
  assert.equal(gpu.conversationRefs?.[0]?.title, 'V3 4DGS Bug Fixing');
});
