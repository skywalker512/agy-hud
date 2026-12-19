import { useState } from 'preact/hooks';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useNowMs } from '../../hooks/useNow';
import type { Translations } from '../../i18n';
import type { StatsSnapshot, TokenBreakdownItem } from '../../types/telemetry';
import {
  computeHeadroomTurns,
  computeNextCallQuote,
  fmtClock,
  fmtDurationShort,
  fmtNum,
  fmtQuotaPct,
  fmtTtlDuration,
  fmtUsd,
  friendlyFamilyName,
  getEffectiveContextState,
} from '../../utils/format';

interface ContextWindowCardProps {
  snap: StatsSnapshot | null;
  t: Translations;
}

interface SegSpec {
  cls: string;
  name: string;
  tok: number;
  extra?: string;
  detail?: string;
  hideZero?: boolean;
}

function fmtItemTipList(title: string, items: TokenBreakdownItem[] | undefined, limit = 8): string {
  if (!items || !items.length) return '';
  const head = items.slice(0, limit).map((x) => `  ${x.name}: ${x.tokens.toLocaleString()}`);
  if (items.length > limit) {
    const restTok = items.slice(limit).reduce((s, x) => s + x.tokens, 0);
    head.push(`  +${items.length - limit} more: ${restTok.toLocaleString()}`);
  }
  return `\n${title}\n${head.join('\n')}`;
}

export function ContextWindowCard({ snap, t }: ContextWindowCardProps) {
  const nowMs = useNowMs();
  const [hoveredSegIdx, setHoveredSegIdx] = useState<number | null>(null);
  const [taxOpen, setTaxOpen] = useState(false);
  const [cardWidth, cardRef] = useElementWidth(380);

  const found = Boolean(snap?.found);
  const latest = found ? snap?.latest || null : null;
  const breakdown = found ? snap?.contextBreakdown || null : null;
  const contextTax = found && snap?.contextTax?.available && snap.contextTax.tools.length > 0 ? snap.contextTax : null;
  const s = found ? snap?.summary : undefined;

  const effCtx = getEffectiveContextState(snap);
  const limit = effCtx.limit;
  const totalUsed = effCtx.totalUsed;
  const pct = effCtx.pct;
  const hasContext = Boolean(latest || effCtx.isPostCompact);
  const approxPrefix = effCtx.isEstimated ? '~' : '';

  const headroom = found ? computeHeadroomTurns(snap) : null;

  const cachePred = found ? snap?.cacheTtl?.currentSession || null : null;
  const latestMs = cachePred?.lastCallMs || s?.latestCallMs || latest?.timestampMs || 0;
  let ageBadge: { label: string; text: string; sub?: string; tier: 'fresh' | 'warm' | 'stale'; tip: string } | null = null;
  if (found && latestMs > 0) {
    const ageSec = Math.max(0, Math.floor((nowMs - latestMs) / 1000));
    const ageStr = fmtDurationShort(ageSec);
    if (cachePred) {
      const quote = computeNextCallQuote(cachePred, ageSec);
      const prob = quote.survivalProb;
      const probPct = Math.round(prob * 100);
      const tier: 'fresh' | 'warm' | 'stale' = prob >= 0.75 ? 'fresh' : prob >= 0.4 ? 'warm' : 'stale';
      const remSafeSec = Math.max(0, cachePred.p80Sec - ageSec);
      const remHalfSec = Math.max(0, cachePred.p50Sec - ageSec);
      const sourceLabel =
        cachePred.confidence === 'fitted'
          ? t.cacheTtlConfFitted(cachePred.longGapCount)
          : cachePred.confidence === 'provisional'
            ? t.cacheTtlConfProv(cachePred.longGapCount)
            : t.cacheTtlConfPrior;
      const missUsdStr = cachePred.missPenaltyUSD >= 0.001 ? fmtUsd(cachePred.missPenaltyUSD) : '';
      const missQuotaStr =
        cachePred.missPenaltyQuota5hPct && cachePred.missPenaltyQuota5hPct >= 0.01
          ? fmtQuotaPct(cachePred.missPenaltyQuota5hPct)
          : '';
      const remSub =
        ageSec >= cachePred.p50Sec
          ? t.ctxCachePastHalf
          : remSafeSec >= 15
            ? t.ctxCacheSafeRem(fmtTtlDuration(remSafeSec))
            : remHalfSec >= 15
              ? t.ctxCacheHalfRem(fmtTtlDuration(remHalfSec))
              : ageStr;

      const hasQuotaQuote = quote.expectedQuota5hPct !== null && quote.expectedQuota5hPct >= 0.01;
      const hasUsdQuote = quote.expectedUSD >= 0.001;
      const hasPriceQuote = hasQuotaQuote || hasUsdQuote;
      const multStr = quote.coldMultiplier >= 10 ? quote.coldMultiplier.toFixed(0) : quote.coldMultiplier.toFixed(1);
      const isColdAlert = quote.isCold && quote.coldMultiplier >= 1.5;

      const mainText = hasQuotaQuote
        ? `~${fmtQuotaPct(quote.expectedQuota5hPct)} 5h`
        : hasUsdQuote
          ? `~${fmtUsd(quote.expectedUSD)}`
          : `~${probPct}%`;

      const subText = isColdAlert
        ? t.ctxCacheColdMult(multStr, probPct)
        : hasQuotaQuote && hasUsdQuote
          ? `${fmtUsd(quote.expectedUSD)} · ~${probPct}%`
          : hasUsdQuote
            ? `${remSub} · ~${probPct}%`
            : remSub;

      const quoteLine = hasPriceQuote
        ? t.lang === 'zh'
          ? `下一轮起步期望：~${fmtUsd(quote.expectedUSD)}${hasQuotaQuote ? ` (~${fmtQuotaPct(quote.expectedQuota5hPct)} 5h)` : ''} · 热 ${fmtUsd(quote.warmStartUSD)} → 冷 ${fmtUsd(quote.coldStartUSD)}${quote.coldMultiplier >= 1.2 ? ` (当前 ×${multStr})` : ''}`
          : `Expected next-turn prefill: ~${fmtUsd(quote.expectedUSD)}${hasQuotaQuote ? ` (~${fmtQuotaPct(quote.expectedQuota5hPct)} 5h)` : ''} · warm ${fmtUsd(quote.warmStartUSD)} → cold ${fmtUsd(quote.coldStartUSD)}${quote.coldMultiplier >= 1.2 ? ` (now ×${multStr})` : ''}`
        : undefined;

      ageBadge = {
        label: hasPriceQuote ? t.ctxMicroNextQuote : t.ctxMicroCacheTtl,
        text: mainText,
        sub: subText,
        tier,
        tip: t.cacheSurvTip({
          ageStr,
          lastClock: fmtClock(latestMs),
          probPct,
          familyName: friendlyFamilyName(cachePred.family),
          p80Str: fmtTtlDuration(cachePred.p80Sec),
          p50Str: fmtTtlDuration(cachePred.p50Sec),
          remSafeStr: remSafeSec >= 15 ? fmtTtlDuration(remSafeSec) : '',
          remHalfStr: remHalfSec >= 15 ? fmtTtlDuration(remHalfSec) : '',
          pastHalf: ageSec >= cachePred.p50Sec,
          sourceLabel,
          ctxTokStr: fmtNum(cachePred.cachedContextTokens),
          missUsdStr,
          missQuotaStr,
          quoteLine,
        }),
      };
    } else {
      const tier = ageSec >= 300 ? 'stale' : ageSec >= 120 ? 'warm' : 'fresh';
      ageBadge = {
        label: t.ctxMicroCacheTtl,
        text: ageStr,
        tier,
        tip: t.cacheAgeTip(ageStr, fmtClock(latestMs)),
      };
    }
  }

  const hasBreakdown = Boolean(hasContext && breakdown && breakdown.reportedTotal > 0);
  let segs: SegSpec[];
  let scaleDenomUsed = totalUsed;

  if (!hasContext) {
    segs = [
      { cls: 'seg-sys', name: t.kSysPrompt, tok: 0 },
      { cls: 'seg-tdef', name: t.kToolsDef, tok: 0 },
      { cls: 'seg-tres', name: t.kToolRes, tok: 0 },
      { cls: 'seg-model', name: t.kModel, tok: 0 },
      { cls: 'seg-user', name: t.kUserOther, tok: 0 },
    ];
  } else if (hasBreakdown && breakdown) {
    const sysTok = breakdown.systemPrompt || 0;
    const toolsDefTok = breakdown.toolsSchema || 0;
    const postUserTok = effCtx.isPostCompact ? Math.max(0, totalUsed - sysTok - toolsDefTok) : 0;
    scaleDenomUsed = effCtx.isPostCompact ? totalUsed : breakdown.reportedTotal || totalUsed;

    const sysSubParts: string[] = [];
    if (breakdown.skills && breakdown.skills > 0) sysSubParts.push(`Skills ${fmtNum(breakdown.skills)}`);
    if (breakdown.rules && breakdown.rules > 0) sysSubParts.push(`Rules ${fmtNum(breakdown.rules)}`);
    const sysSubLine = sysSubParts.length ? `\n${sysSubParts.join(' · ')}` : '';

    const tdefSubLine =
      breakdown.mcpTools && breakdown.mcpTools > 0 ? `\nMCP tools: ${breakdown.mcpTools.toLocaleString()} tok` : '';

    const ckptTok = breakdown.checkpointTokens ?? breakdown.checkpoint ?? 0;

    segs = [
      {
        cls: 'seg-sys',
        name: t.kSysPrompt,
        tok: sysTok,
        detail: `${sysSubLine}${fmtItemTipList(t.ctxSysSecTitle, breakdown.systemPromptItems, 6)}`,
      },
      {
        cls: 'seg-tdef',
        name: t.kToolsDef,
        tok: toolsDefTok,
        detail: `${tdefSubLine}${fmtItemTipList(
          t.ctxTdefTitle((breakdown.toolSchemaItems || []).length),
          breakdown.toolSchemaItems,
          6,
        )}`,
      },
      {
        cls: 'seg-tres',
        name: t.kToolRes,
        tok: effCtx.isPostCompact ? 0 : breakdown.toolResults || 0,
        detail: effCtx.isPostCompact ? '' : fmtItemTipList(t.ctxToolsLabel, breakdown.toolResultsByTool, 8),
      },
      {
        cls: 'seg-model',
        name: t.kModel,
        tok: effCtx.isPostCompact ? 0 : breakdown.assistant || 0,
      },
      {
        cls: 'seg-user',
        name: t.kUserOther,
        tok: effCtx.isPostCompact ? postUserTok : breakdown.userAndOther || 0,
        detail: `\n${
          effCtx.isPostCompact
            ? t.ctxUserSplit(0, postUserTok, 0)
            : t.ctxUserSplit(
                breakdown.userInput || 0,
                ckptTok,
                breakdown.sysMsg || 0,
              )
        }`,
      },
    ];
  } else if (effCtx.isPostCompact) {
    const summaryTok = Math.min(
      totalUsed,
      effCtx.trailingCompact?.candidateTokens || effCtx.trailingCompact?.outputTokens || 0,
    );
    const sysTok = Math.max(0, totalUsed - summaryTok);
    segs = [
      { cls: 'seg-other', name: t.kSys, tok: sysTok },
      { cls: 'seg-out', name: t.kOut, tok: summaryTok },
    ];
  } else if (latest) {
    const cTok = latest.cachedInput || 0;
    const iTok = latest.newInput || 0;
    const tTok = latest.thinkingTokens || 0;
    const oTok = latest.candidateTokens || 0;
    const apiSum = cTok + iTok + tTok + oTok;
    const sysTok = Math.max(0, totalUsed - apiSum);
    segs = [
      {
        cls: 'seg-cache',
        name: t.kCache,
        tok: cTok,
        extra: latest.cacheHitPct !== null ? ` (${latest.cacheHitPct.toFixed(0)}%)` : '',
      },
      { cls: 'seg-input', name: t.kIn, tok: iTok },
      { cls: 'seg-think', name: t.kThk, tok: tTok },
      { cls: 'seg-out', name: t.kOut, tok: oTok },
      { cls: 'seg-other', name: t.kSys, tok: sysTok, hideZero: true },
    ];
  } else {
    segs = [];
  }

  const segSum = segs.reduce((acc, x) => acc + x.tok, 0);
  const scale = scaleDenomUsed > 0 && segSum > scaleDenomUsed ? scaleDenomUsed / segSum : 1;
  const denomUsed = Math.max(1, scaleDenomUsed);

  const toolList =
    hasBreakdown && breakdown
      ? !effCtx.isPostCompact && breakdown.toolResultsByTool?.length
        ? breakdown.toolResultsByTool
        : breakdown.toolSchemaItems || []
      : [];
  const toolRowLabel =
    hasBreakdown && !effCtx.isPostCompact && breakdown?.toolResultsByTool?.length
      ? t.ctxToolsLabel
      : t.ctxToolDefsLabel;
  const maxToolChips = cardWidth <= 320 ? 3 : 5;
  const shownTools = toolList.slice(0, maxToolChips);
  const restTools = toolList.slice(maxToolChips);
  const restSum = restTools.reduce((acc, x) => acc + x.tokens, 0);
  const restTip = restTools.map((x) => `${x.name}: ${x.tokens.toLocaleString()} tok`).join('\n');

  const freeStr = hasContext ? `${approxPrefix}${fmtNum(Math.max(0, limit - totalUsed))}` : '--';

  const headroomColor =
    headroom && headroom.turns <= 3
      ? 'text-hud-bad'
      : headroom && headroom.turns <= 8
        ? 'text-hud-warn'
        : 'text-hud-fg';

  const survColor =
    ageBadge?.tier === 'stale'
      ? 'text-hud-bad'
      : ageBadge?.tier === 'warm'
        ? 'text-hud-warn'
        : 'text-hud-fg';

  const pctStr = hasContext ? `${pct < 10 ? pct.toFixed(1) : Math.round(pct)}%` : '0%';

  // Build visible breakdown rows (for 2-column aligned grid)
  const visibleSegEntries = segs
    .map((seg, i) => ({ seg, idx: i }))
    .filter(({ seg }) => !(seg.hideZero && seg.tok <= 0));

  return (
    <section id="context-window-card" ref={cardRef} className="hud-card flex flex-col gap-2.5">
      {/* Clean 2-Item Header: Title (left) + Bold Ratio · Pct (right) */}
      <div className="flex items-baseline justify-between gap-2 min-w-0">
        <span className="card-k">{t.ctxLabel}</span>
        <span
          className={`font-hud-mono text-[11.5px] font-semibold text-hud-fg tabular-nums whitespace-nowrap${
            hasContext && !effCtx.isPostCompact && effCtx.promptTokens > 0 && limit > 0 ? ' cursor-help' : ''
          }`}
          data-tip={
            hasContext && !effCtx.isPostCompact && effCtx.promptTokens > 0 && limit > 0
              ? t.ctxHeaderRatioTip(totalUsed, limit, effCtx.promptTokens)
              : undefined
          }
        >
          {hasContext ? (
            <>
              <span>{approxPrefix}{fmtNum(totalUsed)}</span>
              <span className="text-hud-muted font-normal"> / {fmtNum(limit)} · </span>
              <span className={pct >= 88 ? 'text-hud-bad' : pct >= 75 ? 'text-hud-warn' : ''}>{pctStr}</span>
            </>
          ) : (
            <span className="text-hud-muted">-- / --</span>
          )}
        </span>
      </div>

      {/* Segmented Progress Bar with Crisp 1px Gaps & Cross-Highlight */}
      <div
        className="relative h-2.5 rounded-full bg-hud-fill overflow-hidden flex gap-[1.5px]"
        onMouseLeave={() => setHoveredSegIdx(null)}
      >
        {segs.map((seg, i) => {
          const widthPct = hasContext && limit > 0 ? Math.min(100, ((seg.tok * scale) / limit) * 100) : 0;
          if (widthPct <= 0) return null;
          const winPct = limit > 0 ? (seg.tok / limit) * 100 : 0;
          const usedPct = (seg.tok / denomUsed) * 100;
          const tip = hasContext
            ? `${t.segTip(seg.name, seg.tok, winPct, usedPct)}${seg.detail || ''}`
            : undefined;
          const isDimmed = hoveredSegIdx !== null && hoveredSegIdx !== i;
          return (
            <div
              key={`${seg.cls}:${i}`}
              className={`h-full transition-all duration-150 first:rounded-l-full last:rounded-r-full ${seg.cls} ${
                isDimmed ? 'opacity-30' : 'opacity-100'
              }`}
              style={{ width: `${widthPct.toFixed(3)}%` }}
              data-tip={tip}
              onMouseEnter={() => setHoveredSegIdx(i)}
            />
          );
        })}
        <div
          className="pointer-events-none absolute inset-y-0 left-1/2 w-px"
          style={{ background: 'color-mix(in srgb, var(--hud-fg) 18%, transparent)' }}
        />
        <div
          className="pointer-events-none absolute inset-y-0 left-[80%] w-px"
          style={{ background: 'color-mix(in srgb, var(--hud-fg) 18%, transparent)' }}
        />
      </div>

      {/* 2-Column Aligned Breakdown Table */}
      <div
        className="ctx-breakdown-grid grid grid-cols-2 gap-x-4 gap-y-1 min-w-0"
        onMouseLeave={() => setHoveredSegIdx(null)}
      >
        {visibleSegEntries.map(({ seg, idx }) => {
          const valStr = hasContext ? `${fmtNum(seg.tok)}${seg.extra || ''}` : '--';
          const isHighlighted = hoveredSegIdx === idx;
          const isDimmed = hoveredSegIdx !== null && !isHighlighted;
          const winPct = limit > 0 ? (seg.tok / limit) * 100 : 0;
          const usedPct = (seg.tok / denomUsed) * 100;
          const isToolsDefRow = seg.cls === 'seg-tdef' && Boolean(contextTax);
          const tip = hasContext
            ? `${t.segTip(seg.name, seg.tok, winPct, usedPct)}${seg.detail || ''}${
                isToolsDefRow
                  ? t.lang === 'zh'
                    ? '\n点击展开工具定义审计（含 14 天调用频次与真实成本）'
                    : '\nClick to expand Tool Schema Audit (14d call ratio & honest cost)'
                  : ''
              }`
            : undefined;

          if (isToolsDefRow) {
            return (
              <button
                key={`${seg.name}:${idx}`}
                type="button"
                data-tip={tip}
                aria-expanded={taxOpen}
                onMouseEnter={() => setHoveredSegIdx(idx)}
                onClick={() => setTaxOpen((v) => !v)}
                className={`flex items-center justify-between gap-2 px-1 py-[1px] -mx-1 rounded transition-colors cursor-pointer min-w-0 text-left hover:bg-hud-surface-2 ${
                  isHighlighted || taxOpen ? 'bg-hud-surface-2' : ''
                } ${isDimmed ? 'opacity-45' : 'opacity-100'}`}
              >
                <span className="inline-flex items-center gap-1 min-w-0 text-[11px] font-hud text-hud-muted">
                  <span className={`inline-block w-[7px] h-[7px] rounded-[2px] shrink-0 ${seg.cls}`} />
                  <span className="truncate">{seg.name}</span>
                  <span className="text-[9px] opacity-65 shrink-0" aria-hidden="true">
                    {taxOpen ? '▾' : '▸'}
                  </span>
                </span>
                <span className="font-hud-mono text-[11px] font-semibold text-hud-fg tabular-nums shrink-0">
                  {valStr}
                </span>
              </button>
            );
          }

          return (
            <div
              key={`${seg.name}:${idx}`}
              data-tip={tip}
              onMouseEnter={() => setHoveredSegIdx(idx)}
              className={`flex items-center justify-between gap-2 px-1 py-[1px] -mx-1 rounded transition-colors cursor-default min-w-0 ${
                isHighlighted ? 'bg-hud-surface-2' : ''
              } ${isDimmed ? 'opacity-45' : 'opacity-100'}`}
            >
              <span className="inline-flex items-center gap-1.5 min-w-0 text-[11px] font-hud text-hud-muted">
                <span className={`inline-block w-[7px] h-[7px] rounded-[2px] shrink-0 ${seg.cls}`} />
                <span className="truncate">{seg.name}</span>
              </span>
              <span className="font-hud-mono text-[11px] font-semibold text-hud-fg tabular-nums shrink-0">
                {valStr}
              </span>
            </div>
          );
        })}

        {/* Free Space Row aligned cleanly in 2-col table */}
        <div
          className={`flex items-center justify-between gap-2 px-1 py-[1px] -mx-1 rounded min-w-0 transition-opacity ${
            hoveredSegIdx !== null ? 'opacity-45' : 'opacity-100'
          }`}
        >
          <span className="inline-flex items-center gap-1.5 min-w-0 text-[11px] font-hud text-hud-muted">
            <span className="inline-block w-[7px] h-[7px] rounded-[2px] shrink-0 seg-free" />
            <span className="truncate">{t.kFree}</span>
          </span>
          <span className="font-hud-mono text-[11px] font-semibold text-hud-muted tabular-nums shrink-0">
            {freeStr}
          </span>
        </div>
      </div>

      {/* Inline Collapsible Tool Schema Audit (0px when collapsed) */}
      {taxOpen && contextTax && (
        <div id="context-tax-drawer" className="l2-well px-2.5 py-2 flex flex-col gap-1.5 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
            <span className="font-hud text-[10px] font-semibold text-hud-fg-2 truncate">
              {t.lang === 'zh'
                ? `工具定义审计 · 近 ${contextTax.windowDays} 天 (${contextTax.auditedSessionsWithSchema} 会话)`
                : `Tool Schema Audit · ${contextTax.windowDays}d (${contextTax.auditedSessionsWithSchema} sessions)`}
            </span>
            {contextTax.unusedToolCount > 0 && (
              <span
                className="px-1.5 py-[1px] rounded bg-hud-surface-2 font-hud-mono text-[9.5px] text-hud-muted tabular-nums shrink-0"
                data-tip={
                  t.lang === 'zh'
                    ? `${contextTax.unusedToolCount} 个工具已加载 ≥2 个会话但近 ${contextTax.windowDays} 天 0 次调用（占 ${fmtNum(contextTax.unusedToolsTokens)} tok，按缓存+冷启动折算 ${fmtUsd(contextTax.unusedTools14dCostUSD)}）`
                    : `${contextTax.unusedToolCount} tools loaded in ≥2 sessions with 0 calls over ${contextTax.windowDays}d (${fmtNum(contextTax.unusedToolsTokens)} tok · ${fmtUsd(contextTax.unusedTools14dCostUSD)} cached+cold)`
                }
              >
                {t.lang === 'zh'
                  ? `0 调用 ${contextTax.unusedToolCount} 项 · ${fmtNum(contextTax.unusedToolsTokens)}`
                  : `${contextTax.unusedToolCount} unused · ${fmtNum(contextTax.unusedToolsTokens)}`}
              </span>
            )}
          </div>

          {contextTax.mcpGroups.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              {contextTax.mcpGroups.slice(0, 4).map((g) => (
                <span
                  key={g.server}
                  className="ctx-tool-chip"
                  data-tip={
                    t.lang === 'zh'
                      ? `MCP 服务 ${g.server}：${g.toolCount} 个工具（${g.unusedToolCount} 项 0 调用），共 ${g.totalTokens.toLocaleString()} tok（占 ${g.pctOfContext.toFixed(1)}%），近 ${contextTax.windowDays} 天调用 ${g.recentCalls14d} 次 / 加载 ${g.loadedSessions} 会话，折算 ${fmtUsd(g.honest14dCostUSD)}`
                      : `MCP ${g.server}: ${g.toolCount} tools (${g.unusedToolCount} unused), ${g.totalTokens.toLocaleString()} tok (${g.pctOfContext.toFixed(1)}%), ${g.recentCalls14d} calls / ${g.loadedSessions} sessions, honest ${fmtUsd(g.honest14dCostUSD)}`
                  }
                >
                  <span>mcp:{g.server}</span>
                  <span className="text-hud-muted">
                    {fmtNum(g.totalTokens)} · {g.recentCalls14d}c
                  </span>
                </span>
              ))}
            </div>
          )}

          <div className="flex flex-col gap-[3px] min-w-0">
            {contextTax.tools.slice(0, 8).map((tool) => (
              <div
                key={tool.name}
                className="flex items-center justify-between gap-2 text-[10px] min-w-0"
                data-tip={
                  t.lang === 'zh'
                    ? `${tool.name} (${tool.group})\n定义体积：${tool.tokens.toLocaleString()} tok（占当前上下文 ${tool.pctOfContext.toFixed(1)}%）\n调用频次：本会话 ${tool.sessionCalls} 次 · 近 ${contextTax.windowDays} 天 ${tool.recentCalls14d} 次 / 加载 ${tool.loadedSessions} 会话\n真实成本（缓存读取 + 冷启动）：本会话 ${fmtUsd(tool.honestSessionCostUSD)} · 近 ${contextTax.windowDays} 天 ${fmtUsd(tool.honest14dCostUSD)}`
                    : `${tool.name} (${tool.group})\nSchema size: ${tool.tokens.toLocaleString()} tok (${tool.pctOfContext.toFixed(1)}% of ctx)\nUsage: ${tool.sessionCalls} this session · ${tool.recentCalls14d} calls / ${tool.loadedSessions} sessions (${contextTax.windowDays}d)\nHonest cost (cached + cold): ${fmtUsd(tool.honestSessionCostUSD)} session · ${fmtUsd(tool.honest14dCostUSD)} (${contextTax.windowDays}d)`
                }
              >
                <span
                  className={`font-hud-mono truncate min-w-0 flex-1 ${
                    tool.neverCalled ? 'text-hud-muted' : 'text-hud-fg'
                  }`}
                >
                  {tool.name}
                </span>
                <span className="font-hud-mono text-hud-muted tabular-nums shrink-0">
                  {fmtNum(tool.tokens)}
                </span>
                <span
                  className={`font-hud-mono tabular-nums shrink-0 w-[46px] text-right ${
                    tool.neverCalled ? 'text-hud-muted opacity-70' : 'text-hud-fg-2'
                  }`}
                >
                  {tool.recentCalls14d}/{tool.loadedSessions}s
                </span>
                <span className="font-hud-mono text-hud-muted tabular-nums shrink-0 w-[44px] text-right">
                  {fmtUsd(tool.honest14dCostUSD)}
                </span>
              </div>
            ))}
          </div>

          <div className="font-hud text-[9px] text-hud-muted opacity-80 leading-snug">
            {t.lang === 'zh'
              ? `成本按缓存读取 ($${contextTax.pricingCachedPerM}/M) + 冷启动差价 ($${contextTax.pricingInputPerM}/M) 折算；完整报告可运行 /agy-hud --context-tax`
              : `Cost uses cached ($${contextTax.pricingCachedPerM}/M) + cold-start ($${contextTax.pricingInputPerM}/M) pricing; ask /agy-hud to trim unused MCPs.`}
          </div>
        </div>
      )}

      {/* Clean 2-Column Context Health Strip: Headroom · Cache TTL Countdown */}
      <div className="ctx-micro-strip grid grid-cols-2 gap-1.5 min-w-0">
        <div
          className={`l2-well px-2.5 py-1.5 flex flex-col gap-[1px] min-w-0${headroom ? ' cursor-help' : ''}`}
          data-tip={
            headroom
              ? t.headroomTip(headroom.turns, headroom.medianDelta, {
                  atLimit: headroom.atLimit,
                  totalUsed: headroom.totalUsed,
                  limit: headroom.limit,
                  apiPromptTokens: headroom.apiPromptTokens,
                  apiRemaining: headroom.apiRemaining,
                })
              : undefined
          }
        >
          <span className="font-hud text-[9.5px] font-medium text-hud-muted truncate">{t.ctxMicroHeadroom}</span>
          <span className={`font-hud-mono text-[12px] font-bold tabular-nums truncate ${headroomColor}`}>
            {headroom ? t.headroomLabel(headroom.turns, headroom.atLimit) : '--'}
          </span>
          {headroom?.atLimit && (
            <span className="font-hud text-[9.5px] text-hud-muted tabular-nums truncate leading-tight">
              {t.headroomAtLimitSub(
                headroom.apiPromptTokens > 0 && headroom.apiRemaining > 0 ? fmtNum(headroom.apiPromptTokens) : '',
                headroom.apiPromptTokens > 0 && headroom.apiRemaining > 0 ? fmtNum(headroom.apiRemaining) : '',
                fmtNum(headroom.limit),
              )}
            </span>
          )}
        </div>

        <div
          className={`l2-well px-2.5 py-1.5 flex flex-col gap-[1px] min-w-0${ageBadge ? ' cursor-help' : ''}`}
          data-tip={ageBadge?.tip}
        >
          <span className="font-hud text-[9.5px] font-medium text-hud-muted truncate">
            {ageBadge?.label || t.ctxMicroCacheTtl}
          </span>
          <span className={`font-hud-mono text-[12px] font-bold tabular-nums truncate ${survColor}`}>
            {ageBadge ? ageBadge.text : '--'}
          </span>
          {ageBadge?.sub && (
            <span className="font-hud text-[9.5px] text-hud-muted tabular-nums truncate leading-tight">
              {ageBadge.sub}
            </span>
          )}
        </div>
      </div>

      {/* Top Tool Footprint Chips (borderless recessed pills) */}
      {shownTools.length > 0 && (
        <div className="pt-2 border-t border-hud-hairline flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] font-hud text-hud-muted font-medium mr-0.5">{toolRowLabel}</span>
          {shownTools.map((item, idx) => {
            const usedPct = (item.tokens / denomUsed) * 100;
            const winPct = limit > 0 ? (item.tokens / limit) * 100 : 0;
            return (
              <span
                key={item.name}
                className={`ctx-tool-chip${idx === 0 ? ' is-top' : ''}`}
                data-tip={t.ctxToolChipTip(item.name, item.tokens, usedPct, winPct)}
              >
                <span>{item.name}</span>
                <span className="text-hud-muted">{fmtNum(item.tokens)}</span>
              </span>
            );
          })}
          {restTools.length > 0 && (
            <span className="ctx-tool-chip" data-tip={restTip}>
              <span>{t.ctxMoreTools(restTools.length)}</span>
              <span className="text-hud-muted">{fmtNum(restSum)}</span>
            </span>
          )}
        </div>
      )}
    </section>
  );
}
