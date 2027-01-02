# Changelog

All notable changes to **AGY-HUD** are documented in this file.

## v1.9.4 — Complete Helium & Flash Lite Placeholder / Enum Mappings

### Fixed & Improved

- **Complete Gemini Helium & Flash Lite Mappings (`plugin/sidecars/hud_panel/lib/constants.ts`, `test/telemetry.test.ts`)**:
  - Adds missing Language Server placeholder and SQLite `modelEnum` mappings for the remaining Gemini Helium effort tiers: `MODEL_PLACEHOLDER_M557` / `1557` (Medium), `MODEL_PLACEHOLDER_M558` / `1558` (Low), `MODEL_PLACEHOLDER_M559` / `1559` (XHigh), and `MODEL_PLACEHOLDER_M562` / `1562` (`gemini-helium-tiered-xhigh`, routed by the `"pro"` tier alias).
  - Adds `MODEL_PLACEHOLDER_M198` / `1198` (`gemini-3.5-flash-lite` / `Gemini 3.5 Flash Lite`) so offline enum-only fallback paths (compaction estimates, Plan/Execute badges, and cold-start snapshots) resolve cleanly without raw `Model #...` fallbacks.

---

## v1.9.3 — Default Calls Trend to TTFT & Orphan Sidecar Watchdog

### Fixed & Improved

- **Default Calls Trend Metric to TTFT (`web/src/utils/metricPrefs.ts`, `useHudStore.ts`, `test/metric-prefs.test.ts`)**:
  - Changes the default chart metric on open from token speed (`tps`) to first-token latency (`ttft` / 首字) across both **Calls → Session Trend** and **Calls → Global Calls**, aligning with **Gemini Pulse** and the left-first tab order.
  - Migrates the persisted metric storage key to `agy_hud_metric_v2` so existing installations switch to TTFT cleanly after updating while continuing to remember explicit user selections.
- **Orphan Sidecar Watchdog (`plugin/sidecars/hud_panel/server.ts`)**:
  - Adds a lightweight 10-second parent-PID (`ppid`) watchdog on Unix platforms when running inside Antigravity (`ANTIGRAVITY_SIDECAR_WEB_PORT`), exiting cleanly if the parent host process disappears (e.g. after ShipIt upgrades or unclean host termination) to prevent leaked `PPID=1` sidecar processes.

---

## v1.9.2 — Plan/Execute Model Pair Badge & Helium / M669 Model Mappings

### Added

- **Plan / Execute Model Pair Detection & Badge (`lib/protobuf.ts`, `lib/telemetry.ts`, `ModelBar.tsx`)**:
  - Parses `executor_metadata` (`PlanExecuteConfig.execution_model` at `f17.1.60.1`) to extract custom Plan/Execute model pairs (`planModel`, `executionModel`, `activePhase`), recovering the planning model across execute-phase transitions and clearing automatically when returning to single-model mode.
  - Displays a compact pairing badge next to the active model pill in `ModelBar` (`Exec → …` during planning, `Plan: …` during execution) with full bilingual hover details.

### Fixed & Improved

- **New Model Placeholders & Gemini Helium Support (`lib/constants.ts`, `lib/pricing.ts`, `lib/quota-solver.ts`, `lib/advisories.ts`, `modelLabels.ts`, `LiveTab.tsx`, `format.ts`)**:
  - Added missing placeholder and enum mappings for `MODEL_PLACEHOLDER_M669` (`gemini-flash-worker-agy`), `MODEL_PLACEHOLDER_M556` / `1556` (`gemini-4-helium`), `MODEL_PLACEHOLDER_M530` / `1530` (`gemini-4-hydrogen-tiered-high`), and `MODEL_PLACEHOLDER_M525..M528`.
  - Normalized `gemini-helium` / `gemini-4-helium` into the `gemini-4-helium` family, `gemini` quota pool, 512k context limit fallback, and trend/mix UI labels and colors.

---

## v1.9.1 — Fix Auto-Update Toggle Persistence

### Fixed

- **Auto-Update Preference Path Resolution (`lib/updater.ts`, `test/updater.test.ts`)**:
  - Fixes a path mismatch where `setAutoUpdateEnabled({ appDataDir })` wrote to `update-prefs.json` while `checkForUpdates({ appDataDir })` looked up `update-cache.json.prefs.json`, causing the UI toggle to snap back to enabled after clicking.
- **Explicit ON/OFF Toggle Feedback (`AccountTab.tsx`, `useHudStore.ts`)**:
  - Adds optimistic toggle state updates and explicit `Auto ON / OFF` (`自动更新 开 / 关`) labels so state changes are immediately clear.

---

## v1.9.0 — Silent Background Auto-Update

### Added

- **Silent Background Auto-Update Engine (`lib/updater.ts`, `server.ts`, `test/updater.test.ts`)**:
  - Adds `maybeRunSilentAutoUpdate`, persistent `update-prefs.json` (`autoUpdateEnabled: true` by default, safely skipped in `--link` dev symlink mode), and `AGY_HUD_AUTO_UPDATE=0|1` environment variable override.
  - Schedules a delayed startup check (`12s` after boot, zero cold-start overhead) and hourly background ticks (gated by the existing 6-hour GitHub release cache) to verify, download, atomically swap, and gracefully restart/hot-reload on new releases.
  - Enforces a 6-hour per-version failure cooldown (`lastAutoAttempt`) so transient network/lock errors never cause retry loops while immediately retrying if a newer version is published or when re-enabled.
- **Auto-Update Toggle & Background Status in HUD (`AccountTab.tsx`, `useHudStore.ts`, `types/telemetry.ts`, `i18n/`, `demo-bridge.js`)**:
  - Adds `POST /api/update-prefs` and a compact `Auto / 自动更新` toggle pill in **Quota → Plugin & Updates** (reflecting env-locked state when overridden).
  - Surfaces silent background update progress, recent `Auto-updated silently: vX → vY` confirmation banners, and graceful cooldown error fallback with manual CLI commands, plus hourly status sync for long-lived HUD panes.

---

## v1.8.0 — Effort-Switch Cache Attribution, Short-Range Global Calls Windows & Auto-Compaction Fallback Detection

### Added

- **Thinking Effort Switch Attribution & Variant-Aware Prompt Cache Tracking (`lib/cache-ttl.ts`, `lib/graph.ts`, `lib/telemetry.ts`, `InvocationRow.tsx`, `i18n/`, `test/cache-ttl.test.ts`)**:
  - Adds `extractThinkingEffort`, `isSameModelVariant`, and `classifyModelTransition` so switching thinking effort levels (e.g., `Medium` → `High`) within the same model family is attributed as `effort_switch` instead of being misclassified as a prompt-cache TTL expiration or generic model switch.
  - Excludes cross-effort transitions from prompt-cache TTL survival fitting so fitted cache lifetimes reflect genuine same-variant retention.
- **Short-Range `1h` & `6h` Global Calls Windows with Auto-Fallback (`lib/global-calls.ts`, `GlobalCallsView.tsx`, `useHudStore.ts`, `demo-bridge.js`, `test/global-calls.test.ts`)**:
  - Adds `1h` (5-minute buckets) and `6h` (15-minute buckets) windows alongside `24h` / `7d` / `30d` and defaults unpinned Global Calls views to `1h`.
  - Computes `suggestedWindow` when the active window has zero calls, automatically stepping out for unpinned views or offering a one-click jump button, and adapts X-axis tick density to avoid overlapping labels on sparse short spans.
- **Sustained Auto-Compaction Fallback Detection (`lib/ls-client.ts`, `lib/telemetry.ts`, `server.ts`, `test/telemetry.test.ts`)**:
  - Tracks `trailingPayloadBytes` after the latest planner/compaction step and adds `resolveLiveFallbackStep` to promote sustained (`>=2s`) near-limit synthetic fallback steps into live `COMPACTING` indicators (`stepType=23`), while avoiding false positives during brief tool handoffs, safety/API retries, or post-compaction states.

### Fixed & Improved

- **At-Limit Context Headroom Clarity across HUD & CLI (`ContextWindowCard.tsx`, `PulseBar.tsx`, `trendBuilders.ts`, `format.ts`, `statusline-core.ts`, `statusline/format.ts`, `statusline/inspect.ts`, `web/test/format.test.ts`)**:
  - Preserves recent `medianDelta` even when context reaches `100%` of the window limit, clearly distinguishing at-limit compaction-imminent states (`compact` / `即将压缩`) from `<1t` remaining and adding API-prompt vs. total-context ratio tooltips.
- **Planner Step Request-Start Timestamp Accuracy (`lib/graph.ts`, `lib/telemetry.ts`)**:
  - Prefers `createdAtMs` (`fn=1`) over `startedAtMs` (`fn=32`, which tracks completion on planner steps) for `step_type=15`, improving cache-gap and active-step duration accuracy.

---

## v1.7.0 — Media Payload Bloat & Child Alert Diagnostics, True Quota Reset Filtering & Instant Pane Responsiveness

### Added

- **Media Payload Bloat & Timeout Diagnostics (`lib/media-payload.ts`, `lib/advisories.ts`, `lib/pulse/local-baselines.ts`, `lib/telemetry.ts`, `lib/protobuf.ts`, `lib/statusline/*`, `test/media-bloat.test.ts`)**:
  - Scans `<appDataDir>/brain/<convId>/.system_generated/logs/media/` (respecting post-compaction step cutoffs) to track cumulative active media attachments (videos, images, audio) that are re-sent on every LLM turn and cause TTFT cliffs or 5-minute `stream idle timeout` failures even at >90% prompt cache hit rates.
  - Adds a `heavy_media` TTFT attribution verdict, `media_bloat` and trailing `step_type=17` timeout Flight Advisories, and CLI `--inspect` diagnostics with actionable copy/jump hints.
- **Parent-Child Health Alert Bubbling & Subagent Background Tool Tracking (`lib/graph.ts`, `lib/graph/session-info.ts`, `ModelBar.tsx`, `FlightAdvisorBar.tsx`, `LiveTab.tsx`, `SubagentsCard.tsx`)**:
  - Surfaces child health alerts (`media_timeout`, `media_bloat`, `api_timeout`, `api_retry`) directly into parent conversations via a `child_alert` Flight Advisory (with one-click `switch_conversation` jump), alerted `ModelBar` child/swarm pills, and per-row badges/sorting in `SubagentsCard`.
  - Detects subagents executing long-running background tools (`run_command`, `schedule`) even while Language Server reports `CASCADE_RUN_STATUS_IDLE`, and resolves `subagentSpec.role` display titles from `trajectory_metadata_blob` and LS summaries.

### Fixed & Improved

- **True Quota Reset Filtering & Pre-Hold Rollback Reconciliation (`lib/quota-fitter.ts`, `test/quota-budget.test.ts`)**:
  - Adds `isTrueQuotaReset` (requiring meaningful quota reclaim >= 70% back toward 0%) to distinguish genuine mid-window/early resets from small server pre-hold releases or settlement rollbacks, netting rollback deltas out of `dailyBurn` without fabricating reset events and pruning legacy spurious resets on load.
- **Startup Latency, Progressive Warming & Instant Pane Responsiveness (`server.ts`, `lib/graph.ts`, `lib/context-tax.ts`, `lib/swarm.ts`, `lib/ls-client.ts`, `useHudStore.ts`)**:
  - Overlaps independent LS RPCs with local SQLite graph building, pre-warms caches on startup, adds immutable `?v=` static asset caching, negative Swarm directory TTL caching, and time-sliced progressive background warming for conversation summaries and Context Tax scans.
  - Adds bounded `sessionStorage` snapshot hydration for instant pane first-paint and 180ms host conversation switch watching.

---

## v1.6.0 — Forked & Promoted Side-Q Lineage, API Retry Telemetry & Tier-Aware Quota Priors

### Added

- **Main Conversation Fork & Promoted Side-Q → Main Support (`lib/protobuf.ts`, `lib/graph.ts`, `lib/graph/session-info.ts`, `lib/telemetry.ts`, `server.ts`, `SessionRelBar.tsx`, `TopBar.tsx`, `CallLogCard.tsx`, `SubagentsCard.tsx`, `i18n/`)**:
  - Parses `parent_references` field 3 (`parentTrajectoryType`) via a shared `resolveParentLineage` resolver to accurately distinguish **Main Forks** (`kind: 'fork'`) and **Promoted Side-Q → Main** conversations (`kind: 'promoted'`) from Side Questions and true Subagents.
  - Deduplicates inherited parent calls across forked and promoted conversations so session summaries, global calls, daily spend, quota fitting, and cache TTL curves never double-count parent history, while absorbing deleted promoted Side-Q calls into `ownedCascadeIds` so zero calls are lost.
  - Resolves direct parent links in multi-hop fork/promotion chains (instead of collapsing to root ancestors) and keeps forked/promoted main conversations eligible for auto-target tracking in `pickTargetConversation`.
  - Adds `FORK / 分支` and `SIDE→MAIN / 子转主` pills, dropdown prefixes (`[Fork]`, `[S→M]`), breadcrumb states, child cold-start indicators, and fork/promotion timeline dividers.
- **API Retry & Backoff Telemetry (`lib/protobuf.ts`, `lib/ls-client.ts`, `lib/telemetry.ts`, `lib/advisories.ts`, `lib/statusline/inspect.ts`, `InvocationRow.tsx`, `LiveCallRow.tsx`, `CallLogCard.tsx`, `HeroSpeedCards.tsx`, `ModelBar.tsx`, `PulseBar.tsx`, `TopBar.tsx`)**:
  - Classifies upstream API retry errors (`503 No capacity`, `429 Rate limit`, network resets, auth/server errors, and user cancellations), tracks per-call retry attempts and backoff wait separately from pure model TTFT, and surfaces live `RETRYING` states, Flight Advisories, Call Log retry filters, and CLI `--inspect` hints.
- **Tier-Aware Quota Priors & Outlier-First Sample Eviction (`lib/quota-solver.ts`, `lib/quota-fitter.ts`, `test/quota-fitter.test.ts`)**:
  - Adds tier-aware Gemini 5h capacity priors (`Pro`, `Ultra Lite 5×`, `Ultra 20×`) and outlier-first ring-buffer sample eviction to preserve verified billing anchors during prolonged multi-device concurrency.

---

## v1.5.0 — Cross-Session Global Calls View, Safety-Retry Telemetry, Circadian Runway & Dual-Source Pulse Upgrades

### Added

- **Cross-Session Global Calls View & CLI `--global` (`lib/global-calls.ts`, `GET /api/global-calls`, `GlobalCallsView.tsx`, `CallsTab.tsx`, `statusline.ts --global`)**:
  - Added a top-level **`This Session | Global`** switcher in the **Calls** tab covering all local models (`Gemini`, `Claude`, `GPT`) across `24h` (30m buckets), `7d` (6h buckets), and `30d` (daily buckets) with lazy on-demand polling and zero extra SQLite overhead on already-indexed histories.
  - Added interactive multi-metric global trend charts (**TTFT P50 + P95 dashed overlay + 3s/10s SLA**, **GEN TPS**, **Prompt Cache Hit % + 80% target**, and **Call Volume**), a 4-cell KPI summary strip, an interactive **Models Across Sessions** comparison table (click any model row to filter trends & feeds), and a **Cross-Session Feed** (`Slow TTFT` · `Cold / Low Cache` · `Recent`) with search, App/CLI source filtering, and one-click jump-to-session.
  - Added `statusline.ts --global [--window 24h|7d|30d] [--family <name>] [--json]` and recorded per-call `cacheSavedUSD` in `graph.ts` for accurate window-level cache savings.
- **Content Safety Filter Retry Telemetry & Flight Advisory (`lib/protobuf.ts`, `lib/ls-client.ts`, `lib/telemetry.ts`, `lib/advisories.ts`, `FlightAdvisorBar.tsx`, `LiveCallRow.tsx`, `InvocationRow.tsx`, `CallLogCard.tsx`, `PulseBar.tsx`, `HeroSpeedCards.tsx`)**:
  - Detects content safety filter blocks and background auto-retries in real time, surfacing live retry countdowns, wasted wait time & cost, safety-blocked badges/filters in Call Log, and diagnostic report export.
- **Circadian-Aware Quota Runway (`lib/quota/runway.ts`, `test/quota-budget.test.ts`)**:
  - Incorporates Dirichlet-smoothed hourly circadian burn profiles so 5h/7d runway projections reflect real active-hour usage rhythms rather than flat 24-hour extrapolation.
- **Dual-Source Pulse Upgrades (`lib/pulse-core.ts`, `lib/pulse-chart-core.ts`, `workers/gemini-pulse/`, `GlobalTrendView.tsx`, `GeminiPulseCard.tsx`, `site/src/pulse/`)**:
  - Added Vercel AI Gateway 7-day daily history, 1-hour stepped intraday TTFT, and 15-minute rolling uptime cross-checks across both the HUD side pane and standalone `/pulse/` dashboard.

### Fixed

- **Windows Self-Update & Installer Directory-Lock Fallback (`plugin/install.mjs`, `lib/release-core.ts`, `lib/updater.ts`)**:
  - Gracefully falls back to backed-up in-place sync when Windows holds `EPERM` directory locks on the plugin folder during atomic swap.

---

## v1.4.0 — Local Runtime Inspector, Multi-Metric Trends, Verification Browser Guards & Site Polish

### Added

- **Local Runtime Inspector (`lib/runtime/*`, `RuntimePanel.tsx`, `runtime.css`, `GET /api/runtime`, `POST /api/runtime/diagnose`, `statusline.ts --runtime`)**:
  - Zero-sudo, pure read-only, same-user process, memory, network, proxy, and subcommand inspector integrated under **Pulse → Local Runtime** (shortcut `5`) and CLI `statusline.ts --runtime [--diagnose] [--json]`, polling strictly on demand while open.
  - **Semantic Process Tree & Accurate Physical Memory**: Classifies Antigravity 2.0 Hub `language_server`, Electron UI/Renderer/GPU/Utility helpers, `sidecar_sdk` plugin sidecars (resolved via `cwd`, e.g. `agy-hud · hud_panel`, `swarm · swarm_board`), MCP servers (with child worker inheritance & Context Tax cross-referencing), and unwrapped Agent subcommands (`vite`, `pnpm`, `esbuild`, `python` scripts); collects macOS `phys_footprint` (`top -l 1 -stats pid,mem`) and Linux PSS (`/proc/<pid>/smaps_rollup`), plus 16px-grid native tree rails (`├` / `└`), fold/expand controls, subtree memory totals (`Σ`), `RAM ↓ / CPU ↓` ranking, and Finished Process Recall.
  - **Multi-Metric Runtime Trends & Transparent CPU Accounting**: Interactive 4-metric SVG trend chart (**RAM**, **CPU**, **Net I/O** dual RX/TX via macOS zero-sudo `nettop`, and **Procs & Sockets**) linked to clickable KPI cards, a switchable **RAM / CPU Role X-Ray bar**, and explicit per-core `ps %CPU` plus host-normalized `% / N cores` breakdown.
  - **Network Endpoints, Proxy Consistency Audit & On-Demand Diagnostics**: Bounded first-paint reverse DNS warm-up, Google/GCP/Cloudflare/GitHub/Local Proxy/Local IPC endpoint tagging, system vs shell env vs observed socket split-routing detection, `CLOSE_WAIT` leak alerts, and active opt-in Local LS / DNS / TLS ALPN / Proxy / Cloud 204 probes.
  - **Full Multi-Line Subcommands, Conversation Attribution & Host Switching**: Extracts full untruncated SQLite command history preserving newlines, maps live subcommands, dev ports, and used MCPs back to conversations (`All Stack` / `This Chat` scope), and wires alert/port/command conversation pills directly to `window.sidecar.ui.toggleConversation` to switch Antigravity's host window.
  - **Verification Environment Guards**: Automatically detects stale Agent dev servers running `≥ 1h` (with full subtree memory & copyable `kill -TERM` / `Stop-Process` command) and sustained high GPU/WebView compositor load alongside recent `browser_sandbox` chats (with clickable jump pills to close unclosed verification/WebGL tabs).
- **Website Polish & Live Demo Runtime Mock (`site/`)**:
  - Refined Hero, Highlights, LiveHudFrame, InstallSwitcher, Navbar, ThemePicker, and `/pulse/` layouts with `RevealSection` and `SegmentedControl`, and added full `/api/runtime` + `/api/runtime/diagnose` mocks in `site/public/hud-demo/demo-bridge.js`.

---

## v1.3.0 — Flight Advisor, Context Tax Audit, CLI `/statusline`, Dual-Source Pulse & One-Line Uninstaller

### Added

- **Flight Advisor Bar & Pre-Flight Next-Turn Quote (`lib/advisories.ts`, `lib/cache-ttl.ts`, `FlightAdvisorBar.tsx`, `ContextWindowCard.tsx`, `PulseBar.tsx`)**:
  - Unified backend + live client advisory engine surfacing 3 high-signal alerts (`quota_wall` with alternative-model runway math, `ttft_attribution`, and `cold_compact` sweet-spot detection with one-click `/compact` command copy).
  - Pre-flight next-turn cost & 5h quota quote showing warm vs cold prefill pricing and live cold-start multipliers directly in `ContextWindowCard`, `PulseBar`, CLI `--inspect`, and `/statusline`.
- **Context Tax & Tool Schema Audit (`lib/context-tax.ts`, `ContextWindowCard.tsx`, `SKILL.md`)**:
  - Audits loaded MCP server and tool schemas across 14-day local sessions, flagging 0-call unused tools with honest cached + cold-start cost estimates inside a collapsible inline drawer and `/agy-hud --context-tax`.
- **Antigravity CLI `/statusline` & `/agy-hud` Skill (`statusline.ts`, `lib/statusline/*`, `plugin/skills/agy-hud/SKILL.md`)**:
  - Zero-dependency terminal `/statusline` integration (`node plugin/install.mjs --statusline`) with atomic `0600` `settings.json` management, `--inspect` diagnostics, and a built-in `/agy-hud` agent skill.
- **Account-Wide Quota Ledger, Ultra 5x/20x Tier Detection & Token Capacity (`lib/quota-budget.ts`, `lib/quota-fitter.ts`, `QuotaPoolsList.tsx`, `SpendGrid.tsx`, `LiveQuotaCard.tsx`)**:
  - Tracks account-wide multi-device quota usage, mid-window quota resets/rewinds, estimated remaining/full token capacity at empirical cache hit rates, and Ultra 5x/20x tier multipliers.
- **Side-Q Fork Cold-Start Isolation, Revert Cache Retention & `run_workflow` Child Linking (`lib/telemetry.ts`, `lib/graph.ts`, `CallLogCard.tsx`, `SubagentsCard.tsx`, `SessionRelBar.tsx`)**:
  - Isolates Side-Q fork cold-starts and tracks revert cache retention across sessions; links `run_workflow` child sessions and surfaces parent tree totals in child/worker breadcrumb views.
- **Unified 4-Tab IA, Dual-Source Pulse Charts & Short-Link Uninstaller (`TabNav.tsx`, `GlobalTrendView.tsx`, `GeminiPulseCard.tsx`, `scripts/uninstall.{sh,ps1}`, `workers/gemini-pulse/`, `site/`)**:
  - Promoted `Pulse` to a dedicated 4th tab (`Live · Calls · Quota · Pulse`) with unified OpenRouter + Vercel AI Gateway + local benchmark overlays across both HUD and `/pulse/`.
  - Added `https://h.512.pub/u` (and `/uninstall`) one-line cross-platform uninstaller (`uninstall.sh` / `uninstall.ps1`) with manifest/symlink guards, automatic CLI `/statusline` cleanup, optional `--purge`, and a website `InstallSwitcher` uninstall toggle alongside `https://h.512.pub/agent`.

### Fixed & Polished

- **Restrained Hover & Tooltip Governance (`FlightAdvisorBar.tsx`, `QuotaPoolsList.tsx`, `QuotaRulesCard.tsx`, `InvocationRow.tsx`, `TrendToolbar.tsx`, `AccountTab.tsx`, `layout.css`)**:
  - Eliminated overlapping `data-tip` + native `title` double popups, nested parent-child tooltip jumping, and adjacent duplicate tips; added `max-height` clamping on `.hud-tooltip` to prevent long prompts from overflowing the viewport.
- **Sparkline Endpoint & Narrow-Pane Craft (`HeroSpeedCards.tsx`, `site/`)**:
  - Moved the Hero GEN TPS sparkline endpoint dot outside the `preserveAspectRatio="none"` SVG so it stays a crisp 1:1 circle at any sidebar width.
- **Reliability, Security & Concurrency Hardening**:
  - Hardened quota concurrency, SQLite read resilience, PII stripping, empty-pane/TTFT states, and CI bundle-parity checks.

---

## v1.2.0 — Gemini Global Pulse, Visual Craft Overhaul, Prompt Cache TTL & Iceberg Insights

### Added

- **Gemini Global Pulse, 5-Minute Cloudflare Collector & Standalone `/pulse/` Site (`lib/pulse-core.ts`, `lib/gemini-pulse.ts`, `workers/gemini-pulse/`, `site/pulse/`, `GeminiPulseCard.tsx`, `GlobalTrendView.tsx`)**:
  - Unified pure `lib/pulse-core.ts` shared across the Node sidecar, Cloudflare Worker (`https://agy-hud.512.pub`), and launch site `/pulse/` dashboard: extracts OpenRouter 30m P50/P75/P90/P95/P99 TTFT, TPS, weighted cache hit rate, avg prompt/output context, 7d comparison series, evenly downsampled 24h availability (preserving outage dips), and active Google Cloud Service Health incidents.
  - Added a $0 Free-tier Cloudflare Worker collecting 5-minute snapshots into a 24h ring buffer (288 points) with Workers Static Assets hosting `/` and `/pulse/`, canonical edge caching with ETag/304, cold-start KV locking, empty-response protection, and constant-time HMAC refresh auth.
  - Added live TTFT attribution (`normal` / `upstream_degraded` / `cache_miss` / `large_context` / `local_concurrency` / `account_or_network`), context-bucketed local vs global comparison, Cyber Arena PK matchup mode, and a Global Trend multi-line view with local 7d/5m overlays.
- **Wrapped Share Poster & Recursive Session Tree Rollup (`ActivityShareModal.tsx`, `posterCanvas.ts`, `lib/graph.ts`)**:
  - Added one-click bilingual Wrapped activity poster export (Cyber / Gold / Light PNG + text summary) and recursive multi-level subagent/swarm rollup across session trees.
- **CI Workflow & Monorepo Verification Scripts (`.github/workflows/ci.yml`, `package.json`, `.gitattributes`)**:
  - Added GitHub Actions CI verifying `web`, `site`, and `workers/gemini-pulse` typechecks, sidecar & tools test suites, and compiled UI bundle parity (`plugin/sidecars/hud_panel/ui/`).
- **Prompt Cache TTL Survival Modeling (`lib/cache-ttl.ts`, `CacheTtlCard.tsx`, `ContextWindowCard.tsx`)**:
  - Fits a regularized per-model-family Log-Logistic survival curve $S(t) = (1 - p_0) / (1 + (t / t_{50})^k)$ using weak provider MAP priors (modeling Claude's sharp hard-TTL cliff separately from Gemini's gradual LRU decay) with `prior` / `provisional` / `fitted` confidence levels.
  - Exposes `P80` / `P50` / `P20` survival horizons, empirical 7-bucket idle-gap hit-rate bars (`<1m` through `2h+`), cumulative expired-cache miss cost in USD, and a live session survival indicator with estimated miss penalty in both USD and `5h` quota `%`.
- **UI Visual Craft & Instrument Ergonomics Overhaul (`web/src/**`)**:
  - **Layered Borderless Surfaces & Semantic Restraint**: Replaced nested wireframe boxes with softly elevated L1 cards, recessed borderless L2 metric wells, refined dark/light semantic harmony, and preserved crisp `:root[data-contrast="strong"]` parity alongside live Antigravity host theme/font synchronization (`useThemeSync.ts`).
  - **Unified Crisp SVG Icon Set & Viewport-Clamped Popovers (`Icons.tsx`, `SelectPopover.tsx`)**: Replaced raw Unicode control glyphs across the HUD with lightweight custom SVG icons, replaced native `<select>` dropdowns in the TopBar and Call Log with keyboard-accessible custom popovers, and clamped all popovers (`⋯` menu, `SelectPopover`, Export) to viewport bounds so they never clip even at `240px` sidebar widths.
  - **Slimmed Header & Smart Scroll-Aware `PulseBar`**: Folded `MAIN`/`SWARM` relationship pills cleanly into `ModelBar` (reserving a separate breadcrumb row for worker/child sessions) and made `PulseBar` reveal smoothly on the `Live` tab only after scrolling past `HeroSpeedCards`, eliminating duplicate hero metrics at the top of the pane.
  - **Live First-Token Stopwatch & Per-Call TTFT Promotion (`HeroSpeedCards.tsx`, `LiveCallRow.tsx`, `InvocationRow.tsx`, `CallLogCard.tsx`)**: Added a real-time first-token stopwatch with animated scan/progress indicators and baseline color thresholds (`green → amber → red`) during TTFT wait, promoted per-call TTFT into prominent Line-1 pills and Call Detail summary cell #1, and defaulted the Trend Explorer to TTFT first.
  - **Panoramic Live Tab Redesign (`HeroSpeedCards.tsx`, `ContextWindowCard.tsx`, `LiveQuotaCard.tsx`, `KpiGrid.tsx`)**: Upgraded `HeroSpeedCards` into a balanced pair — `GEN SPEED` (`tok/s` + smooth emerald area-gradient curve) alongside `FIRST TOKEN` (live ticking TTFT seconds + latest **Cache Hit %** badge + `Avg TTFT · E2E` subline + 10-call color-coded TTFT bar chart with average reference line); promoted an active-pool **`QUOTA TANK`** card (`LiveQuotaCard`) with diagonal hatched Runway bars and `All →` jump directly onto the `Live` tab; streamlined `ContextWindowCard` into a spacious 3-column health strip (`Headroom` | `Cache TTL` with `P80` safe countdown | `Session` cost & savings); condensed `KpiGrid` into a clean 3-column hairline-divided session summary strip (`AVG SPEED` | `OUTPUT` | `TIME`); persisted collapsible card states (`QuotaRulesCard`, `CacheTtlCard`, `SessionModelMix`, `RecentCallsCard`, `SubagentsCard`) in `localStorage`.
  - **Bayesian Historical Rhythm Runway & Hatched Bar (`lib/quota-budget.ts`, `lib/graph.ts`, `QuotaPoolsList.tsx`)**: Extended local pool lookback to 30 days and blended 14–30d empirical pace via Bayesian shrinkage (`7d` calendar-day pace with `activeHoursPerDay`, `τ = 24h`; `5h` active-hour pace, `τ = 1.0h`) so early-cycle projections stay steady instead of extrapolating a short burst linearly; visualizes projected burn directly inside the 5h/7d progress bar via a diagonal hatched stripe.
  - **16w / 52w Activity Heatmap, Iceberg View & Account Clarity (`ActivityHeatmapCard.tsx`, `SpendGrid.tsx`, `AccountTab.tsx`, `lib/telemetry.ts`)**: Added optional 52-week history toggle (`16w | 52w`), daily `newTokens` vs `cachedTokens` split powering a Monochrome Token Iceberg chart, explicit local-machine vs other-device/cloud spend scope tooltips and callouts, taller `CacheTtlCard` curves with plain-language tooltips, and platform-aware 1-liner update fallback commands for non-linked installs.
  - **Ultra-Compact Narrow Sidebar Polish**: Improved responsive degradation down to `240px` auxiliary side panes (zero sparkline/text overlap, zero mid-word CJK line breaks, capped narrow tool chips) and fixed narrow/medium Trend Chart Y-axis label overlap.
- **AI Agent Install Guide & Product-First Documentation (`AGENTS.md`, `README*.md`, `docs/*.md`)**:
  - Added `AGENTS.md` with deterministic macOS/Linux/Windows install, `--doctor` verification, update, and uninstall steps for coding agents.
  - Reordered `README.md` and `README.zh-CN.md` to lead with immediate interface screenshots, 10-second Quick Install, a scannable 3-tab tour, and grounded engineering craftsmanship details.
- **First-Class Native AGY Swarm Observability Cockpit (`lib/swarm.ts`, `SubagentsCard.tsx`, `SessionRelBar.tsx`)**:
  - Read-only, mtime-cached discovery and parsing of Antigravity's native swarm metadata (`swarm.json`, `members.json`, `plan.json`, and bounded tail/head reads of `board.jsonl`) with reverse-lookup indexing from any worker back to its coordinator.
  - Full **Swarm Cockpit** UI displaying swarm title & goal, live pulsing `@rosterName` states (`working` / `waiting` / `stopped` / `killed`), assigned task titles, persisted `Flat | By Thread` grouping, `share` / `branch` worktree badges, `Board #seq` progress, stable deterministic plan/roster ordering (regular workers → infra helpers like `@monitor` → killed, eliminating live-poll row jumping), rolled-up swarm calls / tokens / USD / 5h & 7d quota burn, worker-view coordinator breadcrumbs, and `[Swarm @rosterName]` labels in the conversation switcher.
- **Interactive Historical Trend Explorer (`TrendChartCard.tsx`, `trendMath.ts`)**:
  - Removed the 32-call chart lock to expose full-session history across all 6 metrics (`TPS`, `TTFT`, `OUT`, `CACHE`, `CTX`, `QUOTA%`).
  - Added persisted range presets (`20 | 50 | 100 | All`), an interactive **Minimap Brush / Scrubber** (resizable handles, draggable body pan, track click-to-center, double-click reset), **canvas drag-to-zoom** marquee, cursor-centered `Ctrl`/`Cmd`/`Shift` + Wheel zoom, horizontal trackpad pan, `[-]` / `[+]` micro-buttons, and a smart **`Follow Live`** state machine.
  - Consolidated chart controls into a sleek 2-row header with human-rounded Y-axis ticks (`niceMax`), dual `#Seq` / `Time` X-axis toggle, a 4-cell viewport-recomputed summary stat strip (`LATEST + Δ`, `AVG`, `P95`, `PEAK`), `0 ms` SVG crosshair + structured popover, cross-metric compaction markers + SLA lines, and click-to-inspect drill-down into the Call Log.
- **OpenRouter-Style Tabbed Call Detail Inspector, Call Explorer & Export (`InvocationRow.tsx`, `CallLogCard.tsx`, `exportReport.ts`)**:
  - Upgraded expanded invocations into a 5-tab inspector (`Overview` · `Thinking` · `Tools` · `Reply` · `Raw`) featuring a 4-cell summary metric strip, proportional **Timing Waterfall** (`TTFT` / `Thinking` / `Tool Gen & TC-WAIT` / `Reply Stream`), and **Token & Cost Composition Bar**, plus a 2px bottom-edge latency proportion hairline on collapsed rows.
  - Added a **Call Explorer Toolbar** with instant search (`/`), anomaly filter chips (`Slow TTFT >3s`, `Low Cache <60%`, `Stall / Buf`, `Compacts`), shared model filter synced with the Trend Chart, metric sorting (`Timeline`, `Slowest`, `Highest TTFT`, `Lowest GEN TPS`, `Highest Cost / Quota`), and chart click-to-jump 1.2s highlight animation.
  - Added zero-dependency per-call (`[MD]` / `[JSON]`) and full-session (`Copy Session Report (MD)` / `Export Telemetry (JSON)` with clipboard fallback) diagnostic exports.
- **Live Tab Enhancements & Keyboard Ergonomics (`HeroSpeedCards.tsx`, `LiveTab.tsx`, `app.tsx`)**:
  - Added session-average `%` delta badge and an inline GEN TPS area sparkline to the hero speed card, plus a collapsible **Session Model Mix** comparison table when `≥ 2` routed models appear in a session.
  - Added global keyboard shortcuts (`1` / `2` / `3` tabs, `/` search focus, `Esc` clear/close) and `:focus-visible` accessibility rings.
- **Heuristic Chinese Locale Detection & 7-Day Caching (`lib/locale.ts`, `GET /api/locale`)**:
  - Multi-signal weighted scoring across env/OS primary & secondary locales, region tags, Chinese timezones, macOS/Linux Chinese input methods, and user-installed Chinese fonts (explicitly zero-weighting macOS system-bundled `PingFang.ttc` to prevent false positives), backed by memory + atomic disk caching with fingerprint invalidation and manual `localStorage` override priority.
- **Cross-Platform One-Line Installers, `--doctor` & Hardened Self-Upgrade (`scripts/install.sh`, `scripts/install.ps1`, `plugin/install.mjs`, `lib/updater.ts`)**:
  - Added POSIX `scripts/install.sh` (macOS/Linux) and `scripts/install.ps1` (Windows PowerShell 5.1+/7+) one-line installers with Node.js `22.18+` checks, strict GitHub URL validation, and zip-slip protection.
  - Expanded `plugin/install.mjs` with `--doctor` (6 health checks), `--check-update`, `--update`, `--target`, `--ref`, `--force`, `--no-build`, `--json`, and Windows junction support for `--link`.
  - Added in-app self-upgrade (`GET /api/update-status`, `POST /api/update-apply`, TopBar `↑ vX.Y.Z` pill, and **Account → Plugin & Updates** card) with HTTPS GitHub allowlist, manual redirect checks, pure-Node safe `.tar.gz`/`.zip` extraction, atomic swap + automatic rollback, dev-symlink protection, and SHA-256 backend diff restart detection.
- **Launch Website & Bilingual Documentation Suite (`site/`, `docs/`, `README*.md`)**:
  - Added a calm, editorial Vite + Preact + Tailwind CSS v4 launch website (`site/`) embedding the **real compiled AGY-HUD UI** (`LiveHudFrame` + `demo-bridge.js` with a sanitized 2-model Orchestrator demo, animated TTFT showcase, and clickable Swarm worker navigation), a compact 1-row **16-theme swatch scrubber** (12 Dark + 4 Light + `Default | Strong` contrast toggle), an OS-aware inline install switcher, `/pulse/` defaulting to 5m with live insights, and community credits & inspirations.
  - Refreshed `README.md`, `README.zh-CN.md`, and complete bilingual guides (`docs/INSTALLATION*.md`, `docs/GUIDE*.md`).
- **Multi-Store DB Discovery, Quota `k`-Fitter & Trace CLI**:
  - Auto-discovers and merges App, CLI (`agy`), ACP, and IDE sibling/running-process conversation stores (with persisted `discovered-roots.json`) into unified history, spend, and quota-pool accounting.
  - Added empirical Huber/Tukey IRLS `k`-multiplier & Claude 3-parameter token ridge quota solver ([quota-fitter.ts](plugin/sidecars/hud_panel/lib/quota-fitter.ts) & [quota-solver.ts](plugin/sidecars/hud_panel/lib/quota-solver.ts)) with adaptive `6σ` MAD outlier rejection, OOS validation guardrails, runway depletion forecasts, unattributed remote quota gap estimates, per-call/turn/session quota burn indicators, the Quota Rules card, and a 16w/52w daily activity heatmap.
  - Added `tools/hud-trace.mjs` and `tools/test/trace.test.mjs` for recording mid-execution LS + SQLite transitions, viewing timelines, and exporting sanitized regression fixtures.

### Changed

- **Node.js 22.18+ Sidecar Runtime**: Migrated sidecar backend modules to native TypeScript (`*.ts`) running directly on Node.js `22.18+` with built-in `node:sqlite` and zero runtime npm dependencies.
- **Plugin-Only Architecture**: Removed the legacy Python desktop pill, `--cli` / `--watch` modes, `pyproject.toml`, and `plugin/install_plugin.py`; AGY-HUD now ships cleanly as the native Antigravity 2.0 side-pane plugin installed via `scripts/install.{sh,ps1}` or `node plugin/install.mjs`.
- **LS Placeholder & Idle State Accuracy**: Expanded `KNOWN_LS_PLACEHOLDERS`, preserved fallback generator model from tail steps on synthetic fallbacks, and cleared stale `activeStep` / `currentModel.isActive` when LS reports idle.

### Fixed & Hardened

- **Security & Pulse Hardening**: Prevented `?feed=` query parameters on `/pulse/` from persisting into `localStorage` (session-only override), strictly enforced `https://status.cloud.google.com/` on all incident links across site/sidecar/Worker, added 5MB payload cap + schema/staleness validation (`>20m` falls back to direct OpenRouter), added exponential failure backoff (1–15m), fixed in-flight refresh race and `refresh`-while-disabled privacy bypass, switched sidecar cache writes to atomic compact temp-file rename, and fixed `deploy-cloudflare.yml` step `if:` secret reference.
- **Frontend Performance, Stability & Accessibility**: Isolated live 250ms/1s clock ticks into `NowContext` (`useNow.tsx`) and wrapped heavy cards/rows (`TrendChartCard`, `GlobalTrendView`, `InvocationRow`, `CompactCard`, `GeminiPulseCard`, `SubagentsCard`) in `memo` with per-row detail props; fixed Session ↔ Global `ResizeObserver` and wheel-zoom listener detachment via `useElementWidth` and callback refs; split `TrendChartCard.tsx` into `trend/{modelLabels,TrendPopover,TrendMinimap}`; added keyboard navigation + `aria-live` announcements on Trend Chart & Minimap; switched pending swarm member buttons to `aria-disabled` with `sr-only` state labels; and replaced string-comparison language checks with `Translations.lang`.

---

## v1.1.0 — Live Streaming, Target Stability & Phase Diagnostics

- **Per-Call Phase & Tool-Stall Diagnostics**: Separates post-TTFT thinking time (`THK`) from tool-call argument streaming time (`TOOL GEN` / `TC-WAIT`) on tool-invoking turns, and clamps `TOOL TIME` start timestamps to planner completion so multi-tool streaming no longer inflates tool execution totals.
- **Unfrozen Live Streaming & Auto-Scroll**: Raised `THINKING` / `REPLY` detail caps from `1,200` to `60,000` chars with a `24,000`-char sliding tail window during live streaming, fixed live ETag signatures to track raw unclipped char lengths, warmed Language Server model aliases (`-high` / `-low`) on startup, and added sticky bottom auto-scroll during live generation.
- **Deterministic Conversation Targeting**: Eliminated `Calls` count oscillation (`3 ↔ 6`) during early turns by removing stale startup `app.config.conversationId` fallbacks, preserving zero-byte WAL checkpoint timestamps, ranking idle conversations by true protobuf step / LS activity timestamps (preferring `main` over `subagent` sessions), and serializing frontend `poll()` requests with `AbortController` + sequence guards.
- **Accurate Sustained `AVG GEN` & Hardened Runtime**: Excluded single-packet `BUF` responses from `avgGenTps` / `avg_gen_tps` in both Node and Python telemetry stores so weighted averages never exceed `PEAK TPS`, restricted LS TLS/HTTP fallbacks strictly to loopback hosts, extracted pricing rules into `pricing.json` with background DB indexing, made `desktop.cli --cli` / `--watch` independent of `tkinter` (`--data-dir` + `ANTIGRAVITY_APP_DATA_DIR`), added macOS right-click bindings (`<Button-2>`, `<Control-Button-1>`), and added zero-dependency Node + Python unit test suites.

---

## v1.0.0 — Initial Public Release

- Pure-stdlib Python desktop floating HUD pill (`desktop/`) with CLI and `--watch` modes.
- Native Antigravity 2.0 auxiliary side-pane UI plugin (`plugin/`) powered by `node:sqlite`.
- Read-only SQLite + WAL mtime polling (`?mode=ro`) and wire-type protobuf decoder.
- Separate `GEN TPS` vs `E2E TPS` (including TTFT) tracking with millisecond single-packet `BUF` spike detection.
- Raw model identifier priority (`f1.f19`, e.g. `GEMINI-3.8-FLASH-K`) and real protobuf context budget (`f1.f9.f10.f4`).
- Default crisp English abbreviation HUD with live `EN / 中文` switcher in both UIs.
