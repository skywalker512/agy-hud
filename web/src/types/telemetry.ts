export type Lang = 'en' | 'zh';
export type HudTab = 'live' | 'calls' | 'quota' | 'pulse';
export type ChartMetric = 'ttft' | 'tps' | 'out' | 'cache' | 'ctx' | 'quota';
export type ConvMode = 'auto' | 'latest' | 'custom';
export type SessionKind = 'main' | 'side_question' | 'subagent' | 'fork' | 'promoted';
export type ForkOrigin = 'side_question' | 'fork' | 'promoted_side';

export interface PoolQuotaUsageItem {
  pct5h: number;
  pct7d: number | null;
  active5hPct?: number | null;
  active7dPct?: number | null;
  isFitted?: boolean;
}

export interface SessionQuotaUsage {
  gemini?: PoolQuotaUsageItem;
  claude_gpt?: PoolQuotaUsageItem;
}

export interface ToolCallItem {
  name: string;
  args: string;
}

export type QuotaFitSource = 'fitted' | 'provisional' | 'prior';

export type RetryErrorCategory =
  | 'capacity'
  | 'rate_limit'
  | 'network'
  | 'canceled'
  | 'auth'
  | 'bad_request'
  | 'server'
  | 'other';

export interface RetryAttemptInfo {
  attempt: number;
  error: string;
  summary: string;
  category: RetryErrorCategory;
  httpStatus: number | null;
  retryable: boolean;
  waitSec: number;
}

export type CacheDiagKind =
  | 'side_cold'
  | 'effort_switch'
  | 'sys_prefix_only'
  | 'partial_prefix'
  | 'ttl_expired'
  | 'revert_kept'
  | 'revert_miss'
  | 'gemini_2k_floor';

export interface CacheDiagInfo {
  kind: CacheDiagKind;
  idleGapSec?: number;
  prevPromptTokens?: number;
  missCostUSD?: number;
  sysPrefixOnly?: boolean;
  sessionChanged?: boolean;
  revertStepIdx?: number;
  fromEffort?: string;
  toEffort?: string;
}

export interface RevertEvent {
  stepIdx: number;
  count: number;
  afterGmIdx: number | null;
  turnIndex: number | null;
  timestampMs: number;
  idleGapSec: number | null;
  cacheHitPct: number | null;
  cacheKept: boolean | null;
  sessionKept: boolean | null;
}

export interface ForkInfo {
  parentCascadeId: string;
  forkOrigin?: ForkOrigin;
  forkStepIndex: number;
  promotedFromCascadeId?: string;
  promotedStepIndex?: number | null;
  promotedSourceExisted?: boolean;
  inheritedCalls: number;
  ownCalls: number;
  firstOwnGmIdx: number | null;
  firstOwnCacheHitPct: number | null;
  firstOwnCachedInput: number;
  firstOwnTotalPrompt: number;
  firstOwnColdCostUSD: number;
  sysPrefixOnly: boolean;
  sessionChanged: boolean;
}

export type StepErrorKind = 'safety_filter' | 'error';

export interface RetryContextInfo {
  kind: StepErrorKind;
  blockedCount: number;
  attemptNumber: number;
  maxRetries: number | null;
  retriesRemaining: number | null;
  firstBlockedAtMs: number;
  lastBlockedAtMs: number;
  wastedSec: number;
  wastedCostUSD: number;
  message: string;
  shortMessage: string;
}

export interface LatestTurnSafetySummary {
  turnIndex: number | null;
  blockedCount: number;
  wastedSec: number;
  wastedCostUSD: number;
  recovered: boolean;
  retriesExhausted: boolean;
  retriesRemaining: number | null;
  lastBlockedAtMs: number;
  shortMessage: string;
}

export interface Invocation {
  idx: number;
  stepIdx: number | null;
  stepStatus?: number | null;
  stopReason?: number | null;
  errorKind?: StepErrorKind;
  isSafetyBlocked?: boolean;
  retriesRemaining?: number | null;
  errorSummary?: string;
  errorMessage?: string;
  hasError?: boolean;
  isLive?: boolean;
  isLiveStreaming?: boolean;
  turnIndex: number | null;
  lastStepIndex: number | null;
  botId: string;
  sessionId?: string;
  isInherited?: boolean;
  cacheDiag?: CacheDiagInfo;
  modelEnum: number | null;
  model: string;
  modelId: string;
  modelDisplay: string;
  parentCascadeId: string;
  subagentType: string;
  newInput: number;
  cachedInput: number;
  totalPromptTokens: number;
  cacheHitPct: number | null;
  outputTokens: number;
  thinkingTokens: number;
  candidateTokens: number;
  ttftSec: number;
  genSec: number;
  totalSec: number;
  isBuffered: boolean;
  genTps: number;
  e2eTps: number;
  totalContext: number;
  contextLimit: number;
  contextPct: number;
  timestampMs: number;
  priced: boolean;
  pricingKey: string;
  costUSD: number;
  cacheSavedUSD: number;
  quotaPool?: string;
  quotaPct5h?: number;
  quotaPct5hErr?: number;
  quotaPct7d?: number | null;
  quotaMultiplierK?: number;
  quotaFitSource?: QuotaFitSource;
  thinkSec: number;
  toolGenSec: number;
  stepToolCount: number;
  isToolStall: boolean;
  retryCount?: number;
  retryWaitSec?: number;
  retryErrorSummary?: string;
  retryErrorCategory?: RetryErrorCategory;
  retryHttpStatus?: number | null;
  callFailed?: boolean;
  callCanceled?: boolean;
  retryAttempts?: RetryAttemptInfo[];
  hasThinking?: boolean;
  hasReply?: boolean;
  toolCount?: number;
  thinkingChars?: number;
  replyChars?: number;
  thinkingPreview?: string;
  replyPreview?: string;
  toolCalls?: ToolCallItem[];
}

export interface Compaction {
  stepIdx: number;
  turnIndex: number | null;
  afterGmIdx: number | null;
  timestampMs: number;
  durationSec: number;
  model: string;
  modelId: string;
  modelDisplay: string;
  cachedInput: number;
  newInput: number;
  outputTokens: number;
  thinkingTokens: number;
  candidateTokens: number;
  beforeCtx: number;
  afterCtx: number;
  afterCtxEstimated?: boolean;
  priced?: boolean;
  pricingKey?: string;
  costUSD?: number;
  cacheSavedUSD?: number;
  quotaPool?: string;
  quotaPct5h?: number;
  quotaPct5hErr?: number;
  quotaPct7d?: number | null;
  quotaMultiplierK?: number;
  quotaFitSource?: QuotaFitSource;
  hasSummary?: boolean;
  summaryPreview?: string;
}

export interface TurnSummary {
  turnIndex: number;
  stepIdx: number;
  timestampMs: number;
  promptPreview: string;
  promptFull?: string;
  hasFullPrompt?: boolean;
  isCompact?: boolean;
  isInherited?: boolean;
  compactCount?: number;
  callCount: number;
  outputTokens: number;
  totalSec: number;
  quotaPool?: string;
  quotaPct5h?: number;
  quotaPct7d?: number | null;
  quotaFitSource?: QuotaFitSource;
}

export interface ActiveStep {
  idx: number;
  stepType: number;
  status: number;
  statusName: string;
  turnIndex?: number | null;
  createdAtMs: number;
  streamStartMs: number;
  modelEnum: number | null;
  model: string;
  modelId: string;
  modelDisplay: string;
  toolName: string;
  thinkingPreview: string;
  thinkingChars: number;
  thinkingTruncated?: boolean;
  replyPreview: string;
  replyChars: number;
  replyTruncated?: boolean;
  toolCalls: ToolCallItem[];
  retryInfo?: RetryContextInfo | null;
  retryAttempt?: number;
  retryError?: string;
  retrySummary?: string;
  retryCategory?: RetryErrorCategory;
  retryHttpStatus?: number | null;
  firstRetryAtMs?: number;
}

export interface PendingCompact {
  stepIdx: number;
  createdAtMs: number;
}

export interface TokenBreakdownItem {
  name: string;
  tokens: number;
}

export interface ContextBreakdown {
  reportedTotal: number;
  contextLimit: number;
  systemPrompt: number;
  toolsSchema: number;
  chatMessages: number;
  userInput: number;
  assistant: number;
  toolResults: number;
  checkpoint: number;
  sysMsg: number;
  otherChat: number;
  userAndOther: number;
  systemPromptItems: TokenBreakdownItem[];
  toolSchemaItems: TokenBreakdownItem[];
  toolResultsByTool: TokenBreakdownItem[];
  mcpTools?: number;
  skills?: number;
  rules?: number;
  checkpointTokens?: number;
}

export interface CurrentModelInfo {
  model: string;
  modelId: string;
  modelDisplay: string;
  isActive: boolean;
  stepType: number | null;
  toolName: string;
  statusName?: string;
}

export interface PlanExecuteModelRef {
  modelEnum: number;
  model: string;
  modelId: string;
  modelDisplay: string;
}

export interface PlanExecuteInfo {
  planModel: PlanExecuteModelRef | null;
  executionModel: PlanExecuteModelRef;
  activePhase: 'plan' | 'execute';
}

export interface TelemetrySummary {
  count: number;
  inheritedCount?: number;
  userTurns: number;
  totalSteps: number;
  toolStepCount: number;
  totalOutput: number;
  totalThinking: number;
  totalCandidate: number;
  totalCachedInput: number;
  totalNewInput: number;
  avgCacheHitPct: number | null;
  avgTtftSec: number;
  totalModelSec: number;
  totalToolSec: number;
  avgGenTps: number;
  avgE2eTps: number;
  peakGenTps: number;
  totalCostUSD: number;
  totalSavedUSD: number;
  pricedCount: number;
  unpricedCount: number;
  latestCallMs: number;
  safetyBlockedCount?: number;
  safetyWastedSec?: number;
  safetyWastedCostUSD?: number;
  retryCallCount?: number;
  totalRetries?: number;
  totalRetryWaitSec?: number;
  failedCallCount?: number;
  canceledCallCount?: number;
  sessionQuota?: SessionQuotaUsage | null;
}

export type SwarmMemberState = 'working' | 'waiting' | 'stopped' | 'killed';

export interface SwarmMemberMeta {
  rosterName: string;
  swarmRole: 'coordinator' | 'worker';
  swarmState: SwarmMemberState;
  taskTitle?: string;
  threadId?: string;
  threadTitle?: string;
  model?: string;
  workspaceMode?: 'inherit' | 'share' | 'branch' | string;
  lastReadSeq?: number;
  lastPostSeq?: number;
  lastPostSnippet?: string;
  lastPostTime?: string;
}

export interface SwarmThreadMeta {
  id: string;
  title: string;
  goal?: string;
  members: string[];
}

export interface SwarmOverview {
  swarmId: string;
  coordinatorConvId: string;
  swarmTitle: string;
  goalTitle?: string;
  goalLine?: string;
  createdAt?: string;
  boardSeq: number;
  memberCount: number;
  workingCount: number;
  waitingCount: number;
  stoppedCount: number;
  killedCount: number;
  isCoordinatorView: boolean;
  selfMember?: SwarmMemberMeta | null;
  threads?: SwarmThreadMeta[];
}

export interface UpdateStatusResponse {
  ok: boolean;
  status: 'up_to_date' | 'update_available' | 'ahead' | 'offline' | 'rate_limited' | 'error';
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  canSelfUpdate: boolean;
  blockReason: 'dev_symlink' | 'in_progress' | 'no_update' | 'no_download_url' | null;
  isLinked: boolean;
  installPath: string;
  releaseUrl: string | null;
  downloadUrl: string | null;
  assetKind: 'tar.gz' | 'zip' | null;
  releaseNotes: string | null;
  publishedAt: string | null;
  checkedAtMs: number;
  cached: boolean;
  updating: boolean;
  error?: string | null;
  autoUpdateEnabled?: boolean;
  autoUpdateLockedByEnv?: boolean;
  lastAutoUpdated?: { fromVersion: string; toVersion: string; atMs: number } | null;
  lastAutoError?: { version: string; error: string; atMs: number } | null;
}

export interface UpdateApplyResponse {
  ok: boolean;
  previousVersion: string;
  newVersion: string | null;
  restartRequired: boolean;
  uiReloadOnly?: boolean;
  rolledBack?: boolean;
  reason?: string;
  message: string;
}

export interface ConversationItem {
  id: string;
  updatedMs: number;
  title: string;
  kind: SessionKind;
  source?: string;
  parentId?: string;
  childCount?: number;
  costUSD?: number;
  quotaUsage?: SessionQuotaUsage | null;
  swarmRosterName?: string;
  swarmState?: SwarmMemberState;
}

export interface MediaPayloadSummary {
  totalFiles: number;
  totalBytes: number;
  videoCount: number;
  videoBytes: number;
  imageCount: number;
  imageBytes: number;
  audioCount: number;
  audioBytes: number;
  otherCount: number;
  otherBytes: number;
  afterCompactStepIdx: number;
  severity: 'none' | 'warn' | 'bad';
}

export type ChildHealthAlertKind = 'media_timeout' | 'media_bloat' | 'api_timeout' | 'api_retry';

export interface ChildHealthAlert {
  kind: ChildHealthAlertKind;
  severity: 'warn' | 'bad';
  mediaBytes?: number;
  videoCount?: number;
  imageCount?: number;
  totalMediaFiles?: number;
  latestTtftSec?: number;
  retryAttempts?: number;
  errorSummary?: string;
  errorCategory?: string | null;
  lastErrorAtMs?: number;
}

export interface ChildSessionItem {
  id: string;
  kind: SessionKind;
  subagentType: string;
  title: string;
  calls: number;
  inheritedCalls?: number;
  ownCacheHitPct?: number | null;
  firstOwnCacheHitPct?: number | null;
  sideColdCostUSD?: number;
  outputTokens: number;
  costUSD: number;
  savedUSD: number;
  pricedCount: number;
  unpricedCount: number;
  updatedMs: number;
  latestTsMs: number;
  latestTtftSec?: number;
  mediaPayload?: MediaPayloadSummary;
  healthAlert?: ChildHealthAlert;
  isActive?: boolean;
  activeKind?: 'gen' | 'compact' | 'tool' | 'running' | '';
  quotaUsage?: SessionQuotaUsage | null;
  swarm?: SwarmMemberMeta | null;
}

export interface ParentSessionItem {
  id: string;
  title: string;
  calls: number;
  outputTokens: number;
  costUSD: number;
  quotaUsage?: SessionQuotaUsage | null;
}

export interface SessionTreeTotals {
  descendantCount: number;
  swarmWorkerCount: number;
  calls: number;
  outputTokens: number;
  costUSD: number;
  savedUSD: number;
  pricedCount: number;
  unpricedCount: number;
  childCalls: number;
  childOutputTokens: number;
  childCostUSD: number;
  childSavedUSD: number;
  childPricedCount: number;
  childUnpricedCount: number;
  quotaUsage?: SessionQuotaUsage | null;
  childQuotaUsage?: SessionQuotaUsage | null;
}

export interface RootTreeTotals {
  rootId: string;
  rootTitle: string;
  isSwarm: boolean;
  descendantCount: number;
  swarmWorkerCount: number;
  calls: number;
  outputTokens: number;
  costUSD: number;
  savedUSD: number;
  pricedCount: number;
  unpricedCount: number;
  quotaUsage?: SessionQuotaUsage | null;
}

export interface SessionInfo {
  id: string;
  title: string;
  kind: SessionKind;
  subagentType: string;
  quotaUsage?: SessionQuotaUsage | null;
  parentSession: ParentSessionItem | null;
  childSessions: ChildSessionItem[];
  activeChildCount?: number;
  treeTotals?: SessionTreeTotals | null;
  rootTreeTotals?: RootTreeTotals | null;
  swarm?: SwarmOverview | null;
}

export interface QuotaWindowRunway {
  status: 'exhausted' | 'warning' | 'safe';
  burnPctPerHour: number;
  exhaustInSec: number;
  exhaustAtMs: number;
  willExhaustBeforeReset: boolean;
  projectedRemAtResetPct: number;
  basis?: string;
  habitBlended?: boolean;
  habitSource?: 'account' | 'local';
  habitWeight?: number;
  histBurnPctPerHour?: number;
  activeHoursPerDay?: number;
}

export interface QuotaWindowTokenCapacity {
  remainingTotalTokens: number;
  fullTotalTokens: number;
  remainingNewInputTokens: number;
  fullNewInputTokens: number;
  remainingCachedTokens: number;
  fullCachedTokens: number;
  remainingOutputTokens: number;
  fullOutputTokens: number;
  cacheHitPct: number;
  outSharePct: number;
  sampleCalls: number;
  basisWindow: '7d' | '30d';
  isProvisional: boolean;
}

export interface QuotaWindow {
  spanKey: string;
  label: string;
  displayName?: string;
  description?: string;
  remainingPct: number;
  resetTime: string;
  resetAtMs: number;
  disabled?: boolean;
  estSpentUSD?: number;
  estEffectiveSpentUSD?: number;
  estRemoteUSD?: number;
  estRemoteUSDPlusMinus?: number;
  estRemotePct?: number;
  estRemotePctPlusMinus?: number;
  estPredLocalPct?: number;
  estResidualPct?: number;
  estBandPct?: number;
  estTotalUSD?: number;
  estFullUSD?: number | null;
  estConfidence?: 'high' | 'prior' | 'low' | null;
  estMinSamplePct?: number;
  estPricedCalls?: number;
  estUnpricedCalls?: number;
  runway?: QuotaWindowRunway | null;
  estTokenCapacity?: QuotaWindowTokenCapacity | null;
}

export interface QuotaPoolFitModel {
  family: string;
  k: number;
  beta: number;
  betaPlusMinus: number;
  source?: string;
  mode?: string;
  baseRates?: number[];
  priorBeta?: number;
  priorRelDiffPct?: number;
  priorZScore?: number;
  tokenWeights?: number[];
  obsCalls: number;
}

export interface QuotaPoolFitSummary {
  quality: string;
  driftWarning?: boolean;
  driftReasons?: string[];
  full5hUSD: number | null;
  full7dUSD: number | null;
  gamma: number | null;
  sampleCount: number;
  shortCleanCount: number;
  inlierCount?: number;
  holdoutCount: number;
  oosRelErrPct: number | null;
  relErrPct: number;
  models: QuotaPoolFitModel[];
}

export interface QuotaPool {
  label: string;
  description?: string;
  remainingPct: number;
  resetTime: string;
  resetAtMs: number;
  modelCount?: number;
  heldByWeekly: boolean;
  windows: QuotaWindow[];
  fitSummary?: QuotaPoolFitSummary | null;
}

export interface RemoteQuotaEstimate {
  activeWindowUSD: number;
  activeWindowPlusMinusUSD?: number;
  window5hUSD: number;
  window7dUSD: number;
  snapshotAtMs: number;
}

export interface AccountLedgerPeriod {
  usd: number;
  pct5hSum: number;
  pct7dSum: number;
  resets: number;
  reclaimedPct5h: number;
  reclaimedPct7d: number;
}

export interface AccountLedgerPoolRow {
  poolKey: string;
  label: string;
  todayPct5h: number;
  todayPct7d: number;
  todayUsd: number;
  weekPct7d: number;
  weekUsd: number;
  monthPct7d: number;
  monthUsd: number;
  allPct7d: number;
  allUsd: number;
  resets30d: number;
  estQuality: 'high' | 'provisional';
}

export interface AccountResetEventItem {
  ts: number;
  poolKey: string;
  poolLabel: string;
  spanKey: '5h' | '7d';
  kind: 'in_window_rewind' | 'early_window_shift';
  beforeUsedPct: number;
  afterUsedPct: number;
  reclaimedPct: number;
}

export interface AccountQuotaLedger {
  trackedDays: number;
  firstDay: string;
  hasProvisionalCap: boolean;
  today: AccountLedgerPeriod;
  week7d: AccountLedgerPeriod;
  month: AccountLedgerPeriod;
  all: AccountLedgerPeriod;
  pools: AccountLedgerPoolRow[];
  recentResets: AccountResetEventItem[];
}

export interface AccountTierMeta {
  baseLabel: string;
  displayLabel: string;
  tierId: string;
  multiplier: '5x' | '20x' | null;
  multiplierSource: 'verified' | 'tier_id' | 'fitted' | 'none';
  fittedGemini5hUSD: number | null;
}

export interface AccountQuota {
  available: boolean;
  deferred?: boolean;
  stale?: boolean;
  reason?: string;
  tierId?: string;
  tierName?: string;
  tierMeta?: AccountTierMeta;
  planName?: string;
  teamsTier?: string;
  availableCredits?: number | null;
  pools?: QuotaPool[];
  remoteEstimate?: RemoteQuotaEstimate;
  accountLedger?: AccountQuotaLedger | null;
  source?: string;
  ttlMs?: number;
  fetchedAtMs?: number;
}

export interface DailyHeatmapDay {
  date: string;
  calls: number;
  appCalls: number;
  cliCalls: number;
  costUSD: number;
  outputTokens: number;
  newTokens?: number;
  cachedTokens?: number;
}

export interface DailyHeatmapSummary {
  weeks: number;
  activeDays: number;
  streakDays: number;
  peakCostUSD: number;
  peakDate: string;
  days: DailyHeatmapDay[];
  days52?: DailyHeatmapDay[];
  weeks52?: number;
  activeDays52?: number;
  peakCostUSD52?: number;
  peakDate52?: string;
}

export interface AccountHistory {
  dbCount: number;
  dbCountBySource?: Record<string, number>;
  indexedCount: number;
  indexing: boolean;
  callsBySource?: Record<string, number>;
  costBySource?: Record<string, number>;
  totalCalls: number;
  totalOutput: number;
  totalCostUSD: number;
  totalSavedUSD: number;
  pricedCount: number;
  unpricedCount: number;
  todayCalls: number;
  todayCostUSD: number;
  todaySavedUSD: number;
  monthCalls: number;
  monthCostUSD: number;
  monthSavedUSD: number;
  dailyHeatmap?: DailyHeatmapSummary;
}

export type CacheProviderKind = 'claude' | 'gemini' | 'other';
export type CacheConfidence = 'fitted' | 'provisional' | 'prior';

export interface CacheTtlBucket {
  key: string;
  label: string;
  minSec: number;
  maxSec: number | null;
  midSec: number;
  count: number;
  hits: number;
  hitRate: number | null;
  predictedRate: number;
}

export interface CacheTtlModelSummary {
  family: string;
  providerKind: CacheProviderKind;
  confidence: CacheConfidence;
  sampleCount: number;
  longGapCount: number;
  hitCount: number;
  missCount: number;
  expiredMissCount: number;
  missCostUSD: number;
  bgMissRate: number;
  t50Sec: number;
  shapeK: number;
  p80Sec: number;
  p50Sec: number;
  p20Sec: number;
  buckets: CacheTtlBucket[];
}

export interface CurrentSessionCachePrediction {
  family: string;
  providerKind: CacheProviderKind;
  confidence: CacheConfidence;
  sampleCount: number;
  longGapCount: number;
  bgMissRate: number;
  t50Sec: number;
  shapeK: number;
  p80Sec: number;
  p50Sec: number;
  p20Sec: number;
  lastCallMs: number;
  cachedContextTokens: number;
  warmStartUSD?: number;
  warmStartQuota5hPct?: number | null;
  missPenaltyUSD: number;
  missPenaltyQuota5hPct: number | null;
}

export interface CacheTtlOverview {
  totalPairs: number;
  totalLongGapPairs: number;
  totalExpiredMisses: number;
  totalMissCostUSD: number;
  sideColdStartCount?: number;
  sideColdStartCostUSD?: number;
  sideSysPrefixOnlyCount?: number;
  revertTotalCount?: number;
  revertKeptCount?: number;
  revertExpiredCount?: number;
  models: CacheTtlModelSummary[];
  currentSession: CurrentSessionCachePrediction | null;
}

export type PulseHealthStatus = 'ok' | 'degraded' | 'outage';

export type TtftVerdictKind =
  | 'normal'
  | 'upstream_degraded'
  | 'cache_miss'
  | 'large_context';

export interface GeminiEndpointPulse {
  endpointId: string;
  providerName: string;
  providerSlug: string;
  cacheHitPct: number | null;
  p50TtftSec: number | null;
  p75TtftSec: number | null;
  p90TtftSec: number | null;
  p95TtftSec?: number | null;
  p99TtftSec?: number | null;
  meanTtftSec?: number | null;
  p50Tps: number | null;
  p75Tps?: number | null;
  p90Tps: number | null;
  p95Tps?: number | null;
  p99Tps?: number | null;
  effectiveInputPrice?: number | null;
  effectiveOutputPrice?: number | null;
  totalTokens?: number;
  requestCount: number;
  windowMinutes: number;
}

export interface GeminiLocalDailyPoint {
  x: string;
  calls: number;
  p50TtftSec: number | null;
  p50Tps: number | null;
  cacheHitPct: number | null;
}

export interface GeminiLocalCtxBucket {
  key: '<50k' | '50k-100k' | '100k-200k' | '>=200k';
  calls: number;
  p50TtftSec: number | null;
  p50Tps: number | null;
}

export interface GeminiLocalIntradayBucket {
  bucketMs: number;
  x: string;
  calls: number;
  p50TtftSec: number | null;
  p50Tps: number | null;
  cacheHitPct: number | null;
}

export interface GeminiLocalBaseline {
  calls7d: number;
  p50TtftSec: number | null;
  p90TtftSec: number | null;
  hitP50TtftSec: number | null;
  missP50TtftSec: number | null;
  p50Tps: number | null;
  cacheHitPct: number | null;
  avgCtxTokens?: number | null;
  medianCtxTokens?: number | null;
  matched100k?: {
    calls: number;
    p50TtftSec: number | null;
    p50Tps: number | null;
    cacheHitPct: number | null;
  } | null;
  ctxBuckets?: GeminiLocalCtxBucket[];
  calls30m?: number;
  p50Ttft30mSec?: number | null;
  p50Tps30m?: number | null;
  cacheHit30mPct?: number | null;
  calls24h?: number;
  p50Ttft24hSec?: number | null;
  p50Tps24h?: number | null;
  cacheHit24hPct?: number | null;
  daily7d?: GeminiLocalDailyPoint[];
  daily7dMatched?: GeminiLocalDailyPoint[];
  intraday24h?: GeminiLocalIntradayBucket[];
  intraday24hMatched?: GeminiLocalIntradayBucket[];
  intraday5m2h?: GeminiLocalIntradayBucket[];
  intraday5m2hMatched?: GeminiLocalIntradayBucket[];
}

export interface GeminiTimeSeriesPoint {
  x: string;
  tsMs: number;
  value: number;
  byProvider?: Record<string, number>;
}

export interface GeminiUptimeBucket {
  x: string;
  tsMs: number;
  availability: number;
  rawAvailability: number | null;
}

export interface GeminiIntradayPoint {
  bucketMs: number;
  x: string;
  p50TtftSec: number | null;
  p90TtftSec?: number | null;
  p99TtftSec?: number | null;
  p50Tps: number | null;
  cacheHitPct: number | null;
  uptime5mPct?: number | null;
  uptime30mPct: number | null;
  requestCount30m?: number;
  vercelTtftSec?: number | null;
  vercelTps?: number | null;
  vercelUptime15mPct?: number | null;
  vercelUptime1hPct?: number | null;
  byProvider?: Record<string, { ttft?: number | null; tps?: number | null; cache?: number | null }>;
}

export interface GeminiModelTimeSeries {
  ttft7d: GeminiTimeSeriesPoint[];
  vercelTtft7d?: GeminiTimeSeriesPoint[];
  e2e7d?: GeminiTimeSeriesPoint[];
  tps7d: GeminiTimeSeriesPoint[];
  cache7d: GeminiTimeSeriesPoint[];
  uptime7d?: GeminiTimeSeriesPoint[];
  vercelUptime7d?: GeminiTimeSeriesPoint[];
  uptime24h: GeminiUptimeBucket[];
  intraday30m?: GeminiIntradayPoint[];
}

export type PulseStatusReason =
  | 'ok'
  | 'gcp_incident'
  | 'uptime_outage'
  | 'uptime_degraded'
  | 'provider_degraded'
  | 'high_p50'
  | 'high_p90'
  | 'openrouter_routing';

export interface PulseRouteInfo {
  tag: string;
  provider: string;
  status: number;
  uptime5mPct: number | null;
  uptime30mPct: number | null;
  uptime1dPct: number | null;
  promptPricePerM: number | null;
  completionPricePerM: number | null;
  contextLength: number | null;
}

export interface GeminiVercelEndpointPulse {
  provider: string;
  providerSlug: string;
  status: number;
  p50TtftSec: number | null;
  p95TtftSec: number | null;
  p50Tps: number | null;
  p95Tps: number | null;
  uptime15mPct: number | null;
  uptime1hPct: number | null;
  uptime1dPct: number | null;
}

export interface GeminiSourcePulse {
  p50TtftSec: number | null;
  p90TtftSec?: number | null;
  p95TtftSec?: number | null;
  p50Tps: number | null;
  p95Tps?: number | null;
  uptime15mPct?: number | null;
  uptime30mPct?: number | null;
  uptime1hPct?: number | null;
  uptime1dPct?: number | null;
  cacheHitPct?: number | null;
  windowMinutes: number;
  primaryProvider: string;
  degradedProviders?: string[];
  endpoints?: GeminiVercelEndpointPulse[];
}

export interface GeminiModelSources {
  openrouter?: GeminiSourcePulse | null;
  vercel?: GeminiSourcePulse | null;
}

export interface GeminiModelGlobalPulse {
  family: string;
  slug: string;
  permaslug?: string;
  label: string;
  status: PulseHealthStatus;
  statusReason?: PulseStatusReason;
  p50TtftSec: number | null;
  p75TtftSec: number | null;
  p90TtftSec: number | null;
  p95TtftSec?: number | null;
  p99TtftSec?: number | null;
  meanTtftSec?: number | null;
  p50Tps: number | null;
  p90Tps: number | null;
  cacheHitPct: number | null;
  uptime5mPct?: number | null;
  uptime30mPct: number | null;
  uptime1dPct?: number | null;
  toolCallErrorPct?: number | null;
  toolCalls24h?: number;
  reasoningSharePct?: number | null;
  avgPromptTokens?: number | null;
  avgOutputTokens?: number | null;
  effectiveInputPrice?: number | null;
  effectiveOutputPrice?: number | null;
  requestCount30m: number;
  windowMinutes: number;
  primaryProvider: string;
  degradedProviders: string[];
  endpoints?: GeminiEndpointPulse[];
  routes?: PulseRouteInfo[];
  sources?: GeminiModelSources;
  series?: GeminiModelTimeSeries;
  local?: GeminiLocalBaseline | null;
}

export interface GcpActiveIncident {
  id: string;
  service: string;
  severity: string;
  impact: string;
  summary: string;
  begin: string;
  url: string;
}

export interface TtftAttribution {
  verdict: TtftVerdictKind;
  family: string;
  label: string;
  currentTtftSec: number;
  currentTps: number;
  currentCachePct: number | null;
  currentNewInput: number;
  currentCtxTokens?: number;
  globalAvgCtxTokens?: number | null;
  inFlightCount: number;
  localP50TtftSec: number | null;
  localP90TtftSec: number | null;
  localBucket: 'hit' | 'miss' | 'all' | '<50k' | '50k-100k' | '100k-200k' | '>=200k';
  globalP50TtftSec: number | null;
  globalP90TtftSec: number | null;
  globalP50Tps: number | null;
  globalCachePct: number | null;
  globalUptime30mPct: number | null;
  globalStatus: PulseHealthStatus | 'unknown';
  globalStatusReason?: PulseStatusReason;
  vercelP50TtftSec?: number | null;
  vercelP50Tps?: number | null;
  globalRequests30m: number;
  activeIncidentCount: number;
}

export interface GeminiPulseSnapshot {
  enabled: boolean;
  available: boolean;
  loading: boolean;
  stale: boolean;
  fetchedAtMs: number;
  overallStatus: PulseHealthStatus | 'unknown';
  sourceChannel?: 'worker' | 'direct';
  models: GeminiModelGlobalPulse[];
  incidents: GcpActiveIncident[];
  activeFamily: string;
  activeModel: GeminiModelGlobalPulse | null;
  attribution: TtftAttribution | null;
  error?: string;
}

export type AdvisoryKind =
  | 'safety_retry'
  | 'api_retry'
  | 'media_bloat'
  | 'child_alert'
  | 'quota_wall'
  | 'ttft_attribution'
  | 'cold_compact';
export type AdvisorySeverity = 'info' | 'warn' | 'bad';

export type AdvisoryAction =
  | {
      kind: 'copy';
      labelEn: string;
      labelZh: string;
      text: string;
    }
  | {
      kind: 'switch_conversation';
      labelEn: string;
      labelZh: string;
      conversationId: string;
    };

export interface HudAdvisory {
  id: AdvisoryKind;
  severity: AdvisorySeverity;
  sig: string;
  titleEn: string;
  titleZh: string;
  evidenceEn: string;
  evidenceZh: string;
  tipEn: string;
  tipZh: string;
  action?: AdvisoryAction;
  meta?: Record<string, string | number | boolean | null>;
}

export interface ContextTaxToolItem {
  name: string;
  group: string;
  tokens: number;
  pctOfContext: number;
  loadedSessions: number;
  sessionCalls: number;
  recentCalls14d: number;
  neverCalled: boolean;
  honestSessionCostUSD: number;
  honest14dCostUSD: number;
}

export interface ContextTaxMcpGroup {
  server: string;
  toolCount: number;
  unusedToolCount: number;
  totalTokens: number;
  pctOfContext: number;
  loadedSessions: number;
  sessionCalls: number;
  recentCalls14d: number;
  honestSessionCostUSD: number;
  honest14dCostUSD: number;
}

export interface ContextTaxOverheadSummary {
  systemPromptTokens: number;
  skillsTokens: number;
  rulesTokens: number;
  toolsSchemaTokens: number;
  mcpToolsTokens: number;
  totalFixedTokens: number;
  contextLimit: number;
  reportedTotal: number;
  pctOfLimit: number;
  pctOfUsed: number;
  systemPromptItems: TokenBreakdownItem[];
}

export interface ContextTaxAudit {
  available: boolean;
  generatedAtMs: number;
  windowDays: number;
  auditedSessions: number;
  auditedSessionsWithSchema: number;
  conversationId: string;
  modelDisplay: string;
  pricingInputPerM: number;
  pricingCachedPerM: number;
  sessionCalls: number;
  sessionColdStarts: number;
  recent14dCalls: number;
  recent14dColdStarts: number;
  overhead: ContextTaxOverheadSummary;
  unusedToolCount: number;
  unusedToolsTokens: number;
  unusedTools14dCostUSD: number;
  mcpGroups: ContextTaxMcpGroup[];
  tools: ContextTaxToolItem[];
}

export interface StatsSnapshot {
  unchanged?: boolean;
  found?: boolean;
  pendingSession?: boolean;
  error?: string;
  etag?: string;
  bootId?: string;
  assetKey?: string;
  mode?: string;
  conversationId?: string;
  dbPath?: string;
  jsonlPath?: string;
  jsonlFullPath?: string;
  jsonlExists?: boolean;
  jsonlFullExists?: boolean;
  serverTimeMs?: number;
  conversations?: ConversationItem[];
  sessionInfo?: SessionInfo;
  accountHistory?: AccountHistory;
  accountQuota?: AccountQuota;
  cacheTtl?: CacheTtlOverview;
  geminiPulse?: GeminiPulseSnapshot;
  advisories?: HudAdvisory[];
  contextTax?: ContextTaxAudit | null;
  invocations?: Invocation[];
  latest?: Invocation | null;
  latestSustained?: Invocation | null;
  currentModel?: CurrentModelInfo | null;
  planExecute?: PlanExecuteInfo | null;
  summary?: TelemetrySummary;
  activeStep?: ActiveStep | null;
  activeRetry?: RetryContextInfo | null;
  latestTurnSafety?: LatestTurnSafetySummary | null;
  mediaPayload?: MediaPayloadSummary | null;
  pendingCompact?: PendingCompact | null;
  compactions?: Compaction[];
  reverts?: RevertEvent[];
  forkInfo?: ForkInfo | null;
  turns?: TurnSummary[];
  contextBreakdown?: ContextBreakdown | null;
}

export interface CallDetailPayload {
  thinkingPreview?: string;
  thinkingChars?: number;
  replyPreview?: string;
  replyChars?: number;
  toolCalls?: ToolCallItem[];
  summaryPreview?: string;
  promptFull?: string;
  errorMessage?: string;
  errorSummary?: string;
  errorKind?: StepErrorKind | null;
  stopReason?: number | null;
  retriesRemaining?: number | null;
}

export interface CallDetailResponse {
  found: boolean;
  conversationId?: string;
  kind?: 'inv' | 'compact' | 'turn';
  id?: number;
  detail?: CallDetailPayload;
  reason?: string;
}

export type PulseSubTab = 'cloud' | 'runtime';
export type CallsScope = 'session' | 'global';
export type GlobalCallsWindow = '1h' | '6h' | '24h' | '7d' | '30d';
export type GlobalCallsMetric = 'ttft' | 'tps' | 'cache' | 'calls';

export interface GlobalCallsSummary {
  calls: number;
  conversations: number;
  sources: { app: number; cli: number; ide: number };
  ttft: {
    n: number;
    p50: number | null;
    p90: number | null;
    p95: number | null;
    avg: number | null;
    max: number | null;
    slow3: number;
    slow10: number;
  };
  tps: {
    n: number;
    p50: number | null;
    avg: number | null;
    peak: number | null;
  };
  cache: {
    hitPct: number | null;
    cachedInput: number;
    newInput: number;
    outputTokens: number;
    savedUSD: number;
    coldCalls: number;
    promptCalls: number;
  };
  costUSD: number;
  avgPromptTokens: number | null;
  medianPromptTokens: number | null;
}

export interface GlobalCallsModelRow {
  family: string;
  poolKey: string;
  calls: number;
  conversations: number;
  sources: { app: number; cli: number; ide: number };
  ttftP50: number | null;
  ttftP90: number | null;
  ttftP95: number | null;
  ttftAvg: number | null;
  slow3Count: number;
  slow10Count: number;
  tpsP50: number | null;
  tpsAvg: number | null;
  cacheHitPct: number | null;
  coldCalls: number;
  promptCalls: number;
  cachedInput: number;
  newInput: number;
  outputTokens: number;
  costUSD: number;
  savedUSD: number;
  medianPromptTokens: number | null;
}

export interface GlobalCallsBucket {
  bucketMs: number;
  bucketEndMs: number;
  label: string;
  calls: number;
  conversations: number;
  ttftP50: number | null;
  ttftP95: number | null;
  ttftAvg: number | null;
  tpsP50: number | null;
  tpsAvg: number | null;
  cacheHitPct: number | null;
  cachedInput: number;
  newInput: number;
  outputTokens: number;
  costUSD: number;
  savedUSD: number;
  coldCalls: number;
  slow10Count: number;
  medianPromptTokens: number | null;
}

export interface GlobalCallAnomalyItem {
  ts: number;
  convId: string;
  convTitle: string;
  source: 'app' | 'cli' | 'ide';
  family: string;
  poolKey: string;
  ttftSec: number | null;
  genTps: number | null;
  newInput: number;
  cachedInput: number;
  outputTokens: number;
  totalPromptTokens: number;
  cacheHitPct: number | null;
  costUSD: number;
  savedUSD: number;
  isCold: boolean;
  isSlowTtft: boolean;
  isSevereTtft: boolean;
}

export interface GlobalCallsReport {
  available: boolean;
  generatedAtMs: number;
  window: GlobalCallsWindow;
  windowStartMs: number;
  windowEndMs: number;
  bucketMs: number;
  family: string;
  suggestedWindow?: GlobalCallsWindow | null;
  indexing: boolean;
  indexedCount: number;
  dbCount: number;
  summary: GlobalCallsSummary;
  models: GlobalCallsModelRow[];
  buckets: GlobalCallsBucket[];
  anomalies: {
    slowest: GlobalCallAnomalyItem[];
    coldest: GlobalCallAnomalyItem[];
    recent: GlobalCallAnomalyItem[];
  };
  error?: string;
}

export type RuntimeProcessCategory =
  | 'ui'
  | 'ls'
  | 'mcp'
  | 'sidecar'
  | 'subcmd'
  | 'browser'
  | 'other';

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
  actionCommand?: string;
  conversationRefs?: Array<{ id: string; title: string }>;
}

export interface RuntimeSnapshot {
  available: boolean;
  collectedAtMs: number;
  collectDurationMs: number;
  platform: string;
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
    totalCpuPct: number;
    cpuCores?: number;
    cpuNormalizedPct?: number;
    cpuMetricSource?: 'ps_pcpu' | 'none';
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

export interface SidecarBridge {
  conversationId?: string;
  fetch?: typeof fetch;
  ui?: {
    toggleAuxPane?: (request: unknown) => void;
    toggleConversation?: (conversationId: string, options?: Record<string, unknown>) => void;
  };
}

declare global {
  interface Window {
    sidecar?: SidecarBridge;
  }
}
