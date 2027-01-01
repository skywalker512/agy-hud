/**
 * AGY-HUD sidecar telemetry server.
 * Serves the Preact + Tailwind compiled bundle from ./ui/ and exposes read-only
 * SQLite + Language Server telemetry over HTTP via sidecar_sdk.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, watch } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  QUOTA_TTL_MS,
  UUID_RE,
  clipLiveStreamText,
  clipText,
  mergeIntervalDurationSec,
  resolveAllAppDataDirs,
  resolveAppDataDir,
  resolveTranscriptPaths,
  statSafe,
  warmProcessAppDataDiscovery,
} from './lib/constants.ts';
import {
  computeCallCost,
  getPricingVectorSig,
  resolveModelPricing,
} from './lib/pricing.ts';
import {
  classifyApiError,
  isCompactPromptText,
  iterFields,
  parseAnnotationPbtxt,
  parseApiErrorStepPayload,
  parseContextBreakdown,
  parseGenRow,
  parseParentReference,
  parsePlannerPayload,
  parseStepMetadata,
  parseUserPromptPayload,
  readDurationSec,
  readVarint,
  unescapePbtxtString,
} from './lib/protobuf.ts';
import {
  ensureLsModelCatalogWarm,
  extractLiveStepFromTrajectory,
  fetchLiveActiveStep,
  getCascadeSummariesCached,
  getLsModelCatalogVersion,
  getUserStatusCached,
  isCascadeStatusActive,
  isCompactUserInputLs,
  isLoopbackHost,
  normalizeLsBaseUrl,
  quotaCache,
  resolveLiveFallbackStep,
  resolveLsGeneratorModel,
  schedulePostCallQuotaSample,
} from './lib/ls-client.ts';
import { evaluateHudAdvisories } from './lib/advisories.ts';
import { buildContextTaxAudit, getContextTaxWarmSeq } from './lib/context-tax.ts';
import {
  collectRuntimeSnapshot,
  formatRuntimeMarkdown,
  triggerNetworkDiagnostics,
} from './lib/runtime/index.ts';
import { computeHeadroomFromInvocations } from './lib/statusline/format.ts';
import {
  createEmptyTelemetry,
  getTelemetryCached,
  listConversations,
  readTelemetry,
  toLightTelemetryPayload,
} from './lib/telemetry.ts';
import {
  buildAccountHistory,
  buildSessionInfo,
  conversationEffectiveMs,
  getBgSummaryWarmSeq,
  getConversationGraph,
  getConversationSwarmMeta,
  pickTargetConversation,
  summarizeConversationDb,
} from './lib/graph.ts';
import {
  buildSwarmOverview,
  clearSwarmCache,
  deriveSwarmMemberState,
  getSwarmCacheStats,
  loadSwarmIndex,
  parseBoardJsonl,
  parseSwarmDirectory,
} from './lib/swarm.ts';
import {
  attachGraphQuotaSummaries,
  attachQuotaBudgetEstimates,
  attachTelemetryQuotaPredictions,
  computeSummaryQuotaUsage,
} from './lib/quota-budget.ts';
import {
  computeBaseReferenceUSD,
  ingestQuotaObservation,
  predictCallQuota,
  reconcilePoolSamplesPricing,
  solvePoolFitModel,
} from './lib/quota-fitter.ts';
import {
  buildCacheTtlOverview,
  buildCacheTtlStats,
  evalCacheSurvival,
  fitCacheSurvivalModel,
  getCacheTtlPrior,
  solveTimeForSurvival,
} from './lib/cache-ttl.ts';
import {
  buildGlobalCallsReport,
  formatGlobalCallsMarkdown,
  parseGlobalCallsWindow,
} from './lib/global-calls.ts';
import {
  buildGeminiPulseSnapshot,
  getGeminiPulseVersion,
  refreshGeminiPulse,
  setGeminiPulseEnabled,
} from './lib/gemini-pulse.ts';
import { detectLocale } from './lib/locale.ts';
import {
  applySelfUpdate,
  AUTO_UPDATE_POLL_INTERVAL_MS,
  AUTO_UPDATE_STARTUP_DELAY_MS,
  checkForUpdates,
  maybeRunSilentAutoUpdate,
  setAutoUpdateEnabled,
} from './lib/updater.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const UI_DIR = join(__dirname, 'ui');
const BOOT_ID = `${process.pid}-${Date.now()}`;

const STATIC_ASSETS = {
  '/styles.css': [join(UI_DIR, 'styles.css'), 'text/css; charset=utf-8'],
  '/app.js': [join(UI_DIR, 'app.js'), 'application/javascript; charset=utf-8'],
};
const WATCHED_ASSETS = ['index.html', 'styles.css', 'app.js'];
const ASSET_SETTLE_MS = 250;
const assetMemCache = new Map<string, { sig: string; content: string }>();
let lastCompleteAssetKey = '';

function readUiAsset(filePath: string, fallback = '') {
  const st = statSafe(filePath);
  const sig = st.size > 0 ? `${st.mtimeMs}:${st.size}` : '';
  const cached = assetMemCache.get(filePath);
  if (cached && sig && cached.sig === sig) {
    return cached.content;
  }
  try {
    const content = readFileSync(filePath, 'utf-8');
    if (content && content.length > 0) {
      assetMemCache.set(filePath, { sig, content });
      return content;
    }
  } catch {
    /* transient read error during rebuild; fall back to cached copy */
  }
  return cached?.content ?? fallback;
}

function getAssetKey() {
  const stats = WATCHED_ASSETS.map((name) => statSafe(join(UI_DIR, name)));
  if (stats.every((s) => s.size > 0)) {
    const candidate = stats.map((s) => `${s.mtimeMs}:${s.size}`).join('|');
    if (!lastCompleteAssetKey || candidate === lastCompleteAssetKey) {
      lastCompleteAssetKey = candidate;
    } else {
      const newestMtimeMs = Math.max(...stats.map((s) => s.mtimeMs));
      if (Date.now() - newestMtimeMs >= ASSET_SETTLE_MS) {
        lastCompleteAssetKey = candidate;
      }
    }
  }
  return lastCompleteAssetKey;
}

function renderIndexHtml(indexHtmlPath: string) {
  const raw = readUiAsset(indexHtmlPath);
  const key = getAssetKey() || BOOT_ID;
  const v = encodeURIComponent(key);
  return raw
    .replace(/href="\/styles\.css(?:\?[^"]*)?"/, `href="/styles.css?v=${v}"`)
    .replace(/src="\/app\.js(?:\?[^"]*)?"/, `src="/app.js?v=${v}"`);
}

function startSelfWatch() {
  if (!process.env.ANTIGRAVITY_SIDECAR_WEB_PORT) return;
  try {
    const realDir = dirname(realpathSync(__filename));
    const libDir = join(realDir, 'lib');
    const rootFiles = ['server.ts', 'pricing.json'];

    const collectTsFiles = (dir: string, relPrefix: string, dirsOut: string[]): string[] => {
      const out: string[] = [];
      if (!existsSync(dir)) return out;
      dirsOut.push(dir);
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, ent.name);
        if (ent.isDirectory()) {
          out.push(...collectTsFiles(full, `${relPrefix}${ent.name}/`, dirsOut));
        } else if (ent.isFile() && ent.name.endsWith('.ts')) {
          out.push(`${relPrefix}${ent.name}`);
        }
      }
      return out;
    };

    const watchDirs: string[] = [];
    const snapshotSig = () => {
      const parts = rootFiles.map((n) => {
        const s = statSafe(join(realDir, n));
        return `${n}:${s.mtimeMs}:${s.size}`;
      });
      const dirs: string[] = [];
      const libFiles = collectTsFiles(libDir, 'lib/', dirs).sort();
      for (const lf of libFiles) {
        const s = statSafe(join(realDir, lf));
        parts.push(`${lf}:${s.mtimeMs}:${s.size}`);
      }
      if (watchDirs.length === 0) watchDirs.push(...dirs);
      return parts.join('|');
    };

    const bootSig = snapshotSig();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const triggerRestartCheck = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const serverStat = statSafe(join(realDir, 'server.ts'));
        if (serverStat.size > 100 && snapshotSig() !== bootSig) {
          process.exit(0);
        }
      }, 350);
    };

    const rootWatcher = watch(realDir, (_evt, filename) => {
      if (filename && !rootFiles.includes(String(filename))) return;
      triggerRestartCheck();
    });
    rootWatcher.unref?.();

    for (const d of watchDirs) {
      try {
        const w = watch(d, (_evt, filename) => {
          if (filename && !String(filename).endsWith('.ts')) return;
          triggerRestartCheck();
        });
        w.unref?.();
      } catch {
        /* ignore individual dir watch failure */
      }
    }
  } catch {
    /* ignore watch failures */
  }
}

function sanitizePublicAccountQuota<T extends Record<string, any> | null | undefined>(q: T): T {
  if (!q || typeof q !== 'object') return q;
  if (!('email' in q) && !('name' in q)) return q;
  const { email: _email, name: _name, ...rest } = q;
  return rest as T;
}

let lastAutoTargetId = '';

async function startServer() {
  const { Response, SidecarApp } = await import('sidecar_sdk');
  const appDataDir = resolveAppDataDir();
  const app = new SidecarApp();

  warmProcessAppDataDiscovery();

  const NO_STORE_HEADERS = {
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    Pragma: 'no-cache',
  };
  const IMMUTABLE_ASSET_HEADERS = {
    'Cache-Control': 'public, max-age=31536000, immutable',
  };

  const indexHtmlPath = join(UI_DIR, 'index.html');
  readUiAsset(indexHtmlPath);
  for (const [filePath] of Object.values(STATIC_ASSETS)) {
    readUiAsset(filePath);
  }

  app.page(
    '/',
    () => new Response(renderIndexHtml(indexHtmlPath), {
      contentType: 'text/html; charset=utf-8',
      headers: NO_STORE_HEADERS,
    }),
  );

  for (const [route, [filePath, contentType]] of Object.entries(STATIC_ASSETS)) {
    app.api(
      route,
      (data) => new Response(readUiAsset(filePath), {
        contentType,
        headers: data?.v ? IMMUTABLE_ASSET_HEADERS : NO_STORE_HEADERS,
      }),
      'GET',
    );
  }

  app.api('/api/stats', async (data) => {
    const mode = data.mode === 'latest' ? 'latest' : 'auto';
    // Never fall back to startup app.config.conversationId: the sidecar process is shared across conversations.
    const explicitConvId = typeof data.conversationId === 'string' && UUID_RE.test(data.conversationId)
      ? data.conversationId
      : '';
    const paneEmpty = mode === 'auto' && !explicitConvId && data.paneEmpty === '1';
    const assetKey = getAssetKey();

    // Kick off independent LS RPCs immediately so they overlap with local SQLite reads instead of serializing.
    const forceQuota = data.refreshQuota === '1';
    const includeQuota = data.includeQuota !== '0';
    const checkAccount = data.checkAccount === '1';
    const quotaPromise = (forceQuota || includeQuota)
      ? getUserStatusCached(
          quotaCache.fetchedAtMs === 0 || forceQuota,
          forceQuota,
          {
            ...(checkAccount ? { probeAccountSwitch: true, probeCooldownMs: 15_000 } : {}),
            ...(!forceQuota && quotaCache.fetchedAtMs === 0 ? { coldWaitMs: 250 } : {}),
          },
        )
      : Promise.resolve().then(() => {
          ensureLsModelCatalogWarm();
          return quotaCache.fetchedAtMs > 0
            ? quotaCache.data
            : { available: false, deferred: true, reason: 'deferred', ttlMs: QUOTA_TTL_MS };
        });
    const lsSummariesPromise = !paneEmpty
      ? getCascadeSummariesCached(600)
      : Promise.resolve(undefined);

    const appDataRoots = resolveAllAppDataDirs(appDataDir);
    let conversations = listConversations(appDataRoots);
    if (explicitConvId && !conversations.some((c) => c.id === explicitConvId)) {
      // Bypass short directory cache so a freshly created conversation DB is picked up immediately.
      conversations = listConversations(appDataRoots, '', 0);
    }

    const prebuiltGraph = conversations.length
      ? getConversationGraph(conversations, { requiredConvId: explicitConvId, appDataRoots })
      : null;

    const [accountQuota, lsSummaries] = await Promise.all([quotaPromise, lsSummariesPromise]);

    if (!conversations.length && !explicitConvId && !paneEmpty) {
      return { found: false, bootId: BOOT_ID, assetKey, conversations: [], accountQuota: sanitizePublicAccountQuota(accountQuota), serverTimeMs: Date.now() };
    }

    const graph = prebuiltGraph || getConversationGraph(conversations, { requiredConvId: explicitConvId, appDataRoots });

    const target = paneEmpty
      ? null
      : pickTargetConversation({
          mode,
          explicitConvId,
          conversations,
          graph,
          lsSummaries,
          prevAutoTargetId: lastAutoTargetId,
        });
    const isPendingSession = paneEmpty || Boolean(mode === 'auto' && explicitConvId && !target);
    if (!target && !isPendingSession) {
      return { found: false, bootId: BOOT_ID, assetKey, conversations: [], accountQuota: sanitizePublicAccountQuota(accountQuota), serverTimeMs: Date.now() };
    }
    const targetId = target ? target.id : explicitConvId;
    if (!explicitConvId && !paneEmpty && target?.id) {
      lastAutoTargetId = target.id;
    }

    const liveOverlay = targetId
      ? await fetchLiveActiveStep(targetId, lsSummaries ?? undefined)
      : null;
    const anyLsActive = Boolean(
      lsSummaries && Object.values(lsSummaries).some((s: any) => isCascadeStatusActive(s?.status)),
    );
    const hasInFlight = Boolean(liveOverlay?.liveStep || graph.inFlightCount > 0 || anyLsActive);
    if (hasInFlight && !(graph.inFlightCount > 0)) {
      graph.inFlightCount = 1;
    }
    const sessionInfoFull = buildSessionInfo(targetId, graph, lsSummaries);
    const { childKeys, swarmSig, ...sessionInfo } = sessionInfoFull;
    const accountHistory = buildAccountHistory(graph);
    if (!graph.indexing && accountHistory.totalCalls > 0) {
      schedulePostCallQuotaSample(
        `${accountHistory.totalCalls}:${accountHistory.totalCostUSD.toFixed(5)}`,
        4000,
        15_000,
        { isIdle: !hasInFlight },
      );
    }

    const nowMs = Date.now();
    const sortedRecent = [...conversations].slice(0, 25).sort((a, b) => {
      const effB = conversationEffectiveMs(b, graph, lsSummaries, nowMs);
      const effA = conversationEffectiveMs(a, graph, lsSummaries, nowMs);
      return (effB - effA) || (b.updatedMs - a.updatedMs);
    });
    const recentList = sortedRecent.slice(0, 15).map((c) => {
      const s = graph.byId.get(c.id);
      const link = graph.parentLinks.get(c.id);
      const kind = link
        ? link.kind
        : (s?.trajectoryType === 22
            ? 'side_question'
            : s?.forkOrigin === 'promoted_side'
              ? 'promoted'
              : s?.forkOrigin === 'fork'
                ? 'fork'
                : 'main');
      const effMs = conversationEffectiveMs(c, graph, lsSummaries, nowMs);
      const swarmMeta = getConversationSwarmMeta(c.id, graph);
      return {
        id: c.id,
        updatedMs: effMs || c.updatedMs,
        title: graph.sqTitleOverrides.get(c.id) || s?.title || '',
        kind,
        source: s?.source || c.source || 'app',
        parentId: link?.parentId || '',
        childCount: (graph.childrenByParent.get(c.id) || []).length,
        costUSD: s?.costUSD || 0,
        ...(swarmMeta ? { swarmRosterName: swarmMeta.swarmRosterName, swarmState: swarmMeta.swarmState } : {}),
      };
    });

    const cachedTargetTel = target ? getTelemetryCached(target, conversations).telemetry : null;
    const cachedTrailingRetry = cachedTargetTel?.trailingRetry || null;
    const isCachedTrailingRetryFresh = Boolean(
      cachedTrailingRetry
      && cachedTrailingRetry.lastAttemptAtMs > 0
      && nowMs - cachedTrailingRetry.lastAttemptAtMs <= 180_000,
    );
    let resolvedFallback: { step: any; promotedKind: 'none' | 'manual_compact' | 'auto_compact' } | null = null;
    if (liveOverlay?.liveStep?.syntheticFallback && cachedTargetTel) {
      if (cachedTargetTel.pendingCompact || !isCachedTrailingRetryFresh) {
        try {
          resolvedFallback = resolveLiveFallbackStep(liveOverlay.liveStep, cachedTargetTel, nowMs);
        } catch {
          resolvedFallback = null;
        }
      }
    }
    const histSig = `${accountHistory.totalCalls}:${accountHistory.totalCostUSD.toFixed(5)}:${getBgSummaryWarmSeq()}:${getContextTaxWarmSeq()}`;
    const liveSig = liveOverlay?.sig
      ? `${liveOverlay.sig}${resolvedFallback && resolvedFallback.promotedKind !== 'none' ? `:${resolvedFallback.promotedKind}` : ''}`
      : '';
    const quotaSig = accountQuota?.deferred
      ? `${quotaCache.updatedSeq}:d`
      : `${quotaCache.updatedSeq}:${quotaCache.fetchedAtMs}`;
    const targetKeyPart = target
      ? `${target.key}|${target.annoKey}`
      : `pending:${paneEmpty ? 'empty' : 'conv'}`;
    const retryFreshFlag = cachedTargetTel?.trailingRetry
      && cachedTargetTel.trailingRetry.lastAttemptAtMs > 0
      && (nowMs - cachedTargetTel.trailingRetry.lastAttemptAtMs) <= 120_000
      ? `r1:${cachedTargetTel.trailingRetry.stepIdx}:${cachedTargetTel.trailingRetry.attemptCount}`
      : 'r0';
    const mediaSig = cachedTargetTel?.mediaPayload?.totalFiles
      ? `m${cachedTargetTel.mediaPayload.totalFiles}:${cachedTargetTel.mediaPayload.totalBytes}`
      : 'm0';
    const etag = `${mode}|${targetId}|${targetKeyPart}|${childKeys}|${swarmSig || graph.swarmIndex?.sig || ''}|${recentList[0]?.id || ''}|${quotaSig}|${histSig}|${liveSig}|${retryFreshFlag}|${mediaSig}|${getLsModelCatalogVersion()}|${getGeminiPulseVersion()}`;
    if (data.etag && data.etag === etag) {
      return { unchanged: true, etag, bootId: BOOT_ID, assetKey, serverTimeMs: Date.now() };
    }

    const paths = targetId
      ? resolveTranscriptPaths(target?.appDataDir || appDataDir, targetId, appDataRoots)
      : { jsonlPath: '', jsonlFullPath: '', jsonlExists: false, jsonlFullExists: false };
    try {
      const telemetry: any = cachedTargetTel
        ? toLightTelemetryPayload(cachedTargetTel)
        : createEmptyTelemetry();
      const trailingRetry = telemetry.trailingRetry || null;
      const isTrailingRetryFresh = Boolean(
        trailingRetry
        && trailingRetry.lastAttemptAtMs > 0
        && nowMs - trailingRetry.lastAttemptAtMs <= 180_000,
      );
      if (liveOverlay?.liveStep) {
        let lsStep = liveOverlay.liveStep;
        if (lsStep.syntheticFallback && resolvedFallback && resolvedFallback.promotedKind === 'manual_compact') {
          lsStep = resolvedFallback.step;
        } else if (lsStep.syntheticFallback && isTrailingRetryFresh && trailingRetry) {
          lsStep = {
            ...lsStep,
            idx: trailingRetry.stepIdx,
            stepType: 17,
            status: 2,
            statusName: 'RETRYING',
            createdAtMs: trailingRetry.lastAttemptAtMs || lsStep.createdAtMs,
            streamStartMs: 0,
            retryAttempt: trailingRetry.attemptCount,
            retryError: trailingRetry.error,
            retrySummary: trailingRetry.summary,
            retryCategory: trailingRetry.category,
            retryHttpStatus: trailingRetry.httpStatus,
            firstRetryAtMs: trailingRetry.firstAttemptAtMs || trailingRetry.lastAttemptAtMs,
            syntheticFallback: false,
          };
        } else if (lsStep.syntheticFallback) {
          lsStep = resolvedFallback
            ? resolvedFallback.step
            : resolveLiveFallbackStep(lsStep, telemetry, nowMs).step;
        } else if (
          lsStep.stepType === 15
          && !lsStep.retryAttempt
          && isTrailingRetryFresh
          && trailingRetry
          && lsStep.idx >= trailingRetry.stepIdx
        ) {
          lsStep = {
            ...lsStep,
            retryAttempt: trailingRetry.attemptCount,
            retryError: trailingRetry.error,
            retrySummary: trailingRetry.summary,
            retryCategory: trailingRetry.category,
            retryHttpStatus: trailingRetry.httpStatus,
            firstRetryAtMs: trailingRetry.firstAttemptAtMs || trailingRetry.lastAttemptAtMs,
          };
        }
        const latestTurn = telemetry.turns?.length ? telemetry.turns[telemetry.turns.length - 1] : null;
        const fallbackModel = telemetry.currentModel || telemetry.latest || null;
        const resolvedModel = (lsStep.modelDisplay || lsStep.model)
          ? lsStep
          : {
              model: fallbackModel?.model || trailingRetry?.model || '',
              modelId: fallbackModel?.modelId || trailingRetry?.modelId || '',
              modelDisplay: fallbackModel?.modelDisplay || trailingRetry?.modelDisplay || '',
            };
        const lsRetry = lsStep.stepType === 15 ? lsStep.retryInfo || null : null;
        const dbRetry = lsStep.stepType === 15 ? telemetry.activeRetry || null : null;
        let mergedRetry = lsRetry || dbRetry || null;
        if (lsRetry && dbRetry) {
          const preferDb = dbRetry.blockedCount > lsRetry.blockedCount
            || (dbRetry.blockedCount === lsRetry.blockedCount && dbRetry.lastBlockedAtMs >= lsRetry.lastBlockedAtMs);
          const primary = preferDb ? dbRetry : lsRetry;
          const secondary = preferDb ? lsRetry : dbRetry;
          mergedRetry = {
            ...primary,
            retriesRemaining: primary.retriesRemaining ?? secondary.retriesRemaining ?? null,
            maxRetries: primary.maxRetries ?? secondary.maxRetries ?? null,
            firstBlockedAtMs: (dbRetry.firstBlockedAtMs && lsRetry.firstBlockedAtMs)
              ? Math.min(dbRetry.firstBlockedAtMs, lsRetry.firstBlockedAtMs)
              : (primary.firstBlockedAtMs || secondary.firstBlockedAtMs || 0),
            wastedSec: Math.max(primary.wastedSec || 0, secondary.wastedSec || 0),
            wastedCostUSD: Math.max(primary.wastedCostUSD || 0, secondary.wastedCostUSD || 0),
            message: primary.message || secondary.message || '',
            shortMessage: primary.shortMessage || secondary.shortMessage || '',
          };
        }
        telemetry.activeStep = {
          ...lsStep,
          ...(mergedRetry ? { retryInfo: mergedRetry } : {}),
          turnIndex: latestTurn?.turnIndex || null,
          model: resolvedModel.model,
          modelId: resolvedModel.modelId,
          modelDisplay: resolvedModel.modelDisplay,
        };
        if (resolvedModel.modelDisplay || resolvedModel.model) {
          telemetry.currentModel = {
            model: resolvedModel.model,
            modelId: resolvedModel.modelId,
            modelDisplay: resolvedModel.modelDisplay,
            isActive: true,
            stepType: lsStep.stepType,
            toolName: lsStep.toolName,
            statusName: lsStep.statusName,
          };
        }
      } else if (liveOverlay?.available) {
        telemetry.activeStep = null;
        if (telemetry.currentModel?.isActive) {
          telemetry.currentModel = telemetry.latest
            ? {
                model: telemetry.latest.model,
                modelId: telemetry.latest.modelId,
                modelDisplay: telemetry.latest.modelDisplay,
                isActive: false,
                stepType: null,
                toolName: '',
              }
            : null;
        }
      } else if (
        !telemetry.activeStep
        && trailingRetry
        && trailingRetry.lastAttemptAtMs > 0
        && nowMs - trailingRetry.lastAttemptAtMs <= 120_000
      ) {
        const fbModel = telemetry.currentModel || telemetry.latest || null;
        const model = trailingRetry.model || fbModel?.model || '';
        const modelId = trailingRetry.modelId || fbModel?.modelId || '';
        const modelDisplay = trailingRetry.modelDisplay || fbModel?.modelDisplay || '';
        telemetry.activeStep = {
          idx: trailingRetry.stepIdx,
          stepType: 17,
          status: 2,
          statusName: 'RETRYING',
          turnIndex: trailingRetry.turnIndex,
          createdAtMs: trailingRetry.lastAttemptAtMs,
          streamStartMs: 0,
          modelEnum: null,
          model,
          modelId,
          modelDisplay,
          toolName: '',
          thinkingPreview: '',
          thinkingChars: 0,
          replyPreview: '',
          replyChars: 0,
          toolCalls: [],
          retryAttempt: trailingRetry.attemptCount,
          retryError: trailingRetry.error,
          retrySummary: trailingRetry.summary,
          retryCategory: trailingRetry.category,
          retryHttpStatus: trailingRetry.httpStatus,
          firstRetryAtMs: trailingRetry.firstAttemptAtMs || trailingRetry.lastAttemptAtMs,
        };
        if (modelDisplay || model) {
          telemetry.currentModel = {
            model,
            modelId,
            modelDisplay,
            isActive: true,
            stepType: 17,
            toolName: '',
            statusName: 'RETRYING',
          };
        }
      }
      const fittedQuota = attachQuotaBudgetEstimates(accountQuota, graph);
      const decoratedTelemetry = attachTelemetryQuotaPredictions(telemetry, fittedQuota);
      const cacheTtl = buildCacheTtlOverview(graph.summaries, decoratedTelemetry, fittedQuota);
      const geminiPulse = buildGeminiPulseSnapshot({
        appDataDir,
        summaries: graph.summaries,
        latest: decoratedTelemetry?.latest || null,
        currentModel: decoratedTelemetry?.currentModel || null,
        inFlightCount: graph.inFlightCount || 0,
        mediaPayload: decoratedTelemetry?.mediaPayload || null,
      });
      const enrichedGraph = attachGraphQuotaSummaries({
        conversations: recentList,
        sessionInfo,
        graph,
        accountQuota: fittedQuota,
      });
      const respNowMs = Date.now();
      const latestCtxUsed = Number(
        decoratedTelemetry?.latest?.totalPromptTokens || decoratedTelemetry?.latest?.totalContext || 0,
      );
      const latestCtxLimit = Number(
        decoratedTelemetry?.latest?.contextLimit || decoratedTelemetry?.summary?.contextLimit || 0,
      );
      const headroom = computeHeadroomFromInvocations(
        decoratedTelemetry?.invocations || [],
        latestCtxUsed,
        latestCtxLimit,
      );
      const advisories = evaluateHudAdvisories({
        nowMs: respNowMs,
        telemetry: decoratedTelemetry,
        accountQuota: fittedQuota,
        cacheTtl,
        geminiPulse,
        headroomTurns: headroom ? headroom.turns : null,
        sessionInfo: enrichedGraph.sessionInfo,
      });
      const contextTax = buildContextTaxAudit({
        conversations,
        targetConvId: targetId,
        telemetry: decoratedTelemetry,
        graph,
        nowMs: respNowMs,
        progressive: true,
      });
      return {
        found: true,
        pendingSession: isPendingSession,
        etag,
        bootId: BOOT_ID,
        assetKey,
        mode,
        conversationId: targetId,
        dbPath: target?.dbPath || '',
        ...paths,
        serverTimeMs: respNowMs,
        conversations: enrichedGraph.conversations,
        sessionInfo: enrichedGraph.sessionInfo,
        accountHistory,
        accountQuota: sanitizePublicAccountQuota(fittedQuota),
        cacheTtl,
        geminiPulse,
        advisories,
        contextTax,
        ...decoratedTelemetry,
      };
    } catch (err: any) {
      return {
        found: false,
        bootId: BOOT_ID,
        assetKey,
        error: err?.message || String(err),
        conversationId: targetId,
        dbPath: target?.dbPath || '',
        ...paths,
        conversations: recentList,
        sessionInfo,
        accountHistory,
        accountQuota: sanitizePublicAccountQuota(accountQuota),
        serverTimeMs: Date.now(),
      };
    }
  }, 'GET');

  app.api('/api/call-detail', async (data) => {
    const convId = typeof data.conversationId === 'string' && UUID_RE.test(data.conversationId)
      ? data.conversationId
      : '';
    const kind = data.kind === 'compact' || data.kind === 'turn' ? data.kind : 'inv';
    const idNum = Number(data.id);
    if (!convId || !Number.isFinite(idNum)) {
      return { found: false, reason: 'invalid_params' };
    }
    const conversations = listConversations(resolveAllAppDataDirs(appDataDir));
    const conv = conversations.find((c) => c.id === convId);
    if (!conv) {
      return { found: false, reason: 'not_found' };
    }
    try {
      const cached = getTelemetryCached(conv, conversations);
      const map = cached.detailIndex?.[kind];
      const detail = map ? map.get(idNum) || null : null;
      if (!detail) {
        return { found: false, reason: 'missing_item' };
      }
      return { found: true, conversationId: convId, kind, id: idNum, detail };
    } catch (err: any) {
      return { found: false, reason: err?.message || 'read_error' };
    }
  }, 'GET');

  app.api('/api/locale', (data) => {
    const forceRefresh = data?.refresh === '1';
    return detectLocale({ appDataDir, forceRefresh });
  }, 'GET');

  let silentAutoUpdateRunning = false;
  const triggerSilentAutoUpdate = (force = false) => {
    if (silentAutoUpdateRunning) return;
    silentAutoUpdateRunning = true;
    void maybeRunSilentAutoUpdate({ appDataDir, force })
      .then((res) => {
        if (res.updated && res.applyResult?.restartRequired && process.env.ANTIGRAVITY_SIDECAR_WEB_PORT) {
          const timer = setTimeout(() => process.exit(0), 1_500);
          timer.unref?.();
        }
      })
      .catch(() => {
        /* silent background auto-update must never disrupt sidecar */
      })
      .finally(() => {
        silentAutoUpdateRunning = false;
      });
  };

  app.api('/api/update-status', async (data) => {
    const force = data?.force === '1' || data?.force === 'true' || data?.force === true;
    const status = await checkForUpdates({ appDataDir, force });
    if (status.updateAvailable && status.canSelfUpdate && status.autoUpdateEnabled && !status.updating) {
      triggerSilentAutoUpdate(false);
    }
    return status;
  }, 'GET');

  app.api('/api/update-prefs', async (data) => {
    if (typeof data?.autoUpdateEnabled === 'boolean') {
      setAutoUpdateEnabled(data.autoUpdateEnabled, { appDataDir });
    }
    const status = await checkForUpdates({ appDataDir, force: false });
    if (status.updateAvailable && status.canSelfUpdate && status.autoUpdateEnabled && !status.updating) {
      triggerSilentAutoUpdate(false);
    }
    return status;
  }, 'POST');

  app.api('/api/gemini-pulse', async (data) => {
    const force = data?.refresh === '1' || data?.refresh === 'true' || data?.refresh === true;
    if (force) {
      await refreshGeminiPulse({ appDataDir, force: true });
    }
    return buildGeminiPulseSnapshot({ appDataDir, triggerRefresh: !force });
  }, 'GET');

  app.api('/api/gemini-pulse', async (data) => {
    if (typeof data?.enabled === 'boolean') {
      setGeminiPulseEnabled(data.enabled, { appDataDir });
      if (data.enabled) {
        await refreshGeminiPulse({ appDataDir, force: true });
      }
    } else if (data?.refresh === true || data?.refresh === '1') {
      await refreshGeminiPulse({ appDataDir, force: true });
    }
    return buildGeminiPulseSnapshot({ appDataDir, triggerRefresh: false });
  }, 'POST');

  app.api('/api/global-calls', (data) => {
    const win = parseGlobalCallsWindow(data?.window, '1h');
    const family = typeof data?.family === 'string' ? data.family : 'all';
    const forceSync = data?.sync === '1' || data?.sync === 'true' || data?.sync === true;
    try {
      const appDataRoots = resolveAllAppDataDirs(appDataDir);
      const conversations = listConversations(appDataRoots);
      if (!conversations.length) {
        return buildGlobalCallsReport({ summaries: [], totalDbFiles: 0, indexing: false }, { window: win, family });
      }
      const graph = getConversationGraph(conversations, { appDataRoots, syncAll: forceSync });
      return buildGlobalCallsReport(graph, { window: win, family });
    } catch (err: any) {
      return {
        available: false,
        generatedAtMs: Date.now(),
        window: win,
        windowStartMs: 0,
        windowEndMs: Date.now(),
        bucketMs: 0,
        family: 'all',
        indexing: false,
        indexedCount: 0,
        dbCount: 0,
        error: err?.message || String(err),
      };
    }
  }, 'GET');

  app.api('/api/runtime', async (data) => {
    const force = data?.refresh === '1' || data?.refresh === 'true' || data?.refresh === true;
    const explicitConvId = typeof data?.conversationId === 'string' && UUID_RE.test(data.conversationId)
      ? data.conversationId
      : '';
    try {
      const appDataRoots = resolveAllAppDataDirs(appDataDir);
      const conversations = listConversations(appDataRoots);
      const graph = conversations.length
        ? getConversationGraph(conversations, { requiredConvId: explicitConvId, appDataRoots })
        : null;
      const targetConv = explicitConvId
        ? conversations.find((c) => c.id === explicitConvId) || conversations[0] || null
        : conversations[0] || null;
      const titleById = new Map<string, string>();
      if (graph) {
        for (const [cid, s] of graph.byId.entries()) {
          const title = graph.sqTitleOverrides.get(cid) || s?.title || '';
          if (title) titleById.set(cid, title);
        }
      }
      let contextTax: ReturnType<typeof buildContextTaxAudit> | null = null;
      if (targetConv && graph) {
        try {
          const tel = toLightTelemetryPayload(getTelemetryCached(targetConv, conversations).telemetry);
          contextTax = buildContextTaxAudit({
            conversations,
            targetConvId: targetConv.id,
            telemetry: tel,
            graph,
          });
        } catch {
          contextTax = null;
        }
      }
      return await collectRuntimeSnapshot({
        appDataDir,
        contextTax,
        conversations,
        titleById,
        targetConvId: targetConv?.id || explicitConvId,
        force,
      });
    } catch (err: any) {
      return {
        available: false,
        collectedAtMs: Date.now(),
        collectDurationMs: 0,
        platform: process.platform,
        hostname: '',
        error: err?.message || String(err),
      };
    }
  }, 'GET');

  app.api('/api/runtime/diagnose', async () => {
    try {
      return await triggerNetworkDiagnostics();
    } catch (err: any) {
      return {
        ranAtMs: Date.now(),
        verdict: 'fail',
        checks: [],
        summary: err?.message || 'Diagnostics failed',
      };
    }
  }, 'POST');

  app.api('/api/update-apply', async (data) => {
    const force = data?.force === '1' || data?.force === 'true' || data?.force === true;
    const result = await applySelfUpdate({ appDataDir, force });
    if (result.ok && result.restartRequired && process.env.ANTIGRAVITY_SIDECAR_WEB_PORT) {
      const timer = setTimeout(() => process.exit(0), 750);
      timer.unref?.();
    }
    return result;
  }, 'POST');
  app.run();
  startSelfWatch();

  // Pre-warm LS caches and recent SQLite summaries right after listening so the first /api/stats responds immediately.
  void getUserStatusCached(false, false, { coldWaitMs: 0 }).catch(() => {});
  void getCascadeSummariesCached(600).catch(() => {});
  const bootWarmTimer = setTimeout(() => {
    try {
      const roots = resolveAllAppDataDirs(appDataDir);
      const convs = listConversations(roots);
      if (convs.length) {
        getConversationGraph(convs, { appDataRoots: roots });
      }
    } catch {
      /* non-fatal startup prewarm */
    }
  }, 40);
  bootWarmTimer.unref?.();

  // Silent background auto-update: delayed startup check + hourly tick (gated by 6h release cache).
  if (process.env.ANTIGRAVITY_SIDECAR_WEB_PORT) {
    const autoUpdateBootTimer = setTimeout(() => {
      triggerSilentAutoUpdate(false);
    }, AUTO_UPDATE_STARTUP_DELAY_MS);
    autoUpdateBootTimer.unref?.();

    const autoUpdateInterval = setInterval(() => {
      triggerSilentAutoUpdate(false);
    }, AUTO_UPDATE_POLL_INTERVAL_MS);
    autoUpdateInterval.unref?.();

    // Orphan-sidecar watchdog: exit cleanly if the parent Antigravity host disappears
    // (e.g. after ShipIt upgrade or unclean exit), preventing leaked PPID=1 sidecars.
    if (process.platform !== 'win32' && process.ppid > 1) {
      const initialPpid = process.ppid;
      const orphanGuardTimer = setInterval(() => {
        if (process.ppid === 1 || process.ppid !== initialPpid) {
          process.exit(0);
        }
        try {
          process.kill(initialPpid, 0);
        } catch (err: any) {
          if (err?.code === 'ESRCH') {
            process.exit(0);
          }
        }
      }, 10_000);
      orphanGuardTimer.unref?.();
    }
  }
}

function isEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(__filename);
  } catch {
    return process.argv[1] === __filename;
  }
}

if (isEntrypoint()) {
  startServer();
}

export {
  attachGraphQuotaSummaries,
  attachQuotaBudgetEstimates,
  attachTelemetryQuotaPredictions,
  buildAccountHistory,
  buildCacheTtlOverview,
  buildCacheTtlStats,
  buildGlobalCallsReport,
  buildSessionInfo,
  buildSwarmOverview,
  classifyApiError,
  clearSwarmCache,
  clipLiveStreamText,
  clipText,
  collectRuntimeSnapshot,
  computeBaseReferenceUSD,
  computeCallCost,
  computeSummaryQuotaUsage,
  conversationEffectiveMs,
  deriveSwarmMemberState,
  evalCacheSurvival,
  extractLiveStepFromTrajectory,
  fitCacheSurvivalModel,
  formatGlobalCallsMarkdown,
  formatRuntimeMarkdown,
  getCacheTtlPrior,
  getConversationGraph,
  getConversationSwarmMeta,
  getPricingVectorSig,
  getSwarmCacheStats,
  ingestQuotaObservation,
  isCascadeStatusActive,
  isCompactPromptText,
  isCompactUserInputLs,
  isLoopbackHost,
  iterFields,
  listConversations,
  loadSwarmIndex,
  mergeIntervalDurationSec,
  normalizeLsBaseUrl,
  parseAnnotationPbtxt,
  parseApiErrorStepPayload,
  parseBoardJsonl,
  parseContextBreakdown,
  parseGenRow,
  parseParentReference,
  parsePlannerPayload,
  parseStepMetadata,
  parseSwarmDirectory,
  parseUserPromptPayload,
  pickTargetConversation,
  predictCallQuota,
  readDurationSec,
  readTelemetry,
  readVarint,
  reconcilePoolSamplesPricing,
  resolveAllAppDataDirs,
  resolveLiveFallbackStep,
  resolveLsGeneratorModel,
  resolveModelPricing,
  solvePoolFitModel,
  solveTimeForSurvival,
  summarizeConversationDb,
  unescapePbtxtString,
};
