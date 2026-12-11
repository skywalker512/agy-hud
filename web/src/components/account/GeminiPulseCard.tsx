import { memo } from 'preact/compat';
import { useMemo, useState } from 'preact/hooks';
import {
  classifyTtftTone,
  computeSeriesMedian,
} from '../../../../plugin/sidecars/hud_panel/lib/pulse-core.ts';
import type { Translations } from '../../i18n';
import type {
  GcpActiveIncident,
  GeminiLocalBaseline,
  GeminiModelGlobalPulse,
  GeminiPulseSnapshot,
  PulseStatusReason,
} from '../../types/telemetry';
import { fmtClock, fmtNum, fmtSec, fmtTps } from '../../utils/format';
import { GlobalTrendView, type GlobalTrendMetric } from '../calls/GlobalTrendView';
import { IconAlert, IconRefresh } from '../common/Icons';

const EMPTY_MODELS: GeminiModelGlobalPulse[] = [];
const EMPTY_INCIDENTS: GcpActiveIncident[] = [];

interface GeminiPulseCardProps {
  pulse: GeminiPulseSnapshot | undefined;
  refreshing: boolean;
  onRefresh: () => void;
  onToggleEnabled: (enabled: boolean) => void;
  t: Translations;
}

function statusDotClass(status: string): string {
  if (status === 'outage') return 'bg-hud-bad';
  if (status === 'degraded') return 'bg-hud-warn';
  if (status === 'ok') return 'bg-hud-ok';
  return 'bg-hud-muted/50';
}

function shortGeminiLabel(m: GeminiModelGlobalPulse): string {
  return m.label.replace(/^Gemini\s+/i, '');
}

function fmtUptimePct(v: number | null | undefined): string {
  if (v === null || v === undefined) return '--';
  return v >= 99.95 ? '100%' : `${v.toFixed(1)}%`;
}

function fmtStatusReason(reason: PulseStatusReason | undefined, isZh: boolean): string | null {
  if (!reason || reason === 'ok') return null;
  if (reason === 'openrouter_routing') return isZh ? 'OpenRouter 路由偏慢' : 'OpenRouter slow';
  if (reason === 'gcp_incident') return isZh ? 'GCP 故障' : 'GCP incident';
  if (reason === 'uptime_outage') return isZh ? '可用率骤降' : 'Outage';
  if (reason === 'uptime_degraded') return isZh ? '可用率波动' : 'Uptime dip';
  if (reason === 'provider_degraded') return isZh ? '线路降级' : 'Route degraded';
  if (reason === 'high_p50') return isZh ? '首字偏高' : 'High P50';
  if (reason === 'high_p90') return isZh ? '尾延迟偏高' : 'High P90';
  return null;
}

function pickFreshestLocal(local: GeminiLocalBaseline | null | undefined) {
  if (!local) return null;
  if ((local.calls30m || 0) > 0) {
    return {
      win: '30m' as const,
      calls: local.calls30m || 0,
      ttft: local.p50Ttft30mSec ?? null,
      tps: local.p50Tps30m ?? null,
      cache: local.cacheHit30mPct ?? null,
    };
  }
  if ((local.calls24h || 0) > 0) {
    return {
      win: '24h' as const,
      calls: local.calls24h || 0,
      ttft: local.p50Ttft24hSec ?? null,
      tps: local.p50Tps24h ?? null,
      cache: local.cacheHit24hPct ?? null,
    };
  }
  if (local.calls7d > 0) {
    return {
      win: '7d' as const,
      calls: local.calls7d,
      ttft: local.p50TtftSec,
      tps: local.p50Tps,
      cache: local.cacheHitPct,
    };
  }
  return null;
}

function GeminiPulseCardImpl({
  pulse,
  refreshing,
  onRefresh,
  onToggleEnabled,
  t,
}: GeminiPulseCardProps) {
  const [trendMetric, setTrendMetric] = useState<GlobalTrendMetric>('ttft');
  const [focusedFamily, setFocusedFamily] = useState<string | null>(null);
  const [focusReq, setFocusReq] = useState<{ family: string; seq: number } | null>(null);

  const isZh = t.lang === 'zh';
  const enabled = pulse ? pulse.enabled : true;
  const models = pulse?.models || EMPTY_MODELS;
  const incidents = pulse?.incidents || EMPTY_INCIDENTS;
  const overall = pulse?.overallStatus || 'unknown';
  const fetchedClock = pulse?.fetchedAtMs ? fmtClock(pulse.fetchedAtMs) : '';
  const isBusy = refreshing || Boolean(pulse?.loading);

  // Focus model for the top 3-column comparison strip (tracks clicked row, chart selection, or active model)
  const focusModel = useMemo(() => {
    if (!models.length) return null;
    if (focusedFamily) {
      const m = models.find((x) => x.family === focusedFamily);
      if (m) return m;
    }
    if (pulse?.activeFamily) {
      const m = models.find((x) => x.family === pulse.activeFamily);
      if (m) return m;
    }
    return models.find((m) => (m.local?.calls7d || 0) > 0) || models[0];
  }, [models, focusedFamily, pulse?.activeFamily]);

  const focusLocal = useMemo(() => pickFreshestLocal(focusModel?.local), [focusModel]);

  // Honest 1-line context note explaining why local TTFT may differ from global OpenRouter (<100k avg)
  const contextInsight = useMemo(() => {
    const loc = focusModel?.local;
    if (!loc || !focusLocal || focusLocal.ttft == null) return null;
    const medK = loc.medianCtxTokens != null && loc.medianCtxTokens > 0 ? loc.medianCtxTokens / 1000 : null;
    const matched = loc.matched100k?.p50TtftSec ?? null;
    if (medK != null && medK >= 95 && matched != null && matched > 0) {
      return isZh
        ? `本机中位上下文 ${Math.round(medK)}k · <100k 同量级 P50 ${fmtSec(matched)}（全量 ${fmtSec(focusLocal.ttft)}）`
        : `Local median ctx ${Math.round(medK)}k · <100k matched P50 ${fmtSec(matched)} (all ${fmtSec(focusLocal.ttft)})`;
    }
    if (medK != null && medK >= 95) {
      return isZh
        ? `本机中位上下文 ${Math.round(medK)}k（OpenRouter 全局多为短上下文，首字偏高属正常）`
        : `Local median ctx ${Math.round(medK)}k (larger than typical OpenRouter prompts)`;
    }
    return null;
  }, [focusModel?.local, focusLocal, isZh]);

  const statusBadge = !enabled
    ? { cls: 'text-hud-muted bg-hud-fill', text: t.pulseStatusOff }
    : isBusy && models.length === 0
      ? { cls: 'text-hud-accent-ink bg-tint-accent font-medium', text: isZh ? '同步中' : 'Syncing' }
      : overall === 'outage'
        ? { cls: 'text-hud-bad bg-tint-bad font-semibold', text: t.pulseStatusOutage }
        : overall === 'degraded'
          ? { cls: 'text-hud-warn bg-tint-warn font-semibold', text: t.pulseStatusDegraded }
          : overall === 'ok'
            ? { cls: 'text-hud-ok bg-hud-fill font-medium', text: t.pulseStatusOk }
            : { cls: 'text-hud-muted bg-hud-fill', text: t.pulseStatusUnknown };

  const channelNote =
    pulse?.sourceChannel === 'direct'
      ? isZh
        ? `直连 OpenRouter + Vercel + GCP · 只读${fetchedClock ? ` · ${fetchedClock}` : ''}`
        : `Direct OpenRouter + Vercel + GCP · Read-only${fetchedClock ? ` · ${fetchedClock}` : ''}`
      : t.pulseFootnote(fetchedClock);

  return (
    <section id="gemini-pulse-card" className="hud-card">
      <div className="card-head flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="card-k truncate">{t.pulseTitle}</span>
          <span className={`inline-flex items-center gap-1 px-1.5 py-[0.5px] rounded-full font-hud text-[9.5px] whitespace-nowrap ${statusBadge.cls}`}>
            <span className={`w-1.5 h-1.5 rounded-full ${isBusy ? 'bg-hud-accent animate-pulse' : enabled ? statusDotClass(overall) : 'bg-hud-muted/40'}`} />
            <span>{statusBadge.text}</span>
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {enabled && (
            <button
              type="button"
              className="collapse-btn"
              aria-label={isZh ? '刷新 Gemini 大盘' : 'Refresh Gemini Pulse'}
              disabled={isBusy}
              data-tip={t.pulseRefreshTip(fetchedClock)}
              onClick={onRefresh}
            >
              <IconRefresh size={11} className={isBusy ? 'animate-spin' : ''} />
            </button>
          )}
        </div>
      </div>

      <div className="mt-2.5 flex flex-col gap-2 min-w-0">
        {!enabled ? (
          <div className="l2-well px-2.5 py-2 flex items-center justify-between gap-2 text-[10.5px] font-hud text-hud-muted leading-[1.4]">
            <span className="min-w-0">{t.pulseDisabledNote}</span>
            <button
              type="button"
              className="hud-btn !py-[2px] !px-2 !text-[10px] shrink-0"
              onClick={() => onToggleEnabled(true)}
            >
              {isZh ? '重新开启' : 'Enable'}
            </button>
          </div>
        ) : (
          <>
            {isBusy && models.length > 0 && (
              <div className="flex items-center gap-1.5 px-2 py-1 rounded-md bg-tint-accent text-[9.5px] font-hud text-hud-accent-ink">
                <IconRefresh size={10} className="animate-spin shrink-0" />
                <span>{isZh ? '正在同步 OpenRouter + Vercel 双源数据…' : 'Syncing OpenRouter + Vercel stats…'}</span>
              </div>
            )}

            {pulse?.error && models.length > 0 && !isBusy && (
              <div className="flex items-center gap-1.5 px-2 py-1 rounded-md bg-tint-warn text-[9.5px] font-hud text-hud-warn">
                <IconAlert size={11} className="shrink-0" />
                <span className="truncate">{t.pulseErrorNote(pulse.error)}</span>
              </div>
            )}

            {incidents.length > 0 && (
              <div className="l2-well px-2.5 py-1.5 flex items-start gap-1.5 text-[10px] font-hud text-hud-warn border border-hud-warn/25">
                <IconAlert size={12} className="shrink-0 mt-[1px]" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="font-semibold text-hud-fg truncate">
                      {incidents[0].service} · {incidents[0].severity.toUpperCase()}
                    </span>
                    {incidents.length > 1 && (
                      <span className="font-hud-mono text-[9px] text-hud-warn shrink-0">+{incidents.length - 1}</span>
                    )}
                  </div>
                  <div className="text-hud-muted leading-[1.35] break-words">
                    {incidents[0].url ? (
                      <a
                        href={incidents[0].url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-hud-muted hover:text-hud-fg underline decoration-hud-hairline"
                      >
                        {incidents[0].summary}
                      </a>
                    ) : (
                      incidents[0].summary
                    )}
                  </div>
                </div>
              </div>
            )}

            {models.length === 0 ? (
              <div className="l2-well px-2.5 py-2 flex items-center gap-2 text-[10.5px] font-hud text-hud-muted">
                {isBusy && <IconRefresh size={11} className="animate-spin shrink-0 text-hud-accent-ink" />}
                <span>{pulse?.error ? t.pulseErrorNote(pulse.error) : t.pulseLoading}</span>
              </div>
            ) : (
              <>
                {/* 1. Focused model 3-column Mine vs OpenRouter vs Vercel strip + honest context note */}
                {focusModel && (
                  <div className="l2-well px-2.5 py-2 flex flex-col gap-1.5 min-w-0">
                    <div className="flex items-center justify-between gap-2 text-[10px]">
                      <span className="font-hud font-semibold text-hud-fg truncate">
                        {focusModel.label}
                      </span>
                      <span className="font-hud-mono text-[9px] text-hud-muted shrink-0">
                        {isZh ? '首字 TTFT 对照' : 'TTFT Comparison'}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5 font-hud-mono tabular-nums">
                      <div className="rounded-md bg-hud-card px-2 py-1.5 min-w-0">
                        <div className="font-hud text-[9px] text-hud-muted truncate">
                          {focusLocal
                            ? isZh ? `本机 ${focusLocal.win} (${focusLocal.calls})` : `Mine ${focusLocal.win} (${focusLocal.calls})`
                            : isZh ? '本机' : 'Mine'}
                        </div>
                        <div className="mt-0.5 text-[12px] font-bold text-hud-fg truncate">
                          {focusLocal?.ttft != null ? fmtSec(focusLocal.ttft) : '--'}
                        </div>
                        <div className="text-[9px] text-hud-muted truncate">
                          {focusLocal?.tps != null ? `${fmtTps(focusLocal.tps)} t/s` : '--'}
                        </div>
                      </div>

                      <div className="rounded-md bg-hud-card px-2 py-1.5 min-w-0">
                        <div className="font-hud text-[9px] text-hud-muted truncate">OpenRouter 30m</div>
                        <div className="mt-0.5 text-[12px] font-bold text-hud-fg truncate">
                          {focusModel.p50TtftSec !== null ? fmtSec(focusModel.p50TtftSec) : '--'}
                        </div>
                        <div className="text-[9px] text-hud-muted truncate">
                          {focusModel.p50Tps !== null ? `${fmtTps(focusModel.p50Tps)} t/s` : '--'}
                        </div>
                      </div>

                      <div className="rounded-md bg-hud-card px-2 py-1.5 min-w-0">
                        <div className="font-hud text-[9px] text-hud-muted truncate">
                          {isZh ? 'Vercel 1h桶' : 'Vercel 1h'}
                        </div>
                        <div className="mt-0.5 text-[12px] font-bold text-hud-fg truncate">
                          {focusModel.sources?.vercel?.p50TtftSec != null
                            ? fmtSec(focusModel.sources.vercel.p50TtftSec)
                            : '--'}
                        </div>
                        <div className="text-[9px] text-hud-muted truncate">
                          {(focusModel.sources?.vercel?.uptime15mPct ?? focusModel.sources?.vercel?.uptime1hPct) != null
                            ? `${isZh ? '15m可用' : '15m Up'} ${fmtUptimePct(focusModel.sources?.vercel?.uptime15mPct ?? focusModel.sources?.vercel?.uptime1hPct)}`
                            : '--'}
                        </div>
                      </div>
                    </div>
                    {contextInsight && (
                      <div className="font-hud text-[9.5px] text-hud-muted leading-[1.35] truncate" data-tip={contextInsight}>
                        {contextInsight}
                      </div>
                    )}
                  </div>
                )}

                {/* 2. Immediate Live Dual-Source + Local Trend Chart (zero sub-tab click required) */}
                <GlobalTrendView
                  geminiPulse={pulse}
                  metric={trendMetric}
                  onSelectMetric={setTrendMetric}
                  focusReq={focusReq}
                  onFocusFamilyChange={setFocusedFamily}
                  lang={t.lang}
                />

                {/* 3. 5-Model Dual-Source Overview Table (click any row to solo it on the chart above) */}
                <div className="l2-well px-2 py-1.5 flex flex-col gap-1 min-w-0">
                  <div className="pulse-overview-grid grid grid-cols-[minmax(0,1.45fr)_44px_40px_36px_40px] items-center gap-1 px-1 pb-1 border-b border-hud-hairline font-hud text-[9px] font-semibold uppercase tracking-[0.03em] text-hud-muted">
                    <span>{t.pulseColModel}</span>
                    <span className="text-right">TTFT</span>
                    <span className="text-right">TPS</span>
                    <span className="text-right pulse-col-hide-xs">{t.pulseColCache}</span>
                    <span className="text-right">{t.pulseColUp}</span>
                  </div>

                  {models.map((m) => {
                    const isFocused = focusModel?.family === m.family;
                    const ttftStr = m.p50TtftSec !== null ? fmtSec(m.p50TtftSec) : '--';
                    const tpsStr = m.p50Tps !== null ? fmtTps(m.p50Tps) : '--';
                    const cacheStr = m.cacheHitPct !== null ? `${Math.round(m.cacheHitPct)}%` : '--';
                    const upStr = fmtUptimePct(m.uptime30mPct);
                    const vercel = m.sources?.vercel ?? null;
                    const reasonText = fmtStatusReason(m.statusReason, isZh);

                    // Relative-to-7d-baseline TTFT severity (so thinking models aren't falsely painted yellow)
                    const tone = classifyTtftTone(m.p50TtftSec, computeSeriesMedian(m.series?.ttft7d));
                    const ttftCls =
                      tone === 'bad'
                        ? 'text-hud-bad font-semibold'
                        : tone === 'warn'
                          ? 'text-hud-warn font-medium'
                          : 'text-hud-fg';
                    const upCls =
                      m.uptime30mPct !== null && m.uptime30mPct < 90
                        ? 'text-hud-bad font-semibold'
                        : m.uptime30mPct !== null && m.uptime30mPct < 99
                          ? 'text-hud-warn font-medium'
                          : 'text-hud-ok';

                    const loc = pickFreshestLocal(m.local);
                    const localLine = loc
                      ? isZh
                        ? `你的本机 ${loc.win}（${loc.calls} 次）：首字 ${loc.ttft !== null ? fmtSec(loc.ttft) : '--'} · 速度 ${loc.tps !== null ? fmtTps(loc.tps) : '--'}`
                        : `Your ${loc.win} local (${loc.calls} calls): TTFT ${loc.ttft !== null ? fmtSec(loc.ttft) : '--'} · TPS ${loc.tps !== null ? fmtTps(loc.tps) : '--'}`
                      : t.pulseRowNoLocal;

                    const vercelUp = vercel?.uptime15mPct ?? vercel?.uptime1hPct ?? null;
                    const vercelTipLine =
                      vercel && (vercel.p50TtftSec !== null || vercelUp !== null)
                        ? `\nVercel AI (${vercel.primaryProvider || 'Vertex'} · 1h桶首字 / 15m可用): TTFT ${vercel.p50TtftSec !== null ? fmtSec(vercel.p50TtftSec) : '--'} · Up ${fmtUptimePct(vercelUp)}`
                        : '';

                    const rowTip = `${t.pulseRowTip({
                      label: m.label,
                      provider: m.primaryProvider || 'Google',
                      req30m: m.requestCount30m > 0 ? fmtNum(m.requestCount30m, t.lang) : '--',
                      p50Ttft: ttftStr,
                      p90Ttft: m.p90TtftSec !== null ? fmtSec(m.p90TtftSec) : '--',
                      p50Tps: tpsStr,
                      cachePct: m.cacheHitPct !== null ? `${m.cacheHitPct.toFixed(1)}%` : '--',
                      uptimePct: upStr,
                      degraded: m.degradedProviders.join(', '),
                      localLine,
                    })}${vercelTipLine}\n${isZh ? '点击在上方折线中独显该模型' : 'Click to focus this model on the chart above'}`;

                    const selectRowModel = () => {
                      setFocusedFamily(m.family);
                      setFocusReq((prev) => ({ family: m.family, seq: (prev?.seq || 0) + 1 }));
                    };

                    return (
                      <div
                        key={m.family}
                        role="button"
                        tabIndex={0}
                        className={`px-1 py-[3.5px] rounded cursor-pointer transition-colors hover:bg-hud-fill/75${
                          isFocused ? ' bg-hud-fill/85' : ''
                        }`}
                        data-tip={rowTip}
                        onClick={selectRowModel}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            selectRowModel();
                          }
                        }}
                      >
                        <div className="pulse-overview-grid grid grid-cols-[minmax(0,1.45fr)_44px_40px_36px_40px] items-center gap-1 font-hud-mono text-[10px] tabular-nums">
                          <div className="flex items-center gap-1 min-w-0 font-hud text-[10.5px]">
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass(m.status)}`} />
                            <span className={`truncate ${isFocused ? 'font-semibold text-hud-fg' : 'text-hud-fg/90'}`}>
                              {shortGeminiLabel(m)}
                            </span>
                            {reasonText && (
                              <span
                                className={`px-1 py-[0.5px] rounded font-hud text-[8.5px] font-medium shrink-0 ${
                                  m.status === 'outage'
                                    ? 'text-hud-bad bg-tint-bad'
                                    : m.status === 'degraded'
                                      ? 'text-hud-warn bg-tint-warn'
                                      : 'text-hud-muted bg-hud-fill'
                                }`}
                              >
                                {reasonText}
                              </span>
                            )}
                          </div>
                          <span className={`text-right ${ttftCls}`}>{ttftStr}</span>
                          <span className="text-right text-hud-fg/90">{tpsStr}</span>
                          <span className="text-right text-hud-muted pulse-col-hide-xs">{cacheStr}</span>
                          <span className={`text-right ${upCls}`}>{upStr}</span>
                        </div>
                        {vercel && (vercel.p50TtftSec !== null || vercelUp !== null) && (
                          <div className="pulse-overview-grid grid grid-cols-[minmax(0,1.45fr)_44px_40px_36px_40px] items-center gap-1 pl-2.5 pt-[1px] font-hud-mono text-[8.5px] text-hud-muted/85 tabular-nums">
                            <span className="truncate font-hud">{isZh ? 'Vercel 1h桶/15m' : 'Vercel 1h/15m'}</span>
                            <span className="text-right">
                              {vercel.p50TtftSec !== null ? fmtSec(vercel.p50TtftSec) : '--'}
                            </span>
                            <span className="text-right">--</span>
                            <span className="text-right pulse-col-hide-xs">--</span>
                            <span className="text-right">{fmtUptimePct(vercelUp)}</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            <div className="flex items-center justify-between gap-2 text-[9.5px] font-hud text-hud-muted leading-[1.35]">
              <span className="min-w-0 truncate">{channelNote}</span>
              <button
                type="button"
                onClick={() => onToggleEnabled(false)}
                data-tip={isZh ? '暂停大盘外部联网探测（随时可重新开启）' : 'Pause external Pulse polling (re-enable anytime)'}
                className="shrink-0 text-[9px] text-hud-muted/80 hover:text-hud-fg underline decoration-hud-hairline cursor-pointer"
              >
                {isZh ? '暂停联网' : 'Pause'}
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

export const GeminiPulseCard = memo(GeminiPulseCardImpl);
