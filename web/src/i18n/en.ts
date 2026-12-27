import type { Translations } from './types';

export const en: Translations = {
  lang: 'en',
  title: 'AGY HUD',
  connecting: 'SYNC...',
  waitingModel: 'Waiting for telemetry...',
  optAuto: 'Auto Pane',
  optLatest: 'Latest DB',
  tabLive: 'Live',
  tabCalls: 'Calls',
  tabPulse: 'Pulse',
  tabAccount: 'Quota',
  genLabel: 'GEN SPEED',
  livePill: 'GEN',
  e2eLabel: 'E2E SPEED',
  ctxLabel: 'CONTEXT WINDOW',
  kCache: 'CACHE',
  kIn: 'IN',
  kThk: 'THK',
  kOut: 'OUT',
  kSys: 'SYS',
  kFree: 'FREE',
  kSysPrompt: 'SYS PROMPT',
  kToolsDef: 'TOOL DEF',
  kToolRes: 'TOOL OUT',
  kModel: 'MODEL',
  kUserOther: 'USER/CKPT',
  ctxToolsLabel: 'TOOL OUT',
  ctxToolDefsLabel: 'TOOL DEF',
  ctxTurnLabel: 'TURN',
  ctxMoreTools: (n) => `+${n} more`,
  ctxToolChipTip: (name, tok, usedPct, winPct) =>
    `${name}: ${tok.toLocaleString()} tok (${usedPct.toFixed(1)}% used · ${winPct.toFixed(1)}% window)`,
  ctxSysSecTitle: 'System Prompt sections:',
  ctxTdefTitle: (n) => `Tool definitions (${n}):`,
  ctxUserSplit: (u, c, s) =>
    `USER ${u.toLocaleString()} · CHECKPOINT ${c.toLocaleString()}${s > 0 ? ` · SYS_MSG ${s.toLocaleString()}` : ''}`,
  avgGen: 'AVG GEN',
  peakTps: 'PEAK TPS',
  avgCache: 'CACHE ',
  modelTime: 'MODEL TIME',
  toolTime: 'TOOL ',
  avgTtft: 'AVG TTFT',
  totOut: 'OUT ',
  recentTitle: 'RECENT CALLS',
  viewAll: 'View all',
  chartTitle: 'TREND',
  tabTps: 'TPS',
  tabTtft: 'TTFT',
  tabOut: 'OUT',
  tabCache: 'CACHE%',
  tabCtx: 'CTX%',
  tabQuota: 'QUOTA',
  noCalls: 'No calls yet',
  histTitle: 'CALL LOG',
  histHint: 'Click row to expand',
  badgeWait: (s) => `WAIT TTFT ${s}s`,
  badgeApiRetry: (n, s) => `RETRY #${n} · ${s}s`,
  badgeApiRetryTip: (n, err) => `API call retrying (attempt #${n})${err ? `: ${err}` : ''}`,
  badgeGen: (s) => `STREAM ${s}s`,
  badgeSafetyRetry: (attempt, rem, s) =>
    rem === 0
      ? `SAFETY FINAL ${s}s`
      : rem !== null
        ? `SAFETY RETRY(${rem}) ${s}s`
        : `SAFETY #${attempt} ${s}s`,
  badgeSafetyRetryTip: (blocked, rem, totalWait, reason) =>
    [
      `Waiting on silent safety-filter retry: ${blocked} attempt(s) blocked by Google's content safety filters.`,
      rem === 0
        ? `Final retry in progress (0 retries remaining) · total wait ${totalWait}.`
        : rem !== null
          ? `Retries remaining: ${rem} · total wait ${totalWait}.`
          : `Total wait ${totalWait}.`,
      reason ? `Filter message: ${reason}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  badgeCompact: (s) => `COMPACT ${s}s`,
  badgeTool: (tool, s) => (tool ? `TOOL · ${tool}${s ? ` ${s}s` : ''}` : `TOOL${s ? ` ${s}s` : ''}`),
  badgeToolWait: (tool, s) => (tool ? `APPROVAL · ${tool}${s ? ` ${s}s` : ''}` : `WAITING${s ? ` ${s}s` : ''}`),
  badgeStandby: 'IDLE',
  badgeStandbyTip: 'Connected & watching session DB; no active call right now',
  badgeWaitTip: 'Request sent; waiting for first token (TTFT)',
  badgeGenTip: 'First token received; streaming response',
  badgeCompactTip: 'Compacting context window into a summary checkpoint',
  badgeIdle: 'NO DB',
  badgeRetry: 'RETRY...',
  noDb: 'No session DB found',
  readErr: (e) => `Read err: ${e}`,
  waitFirstCall: (id) => (id ? `Conv ${id}… · waiting for call` : 'New conversation · waiting for call'),
  sessionMeta: (turns, steps, calls) => `${turns} turns · ${steps} steps · ${calls} calls`,
  modelWaiting: (m) => `Waiting TTFT · ${m}`,
  modelRetrying: (m, n) => `Retrying #${n} · ${m}`,
  modelRunning: (m) => `Streaming · ${m}`,
  modelSafetyRetry: (m, rem, attempt) =>
    rem === 0
      ? `Safety final retry · ${m}`
      : rem !== null
        ? `Safety retry (${rem} left) · ${m}`
        : `Safety retry #${attempt} · ${m}`,
  modelCompact: (m) => `Compacting · ${m}`,
  modelTool: (m, tool) => (tool ? `${m} · ${tool}` : `${m} · tool`),
  planExecBadgeExec: (m) => `Exec → ${m}`,
  planExecBadgePlan: (m) => `Plan: ${m}`,
  planExecTip: (phase, planName, execName) =>
    `Plan / Execute model pair (${phase === 'execute' ? 'Executing now' : 'Planning now'})\nPlan: ${planName || '—'}\nExecute: ${execName}`,
  chartMeta: (n) => `${n} calls`,
  genSubSust: (sust, ms, tok) => `LAST STR ${sust} · BUF ${ms}ms (${tok} tok)`,
  genSubBuf: (ms, tok) => `BUF ${ms}ms · OUT ${tok} tok`,
  genSubOk: (tok, sec) => `${tok} tok · ${sec}`,
  e2eSub: (ttft, tot) => `TTFT ${ttft} · ${tot}`,
  cacheBadge: (pct) => (pct === null ? 'CACHE --' : `CACHE ${pct.toFixed(1)}%`),
  headroomLabel: (n, atLimit) => (atLimit ? 'Compact soon' : n === 0 ? '<1t left' : `~${n}t left`),
  headroomAtLimitSub: (apiPromptStr, apiRemStr, limitStr) =>
    apiPromptStr && apiRemStr ? `API ${apiPromptStr} · ${apiRemStr} left` : `At ${limitStr} compact cap`,
  headroomTip: (n, avgDelta, opts) => {
    if (opts?.atLimit) {
      const lim = opts.limit || 0;
      const used = opts.totalUsed || 0;
      const apiTok = opts.apiPromptTokens || 0;
      const apiRem = opts.apiRemaining || 0;
      const lines = [
        `Reached ${lim.toLocaleString()} auto-compact threshold (client breakdown est. ${used.toLocaleString()} tok)`,
      ];
      if (apiTok > 0) {
        lines.push(
          apiRem > 0
            ? `Actual API prompt: ${apiTok.toLocaleString()} tok (~${apiRem.toLocaleString()} tok below compact cap)`
            : `Actual API prompt: ${apiTok.toLocaleString()} tok (at threshold; auto-compact imminent)`,
        );
      }
      lines.push('Antigravity triggers auto-compaction on actual API prompt tokens; client breakdown estimates can drift slightly.');
      if (avgDelta > 0) {
        lines.push(`Recent median growth: ~${avgDelta.toLocaleString()} tok/turn`);
      }
      return lines.join('\n');
    }
    if (n === 0) {
      return `Estimated context headroom: <1 turn remaining (compaction imminent)\nBased on median growth ~${avgDelta.toLocaleString()} tok/turn`;
    }
    return `Estimated context headroom: ~${n} turns remaining\nBased on median growth ~${avgDelta.toLocaleString()} tok/turn`;
  },
  ctxHeaderRatioTip: (used, limit, apiPrompt) =>
    `Client breakdown est.: ${used.toLocaleString()} tok / auto-compact cap ${limit.toLocaleString()} tok\n` +
    `Actual API prompt: ${apiPrompt.toLocaleString()} tok (${
      apiPrompt >= limit
        ? 'at auto-compact threshold'
        : `~${(limit - apiPrompt).toLocaleString()} tok below threshold`
    })\nAuto-compaction triggers on actual API prompt tokens; the model's physical window is larger.`,
  segTip: (name, tok, winPct, usedPct) =>
    `${name}: ${tok.toLocaleString()} tok (${winPct.toFixed(1)}% window · ${usedPct.toFixed(1)}% used)`,
  tipBuf: (idx, m, ms, e2e, tok, cache, ttft) =>
    `#${idx} [${m}] · BUF (${ms}ms) · E2E ${e2e} tok/s · TTFT ${ttft} · ${tok} tok · Cache ${cache}`,
  tipOk: (idx, m, gen, e2e, tok, cache, ttft) =>
    `#${idx} [${m}] · GEN ${gen} tok/s (E2E ${e2e}) · TTFT ${ttft} · ${tok} tok · Cache ${cache}`,
  tipTtft: (idx, m, ttft, gen, tot) => `#${idx} [${m}] · TTFT ${ttft} · GEN ${gen} · TOT ${tot}`,
  tipOut: (idx, m, out, thk, vis, gen) => `#${idx} [${m}] · OUT ${out} tok (THK ${thk} / VIS ${vis}) · GEN ${gen}`,
  tipCache: (idx, m, cachePct, cached, newIn) => `#${idx} [${m}] · Cache ${cachePct} (${cached} cached / ${newIn} new)`,
  tipCtx: (idx, m, used, lim, pct) => `#${idx} [${m}] · Context ${used}/${lim} (${pct.toFixed(1)}%)`,
  tipQuota: (idx, m, pct5h, pct7d, kStr, costStr) =>
    `#${idx} [${m}] · 5h quota -${pct5h}${pct7d ? ` (7d -${pct7d})` : ''} · ${kStr}× rate${costStr ? ` · list ${costStr}` : ''}`,
  chartSubTps: (n, avg, max, last) => `Last ${n}: AVG ${avg} · MAX ${max} · Latest ${last} tok/s`,
  chartSubTtft: (n, avg, max, last) => `Last ${n}: AVG ${avg} · MAX ${max} · Latest ${last}`,
  chartSubOut: (n, avg, max, last) => `Last ${n}: AVG ${avg} · MAX ${max} · Latest ${last} tok`,
  chartSubCache: (n, avg, min, last) => `Last ${n}: AVG ${avg} · MIN ${min} · Latest ${last}`,
  chartSubCtx: (n, last, max) => `Last ${n}: MAX ${max} · Latest ${last}`,
  chartSubQuota: (n, sum, avg, max) => `Last ${n}: SUM -${sum} · AVG -${avg} · MAX -${max} (5h)`,
  chartAllModels: (n) => `All ${n}`,
  chartModelFilterTip: (name, count, avgStr, active) =>
    `${name} · ${count} calls${avgStr ? ` · avg ${avgStr}` : ''}\n${active ? 'Click to show all models' : 'Click to isolate this model'}`,
  histDetail: (tm, cached, newIn, out, thk, _ttft, gen, stallNote = '') =>
    `${tm ? tm + ' · ' : ''}GEN ${gen}${stallNote} · IN ${cached}+${newIn} · OUT ${out} (THK ${thk})`,
  histStallNote: (sec) => ` · TC-WAIT ${sec}`,
  histRetryNote: (count, waitStr, reason) =>
    ` · ${count}× retry${waitStr ? ` +${waitStr}` : ''}${reason ? ` (${reason})` : ''}`,
  histFailedTag: 'FAIL',
  histCanceledTag: 'CANCELED',
  liveRetryBadge: (n) => `RETRY #${n}`,
  liveRetryDetail: (n, reason, totalWaitSec, startTm) =>
    `Attempt #${n} failed (${reason || 'API error'}) · backing off ${totalWaitSec}s…${startTm ? ` (since ${startTm})` : ''}`,
  heroRetrySub: (reason, totalWaitSec) => `${reason || 'API error'} · wait ${totalWaitSec}s`,
  chipRetries: (n) => `Retries (${n})`,
  inspPhaseRetry: 'Retry Wait',
  inspRetriesTitle: (count, waitStr) =>
    `API Retries (${count}×${waitStr ? ` · +${waitStr} backoff` : ''})`,
  inspRetryWait: (sec) => `wait ${sec}`,
  inspRetryTerminal: 'terminated',
  kpiTimeRetryNote: (retries, waitStr) =>
    `\nAPI retry backoff: ${retries} ${retries === 1 ? 'retry' : 'retries'}${waitStr ? ` (+${waitStr})` : ''}`,
  histPhaseLine: (thkSec, tcSec, n) => `\nPHASE: THK ${thkSec} · TOOL GEN ${tcSec}${n ? ` (${n} tool${n > 1 ? 's' : ''})` : ''}`,
  histFull: (idx, model, tm, cPct, cached, newIn, out, thk, vis, ttft, gen, e2e, ctxUsed, ctxLim, ctxPct) =>
    `#${idx} · ${model}${tm ? ' · ' + tm : ''}\nIN: ${cached} cached + ${newIn} new (${cPct} hit)\nOUT: ${out} tok (THK ${thk} / VIS ${vis})\nTIME: TTFT ${ttft} · GEN ${gen} · E2E ${e2e} tok/s\nCTX: ${ctxUsed} / ${ctxLim} (${ctxPct.toFixed(1)}%)`,
  histBuf: (ms) => `BUF ${ms}ms`,
  loadingDetail: 'Loading content details...',
  noDetailBody: 'No thinking / reply / tool body captured for this step.',
  waitOut: 'Waiting for output...',
  liveWaitBadge: 'WAIT TTFT',
  liveStreamBadge: 'STREAMING',
  liveRowTagWait: 'WAIT',
  liveRowTagStream: 'ACTIVE',
  liveWaitDetail: (sec, startTm) => `Waiting for TTFT ${sec}s…${startTm ? ` (sent ${startTm})` : ''}`,
  liveStreamDetail: (ttftStr, genSec) => `TTFT ${ttftStr} received · streaming ${genSec}s…`,
  lblThinking: 'THINKING',
  lblReply: 'REPLY',
  lblChars: (c, trunc) => (trunc ? ` · latest · ${c} chars` : ` · ${c} chars`),
  lblToolCalls: 'TOOL CALLS',
  lblSummary: 'COMPACTED SUMMARY',
  compactFilterBtn: (n, on) => (on ? 'Compacts only' : `Compacts (${n})`),
  compactBadge: 'COMPACT',
  compactLiveBadge: 'COMPACTING',
  compactLiveDetail: (sec, startTm, ctxStr) =>
    `Compacting ${ctxStr ? `${ctxStr} context · ` : 'context '}${sec}s…${startTm ? ` (started ${startTm})` : ''}`,
  compactDetail: (tm, cached, newIn, out, sec, dropStr) =>
    `${tm ? tm + ' · ' : ''}${sec} · ${dropStr ? dropStr + ' · ' : ''}IN ${cached}+${newIn} · SUM ${out}`,
  compactFull: (stepIdx, model, tm, dropStr, cached, newIn, out, thk, vis, sec) =>
    `COMPACT step #${stepIdx} · ${model}${tm ? ' · ' + tm : ''}${dropStr ? `\nCTX: ${dropStr}` : ''}\nIN: ${cached} cached + ${newIn} new\nSUMMARY OUT: ${out} tok (THK ${thk} / SUM ${vis})\nDURATION: ${sec}`,
  noCompactions: 'No compaction events',
  foldAllTurns: 'Fold turns',
  unfoldAllTurns: 'Unfold turns',
  showAllHistoryBtn: (shown, total) => `Show all ${total} calls (showing latest ${shown})`,
  collapseHistoryBtn: (limit) => `Show latest ${limit} only`,
  turnDividerBadge: (n) => `TURN #${n}`,
  turnDividerStats: (calls, outStr, secStr, compacts = 0, quotaStr = '') => {
    const parts: string[] = [];
    if (calls > 0) parts.push(`${calls}c`);
    if (compacts > 0) parts.push(calls > 0 ? `+${compacts}cmp` : 'COMPACT');
    if (outStr) parts.push(outStr);
    if (secStr) parts.push(secStr);
    if (quotaStr) parts.push(`-${quotaStr}`);
    return parts.join(' · ');
  },
  turnDividerTip: (n, tm, calls, outTok, secStr, prompt, compacts = 0, quotaStr = '') =>
    `Turn #${n}${tm ? ' · ' + tm : ''}\nCalls: ${calls}${compacts > 0 ? ` · Compactions: ${compacts}` : ''} · Output: ${outTok.toLocaleString()} tok${secStr ? ' · Time: ' + secStr : ''}${quotaStr ? ` · 5h quota: -${quotaStr}` : ''}${prompt ? `\n\n${prompt}` : ''}`,
  btnCopyId: 'Copy ID',
  btnCopyJsonl: 'Copy JSONL',
  btnCopyJsonlFull: 'Full JSONL',
  copied: 'Copied!',
  tipCopyId: (id) => `Copy Conversation ID:\n${id}`,
  tipCopyJsonl: (p, exists) => `Copy transcript.jsonl path${exists ? '' : ' (not generated yet)'}:\n${p}`,
  tipCopyJsonlFull: (p, exists) => `Copy transcript_full.jsonl path${exists ? '' : ' (not generated yet)'}:\n${p}`,
  kindMain: 'MAIN',
  kindSq: 'SIDE Q',
  kindSub: 'SUBAGENT',
  kindFork: 'FORK',
  kindPromoted: 'SIDE→MAIN',
  backParent: (lbl) => `Parent · ${lbl}`,
  linkedCount: (n) => `${n} Linked`,
  linkedRunningCount: (active, total) => `${active}/${total} running`,
  childRunningBadge: (kind) =>
    kind === 'gen' ? 'Generating' : kind === 'tool' ? 'Tool' : kind === 'compact' ? 'Compacting' : 'Running',
  childFinishedBadge: 'Ended',
  childHeaderRunning: (n) => `${n} running`,
  linkedTitle: 'SUBAGENTS / FORKS / SIDE Q',
  linkedHint: 'Click to inspect',
  jumpAction: 'Open',
  linkedMeta: (calls, outStr, costStr, quotaStr = '') =>
    `${calls} calls · ${outStr} out${costStr ? ` · ${costStr}` : ''}${quotaStr ? ` · quota ${quotaStr}` : ''}`,
  cacheAgeLabel: (ageStr) => `AGE ${ageStr}`,
  cacheAgeTip: (ageStr, tm) =>
    `Idle since last call: ${ageStr} (at ${tm})\nAnthropic 5m cache / Gemini dynamic prefix warm window`,
  sessionCostPill: (costStr, savedStr) => `${costStr}${savedStr ? ` · saved ${savedStr}` : ''}`,
  sessionCostTip: (costStr, savedStr, priced, unpriced) =>
    `API-equivalent spend: ${costStr}\nCache saved: ${savedStr}\nPriced calls: ${priced}${unpriced ? ` · Unpriced (GPT-OSS): ${unpriced}` : ''}`,
  sessionQuotaPill: (val) => `Quota ${val}`,
  sessionQuotaPoolLine: (poolName, active5h, active7d, expired5h, fallback5h, isFitted) => {
    if (!active5h && !active7d && fallback5h) {
      return `${poolName} pool: ~-${fallback5h} (5h scale)`;
    }
    const tag = isFitted ? '' : ' [est.]';
    const cur5 = active5h ? `-${active5h}` : '0% (already reset)';
    const cur7 = active7d ? `\n  • Current 7d window: -${active7d}` : '';
    const exp = expired5h ? `\n  (Earlier -${expired5h} from past 5h windows already reset)` : '';
    return `${poolName} pool${tag}:\n  • Current 5h window: ${cur5}${cur7}${exp}`;
  },
  sessionQuotaTip: (lines) => `Current quota occupied by this conversation:\n${lines}`,
  accountTitle: 'QUOTA & SPEND',
  tierBadgeTip: ({ tierId, multiplier, source, fitted5hStr }) => {
    const lines: string[] = [];
    if (multiplier) {
      if (source === 'verified') {
        lines.push(`Verified ${multiplier} tier (backend Tier ID matches empirical 5h cap)`);
      } else if (source === 'tier_id') {
        lines.push(`${multiplier} tier from backend Tier ID (awaiting empirical samples)`);
      } else if (source === 'fitted') {
        lines.push(`Inferred ~${multiplier} tier from empirical 5h capacity`);
      }
    }
    if (tierId) lines.push(`Tier ID: ${tierId}`);
    if (fitted5hStr) lines.push(`Empirical Gemini 5h cap: ~${fitted5hStr}`);
    return lines.join('\n');
  },
  creditsRealMini: (c) => `Credits: ${c}`,
  creditsRealTip: (c) => `Available extra credits: ${c}`,
  quotaRefreshTip: (tm) => `Force refresh quota now (auto-cached 5m; only fetched when viewing Account)${tm ? `\nLast synced: ${tm}` : ''}`,
  quotaDeferred: 'Fetching latest quota windows...',
  quotaOffline: 'LS quota RPC unavailable outside IDE host (local DB spend active)',
  heldByWeeklyTag: 'WEEKLY CAP',
  winMeta: (pct, resetStr) => `${pct % 1 === 0 ? pct.toFixed(0) : pct.toFixed(1)}%${resetStr ? ` · ${resetStr}` : ''}`,
  winBudgetEst: (spent, full, lowSample, remote, effSpent) =>
    `Pool ~${full}${lowSample ? ' (prov.)' : ''} · local ${spent}${effSpent ? ` (eq ${effSpent})` : ''}${remote ? ` + ~${remote} other` : ''}`,
  winSpentOnly: (spent, minPct = '0.5%') => `Win spent ${spent} (<${minPct} sample)`,
  winTokCapLine: (remTok, fullTok, cachePct, isProv) =>
    `~${remTok} / ${fullTok} tok (@ ${cachePct} cache${isProv ? ' · est.' : ''})`,
  winTokCapCompact: (remTok, fullTok, cachePct) =>
    `~${remTok} / ${fullTok} tok · ${cachePct} cache`,
  winTokCapTip: ({
    spanLabel,
    remTok,
    fullTok,
    remCacheTok,
    remNewTok,
    remOutTok,
    fullCacheTok,
    fullNewTok,
    fullOutTok,
    cachePct,
    outSharePct,
    calls,
    basisWindow,
    isProv,
  }) =>
    `Projected ${spanLabel} token capacity at your current cache hit rate${isProv ? ' (est.)' : ''}:\n` +
    `• Remaining: ~${remTok} tok (cached ${remCacheTok} · new in ${remNewTok} · out ${remOutTok})\n` +
    `• Full window: ~${fullTok} tok (cached ${fullCacheTok} · new in ${fullNewTok} · out ${fullOutTok})\n` +
    `• Basis: last ${basisWindow} (${calls.toLocaleString()} local calls · ${cachePct} cache hit · ${outSharePct} output)\n` +
    `Note: actual token throughput varies with model multiplier & cache hit rate.`,
  rulesTankTokSub: (remTok, fullTok, cachePct) => `~${remTok} / ${fullTok} tok (${cachePct} cache)`,
  winRunwayWarn: (dur, clock) => `Est. cap in ~${dur} (${clock})`,
  winRunwaySafe: (remAtReset) => `~${remAtReset} left at reset`,
  winRunwayExhausted: 'Cap reached · waiting for reset',
  winRunwayTip: (burnPerHr, exhaustDur, exhaustClock, remAtReset, willExhaust, isRecent, habitBlended, activeHoursPerDay) => {
    const basisNote = habitBlended
      ? `blended with your learned historical rhythm${activeHoursPerDay ? ` (~${activeHoursPerDay.toFixed(1)}h active/day)` : ''} so early-cycle projections stay steady`
      : isRecent
        ? 'recent active + window blend'
        : 'window average';
    return `Burn pace: -${burnPerHr}/hr (${basisNote})\n${
      willExhaust
        ? `Projected to hit 0% in ~${exhaustDur} (around ${exhaustClock}) before reset`
        : `Projected ~${remAtReset} remaining when window resets (at current pace)`
    }`;
  },
  rulesTitle: 'QUOTA MECHANICS',
  rulesAccHigh: (errStr, wins) => `${wins}w verified · ${errStr} err`,
  rulesAccProv: (wins) => `Calibrating (${wins}w)`,
  rulesDriftBadge: 'Rule shift',
  rules5hTankLabel: '5h Pool Tank',
  rules7dTankLabel: (ratioStr) => `7d Weekly (${ratioStr ? `${ratioStr}× 5h` : '7d'})`,
  rulesTankRemSub: (remPct, remUsd) => `${remPct} left (~${remUsd})`,
  rulesTankTip: (cap5h, cap7d) =>
    `Think of this pool as a ~${cap5h} credit tank that refills every 5 hours${cap7d ? ` (~${cap7d} per 7d week)` : ''}.\n• A 1× model deducts $1 of pool credit per $1 of published API list price (full ${cap5h} usable).\n• A 3× model deducts $3 of pool credit per $1 of API list price (so a full pool buys 1/3 as much).\nNot an actual dollar bill charged to your card.`,
  rulesFormulaPill: (kStr, deductUsd) => `API $1 → -${deductUsd} pool (${kStr}×)`,
  rulesEffectiveApiCap: (usableApiUsd, poolFullUsd, isShrink) =>
    `5h full pool buys ~${usableApiUsd} API usage${isShrink ? ` (${poolFullUsd} ÷ mult)` : ' (1:1 full value)'}`,
  rulesSourceTag: (isFitted) => (isFitted ? 'verified' : '1× baseline'),
  rulesTokBurnStrip: (inPct, caPct, outPct, fullOutTok) =>
    `Per 1M tok (5h): In -${inPct}% · Cache -${caPct}% · Out -${outPct}% (~${fullOutTok} out = 100%)`,
  rulesPerTokCapBadge: (fullOutTok) => `~${fullOutTok} out tok = 100% 5h`,
  rulesTokInLabel: 'New Input',
  rulesTokCacheLabel: 'Cache Hit',
  rulesTokOutLabel: 'Out + Think',
  rulesTokCapSub: (tok) => `~${tok} fills 5h`,
  rulesModelTip: (family, kStr, deductUsd, usableApiUsd, obsCalls, isFitted) =>
    `${family}\nEvery $1 of published API price deducts ${deductUsd} from the pool (${kStr}× rate).\nUsing only this model, a full 5h pool equals ~${usableApiUsd} of API list usage.\nSource: ${isFitted ? `verified across ${obsCalls} local calls` : 'published 1:1 API list price baseline'}`,
  heatmapTitle: 'ACTIVITY',
  heatmapSummary: (activeDays, streakDays, peakUsd) =>
    `${activeDays}d active${streakDays > 1 ? ` · ${streakDays}d streak` : ''}${peakUsd ? ` · peak ${peakUsd}` : ''}`,
  heatmapLess: 'Less',
  heatmapMore: 'More',
  heatmapMonths: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  heatmapWeekdays: ['Mon', 'Wed', 'Fri'],
  heatmapDayTip: (dateStr, costStr, calls, appCalls, cliCalls, outStr) =>
    `${dateStr}\nAPI-eq spend: ${costStr} · ${calls} calls${cliCalls > 0 ? ` (App ${appCalls} / CLI ${cliCalls})` : ''}\nOutput: ${outStr} tok`,
  heatmapEmptyTip: (dateStr) => `${dateStr}\nNo local calls recorded`,
  poolTip: (label, winsText, held, fitNotes, driftWarn) =>
    `${label}\n${winsText}${held ? '\nHeld at weekly cap until weekly window resets' : ''}${fitNotes ? `\n${fitNotes}` : ''}${driftWarn ? `\nPlatform billing weights may have changed (>3σ from prior or OOS >0.5%; downgraded to provisional)` : ''}\nRead-only local telemetry: cap F = 100 / beta_ref is projected onto published API reference prices (not an actual card charge).`,
  poolFitTipLine: (modelsStr, gammaStr, shortCount, errLabel) =>
    `Fit: ${modelsStr}${gammaStr ? ` · 7d/5h=${gammaStr}` : ''} (${shortCount} short win · ${errLabel})`,
  remoteWinBanner: (remoteUsd) => `Other devices / cloud (not in local totals): ~+${remoteUsd}`,
  remoteWinBannerTip:
    'Estimated active-window quota usage outside this machine (e.g. another laptop, cloud/web sessions, or unlogged calls). Local totals above only count App + CLI DBs stored on this computer.',
  accountSpendScopeLabel: 'ACCOUNT TOTAL (ALL DEVICES)',
  accountSpendProvTag: 'USD est.',
  accountSpendWeek: '7 DAYS',
  accountSpendTracked: 'TRACKED',
  accountSpendDaysSub: (days, resets) => (resets > 0 ? `${days}d · ${resets} reset${resets > 1 ? 's' : ''}` : `${days}d tracked`),
  accountSpendScopeTip:
    'Account-wide total consumption aggregated from server quota snapshots across all devices (preserves pre-reset usage when mid-window resets occur). Quota % is exact across devices; USD is converted using each pool’s latest cap.',
  accountResetBanner: (count, poolLabel, spanKey, reclaimedStr, clockStr) =>
    `${count} server quota reset${count > 1 ? 's' : ''} in 30d (latest: ${poolLabel} ${spanKey} +${reclaimedStr} · ${clockStr})`,
  accountResetKindInWindow: 'mid-window reset',
  accountResetKindEarlyShift: 'early window shift',
  accountResetTipTitle: 'Detected server-side mid-window resets (pre-reset usage preserved in account totals)',
  spendSession: 'SESSION',
  spendToday: 'TODAY',
  spendMonth: 'MONTH',
  spendAll: 'ALL LOCAL',
  spendAllSourceTip: (appCost, appCalls, appDbs, cliCost, cliCalls, cliDbs) =>
    `Local DB breakdown:\nApp: ${appCost} (${appCalls} calls · ${appDbs} DBs)\nCLI (agy): ${cliCost} (${cliCalls} calls · ${cliDbs} DBs)`,
  spendSavedSub: (s) => `saved ${s}`,
  spendCallsSub: (n, dbs) => `${n} calls${dbs ? ` · ${dbs} DBs` : ''}`,
  spendIndexingSub: (idx, tot) => `indexing ${idx}/${tot} DBs…`,
  unpricedNote: (n) => `Local App+CLI API-equivalent estimate · excludes ${n} unpriced call(s) (GPT-OSS) & cache-write premiums`,
  pricedAllNote: 'Local App+CLI API-equivalent estimate from published token rates (excludes cache-write premiums)',
  histCostTip: (costStr, savedStr) => `\nEST COST: ${costStr}${savedStr ? ` (cache saved ${savedStr})` : ''}`,
  histUnpricedTip: '\nEST COST: unpriced model (GPT-OSS)',
  histQuotaPillTip: (pct5h, err5h, pct7d, kStr, isFitted) =>
    `Est. 5h quota burn: -${pct5h}${err5h ? ` ± ${err5h}` : ''}${pct7d ? ` · 7d: -${pct7d}` : ''} · ${kStr}× rate (${isFitted ? 'fitted' : 'prior'})`,
  histQuotaLine: (pct5h, err5h, pct7d, kStr, isFitted) =>
    `\nEST QUOTA: -${pct5h}${err5h ? ` ± ${err5h}` : ''} (5h)${pct7d ? ` · -${pct7d} (7d)` : ''} · ${kStr}× rate${isFitted ? '' : ' (prior)'}`,
  noDbEmpty: 'No active session DB detected yet.',

  // OpenRouter-style Call Detail Inspector
  inspTabOverview: 'Overview',
  inspTabThinking: 'Thinking',
  inspTabTools: 'Tools',
  inspTabReply: 'Reply',
  inspTabRaw: 'Raw',
  inspCopyMd: 'MD',
  inspCopyJson: 'JSON',
  inspCopy: 'Copy',
  inspCopyArgs: 'Copy Args',
  inspCopyMdReport: 'Copy Markdown Report',
  inspCopyFullJson: 'Copy Full JSON',
  inspGenE2e: 'GEN / E2E',
  inspTtftTotal: 'TTFT / TOTAL',
  inspCacheHit: 'CACHE HIT',
  inspCostQuota: 'COST / 5H',
  inspTtftFast: 'Fast',
  inspTtftMid: 'Moderate',
  inspTtftSlow: 'Slow',
  inspSaved: (s) => `Saved ${s}`,
  inspCachedTok: (tok) => `${tok} cached`,
  inspUnpriced: 'Unpriced',
  inspFitFitted: 'fitted',
  inspFitProv: 'est.',
  inspWaterfallTitle: 'TIMING WATERFALL',
  inspPhaseTtft: 'TTFT',
  inspPhaseThink: 'Think',
  inspPhaseTool: 'Tool Gen',
  inspPhaseToolStall: 'TC-WAIT',
  inspPhaseStream: 'Stream',
  inspPhaseGen: 'Generation',
  inspTokenCompTitle: 'TOKEN COMPOSITION',
  inspPromptLbl: (total, pct) => `Prompt ${total} (${pct} cached)`,
  inspOutputLbl: (total, thkPct) => `Output ${total}${thkPct > 0 ? ` (${thkPct}% thinking)` : ''}`,
  inspCachedSeg: 'Cached',
  inspNewInSeg: 'New In',
  inspThinkSeg: 'Think',
  inspVisibleSeg: 'Visible',
  inspMetaRouted: 'Routed',
  inspMetaCtx: 'Context',
  inspMetaPricing: 'Pricing',
  inspTruncated: 'truncated',
  inspChars: (n) => `${n} chars`,
  inspNoArgs: '(no arguments)',
  inspBufTag: 'BUF',
  inspStallTag: 'TC-WAIT',

  // Call Explorer Toolbar & Export
  searchPlaceholder: 'Search #id, model, tool, prompt… (/)',
  sortTimeline: 'Timeline (Newest)',
  sortSlowest: 'Slowest Total',
  sortTtft: 'Highest TTFT',
  sortLowTps: 'Lowest GEN TPS',
  sortCost: 'Highest Cost / Quota',
  chipSlowTtft: (n) => `Slow TTFT >3s (${n})`,
  chipLowCache: (n) => `Low Cache <60% (${n})`,
  chipStallBuf: (n) => `Stall / Buf (${n})`,
  chipModelFilter: (m) => `Model: ${m}`,
  filterBanner: (shown, total) => `Showing ${shown} of ${total} calls`,
  filterClear: 'Clear',
  filterNoMatches: 'No calls match the active filters.',
  btnExport: 'Export',
  btnCopyReportMd: 'Copy Session Report (MD)',
  btnExportJson: 'Export Telemetry (JSON)',
  exportedJsonCopied: 'Copied JSON!',
  exportedJsonSaved: 'Saved JSON!',

  // Self-Update UI (TopBar & AccountTab)
  updatePillTip: (cur, next) => `Update available: v${cur} → v${next} (click to view)`,
  menuCheckUpdates: 'Check for updates',
  menuCheckingUpdates: 'Checking…',
  menuDevTag: 'DEV',
  updateCardTitle: 'PLUGIN & UPDATES',
  updateModeInstalled: 'Installed',
  updateModeDev: 'Dev Symlink',
  updateBtnCheck: 'Check',
  updateBtnChecking: 'Checking…',
  updateBtnNow: 'Update Now',
  updateBtnUpdating: 'Updating…',
  updateBtnReload: 'Reload Now',
  updateReleaseNotes: 'Release Notes',
  updateStatusUpToDate: 'Up to date',
  updateStatusAhead: 'Ahead of latest release',
  updateStatusAvailable: (cur, next) => `Update available: v${cur} → v${next}`,
  updateStatusOffline: 'Unable to reach GitHub Releases (offline)',
  updateStatusRateLimited: 'GitHub API rate limit reached; try again later',
  updateStatusError: (msg) => `Update check failed: ${msg}`,
  updateDevHint: 'Dev symlink active — pull from git or run node plugin/install.mjs --update.',
  updateAppliedMsg: (ver) => `Updated to v${ver}. Reload the HUD pane to apply.`,
  updateApplyFailed: (msg) => `Update failed: ${msg}`,
  updateCliFallback: 'Manual CLI:',
  updateLastChecked: (tm) => `Checked ${tm}`,
  updateAutoLabel: 'Auto',
  updateAutoOnTip:
    'Silent auto-update is ON — checks on startup & hourly (6h cache), downloads verified releases in the background, and hot-reloads automatically.',
  updateAutoOffTip: 'Silent auto-update is OFF — click to enable automatic background updates.',
  updateAutoEnvLockedTip: 'Auto-update is controlled by the AGY_HUD_AUTO_UPDATE environment variable.',
  updateAutoUpdatedMsg: (from, to) => `Auto-updated silently: v${from} → v${to}`,
  updateAutoUpdatingMsg: (next) => `Auto-updating to v${next} in background…`,
  updateAutoFailedNote: (ver, msg) => `Auto-update to v${ver} failed (paused 6h): ${msg}`,

  // HeroSpeedCards & LiveTab Model Mix
  heroDeltaTip: (deltaPct, avgTps) => `${deltaPct >= 0 ? '+' : ''}${deltaPct.toFixed(0)}% vs session avg (${avgTps} tok/s)`,
  heroSparkTip: (n) => `Recent ${n} sustained calls GEN TPS trend`,
  e2eSplitTtftLabel: 'TTFT',
  e2eSplitGenLabel: 'Gen',
  e2eSplitTip: (ttftSec, ttftPct, genSec, genPct, genTps, e2eTps) =>
    `Latest call latency split:\nTTFT wait: ${ttftSec} (${ttftPct}%) · Generation: ${genSec} (${genPct}%)\nWaiting for first token pulls E2E (${e2eTps} tok/s) below pure Gen (${genTps} tok/s).`,
  modelMixTitle: 'SESSION MODEL MIX',
  modelMixCalls: (n) => `${n}c`,
  modelMixColModel: 'Model',
  modelMixColCalls: 'Calls',
  modelMixColGen: 'GEN',
  modelMixColTtft: 'TTFT',
  modelMixColCache: 'Cache',
  modelMixColCost: 'Cost / 5h',

  // Cache Survival & Expiration (Live Prediction & Account Stats)
  cacheSurvPill: (probPct, ageStr) => `Cache ~${probPct}% · ${ageStr}`,
  cacheSurvTip: ({
    ageStr,
    lastClock,
    probPct,
    familyName,
    p80Str,
    p50Str,
    remSafeStr,
    remHalfStr,
    pastHalf,
    sourceLabel,
    ctxTokStr,
    missUsdStr,
    missQuotaStr,
    quoteLine,
  }) => {
    const lines = [
      ...(quoteLine ? [quoteLine] : []),
      `Idle ${ageStr} since last call (${lastClock}) · Est. cache survival ~${probPct}%`,
      `${familyName} · Safe (P80) ~${p80Str} · Half-life (P50) ~${p50Str} (${sourceLabel})`,
    ];
    if (pastHalf) {
      lines.push('Past half-life — next turn has high chance of full prompt re-prefill');
    } else if (remSafeStr) {
      lines.push(`~${remSafeStr} left in P80 safe window · ~${remHalfStr} to half-life`);
    } else if (remHalfStr) {
      lines.push(`Past P80 safe window · ~${remHalfStr} left to half-life`);
    }
    if (missUsdStr) {
      lines.push(
        `Miss penalty (${ctxTokStr} ctx): +~${missUsdStr}${missQuotaStr ? ` (~-${missQuotaStr} 5h quota)` : ''}`,
      );
    }
    return lines.join('\n');
  },
  cacheTtlCardTitle: 'CACHE SURVIVAL',
  cacheTtlHeaderSummary: (pairs, missUsdStr) =>
    `${pairs.toLocaleString()} pairs${missUsdStr ? ` · +${missUsdStr}` : ''}`,
  cacheTtlEmpty: 'Collecting consecutive same-model call intervals…',
  cacheTtlKindLru: 'LRU decay',
  cacheTtlKindHard: 'Hard TTL',
  cacheTtlKindMixed: 'Empirical',
  cacheTtlConfFitted: (longN) => `Fitted (${longN} ≥3m)`,
  cacheTtlConfProv: (longN) => `Calibrating (${longN} ≥3m)`,
  cacheTtlConfPrior: 'Prior est.',
  cacheTtlP80Label: 'Safe (P80)',
  cacheTtlP50Label: 'Half-life (P50)',
  cacheTtlBgMissLabel: 'Noise miss',
  cacheTtlExpiredMissSub: (count, costStr) =>
    `${count} expired miss${count === 1 ? '' : 'es'}${costStr ? ` (+${costStr})` : ''}`,
  cacheTtlBucketTip: ({ label, hits, count, empPct, predPct }) =>
    count > 0
      ? `Idle ${label}\nObserved: ${hits}/${count} hits (${empPct})\nModel curve: ${predPct}`
      : `Idle ${label}\nNo observed samples yet\nModel curve: ${predPct}`,
  cacheTtlFootnote:
    'Log-logistic survival fit across deduplicated local same-model intervals (excluding /compact & rewinds).',
  cacheTtlHeaderSummaryTip: (pairs, missUsdStr) =>
    `${pairs.toLocaleString()} consecutive same-model intervals observed across local history${
      missUsdStr ? `\nExtra re-prefill API-eq cost from expired cache misses: +${missUsdStr}` : ''
    }`,
  cacheTtlP80Tip: (dur) =>
    `P80 Safe Window (~${dur}):\nIdle duration where prompt cache hit probability stays at or above 80%. Sending your next turn within this window usually avoids full re-prefill.`,
  cacheTtlP50Tip: (dur) =>
    `P50 Half-Life (~${dur}):\nIdle duration where cache hit probability drops to ~50%. Past this point, the prefix is likely evicted or expired.`,
  cacheTtlBgMissTip: (pct) =>
    `Short-Gap Noise (${pct}):\nBaseline cache miss rate even within <1m idle gaps, caused by backend replica switches or system-prompt prefix changes.`,
  cacheTtlLegendObserved: 'Observed',
  cacheTtlLegendFitted: 'Fitted curve',

  ctxMicroHeadroom: 'Headroom',
  ctxMicroCacheHit: 'Cache Hit',
  ctxMicroCacheTtl: 'Cache TTL',
  ctxMicroNextQuote: 'Next Call',
  ctxCacheColdMult: (mult, probPct) => `cold ×${mult} · ~${probPct}%`,
  ctxMicroSpendQuota: 'Spend / 5h',
  heroCachePill: (pct) => `Cache ${pct}`,
  heroCacheTip: (pct, cached, newIn) =>
    `Latest call prompt cache hit: ${pct}\nCached: ${cached} tok · New input: ${newIn} tok\nHigher cache hit reduces prefill work and speeds up TTFT.`,
  kpiAvgGenTip: (avgGen, avgE2e) =>
    `Output-token-weighted average generation speed: ${avgGen} tok/s\nComputed as Σ outputTokens / Σ genSec across sustained (non-buffered) calls, so tiny 20-token replies don't distort sustained throughput.\nWeighted E2E (including TTFT): ${avgE2e} tok/s.`,
  kpiPeakCacheTip: (peak, avgCache) =>
    `Peak sustained generation speed: ${peak} tok/s\nSession average prompt cache hit rate: ${avgCache}`,
  kpiTtftOutTip: (avgTtft, totalOut) =>
    `Average Time-To-First-Token (TTFT): ${avgTtft}\nTotal generated output tokens (thinking + visible): ${totalOut} tok`,
  kpiTimeTip: (modelSec, toolSec, toolSteps) =>
    `Cumulative model time (TTFT + generation): ${modelSec}\nCumulative tool execution wall time: ${toolSec}${toolSteps > 0 ? ` (${toolSteps} tool steps)` : ''}`,
  spendScopeLabel: 'LOCAL (APP + CLI)',
  spendSessionTip:
    'API-equivalent list-price estimate for this active conversation only (100% local read-only telemetry; not billed to your card).',
  spendLocalScopeTip:
    'Local-only telemetry (Antigravity App + CLI + IDE on this machine). Usage on other devices is not stored in local DBs — active-window cross-device usage is estimated separately via the account quota delta.',
  activityViewHeatmap: 'Heatmap',
  activityViewIceberg: 'Iceberg',
  icebergNewLabel: 'New',
  icebergCachedLabel: 'Cached',
  icebergHint: 'New above · Cached below',
  icebergBarTip: (dateStr, newStr, cachedStr, hitPct, calls, costStr) =>
    `${dateStr}\nNew tokens (in+out): ${newStr}\nCached read: ${cachedStr} (Cache ${hitPct})\n${calls} calls · API-eq ${costStr}`,

  ttftHeroLabel: 'FIRST TOKEN',
  ttftHeroSub: (avgTtft, e2eTps) => `Avg ${avgTtft} · E2E ${e2eTps}`,
  ttftLiveWaitingSub: (avgTtft) => `Waiting 1st tok · avg ${avgTtft}`,
  ttftLiveSlowSub: (mult, avgTtft) => `${mult}× avg (${avgTtft}) · still waiting…`,
  ttftLiveStreamSub: (genSec, avgTtft) => `1st tok in · gen ${genSec}s (avg ${avgTtft})`,
  ttftLiveLockedBadge: '1ST TOK',
  ttftLiveSlowBadge: 'WAIT LONG',
  ttftLiveStallBadge: 'SLOW TTFT',
  ttftBarsTip: (n, latestTtft, ttftSharePct, avgTtft) =>
    `Last ${n} calls Time-To-First-Token (TTFT)\nLatest: ${latestTtft} (${ttftSharePct}% of turn wall time) · Session avg: ${avgTtft}\nGreen <2s · Amber 2–6s · Red >6s (dashed line = avg)`,
  liveQuotaTitle: 'QUOTA TANK',
  liveQuotaAll: 'All',
  ctxCacheSafeRem: (dur) => `${dur} safe`,
  ctxCacheHalfRem: (dur) => `~${dur} left`,
  ctxCachePastHalf: 'past P50',
  ctxMicroSession: 'Session',
  ctxMicroSaved: (usd) => `saved ${usd}`,
  kpiAvgSpeedLabel: 'AVG SPEED',
  kpiOutputLabel: 'OUTPUT',
  kpiTimeLabel: 'TIME',
  kpiAvgSpeedTip: (avgGen, avgE2e, peakGen) =>
    `Output-token-weighted generation speed: ${avgGen} tok/s (Peak: ${peakGen} tok/s)\nWeighted E2E (incl. TTFT): ${avgE2e} tok/s\nComputed as Σ outputTokens / Σ genSec across sustained calls so tiny replies don't distort throughput.`,
  kpiOutputCacheTip: (totalOut, avgCache) =>
    `Total generated output (thinking + visible): ${totalOut} tok\nSession average prompt cache hit rate: ${avgCache}`,

  pulseTitle: 'GEMINI PULSE',
  pulseStatusOk: 'Healthy',
  pulseStatusDegraded: 'Elevated',
  pulseStatusOutage: 'Outage',
  pulseStatusOff: 'Offline',
  pulseStatusUnknown: 'Checking',
  pulseLoading: 'Syncing OpenRouter + Vercel Gemini Pulse…',
  pulseDisabledNote: 'External Pulse sync is disabled. TTFT attribution uses your local 7d baseline only.',
  pulseRefreshTip: (clock) => `Refresh Gemini Pulse${clock ? ` (last: ${clock})` : ''}`,
  pulseErrorNote: (err) => `Unable to fetch Gemini Pulse (${err}). Falling back to local 7d baseline.`,
  pulseColModel: 'Model',
  pulseColCache: 'Cache',
  pulseColUp: '30m Up',
  pulseFootnote: (clock) => `Via agy-hud Worker (OpenRouter 30m · Vercel 1h · GCP) · Read-only GET · No local data uploaded${clock ? ` · ${clock}` : ''}`,
  pulseRowNoLocal: 'Your 7d local: no calls yet',
  pulseRowTip: (i) =>
    `${i.label} · Global 30m (${i.provider}, ${i.req30m} reqs)\n` +
    `Global TTFT: P50 ${i.p50Ttft} · P90 ${i.p90Ttft}\n` +
    `Global TPS: ${i.p50Tps} tok/s · Cache: ${i.cachePct} · Uptime: ${i.uptimePct}` +
    `${i.degraded ? `\nDegraded endpoints: ${i.degraded}` : ''}\n${i.localLine}`,
  ttftVerdictUpstream: (globalP50) => `Upstream slow${globalP50 ? ` · ${globalP50}` : ''}`,
  ttftVerdictCacheMiss: (newTok) => `Cold prefill ${newTok}`,
  ttftVerdictLargeCtx: (ctxTok) => `Large ctx ${ctxTok}`,
  ttftGlobalInline: (globalP50) => `Glb ${globalP50}`,
  ttftVerdictHeadline: (v) => {
    if (v === 'upstream_degraded') return 'Upstream Gemini pool is slow or degraded';
    if (v === 'cache_miss') return 'Slow due to cold prompt prefill (cache miss)';
    if (v === 'large_context') return 'Slow due to large prompt context (above global avg — try /compact)';
    return 'TTFT within expected range';
  },
  ttftBucketLabel: (b) => (b === 'hit' ? 'cached' : b === 'miss' ? 'cold' : b === 'all' ? 'all' : `${b} ctx`),
  ttftAttributionTip: (i) =>
    `${i.headline} (${i.model})\n` +
    `Current: TTFT ${i.curTtft} · GEN ${i.curTps} · Cache ${i.curCache} (${i.curCtx ? `ctx ${i.curCtx}, ` : ''}new ${i.curNewIn})\n` +
    `Your 7d (${i.localBucketLabel}): P50 ${i.localP50} · P90 ${i.localP90}\n` +
    `Global 30m (${i.globalReq30m} reqs${i.globalAvgCtx ? `, avg ${i.globalAvgCtx}` : ''}): P50 ${i.globalP50} · P90 ${i.globalP90} · TPS ${i.globalTps} · Cache ${i.globalCache} · Up ${i.globalUptime}`,
  trendGlobalRef: (val) => `Global P50 ${val}`,

  cacheDiagTag: (kind) => {
    if (kind === 'side_cold') return 'Side Cold';
    if (kind === 'effort_switch') return 'Effort Switch';
    if (kind === 'sys_prefix_only') return 'Sys Only';
    if (kind === 'partial_prefix') return 'Partial';
    if (kind === 'ttl_expired') return 'Expired';
    if (kind === 'revert_kept') return 'Revert ✓';
    if (kind === 'revert_miss') return 'Revert Cold';
    if (kind === 'gemini_2k_floor') return '2K Floor';
    return '';
  },
  cacheDiagTip: ({ kind, cachedStr, prevStr, gapStr, costStr, sysPrefixOnly, sessionChanged, revertStep, fromEffort, toEffort }) => {
    if (kind === 'side_cold') {
      return (
        `Side (/btw) 1st-call cold start\n` +
        `Side branches inject <side_question> + new Conversation ID${sessionChanged ? ' & new sessionID' : ''}, breaking parent prefix cache.\n` +
        (sysPrefixOnly
          ? `Only shared Tools + System Prompt prefix (${cachedStr}) hit; parent chat history (${prevStr}) missed.`
          : `Parent history (${prevStr}) fully recomputed (${cachedStr} cached).`) +
        `${costStr ? `\nExtra cold prefill cost: +${costStr}` : ''}`
      );
    }
    if (kind === 'effort_switch') {
      const switchLabel = fromEffort && toEffort ? `${fromEffort} → ${toEffort}` : 'thinking effort';
      return (
        `Thinking effort switched (${switchLabel}) — prompt cache reset.\n` +
        (sysPrefixOnly
          ? `Only system prefix (${cachedStr}) hit; previous ${prevStr} history tokens recomputed.`
          : `Previous ${prevStr} tokens recomputed (${cachedStr} cached).`) +
        `${gapStr ? `\nIdle gap: ${gapStr}` : ''}${costStr ? `${gapStr ? ' · ' : '\n'}Extra cost: +${costStr}` : ''}`
      );
    }
    if (kind === 'sys_prefix_only') {
      return `Global System + Tools prefix hit (${cachedStr}), but conversation history (${prevStr}) missed.${gapStr ? `\nIdle gap: ${gapStr}` : ''}${costStr ? ` · Extra cost: +${costStr}` : ''}`;
    }
    if (kind === 'partial_prefix') {
      return `Prefix-tree partial fallback: hit ${cachedStr} of ${prevStr} previous tokens.${gapStr ? `\nIdle gap: ${gapStr}` : ''}${costStr ? ` · Extra cost: +${costStr}` : ''}`;
    }
    if (kind === 'ttl_expired') {
      return `Cache expired / evicted after ${gapStr || 'idle gap'} (same model & sessionID).\nPrevious ${prevStr} tokens recomputed.${costStr ? ` Extra cost: +${costStr}` : ''}`;
    }
    if (kind === 'revert_kept') {
      return `Reverted to step #${revertStep ?? '?'} — prompt cache preserved!\nSame sessionID & unchanged prefix before revert point kept cache warm.${gapStr ? ` (gap ${gapStr})` : ''}`;
    }
    if (kind === 'revert_miss') {
      return `Reverted to step #${revertStep ?? '?'} — cache expired before follow-up${gapStr ? ` (gap ${gapStr})` : ''}.${costStr ? `\nExtra cost: +${costStr}` : ''}`;
    }
    if (kind === 'gemini_2k_floor') {
      return `Gemini implicit cache 2,048-token tail floor:\nWhen a follow-up adds <2,048 tokens, Gemini steps the cache boundary back by ~2,049 tokens so newInput stays ≥2,049. Cache is healthy — not a miss.`;
    }
    return '';
  },
  inheritedRowTag: 'Parent',
  safetyBlockedTag: (rem) =>
    rem === 0
      ? 'Safety · 0 left'
      : typeof rem === 'number'
        ? `Safety · ${rem} left`
        : 'Safety Blocked',
  safetyBlockedBannerTitle: 'Blocked by Content Safety Filters',
  safetyBlockedBannerExhausted: 'Retries remaining: 0 (final attempt)',
  safetyBlockedBannerLeft: (rem) => `Auto-retrying · Retries remaining: ${rem}`,
  safetyRetryBadge: (rem, attempt) =>
    rem === 0
      ? 'SAFETY · FINAL RETRY'
      : rem !== null
        ? `SAFETY RETRY · ${rem} LEFT`
        : `SAFETY RETRY #${attempt}`,
  safetyRetryPulse: (blocked, rem) =>
    rem === 0
      ? `SAFETY ${blocked}× · FINAL`
      : rem !== null
        ? `SAFETY ${blocked}× · ${rem} LEFT`
        : `SAFETY RETRY ${blocked}×`,
  safetyRetryHeroBadge: (attempt, rem) =>
    rem === 0 ? 'SAFETY FINAL' : rem !== null ? `SAFETY RETRY (${rem})` : `SAFETY #${attempt}`,
  safetyRetryHeroSub: (blocked, rem, totalWait) =>
    rem === 0
      ? `Safety blocked ${blocked}× (final retry) · total wait ${totalWait}`
      : rem !== null
        ? `Safety blocked ${blocked}× (${rem} left) · total wait ${totalWait}`
        : `Safety blocked ${blocked}× · total wait ${totalWait}`,
  safetyRetryLiveDetail: (blocked, attempt, rem, wastedStr, costStr, isStreaming) =>
    `Blocked ${blocked}× by content safety filters${wastedStr ? ` (${wastedStr}${costStr ? ` / ${costStr}` : ''} burned)` : ''} · ${isStreaming ? 'streaming' : 'waiting on'} attempt #${attempt}${rem === 0 ? ' (final retry)' : rem !== null ? ` · ${rem} retries left` : ''}`,
  chipSafetyBlocked: (n) => `Safety ×${n}`,
  forkDividerText: (stepIdx, inheritedCalls, coldCostStr, forkOrigin, promotedStepIdx) => {
    const coldPart = coldCostStr ? ` · 1st cold +${coldCostStr}` : '';
    if (forkOrigin === 'promoted_side') {
      const promoPart = typeof promotedStepIdx === 'number' && promotedStepIdx > stepIdx
        ? ` → Main @ #${promotedStepIdx}`
        : ' → Main';
      return `Side${promoPart} (fork #${stepIdx}) · ${inheritedCalls} inherited${coldPart}`;
    }
    if (forkOrigin === 'fork') {
      return `Forked @ step #${stepIdx} · ${inheritedCalls} inherited${coldPart}`;
    }
    return `Branched @ step #${stepIdx} · ${inheritedCalls} inherited${coldPart}`;
  },
  forkDividerToggle: (showing, inheritedCalls) =>
    showing ? `Hide ${inheritedCalls} parent` : `Show ${inheritedCalls} parent`,
  forkDividerTip: (stepIdx, inheritedCalls, firstHitPct, coldCostStr, forkOrigin, promotedStepIdx) => {
    const header = forkOrigin === 'promoted_side'
      ? `Promoted from Side Q to Main conversation${typeof promotedStepIdx === 'number' && promotedStepIdx > stepIdx ? ` at step #${promotedStepIdx}` : ''} (originally branched from parent at step #${stepIdx})`
      : forkOrigin === 'fork'
        ? `Conversation forked from parent main conversation at step #${stepIdx}`
        : `Side (/btw) conversation forked from parent at step #${stepIdx}`;
    const label = forkOrigin === 'promoted_side'
      ? 'promoted conversation'
      : forkOrigin === 'fork'
        ? 'fork'
        : 'Side';
    return `${header}\n${inheritedCalls} parent calls before fork are excluded from ${label} totals & global spend to avoid double-counting.\n1st own call cache: ${firstHitPct}${coldCostStr ? ` (cold penalty +${coldCostStr})` : ''}`;
  },
  revertDividerText: (stepIdx, count, kept, hitPct) =>
    `Reverted to step #${stepIdx}${count > 1 ? ` (×${count})` : ''}${kept === true ? ` · Cache kept ${hitPct}` : kept === false ? ` · Cache expired` : ''}`,
  revertDividerTip: (stepIdx, count, gapStr, hitPct, sessionKept) =>
    `In-conversation undo/revert back to step #${stepIdx}${count > 1 ? ` (${count}×)` : ''}\nNext call cache: ${hitPct}${gapStr ? ` · Gap: ${gapStr}` : ''}${sessionKept !== null ? `\nsessionID preserved: ${sessionKept ? 'Yes' : 'No'}` : ''}`,
  sideChildColdBadge: (firstHitPct, coldCostStr) =>
    coldCostStr ? `1st ${firstHitPct} · +${coldCostStr}` : `1st ${firstHitPct}`,
  sideChildTipLine: (ownCachePct, firstHitPct, coldCostStr, inheritedCalls) =>
    `Side own cache: ${ownCachePct} · 1st call: ${firstHitPct}${coldCostStr ? ` (+${coldCostStr} cold)` : ''}${inheritedCalls > 0 ? ` · ${inheritedCalls} parent calls deduped` : ''}`,
  cacheTtlSideColdSub: (count, costStr) =>
    `${count} side fork cold${costStr ? ` (+${costStr})` : ''}`,
  cacheTtlSideColdTip: (count, sysOnly, costStr) =>
    `Side (/btw) 1st-call cold starts: ${count}${sysOnly > 0 ? ` (${sysOnly} hit ~16.9K global prefix only)` : ''}${costStr ? `\nExtra cold recompute API-eq cost: +${costStr}` : ''}\nExcluded from TTL survival curve so Side forks do not distort idle decay.`,
  cacheTtlRevertSub: (kept, total) => `Reverts ${kept}/${total} kept`,
  cacheTtlRevertTip: (kept, total, expired) =>
    `In-conversation reverts: ${kept}/${total} preserved prompt cache (≥80% hit)${expired > 0 ? `\n${expired} missed due to idle TTL expiration` : ''}\nReverts keep the same sessionID and prefix, so cache stays warm.`,

  pulseSubCloud: 'Cloud Pulse',
  pulseSubRuntime: 'Local Runtime',
  rtTitle: 'Antigravity Runtime',
  rtSubtitle: 'Lazy same-user process, socket & command inspector',
  rtPause: 'Pause',
  rtResume: 'Resume',
  rtRefresh: 'Refresh',
  rtMemTotal: 'Stack RAM',
  rtProcs: 'Processes',
  rtCpu: 'CPU',
  rtExtHosts: 'Ext Hosts',
  rtSubProcesses: 'Processes',
  rtSubNetwork: 'Network',
  rtSubCommands: 'Commands',
  rtViewGrouped: 'Ranked',
  rtViewTree: 'Tree',
  rtCatLabel: (cat) => {
    const m: Record<string, string> = {
      ui: 'Electron UI',
      ls: 'Language Server',
      mcp: 'MCP Servers',
      subcmd: 'Subcommands',
      sidecar: 'Sidecars',
      browser: 'Browser',
      other: 'Other',
    };
    return m[cat] || cat;
  },
  rtMcpAuditTitle: 'MCP Runtime × Context Tax',
  rtMcpIdleBadge: '0 calls · RAM',
  rtMcpOrphanBadge: 'Orphan',
  rtMcpCalls14d: (n) => `${n} calls / 14d`,
  rtExitedTitle: (n) => `Recently exited (${n})`,
  rtNoProcesses: 'No Antigravity processes detected for current user.',
  rtProxyTitle: 'Proxy & Routing Audit',
  rtProxySystem: 'System',
  rtProxyEnv: 'Shell Env',
  rtProxyDirect: 'Direct',
  rtProxyObserved: (p, d) => `${p} proxy · ${d} direct sockets`,
  rtRunDiag: 'Run Diagnostics',
  rtDiagnosing: 'Testing…',
  rtDiagTitle: 'Network Diagnostics',
  rtDiagCheckLabel: (id) => {
    const m: Record<string, string> = {
      local_ls: 'Local LS Loopback',
      dns: 'DNS Resolution',
      tls_alpn: 'TLS & HTTP/2 ALPN',
      proxy: 'Proxy Reachability',
      cloud_http: 'Cloud Egress (204)',
    };
    return m[id] || id;
  },
  rtEndpointsTitle: (n) => `Remote & Proxy Endpoints (${n})`,
  rtNoEndpoints: 'No active remote sockets observed.',
  rtEndpointCatLabel: (cat) => {
    const m: Record<string, string> = {
      google_ai: 'Google / AI',
      local_proxy: 'Local Proxy',
      local_ipc: 'Local IPC',
      cloudflare: 'Cloudflare',
      github: 'GitHub',
      ai_provider: 'AI API',
      lan: 'LAN',
      external: 'External',
    };
    return m[cat] || cat;
  },
  rtListenTitle: (n) => `Local Listening Ports (${n})`,
  rtNoListen: 'No listening ports detected.',
  rtLiveCmdTitle: (n) => `Live Subcommands (${n})`,
  rtNoLiveCmd: 'No active agent shell subcommands right now.',
  rtRecentCmdTitle: (n) => `Recent Executed Commands (${n})`,
  rtNoRecentCmd: 'No recent command steps recorded in SQLite.',
  rtBoundaryNote: 'Read-only OS snapshot (same user, no sudo, no TLS MitM). Polls only while this view is open.',
  rtLoading: 'Scanning local Antigravity process tree…',
  rtScopeAll: 'All Stack',
  rtScopeChat: 'This Chat',
  rtChatScopeHint: 'Showing subcommands, ports & MCPs tied to this conversation. Electron UI & Language Server are shared across chats.',
  rtCopyReport: 'Report',
  rtSearchPlaceholder: 'Filter process, host, port, cmd…',
  rtUsedInChat: 'Used here',
  rtSharedHost: 'Shared',
  rtCopyKill: 'Copy kill',
  rtCopyUrl: 'Copy URL',
  rtDevServer: 'Dev',
  rtTrafficLabel: 'Net I/O',
  rtMemMetricLabel: (m) => (m === 'footprint' ? 'Footprint' : m === 'pss' ? 'PSS' : 'RSS'),

  // Global Calls (Cross-Session All-Model View)
  callsScopeSession: 'This Session',
  callsScopeGlobal: 'Global',
  gcTrendTitle: 'Global Trend',
  gcMetricCalls: 'Calls',
  gcIndexingBadge: (indexed, total) => `Indexing ${indexed}/${total}…`,
  gcNoData: 'No local invocations recorded in this window.',
  gcLoading: 'Aggregating cross-session telemetry…',
  gcAllModels: 'All Models',
  gcClearModelFilter: 'Clear model filter',
  gcStatP50: 'P50',
  gcStatP95: 'P95',
  gcStatAvg: 'Avg',
  gcStatSlow10: '>10s',
  gcStatPeak: 'Peak',
  gcStatSamples: 'Samples',
  gcStatHit: 'Hit Rate',
  gcStatCached: 'Cached',
  gcStatCold: 'Cold Starts',
  gcStatSaved: 'Saved',
  gcStatCalls: 'Calls',
  gcStatConvs: 'Sessions',
  gcStatSpend: 'Est. Spend',
  gcStatNewOut: 'New + Out',
  gcModelsTitle: 'Models Across Sessions',
  gcModelsHint: 'Click a row to filter trend & call feed',
  gcColModel: 'Model',
  gcColCalls: 'Calls',
  gcColTtft: 'TTFT P50',
  gcColTps: 'GEN',
  gcColCache: 'Cache',
  gcColCost: 'Spend',
  gcFeedTitle: 'Cross-Session Feed',
  gcFeedSlowest: 'Slow TTFT',
  gcFeedColdest: 'Cold / Low Cache',
  gcFeedRecent: 'Recent',
  gcFeedSearchPlaceholder: 'Filter session title or model…',
  gcFeedEmpty: 'No matching calls in this window.',
  gcJumpSession: 'Open',
  gcShowMore: (shown, total) => `Show all (${shown}/${total})`,
  gcSourceAll: 'All',
  gcColdBadge: 'COLD',
  gcSlowBadge: 'SLOW',
  gcCtxBadge: (tokStr) => `${tokStr} ctx`,
  gcRefreshTip: 'Rescan all local conversation databases',
};
