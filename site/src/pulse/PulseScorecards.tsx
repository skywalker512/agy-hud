import { GEMINI_SPECS, type PulseModelData, type PulseStatusReason } from './pulseApi';
import { fmtPrice, makePlaceholderPulseModel, type PulseInsights } from './pulseInsights';

function fmtUptime(v: number | null | undefined): string {
  if (v === null || v === undefined) return '--';
  return v >= 99.95 ? '100%' : `${v.toFixed(1)}%`;
}

function fmtReasonTag(reason: PulseStatusReason | undefined, isZh: boolean): string | null {
  if (!reason || reason === 'ok') return null;
  if (reason === 'openrouter_routing') return isZh ? 'OpenRouter 路由偏慢 · Vercel 正常' : 'OpenRouter slow · Vercel OK';
  if (reason === 'gcp_incident') return isZh ? 'GCP 官方故障' : 'GCP incident';
  if (reason === 'uptime_outage') return isZh ? '可用率严重下降' : 'Uptime outage';
  if (reason === 'uptime_degraded') return isZh ? '可用率波动' : 'Uptime dip';
  if (reason === 'provider_degraded') return isZh ? '部分节点降级' : 'Provider degraded';
  if (reason === 'high_p50') return isZh ? '首字 P50 偏高' : 'Elevated P50';
  if (reason === 'high_p90') return isZh ? '尾延迟 P90 偏高' : 'Elevated P90';
  return null;
}

export function PulseModelSelector({
  models,
  selectedFamilies,
  mode = 'worker',
  isZh,
  onToggleModel,
  onSoloModel,
}: {
  models: PulseModelData[];
  selectedFamilies: string[];
  mode?: 'worker' | 'direct';
  isZh: boolean;
  onToggleModel: (family: string) => void;
  onSoloModel: (family: string) => void;
}) {
  const items = models.length ? models : GEMINI_SPECS.map(makePlaceholderPulseModel);
  const orTag = mode === 'direct' ? (isZh ? 'OpenRouter 7d' : 'OpenRouter 7d') : 'OpenRouter 30m';

  return (
    <div class="flex flex-col gap-2">
      <div class="flex items-center justify-between px-1 text-[11px] text-[var(--muted)]">
        <span class="font-semibold uppercase tracking-wide text-[var(--faint)]">
          {isZh ? '模型切换 · 双源对比' : 'Models · Dual Source'}
        </span>
        <span class="font-mono text-[10.5px] text-[var(--faint)]">
          {orTag} · Vercel 1h/15m
        </span>
      </div>

      {items.map((m) => {
        const isSel = selectedFamilies.includes(m.family);
        const vercel = m.sources?.vercel ?? null;
        const reasonTag = fmtReasonTag(m.statusReason, isZh);
        const statusLabel =
          m.status === 'outage'
            ? isZh ? '故障' : 'Outage'
            : m.status === 'degraded'
              ? isZh ? '降级' : 'Degraded'
              : isZh ? '正常' : 'OK';
        const statusStyle =
          m.status === 'outage'
            ? { background: 'var(--tint-bad)', color: 'var(--seg-bad)' }
            : m.status === 'degraded'
              ? { background: 'var(--tint-out)', color: 'var(--seg-out)' }
              : { background: 'var(--tint-ok)', color: 'var(--seg-cache)' };

        return (
          <button
            key={m.family}
            type="button"
            aria-pressed={isSel}
            onClick={() => onToggleModel(m.family)}
            onDblClick={() => onSoloModel(m.family)}
            title={isZh ? '单击切换曲线显示；双击独显并叠加 Vercel 旁证' : 'Click to toggle on chart; double-click to solo with Vercel overlay'}
            class={`flex cursor-pointer flex-col gap-1.5 rounded-xl border px-3 py-2.5 text-left transition-all ${
              isSel
                ? 'bg-[var(--surface-2)]/75 shadow-xs'
                : 'border-[var(--border)] bg-transparent opacity-65 hover:opacity-100'
            }`}
            style={isSel ? { borderColor: `${m.color}88` } : undefined}
          >
            <div class="flex items-center justify-between gap-2">
              <span class="flex min-w-0 items-center gap-2 text-[13px] font-semibold text-[var(--fg)]">
                <span class="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: m.color }} />
                <span class="truncate">{m.shortLabel}</span>
              </span>
              <span
                class="shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold"
                style={statusStyle}
              >
                {statusLabel}
              </span>
            </div>

            {/* OpenRouter headline: TTFT · TPS · Cache · Uptime */}
            <div class="flex items-center justify-between gap-1.5 font-mono text-[11px] tabular-nums">
              <span class="text-[10px] text-[var(--faint)]">OpenRouter</span>
              <span class="font-semibold text-[var(--fg)]">
                {m.p50TtftSec !== null ? `${m.p50TtftSec.toFixed(m.p50TtftSec >= 10 ? 1 : 2)}s` : '--'}
              </span>
              <span class="text-[var(--fg-2)]">
                {m.p50Tps !== null ? `${Math.round(m.p50Tps)}t/s` : '--'}
              </span>
              <span class="text-[var(--seg-cache)]" title={isZh ? 'OpenRouter 全局缓存命中率' : 'OpenRouter cache hit %'}>
                {m.cacheHitPct !== null ? `${isZh ? '缓' : 'C'}${Math.round(m.cacheHitPct)}%` : '--'}
              </span>
              <span class="text-[var(--muted)]" title={isZh ? 'OpenRouter 30m 可用率' : 'OpenRouter 30m uptime'}>
                {fmtUptime(m.uptime30mPct)}
              </span>
            </div>

            {/* Vercel AI Gateway side-by-side (1h hourly TTFT bucket + 15m rolling uptime; TPS omitted as different definition) */}
            {vercel && (vercel.p50TtftSec !== null || (vercel.uptime15mPct ?? vercel.uptime1hPct) !== null) && (
              <div class="flex items-center justify-between gap-2 border-t border-[var(--border)]/60 pt-1 font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
                <span class="text-[10px] text-[var(--faint)]">{isZh ? 'Vercel 1h桶' : 'Vercel 1h'}</span>
                <span class="font-medium text-[var(--fg-2)]">
                  {vercel.p50TtftSec !== null ? `${vercel.p50TtftSec.toFixed(vercel.p50TtftSec >= 10 ? 1 : 2)}s` : '--'}
                </span>
                <span class="text-[10px] text-[var(--faint)]" title={isZh ? 'Vercel 15m 实时可用率' : 'Vercel 15m rolling uptime'}>
                  {isZh ? '15m可用' : '15m'} {fmtUptime(vercel.uptime15mPct ?? vercel.uptime1hPct)}
                </span>
              </div>
            )}

            {reasonTag && (
              <div
                class="truncate rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium"
                style={{
                  background: m.status === 'outage' ? 'var(--tint-bad)' : 'var(--tint-out)',
                  color: m.status === 'outage' ? 'var(--seg-bad)' : 'var(--seg-out)',
                }}
              >
                {reasonTag}
              </div>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function PulseInsightsStrip({
  insights,
  isZh,
}: {
  insights: PulseInsights;
  isZh: boolean;
}) {
  const hasRiskAlert =
    (insights.lowestUp1d?.uptime1dPct ?? 100) < 99 ||
    (insights.highestToolErr?.toolCallErrorPct ?? 0) >= 2 ||
    (insights.worstTail?.ratio ?? 0) >= 10;

  return (
    <section class="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div class="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
        <div class="font-mono text-[10.5px] font-semibold uppercase tracking-wide text-[var(--seg-cache)]">
          {isZh ? '当前速度标杆' : 'Speed Leaders'}
        </div>
        <div class="mt-1.5 flex flex-col gap-1 text-[12px] tabular-nums">
          <div class="flex items-baseline justify-between gap-2">
            <span class="text-[var(--muted)]">{isZh ? '首字最快' : 'Fastest TTFT'}</span>
            <span class="font-mono font-semibold text-[var(--fg)]">
              {insights.fastestTtft
                ? `${insights.fastestTtft.shortLabel} · ${insights.fastestTtft.p50TtftSec?.toFixed(2)}s`
                : '--'}
            </span>
          </div>
          <div class="flex items-baseline justify-between gap-2">
            <span class="text-[var(--muted)]">{isZh ? '吐字最快' : 'Highest TPS'}</span>
            <span class="font-mono font-semibold text-[var(--fg)]">
              {insights.fastestTps
                ? `${insights.fastestTps.shortLabel} · ${Math.round(insights.fastestTps.p50Tps || 0)} t/s`
                : '--'}
            </span>
          </div>
        </div>
        {insights.trendTarget && insights.ttftTrendPct !== null && (
          <div class="mt-2 border-t border-[var(--border)] pt-1.5 font-mono text-[10.5px] text-[var(--muted)] tabular-nums">
            {insights.trendTarget.shortLabel}{' '}
            <span
              style={{
                color:
                  insights.ttftTrendPct > 12
                    ? 'var(--seg-out)'
                    : insights.ttftTrendPct < -10
                      ? 'var(--seg-cache)'
                      : 'var(--fg-2)',
              }}
              class="font-semibold"
            >
              {insights.ttftTrendPct >= 0 ? '+' : ''}
              {insights.ttftTrendPct.toFixed(0)}%
            </span>{' '}
            {isZh ? '对比近 2h' : 'vs 2h avg'}
          </div>
        )}
      </div>

      <div class="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
        <div class="font-mono text-[10.5px] font-semibold uppercase tracking-wide text-[var(--accent-ink)]">
          {isZh ? '缓存折后实付价' : 'Effective Cache Cost'}
        </div>
        {insights.bestDiscount ? (
          <>
            <div class="mt-1.5 flex items-baseline justify-between gap-2 tabular-nums">
              <span class="text-[12.5px] font-semibold text-[var(--fg)]">{insights.bestDiscount.model.shortLabel}</span>
              <span
                class="rounded-full px-1.5 py-0.5 font-mono text-[10.5px] font-semibold"
                style={{ background: 'var(--tint-ok)', color: 'var(--seg-cache)' }}
              >
                -{Math.round(insights.bestDiscount.savePct)}%
              </span>
            </div>
            <div class="mt-1 font-mono text-[12px] text-[var(--fg-2)] tabular-nums">
              {fmtPrice(insights.bestDiscount.listIn)} →{' '}
              <span class="font-semibold text-[var(--seg-cache)]">{fmtPrice(insights.bestDiscount.effIn)}</span> /1M
            </div>
            <div class="mt-2 border-t border-[var(--border)] pt-1.5 font-mono text-[10.5px] text-[var(--muted)] tabular-nums">
              {isZh
                ? `命中率 ${Math.round(insights.bestDiscount.model.cacheHitPct || 0)}% 实付输入价`
                : `At ${Math.round(insights.bestDiscount.model.cacheHitPct || 0)}% global cache hit`}
            </div>
          </>
        ) : (
          <p class="mt-2 text-[12px] text-[var(--muted)]">
            {isZh ? '同步 Worker 快照后展示折后实付价' : 'Shown when Worker snapshot is active'}
          </p>
        )}
      </div>

      <div
        class="rounded-xl border px-4 py-3"
        style={{
          borderColor: hasRiskAlert ? 'var(--tint-out-border)' : 'var(--border)',
          background: hasRiskAlert ? 'var(--tint-out)' : 'var(--surface)',
        }}
      >
        <div
          class="font-mono text-[10.5px] font-semibold uppercase tracking-wide"
          style={{ color: hasRiskAlert ? 'var(--seg-out)' : 'var(--muted)' }}
        >
          {isZh ? '尾延迟与稳定性预警' : 'Tail & Stability Watch'}
        </div>
        <div class="mt-1.5 flex flex-col gap-1 text-[12px] tabular-nums">
          {insights.lowestUp1d && (
            <div class="flex items-baseline justify-between gap-2">
              <span class="text-[var(--muted)]">{isZh ? '24h 最低可用率' : 'Lowest 1d Up'}</span>
              <span
                class="font-mono font-semibold"
                style={{ color: (insights.lowestUp1d.uptime1dPct ?? 100) < 98 ? 'var(--seg-out)' : 'var(--fg)' }}
              >
                {insights.lowestUp1d.shortLabel} · {fmtUptime(insights.lowestUp1d.uptime1dPct)}
              </span>
            </div>
          )}
          {insights.highestToolErr && (
            <div class="flex items-baseline justify-between gap-2">
              <span class="text-[var(--muted)]">{isZh ? 'Tool 最高报错' : 'Peak Tool Err'}</span>
              <span
                class="font-mono font-semibold"
                style={{ color: (insights.highestToolErr.toolCallErrorPct ?? 0) >= 3 ? 'var(--seg-out)' : 'var(--fg)' }}
              >
                {insights.highestToolErr.shortLabel} · {insights.highestToolErr.toolCallErrorPct}%
              </span>
            </div>
          )}
        </div>
        {insights.worstTail && (
          <div class="mt-2 border-t border-[var(--border)] pt-1.5 font-mono text-[10.5px] text-[var(--muted)] tabular-nums">
            {isZh ? '最陡 P99：' : 'Steepest tail: '}
            <span class="font-semibold text-[var(--fg-2)]">
              {insights.worstTail.model.shortLabel} {insights.worstTail.model.p99TtftSec?.toFixed(0)}s ({insights.worstTail.ratio.toFixed(0)}×)
            </span>
          </div>
        )}
      </div>

      <div class="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
        <div class="font-mono text-[10.5px] font-semibold uppercase tracking-wide text-[var(--seg-think)]">
          {isZh ? '全网 30m 流量画像' : 'Global 30m Workload'}
        </div>
        <div class="mt-1.5 flex items-baseline justify-between gap-2 tabular-nums">
          <span class="font-mono text-[17px] font-bold text-[var(--fg)]">
            {insights.totalReq30m > 0
              ? insights.totalReq30m >= 1000
                ? `${Math.round(insights.totalReq30m / 1000)}K`
                : String(insights.totalReq30m)
              : '--'}
          </span>
          <span class="font-mono text-[11px] text-[var(--muted)]">
            {insights.totalReq30m > 0
              ? insights.totalReq30m >= 30_000
                ? `${(insights.totalReq30m / 30_000).toFixed(1)}K req/min`
                : `${Math.max(1, Math.round(insights.totalReq30m / 30))} req/min`
              : '--'}
          </span>
        </div>
        <div class="mt-1 font-mono text-[11px] text-[var(--fg-2)] tabular-nums">
          {insights.topReasoning
            ? isZh
              ? `思考最重：${insights.topReasoning.shortLabel} (${Math.round(insights.topReasoning.reasoningSharePct || 0)}%)`
              : `Top thinking: ${insights.topReasoning.shortLabel} (${Math.round(insights.topReasoning.reasoningSharePct || 0)}%)`
            : '--'}
        </div>
        <div class="mt-2 border-t border-[var(--border)] pt-1.5 font-mono text-[10.5px] text-[var(--muted)] tabular-nums">
          {insights.topContext
            ? (() => {
                const tok = insights.topContext.avgPromptTokens || 0;
                const tokStr = tok >= 1000 ? `${Math.round(tok / 1000)}K` : String(tok);
                return isZh
                  ? `最大均上下文：${insights.topContext.shortLabel} · ${tokStr}`
                  : `Largest avg ctx: ${insights.topContext.shortLabel} · ${tokStr}`;
              })()
            : '--'}
        </div>
      </div>
    </section>
  );
}
