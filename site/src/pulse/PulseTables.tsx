import { Fragment } from 'preact';
import type { PulseModelData } from './pulseApi';
import { fmtPrice, fmtTokens, type PulseInsights } from './pulseInsights';

function fmtUptime(v: number | null | undefined): string {
  if (v === null || v === undefined) return '--';
  return v >= 99.95 ? '100%' : `${v.toFixed(1)}%`;
}

export function PulseUnifiedTable({
  models,
  insights,
  expandedFamily,
  loading,
  isZh,
  onToggleExpand,
}: {
  models: PulseModelData[];
  insights: PulseInsights | null;
  expandedFamily: string | null;
  loading: boolean;
  isZh: boolean;
  onToggleExpand: (family: string) => void;
}) {
  if (!models.length) return null;

  return (
    <section class="mb-7 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
      <div class="mb-4 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 class="text-[15px] font-semibold text-[var(--fg)]">
            {isZh ? '全模型深度指标与上游线路矩阵' : 'Model Telemetry & Upstream Routes Matrix'}
          </h2>
          <p class="mt-0.5 text-[12px] text-[var(--muted)]">
            {isZh
              ? '同表对比 OpenRouter (30m) P50–P99 长尾延迟与 Vercel AI Gateway（1h 整点桶首字 · 15m 滚动可用率）；点击任意模型行展开 Google Vertex / AI Studio 线路可用率与标价。'
              : 'Compare OpenRouter (30m) P50–P99 latency ladders against Vercel AI Gateway (1h hourly TTFT · 15m rolling uptime); click any model row to expand Vertex / AI Studio route uptime and pricing.'}
          </p>
        </div>
        {insights && insights.totalToolCalls24h > 0 && (
          <span class="font-mono text-[11px] text-[var(--muted)] tabular-nums">
            {isZh
              ? `24h 合计 ${(insights.totalToolCalls24h / 1_000_000).toFixed(2)}M 次 Tool Call`
              : `${(insights.totalToolCalls24h / 1_000_000).toFixed(2)}M Tool Calls / 24h`}
          </span>
        )}
      </div>

      <div class="overflow-x-auto">
        <table class="w-full border-collapse text-left text-[12px] tabular-nums">
          <thead>
            <tr class="border-b border-[var(--border)] text-[10.5px] font-semibold uppercase tracking-wide text-[var(--faint)]">
              <th class="py-2 pr-3">{isZh ? '模型' : 'Model'}</th>
              <th class="py-2 pr-3">OpenRouter TTFT P50 / P90 / P99</th>
              <th class="py-2 pr-3">{isZh ? 'OpenRouter 吞吐' : 'OpenRouter TPS'}</th>
              <th class="py-2 pr-3">{isZh ? 'Vercel (1h首字 · 15m可用)' : 'Vercel (1h TTFT · 15m Up)'}</th>
              <th class="py-2 pr-3">{isZh ? '均上下文' : 'Avg Ctx'}</th>
              <th class="py-2 pr-3">{isZh ? '思考' : 'Think'}</th>
              <th class="py-2 pr-3">{isZh ? 'Tool 报错' : 'Tool Err'}</th>
              <th class="py-2 pr-3">{isZh ? '折后输入价' : 'Eff. In'}</th>
              <th class="py-2 pr-2">{isZh ? '30m 流量' : '30m Req'}</th>
            </tr>
          </thead>
          <tbody>
            {models.map((m) => {
              const totalReq = insights?.totalReq30m || 0;
              const reqShare = totalReq > 0 && m.requestCount30m > 0 ? (m.requestCount30m / totalReq) * 100 : 0;
              const tailMult = m.p50TtftSec && m.p99TtftSec ? m.p99TtftSec / m.p50TtftSec : null;
              const isOpen = expandedFamily === m.family;
              const vercel = m.sources?.vercel ?? null;
              return (
                <Fragment key={m.family}>
                  <tr
                    onClick={() => {
                      const sel = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
                      if (sel && sel.trim().length > 0) return;
                      onToggleExpand(m.family);
                    }}
                    class={`cursor-pointer border-b border-[var(--border)]/60 transition-colors hover:bg-[var(--surface-2)]/60 ${
                      isOpen ? 'bg-[var(--surface-2)]/50' : ''
                    }`}
                  >
                    <td class="py-2.5 pr-3 font-semibold text-[var(--fg)] whitespace-nowrap">
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleExpand(m.family);
                        }}
                        class="inline-flex cursor-pointer items-center gap-2 bg-transparent p-0 text-left font-semibold text-[var(--fg)]"
                      >
                        <span class="font-mono text-[10px] text-[var(--faint)]">{isOpen ? '▾' : '▸'}</span>
                        <span class="h-2 w-2 shrink-0 rounded-full" style={{ background: m.color }} />
                        <span>{m.shortLabel}</span>
                      </button>
                    </td>
                    <td class="py-2.5 pr-3 font-mono whitespace-nowrap">
                      <span class="font-semibold text-[var(--fg)]">
                        {m.p50TtftSec !== null ? `${m.p50TtftSec.toFixed(1)}s` : '--'}
                      </span>
                      <span class="text-[var(--faint)]"> / </span>
                      <span class="text-[var(--fg-2)]">
                        {m.p90TtftSec !== null ? `${m.p90TtftSec.toFixed(1)}s` : '--'}
                      </span>
                      <span class="text-[var(--faint)]"> / </span>
                      <span
                        class={tailMult && tailMult >= 12 ? 'font-semibold' : 'text-[var(--muted)]'}
                        style={tailMult && tailMult >= 12 ? { color: 'var(--seg-out)' } : undefined}
                      >
                        {m.p99TtftSec !== null ? `${m.p99TtftSec.toFixed(0)}s` : '--'}
                      </span>
                    </td>
                    <td class="py-2.5 pr-3 font-mono whitespace-nowrap">
                      <span class="font-semibold text-[var(--fg)]">
                        {m.p50Tps !== null ? `${Math.round(m.p50Tps)} t/s` : '--'}
                      </span>
                    </td>
                    <td class="py-2.5 pr-3 font-mono whitespace-nowrap">
                      {vercel && (vercel.p50TtftSec !== null || (vercel.uptime15mPct ?? vercel.uptime1hPct) !== null) ? (
                        <span class="text-[var(--fg-2)]">
                          <span class="font-semibold text-[var(--fg)]">
                            {vercel.p50TtftSec !== null ? `${vercel.p50TtftSec.toFixed(1)}s` : '--'}
                          </span>
                          <span class="text-[var(--faint)]"> · </span>
                          <span>{fmtUptime(vercel.uptime15mPct ?? vercel.uptime1hPct)}</span>
                        </span>
                      ) : (
                        <span class="text-[var(--faint)]">--</span>
                      )}
                    </td>
                    <td class="py-2.5 pr-3 font-mono whitespace-nowrap text-[var(--fg-2)]">
                      {fmtTokens(m.avgPromptTokens)}
                    </td>
                    <td class="py-2.5 pr-3 font-mono whitespace-nowrap">
                      {m.reasoningSharePct !== null ? (
                        <span class="text-[var(--fg-2)]">{Math.round(m.reasoningSharePct)}%</span>
                      ) : (
                        <span class="text-[var(--muted)]">--</span>
                      )}
                    </td>
                    <td class="py-2.5 pr-3 font-mono whitespace-nowrap">
                      {m.toolCallErrorPct !== null ? (
                        <span
                          class={m.toolCallErrorPct >= 3 ? 'font-semibold' : 'text-[var(--fg-2)]'}
                          style={m.toolCallErrorPct >= 3 ? { color: 'var(--seg-out)' } : undefined}
                        >
                          {m.toolCallErrorPct}%
                        </span>
                      ) : (
                        <span class="text-[var(--muted)]">--</span>
                      )}
                    </td>
                    <td class="py-2.5 pr-3 font-mono whitespace-nowrap">
                      <span class="font-semibold text-[var(--seg-cache)]">{fmtPrice(m.effectiveInputPrice)}</span>
                    </td>
                    <td class="py-2.5 pr-2 font-mono whitespace-nowrap">
                      {m.requestCount30m > 0 ? (
                        <div class="flex items-center gap-1.5">
                          <div class="h-1.5 w-10 overflow-hidden rounded-full bg-[var(--surface-3)]">
                            <div
                              class="h-full rounded-full"
                              style={{ width: `${Math.max(4, reqShare)}%`, background: m.color }}
                            />
                          </div>
                          <span class="text-[var(--fg-2)]">{fmtTokens(m.requestCount30m)}</span>
                        </div>
                      ) : (
                        <span class="text-[var(--muted)]">--</span>
                      )}
                    </td>
                  </tr>

                  {isOpen && (
                    <tr class="border-b border-[var(--border)] bg-[var(--bg-subtle)]/70">
                      <td colSpan={9} class="px-3 py-3 sm:px-5">
                        <div class="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
                          <div>
                            <div class="mb-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--faint)]">
                              {isZh ? `OpenRouter 上游线路与标价 (${m.label})` : `OpenRouter Routes & Pricing (${m.label})`}
                            </div>
                            {m.routes.length === 0 ? (
                              <div class="py-3 text-[12px] text-[var(--muted)]">
                                {loading
                                  ? isZh ? '正在拉取线路详情…' : 'Loading route details…'
                                  : isZh ? '暂无线路数据' : 'No route details available'}
                              </div>
                            ) : (
                              <table class="w-full border-collapse text-left font-mono text-[11.5px] tabular-nums">
                                <thead>
                                  <tr class="border-b border-[var(--border)] text-[10px] uppercase text-[var(--faint)]">
                                    <th class="py-1.5 pr-3">{isZh ? '上游渠道' : 'Provider'}</th>
                                    <th class="py-1.5 pr-3">{isZh ? '分级' : 'Tier'}</th>
                                    <th class="py-1.5 pr-3">5m / 30m / 1d</th>
                                    <th class="py-1.5 pr-3">{isZh ? '上下文' : 'Ctx'}</th>
                                    <th class="py-1.5">{isZh ? '输入 / 输出 (1M)' : 'In / Out (1M)'}</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {m.routes.map((r, i) => {
                                    const degraded = r.status < 0 || (r.uptime30m !== null && r.uptime30m < 95);
                                    return (
                                      <tr key={`${r.tag}-${i}`} class="border-b border-[var(--border)]/40 last:border-b-0">
                                        <td class="py-1.5 pr-3 font-sans font-medium text-[var(--fg)]">
                                          <span class="inline-flex items-center gap-1.5">
                                            <span
                                              class="h-1.5 w-1.5 rounded-full"
                                              style={{ background: degraded ? 'var(--seg-out)' : 'var(--seg-cache)' }}
                                            />
                                            <span>{r.providerName}</span>
                                          </span>
                                        </td>
                                        <td class="py-1.5 pr-3 text-[var(--muted)]">{r.serviceTier}</td>
                                        <td class="py-1.5 pr-3 text-[var(--fg-2)]">
                                          {fmtUptime(r.uptime5m)} / <span class="font-semibold text-[var(--fg)]">{fmtUptime(r.uptime30m)}</span> / {fmtUptime(r.uptime1d)}
                                        </td>
                                        <td class="py-1.5 pr-3 text-[var(--muted)]">{fmtTokens(r.contextLength)}</td>
                                        <td class="py-1.5 text-[var(--fg-2)]">
                                          {fmtPrice(r.promptPerM)} / {fmtPrice(r.completionPerM)}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            )}
                          </div>

                          <div class="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
                            <div class="mb-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--faint)]">
                              {isZh ? 'Vercel AI Gateway (1h桶 / 15m可用)' : 'Vercel AI Gateway (1h / 15m Up)'}
                            </div>
                            {vercel?.endpoints && vercel.endpoints.length > 0 ? (
                              <div class="flex flex-col gap-2 font-mono text-[11.5px] tabular-nums">
                                {vercel.endpoints.map((ve) => (
                                  <div
                                    key={ve.providerSlug || ve.provider}
                                    class="flex flex-col gap-0.5 rounded-lg border border-[var(--border)]/70 bg-[var(--surface-2)]/60 px-2.5 py-2"
                                  >
                                    <div class="flex items-center justify-between gap-2">
                                      <span class="font-sans text-[12px] font-semibold text-[var(--fg)]">{ve.provider}</span>
                                      <span style={{ color: ((ve.uptime15mPct ?? ve.uptime1hPct) ?? 100) < 98 ? 'var(--seg-out)' : 'var(--seg-cache)' }}>
                                        15m {fmtUptime(ve.uptime15mPct)} · 1h {fmtUptime(ve.uptime1hPct)}
                                      </span>
                                    </div>
                                    <div class="flex items-center justify-between text-[11px] text-[var(--muted)]">
                                      <span>
                                        TTFT {ve.p50TtftSec !== null ? `${ve.p50TtftSec.toFixed(2)}s` : '--'}
                                        {ve.p95TtftSec !== null ? ` (P95 ${ve.p95TtftSec.toFixed(1)}s)` : ''}
                                      </span>
                                      <span>{ve.p50Tps !== null ? `${Math.round(ve.p50Tps)} t/s` : '--'}</span>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <div class="py-3 text-[12px] text-[var(--muted)]">
                                {isZh ? '暂无 Vercel AI Gateway 节点数据' : 'No Vercel AI Gateway endpoint data'}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
