/* AGY-HUD Website Live Demo Bridge
 *
 * Mounts the 100% real compiled `web/` HUD inside the launch website without
 * duplicating any UI code. Intercepts the 5 read-only `/api/*` sidecar endpoints
 * via `window.sidecar.fetch` and relays Antigravity host CSS variables directly
 * into `:root` so `useThemeSync.ts` adapts live to every Antigravity theme.
 */
(function () {
  var params = new URLSearchParams(location.search);
  var initialLang = params.get('lang') === 'zh' ? 'zh' : 'en';
  var bootNowMs = Date.now();
  var currentLang = initialLang;
  var appliedHostVarKeys = [];
  var etagCounter = 1;
  var pulseEnabled = true;
  var liveTtftSim = null; // { startMs, firstTokenAtMs, endAtMs }
  var liveTtftTimers = [];
  var navActionSeq = 0;

  function clearLiveTtftTimers() {
    for (var i = 0; i < liveTtftTimers.length; i++) {
      clearTimeout(liveTtftTimers[i]);
    }
    liveTtftTimers = [];
  }

  function stopLiveTtftSim() {
    clearLiveTtftTimers();
    if (liveTtftSim) {
      liveTtftSim = null;
      etagCounter += 1;
    }
  }

  function flashHighlight(el) {
    if (!el || !el.classList) return;
    el.classList.remove('is-jump-highlight');
    void el.offsetWidth;
    el.classList.add('is-jump-highlight');
    setTimeout(function () {
      if (el && el.classList) el.classList.remove('is-jump-highlight');
    }, 1300);
  }

  // Scroll ONLY inside the iframe viewport — never call Element.scrollIntoView(), which
  // propagates across the iframe boundary and hijacks the parent website's scroll position.
  function scrollSelfTo(el, align, opts) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return;
    var rect = el.getBoundingClientRect();
    var dock = document.querySelector('.hud-sticky-dock');
    var stickyH = dock ? Math.ceil(dock.getBoundingClientRect().height) + 10 : 72;
    var skipIfVisible = Boolean(opts && opts.skipIfVisible);

    // On tall desktop viewports, if the target card is already comfortably visible below
    // the sticky dock, avoid an unnecessary jump and let flashHighlight draw the eye calmly.
    if (skipIfVisible && rect.top >= stickyH && rect.bottom <= window.innerHeight - 10) {
      return;
    }

    // Reserve extra clearance when scrolling down on the Live tab from top, since PulseBar
    // expands (+28px) once HeroSpeedCards passes the top sentinel.
    var reservePulseBar = Boolean(opts && opts.liveTab && window.scrollY < 48);
    var effectiveStickyH = reservePulseBar ? Math.max(stickyH, 86) : stickyH;

    var targetY;
    if (align === 'center') {
      var usableH = Math.max(120, window.innerHeight - effectiveStickyH);
      var offset = rect.height < usableH ? effectiveStickyH + (usableH - rect.height) / 2 : effectiveStickyH;
      targetY = window.scrollY + rect.top - offset;
    } else {
      targetY = window.scrollY + rect.top - effectiveStickyH;
    }
    window.scrollTo({ top: Math.max(0, Math.round(targetY)), behavior: 'smooth' });
  }

  function closeOpenDialogs() {
    var dlg = document.querySelector('[role="dialog"]');
    if (!dlg) return;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  }

  function waitForEl(id, seq, cb, triesLeft) {
    if (seq !== navActionSeq) return;
    var el = document.getElementById(id);
    if (el) {
      var done = function () {
        if (seq === navActionSeq) cb(el);
      };
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(function () {
          requestAnimationFrame(done);
        });
      } else {
        done();
      }
      return;
    }
    var left = typeof triesLeft === 'number' ? triesLeft : 8;
    if (left <= 0) return;
    setTimeout(function () {
      waitForEl(id, seq, cb, left - 1);
    }, 60);
  }

  function syncLangFromStorage() {
    try {
      var stored = localStorage.getItem('agy_hud_lang');
      if ((stored === 'en' || stored === 'zh') && stored !== currentLang) {
        currentLang = stored;
        etagCounter += 1;
      }
    } catch (_) {
      /* ignore */
    }
  }

  function nudgeHudPoll() {
    try {
      document.dispatchEvent(new Event('visibilitychange'));
    } catch (_) {
      /* ignore */
    }
  }

  function startLiveTtftSim() {
    clearLiveTtftTimers();
    var now = Date.now();
    // 5.6s waiting for first token (climbs calm -> amber -> red), then 4.6s live streaming
    liveTtftSim = {
      startMs: now,
      firstTokenAtMs: now + 5600,
      endAtMs: now + 10200,
    };
    etagCounter += 1;
    nudgeHudPoll();
    liveTtftTimers.push(
      setTimeout(function () {
        etagCounter += 1;
        nudgeHudPoll();
      }, 5620),
    );
    liveTtftTimers.push(
      setTimeout(function () {
        liveTtftSim = null;
        etagCounter += 1;
        nudgeHudPoll();
      }, 10250),
    );
  }

  function getSimulatedActiveStep(isZh) {
    if (!liveTtftSim) return null;
    var now = Date.now();
    if (now >= liveTtftSim.endAtMs) {
      liveTtftSim = null;
      return null;
    }
    var isStreaming = now >= liveTtftSim.firstTokenAtMs;
    return {
      stepIdx: 134,
      stepType: 15,
      status: 8,
      statusName: isStreaming ? 'GENERATING' : 'WAITING',
      model: 'gemini-pro-orchestrator-neon',
      modelId: 'gemini-pro-orchestrator-neon',
      modelDisplay: 'Orchestrator (Neon)',
      createdAtMs: liveTtftSim.startMs,
      streamStartMs: isStreaming ? liveTtftSim.firstTokenAtMs : 0,
      thinkingPreview: isStreaming
        ? (isZh
            ? '首字在 5.6s 到达，已锁定 TTFT 并切入高速流式输出。'
            : 'First token locked at 5.6s; now streaming smoothly.')
        : '',
      replyPreview: isStreaming
        ? (isZh
            ? '已定位配额校准回归边界，正在流式输出修复补丁与回归测试用例…'
            : 'Located quota solver edge case; streaming patch and regression test assertions…')
        : '',
      toolCalls: [],
    };
  }

  // Always start the website demo cleanly on the requested language & Live tab
  try {
    localStorage.setItem('agy_hud_lang', initialLang);
    localStorage.setItem('agy_hud_lang_source', 'user');
    if (!sessionStorage.getItem('agy_hud_demo_booted')) {
      localStorage.setItem('agy_hud_tab', 'live');
      sessionStorage.setItem('agy_hud_demo_booted', '1');
    }
  } catch (_) {
    /* ignore */
  }

  // Lazy-build language fixtures on demand so first paint only computes the active locale
  var fixtures = {};

  function getFx(lang) {
    var key = lang || currentLang;
    if (!fixtures[key]) {
      fixtures[key] = window.__AGY_HUD_BUILD_FIXTURE__(key, bootNowMs);
    }
    return fixtures[key];
  }

  var WORKER_MODEL_META = {
    'gemini-pro-orchestrator-neon': { model: 'gemini-pro-orchestrator-neon', modelId: 'gemini-pro-orchestrator-neon', modelDisplay: 'Orchestrator (Neon)', pricingKey: 'gemini-4-neon', pool: 'gemini', baseTps: 112, baseTtft: 1.44 },
    'gemini-flash-worker-agy': { model: 'gemini-flash-worker-agy', modelId: 'gemini-flash-worker-agy', modelDisplay: 'Gemini 4 Hydrogen (Orchestrator)', pricingKey: 'gemini-4-hydrogen', pool: 'gemini', baseTps: 154, baseTtft: 0.92 },
    'gemini-4-neon': { model: 'gemini-4-neon', modelId: 'gemini-4-neon', modelDisplay: 'Gemini 4 Neon (High)', pricingKey: 'gemini-4-neon', pool: 'gemini', baseTps: 112, baseTtft: 1.48 },
    'gemini-4-hydrogen': { model: 'gemini-4-hydrogen', modelId: 'gemini-4-hydrogen', modelDisplay: 'Gemini 4 Hydrogen (High)', pricingKey: 'gemini-4-hydrogen', pool: 'gemini', baseTps: 146, baseTtft: 1.12 },
    'gemini-4-carbon': { model: 'gemini-4-carbon', modelId: 'gemini-4-carbon', modelDisplay: 'Gemini 4 Carbon (High)', pricingKey: 'gemini-4-pro-preview', pool: 'gemini', baseTps: 94, baseTtft: 1.85 },
    'claude-opus-5-5-high': { model: 'claude-opus-5-5-high', modelId: 'claude-opus-5-5-high', modelDisplay: 'Claude Opus 5.5 (High)', pricingKey: 'claude-opus-5-5', pool: 'claude_gpt', baseTps: 116, baseTtft: 2.15 },
  };

  function buildWorkerSnapshot(baseSnap, workerId) {
    var children = (baseSnap.sessionInfo && baseSnap.sessionInfo.childSessions) || [];
    var child = children.find(function (c) {
      return c.id === workerId;
    });
    if (!child || !child.swarm) return baseSnap;

    var swarm = baseSnap.sessionInfo.swarm;
    var sliceCount = Math.max(8, Math.min(34, child.calls || 16));
    var rawInvs = (baseSnap.invocations || []).slice(-sliceCount);
    var mKey = child.swarm.model || 'gemini-4-neon';
    var meta = WORKER_MODEL_META[mKey] || WORKER_MODEL_META['gemini-4-neon'];
    var scaleCost = rawInvs.length > 0 && child.costUSD > 0
      ? child.costUSD / rawInvs.reduce(function (s, r) { return s + (r.costUSD || 0.04); }, 0)
      : 1;
    var scaleOut = rawInvs.length > 0 && child.outputTokens > 0
      ? child.outputTokens / rawInvs.reduce(function (s, r) { return s + (r.outputTokens || 400); }, 0)
      : 1;

    var invs = rawInvs.map(function (r, idx) {
      var outTok = Math.max(60, Math.round((r.outputTokens || 400) * scaleOut));
      var tps = Math.max(52, Math.round((meta.baseTps + ((idx * 17) % 29) - 14) * 10) / 10);
      var ttft = Math.max(0.75, Math.round((meta.baseTtft + (((idx * 13) % 15) - 7) * 0.08) * 100) / 100);
      var genSec = Math.round((outTok / tps) * 100) / 100;
      var cost = Math.round((r.costUSD || 0.04) * scaleCost * 10000) / 10000;
      var q5 = meta.pool === 'claude_gpt' ? Math.round(cost * 4.83 * 1000) / 1000 : Math.round((cost / 6.0) * 1000) / 1000;
      return Object.assign({}, r, {
        idx: idx,
        stepIdx: idx * 2 + 2,
        turnIndex: Math.floor(idx / 4) + 1,
        model: meta.model,
        modelId: meta.modelId,
        modelDisplay: meta.modelDisplay,
        pricingKey: meta.pricingKey,
        quotaPool: meta.pool,
        outputTokens: outTok,
        thinkingTokens: meta.pool === 'claude_gpt' ? 0 : Math.round(outTok * 0.35),
        candidateTokens: meta.pool === 'claude_gpt' ? outTok : Math.round(outTok * 0.65),
        ttftSec: ttft,
        genSec: genSec,
        totalSec: Math.round((ttft + genSec) * 100) / 100,
        genTps: tps,
        e2eTps: Math.round((outTok / Math.max(0.5, ttft + genSec)) * 10) / 10,
        costUSD: cost,
        quotaPct5h: q5,
        quotaPct7d: Math.round((q5 / (meta.pool === 'claude_gpt' ? 2 : 4)) * 1000) / 1000,
      });
    });
    var latest = invs[invs.length - 1] || baseSnap.latest;
    var avgGenTps = invs.length ? invs.reduce(function (s, r) { return s + r.genTps; }, 0) / invs.length : meta.baseTps;
    var avgTtftSec = invs.length ? invs.reduce(function (s, r) { return s + r.ttftSec; }, 0) / invs.length : meta.baseTtft;
    var peakGenTps = invs.reduce(function (m, r) { return Math.max(m, r.genTps); }, meta.baseTps);

    return Object.assign({}, baseSnap, {
      conversationId: child.id,
      etag: 'demo-worker-' + child.swarm.rosterName + '-' + currentLang + '-' + etagCounter,
      serverTimeMs: Date.now(),
      currentModel: {
        model: meta.model,
        modelId: meta.modelId,
        modelDisplay: meta.modelDisplay,
        isActive: child.swarm.swarmState === 'working',
        stepType: 15,
        toolName: '',
      },
      latest: latest,
      latestSustained: latest,
      invocations: invs,
      turns: [
        {
          turnIndex: 1,
          stepIdx: 1,
          timestampMs: invs[0] ? invs[0].timestampMs - 2000 : Date.now() - 120_000,
          promptPreview: child.swarm.taskTitle || child.title,
          promptFull: child.swarm.taskTitle || child.title,
          isCompact: false,
          compactCount: 0,
          callCount: invs.length,
          outputTokens: child.outputTokens || invs.reduce(function (s, r) { return s + r.outputTokens; }, 0),
          totalSec: Math.round(invs.reduce(function (s, r) { return s + r.totalSec; }, 0) * 10) / 10,
        },
      ],
      summary: Object.assign({}, baseSnap.summary, {
        count: invs.length,
        userTurns: 1,
        totalOutput: child.outputTokens || baseSnap.summary.totalOutput,
        totalCostUSD: child.costUSD || baseSnap.summary.totalCostUSD,
        totalSavedUSD: child.savedUSD || baseSnap.summary.totalSavedUSD,
        avgGenTps: Math.round(avgGenTps * 10) / 10,
        avgTtftSec: Math.round(avgTtftSec * 100) / 100,
        peakGenTps: Math.round(peakGenTps * 10) / 10,
        pricedCount: invs.length,
        unpricedCount: 0,
        sessionQuota: child.quotaUsage || baseSnap.summary.sessionQuota,
      }),
      sessionInfo: {
        id: child.id,
        title: '@' + child.swarm.rosterName + ' · ' + (child.swarm.taskTitle || child.title),
        kind: 'subagent',
        subagentType: 'swarm_worker',
        quotaUsage: child.quotaUsage || baseSnap.summary.sessionQuota,
        parentSession: {
          id: baseSnap.conversationId,
          title: swarm.swarmTitle || baseSnap.sessionInfo.title,
          quotaUsage: baseSnap.summary.sessionQuota,
        },
        childSessions: [],
        swarm: Object.assign({}, swarm, {
          isCoordinatorView: false,
          selfMember: child.swarm,
        }),
      },
    });
  }

  function jsonResponse(data, status) {
    var code = status || 200;
    return {
      ok: code >= 200 && code < 300,
      status: code,
      headers: {
        get: function (name) {
          return String(name || '').toLowerCase() === 'content-type'
            ? 'application/json; charset=utf-8'
            : null;
        },
      },
      json: function () {
        return Promise.resolve(data);
      },
      text: function () {
        return Promise.resolve(JSON.stringify(data));
      },
    };
  }

  function demoFetch(input, init) {
    syncLangFromStorage();
    var rawUrl = typeof input === 'string' ? input : (input && input.url) || '/';
    var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    var url = new URL(rawUrl, location.origin);
    var fx = getFx();

    if (url.pathname.endsWith('/api/stats')) {
      var reqConv = url.searchParams.get('conversationId') || url.searchParams.get('conv') || '';
      var reqEtag = url.searchParams.get('etag') || '';
      var isSwitchingWorker = Boolean(reqConv && reqConv !== fx.snapshot.conversationId);
      var simActive = isSwitchingWorker ? null : getSimulatedActiveStep(currentLang === 'zh');
      var pulsePayload = fx.snapshot.geminiPulse
        ? Object.assign({}, fx.snapshot.geminiPulse, { enabled: pulseEnabled })
        : { enabled: pulseEnabled, available: false, models: [] };

      if (!isSwitchingWorker) {
        var coordEtag =
          'demo-coord-' +
          currentLang +
          '-' +
          (pulseEnabled ? 'p1' : 'p0') +
          '-' +
          etagCounter +
          (simActive ? (simActive.streamStartMs > 0 ? '-stream' : '-wait') : '');
        if (reqEtag && reqEtag === coordEtag) {
          return Promise.resolve(
            jsonResponse({ unchanged: true, etag: coordEtag, serverTimeMs: Date.now() }),
          );
        }
        var snap = Object.assign({}, fx.snapshot, {
          serverTimeMs: Date.now(),
          activeStep: simActive,
          geminiPulse: pulsePayload,
          currentModel: simActive
            ? Object.assign({}, fx.snapshot.currentModel, {
                model: simActive.model,
                modelId: simActive.modelId,
                modelDisplay: simActive.modelDisplay,
                isActive: true,
                stepType: 15,
                statusName: simActive.statusName,
              })
            : fx.snapshot.currentModel,
          etag: coordEtag,
        });
        return Promise.resolve(jsonResponse(snap));
      }

      var workerSnap = Object.assign({}, buildWorkerSnapshot(fx.snapshot, reqConv), {
        geminiPulse: pulsePayload,
      });
      workerSnap.etag = workerSnap.etag + (pulseEnabled ? '-p1' : '-p0');
      if (reqEtag && reqEtag === workerSnap.etag) {
        return Promise.resolve(
          jsonResponse({ unchanged: true, etag: workerSnap.etag, serverTimeMs: Date.now() }),
        );
      }
      if (window.scrollY > 120) {
        setTimeout(function () {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }, 60);
      }
      return Promise.resolve(jsonResponse(workerSnap));
    }

    if (url.pathname.endsWith('/api/call-detail')) {
      var kind = url.searchParams.get('kind') || 'inv';
      var id = Number(url.searchParams.get('id') || 0);
      var reqConvId = url.searchParams.get('conversationId') || url.searchParams.get('conv') || '';
      var baseConvId = fx.snapshot.conversationId;
      var key = kind + ':' + id;
      var details = fx.callDetails || {};
      var detail =
        (reqConvId && details[reqConvId + ':' + key]) ||
        details[baseConvId + ':' + key] ||
        details[key] ||
        details[baseConvId + ':inv:63'] || {
          thinkingPreview: '',
          replyPreview: '',
          toolCalls: [],
        };
      return Promise.resolve(jsonResponse({ ok: true, found: true, detail: detail }));
    }

    if (url.pathname.endsWith('/api/locale')) {
      return Promise.resolve(
        jsonResponse({ ok: true, lang: currentLang, source: 'demo', confidence: 1 }),
      );
    }

    if (url.pathname.endsWith('/api/update-status')) {
      return Promise.resolve(jsonResponse(fx.updateStatus));
    }

    if (url.pathname.endsWith('/api/update-prefs')) {
      try {
        var prefBody = init && init.body ? JSON.parse(String(init.body)) : {};
        if (typeof prefBody.autoUpdateEnabled === 'boolean') {
          fx.updateStatus.autoUpdateEnabled = prefBody.autoUpdateEnabled;
        }
      } catch (_) {}
      return Promise.resolve(jsonResponse(fx.updateStatus));
    }

    if (url.pathname.endsWith('/api/refresh-quota')) {
      return Promise.resolve(jsonResponse({ ok: true, refreshed: true }));
    }

    if (url.pathname.endsWith('/api/gemini-pulse')) {
      if (method === 'POST' && init && typeof init.body === 'string') {
        try {
          var body = JSON.parse(init.body);
          if (typeof body.enabled === 'boolean') {
            pulseEnabled = body.enabled;
            etagCounter += 1;
          }
        } catch (_) {
          /* ignore */
        }
      }
      var gp = fx.snapshot.geminiPulse
        ? Object.assign({}, fx.snapshot.geminiPulse, { enabled: pulseEnabled })
        : { enabled: pulseEnabled, available: false, models: [] };
      return Promise.resolve(jsonResponse(gp));
    }

    if (url.pathname.endsWith('/api/global-calls')) {
      var winGc = url.searchParams.get('window') || '1h';
      if (winGc !== '1h' && winGc !== '6h' && winGc !== '24h' && winGc !== '7d' && winGc !== '30d') winGc = '1h';
      var famGc = url.searchParams.get('family') || 'all';
      var nowGc = Date.now();
      var durMap = { '1h': 3600e3, '6h': 6 * 3600e3, '24h': 24 * 3600e3, '7d': 7 * 86400e3, '30d': 30 * 86400e3 };
      var bMsMap = { '1h': 5 * 60e3, '6h': 15 * 60e3, '24h': 30 * 60e3, '7d': 6 * 3600e3, '30d': 86400e3 };
      var bCount = winGc === '1h' ? 12 : winGc === '6h' ? 18 : winGc === '24h' ? 16 : winGc === '7d' ? 20 : 24;
      var stepMs = bMsMap[winGc];
      var callScale = winGc === '1h' ? 0.08 : winGc === '6h' ? 0.2 : winGc === '24h' ? 0.38 : winGc === '7d' ? 1 : 4;
      var demoModels = [
        { family: 'gemini-4-neon', poolKey: 'gemini', calls: Math.max(12, Math.round(612 * callScale)), conversations: winGc === '1h' ? 3 : winGc === '6h' ? 5 : winGc === '24h' ? 6 : 38, sources: { app: 600, cli: 12, ide: 0 }, ttftP50: 4.82, ttftP90: 9.4, ttftP95: 12.1, ttftAvg: 5.45, slow3Count: 520, slow10Count: 44, tpsP50: 176.4, tpsAvg: 184.2, cacheHitPct: 94.2, coldCalls: 26, promptCalls: 612, cachedInput: 128400000, newInput: 7900000, outputTokens: 840000, costUSD: Number((46.8 * callScale).toFixed(2)), savedUSD: Number((284.5 * callScale).toFixed(2)), medianPromptTokens: 192000 },
        { family: 'gemini-4-hydrogen', poolKey: 'gemini', calls: Math.max(5, Math.round(196 * callScale)), conversations: winGc === '1h' ? 2 : winGc === '6h' ? 3 : winGc === '24h' ? 4 : 21, sources: { app: 170, cli: 26, ide: 0 }, ttftP50: 2.35, ttftP90: 5.1, ttftP95: 7.4, ttftAvg: 2.88, slow3Count: 64, slow10Count: 4, tpsP50: 312.0, tpsAvg: 328.5, cacheHitPct: 90.8, coldCalls: 14, promptCalls: 196, cachedInput: 19600000, newInput: 1980000, outputTokens: 210000, costUSD: Number((5.4 * callScale).toFixed(2)), savedUSD: Number((32.1 * callScale).toFixed(2)), medianPromptTokens: 86000 },
        { family: 'claude-opus-5-5', poolKey: 'claude_gpt', calls: Math.max(2, Math.round(64 * callScale)), conversations: winGc === '1h' ? 1 : winGc === '6h' ? 2 : winGc === '24h' ? 2 : 9, sources: { app: 64, cli: 0, ide: 0 }, ttftP50: 3.9, ttftP90: 8.6, ttftP95: 10.8, ttftAvg: 4.6, slow3Count: 41, slow10Count: 6, tpsP50: 112.4, tpsAvg: 118.0, cacheHitPct: 84.6, coldCalls: 9, promptCalls: 64, cachedInput: 8400000, newInput: 1530000, outputTokens: 96000, costUSD: Number((11.2 * callScale).toFixed(2)), savedUSD: Number((54.0 * callScale).toFixed(2)), medianPromptTokens: 138000 },
      ];
      var activeModels = famGc !== 'all' ? demoModels.filter(function (m) { return m.family === famGc; }) : demoModels;
      if (!activeModels.length) { famGc = 'all'; activeModels = demoModels; }
      var sumCalls = activeModels.reduce(function (a, m) { return a + m.calls; }, 0);
      var sumConvs = activeModels.reduce(function (a, m) { return a + m.conversations; }, 0);
      var sumCached = activeModels.reduce(function (a, m) { return a + m.cachedInput; }, 0);
      var sumNew = activeModels.reduce(function (a, m) { return a + m.newInput; }, 0);
      var sumOut = activeModels.reduce(function (a, m) { return a + m.outputTokens; }, 0);
      var sumCost = activeModels.reduce(function (a, m) { return a + m.costUSD; }, 0);
      var sumSaved = activeModels.reduce(function (a, m) { return a + m.savedUSD; }, 0);
      var sumCold = activeModels.reduce(function (a, m) { return a + m.coldCalls; }, 0);
      var sumSlow10 = activeModels.reduce(function (a, m) { return a + m.slow10Count; }, 0);
      var refModel = activeModels[0];
      var buckets = [];
      for (var bi = 0; bi < bCount; bi++) {
        var bStart = nowGc - (bCount - bi) * stepMs;
        var wave = Math.sin(bi * 0.7) * 0.16;
        var dObj = new Date(bStart);
        var bLabel = winGc === '30d'
          ? String(dObj.getMonth() + 1).padStart(2, '0') + '-' + String(dObj.getDate()).padStart(2, '0')
          : String(dObj.getHours()).padStart(2, '0') + ':' + String(dObj.getMinutes()).padStart(2, '0');
        buckets.push({
          bucketMs: bStart,
          bucketEndMs: bStart + stepMs,
          label: bLabel,
          calls: Math.max(4, Math.round((sumCalls / bCount) * (1 + wave))),
          conversations: Math.max(1, Math.round(sumConvs / Math.max(3, bCount / 3))),
          ttftP50: Number((refModel.ttftP50 * (1 + wave * 0.8)).toFixed(2)),
          ttftP95: Number((refModel.ttftP95 * (1 + wave * 0.9)).toFixed(2)),
          ttftAvg: Number((refModel.ttftAvg * (1 + wave * 0.7)).toFixed(2)),
          tpsP50: Number((refModel.tpsP50 * (1 - wave * 0.35)).toFixed(1)),
          tpsAvg: Number((refModel.tpsAvg * (1 - wave * 0.3)).toFixed(1)),
          cacheHitPct: Number(Math.min(99, Math.max(68, refModel.cacheHitPct - wave * 12)).toFixed(1)),
          cachedInput: Math.round(sumCached / bCount),
          newInput: Math.round(sumNew / bCount),
          outputTokens: Math.round(sumOut / bCount),
          costUSD: Number((sumCost / bCount).toFixed(3)),
          savedUSD: Number((sumSaved / bCount).toFixed(3)),
          coldCalls: bi % 4 === 0 ? 2 : 0,
          slow10Count: bi % 3 === 0 ? 3 : 1,
          medianPromptTokens: refModel.medianPromptTokens,
        });
      }
      var demoCid = fx.snapshot.conversationId;
      var demoTitle = fx.snapshot.conversationTitle || 'Demo Session';
      var demoFeed = [
        { ts: nowGc - 18 * 60e3, convId: demoCid, convTitle: demoTitle, source: 'app', family: refModel.family, poolKey: refModel.poolKey, ttftSec: 16.4, genTps: 162.5, newInput: 9800, cachedInput: 342000, outputTokens: 1840, totalPromptTokens: 351800, cacheHitPct: 97.2, costUSD: 0.24, savedUSD: 1.48, isCold: false, isSlowTtft: true, isSevereTtft: true },
        { ts: nowGc - 52 * 60e3, convId: demoCid, convTitle: 'API refactor & cache audit', source: 'cli', family: refModel.family, poolKey: refModel.poolKey, ttftSec: 14.8, genTps: 188.2, newInput: 186000, cachedInput: 12000, outputTokens: 2100, totalPromptTokens: 198000, cacheHitPct: 6.1, costUSD: 0.52, savedUSD: 0.04, isCold: true, isSlowTtft: true, isSevereTtft: true },
        { ts: nowGc - 115 * 60e3, convId: demoCid, convTitle: demoTitle, source: 'app', family: refModel.family, poolKey: refModel.poolKey, ttftSec: 8.2, genTps: 195.0, newInput: 42000, cachedInput: 112000, outputTokens: 1250, totalPromptTokens: 154000, cacheHitPct: 72.7, costUSD: 0.19, savedUSD: 0.42, isCold: true, isSlowTtft: true, isSevereTtft: false },
      ];
      return Promise.resolve(jsonResponse({
        available: true,
        generatedAtMs: nowGc,
        window: winGc,
        windowStartMs: nowGc - durMap[winGc],
        windowEndMs: nowGc,
        bucketMs: stepMs,
        family: famGc,
        suggestedWindow: null,
        indexing: false,
        indexedCount: 48,
        dbCount: 48,
        summary: {
          calls: sumCalls,
          conversations: sumConvs,
          sources: { app: sumCalls - 38, cli: 38, ide: 0 },
          ttft: { n: sumCalls, p50: refModel.ttftP50, p90: refModel.ttftP90, p95: refModel.ttftP95, avg: refModel.ttftAvg, max: 16.4, slow3: Math.round(sumCalls * 0.72), slow10: sumSlow10 },
          tps: { n: Math.round(sumCalls * 0.86), p50: refModel.tpsP50, avg: refModel.tpsAvg, peak: 384.2 },
          cache: { hitPct: Number(((sumCached / Math.max(1, sumCached + sumNew)) * 100).toFixed(1)), cachedInput: sumCached, newInput: sumNew, outputTokens: sumOut, savedUSD: sumSaved, coldCalls: sumCold, promptCalls: sumCalls },
          costUSD: Number(sumCost.toFixed(2)),
          avgPromptTokens: refModel.medianPromptTokens,
          medianPromptTokens: refModel.medianPromptTokens,
        },
        models: demoModels,
        buckets: buckets,
        anomalies: { slowest: demoFeed, coldest: demoFeed.filter(function (x) { return x.isCold; }), recent: demoFeed },
      }));
    }

    if (url.pathname.endsWith('/api/runtime/diagnose')) {
      var diagReport = {
        ranAtMs: Date.now(),
        verdict: 'ok',
        summary: 'Local network healthy (TLS 82ms, h2)',
        checks: [
          { id: 'local_ls', status: 'ok', latencyMs: 2, detail: '127.0.0.1:59685 reachable' },
          { id: 'dns', status: 'ok', latencyMs: 14, detail: 'generativelanguage.googleapis.com -> 172.217.114.4' },
          { id: 'tls_alpn', status: 'ok', latencyMs: 82, detail: 'TLSv1.3 · ALPN h2' },
          { id: 'proxy', status: 'skip', latencyMs: null, detail: 'No system or env proxy configured' },
          { id: 'cloud_http', status: 'ok', latencyMs: 96, detail: 'HTTP 204 (gstatic 204)' },
        ],
      };
      window.__agyDemoLastDiag = diagReport;
      return Promise.resolve(jsonResponse(diagReport));
    }

    if (url.pathname.endsWith('/api/runtime')) {
      var nowRt = Date.now();
      var convId = fx.snapshot.conversationId;
      var convTitle = fx.snapshot.conversationTitle || 'Demo Session';
      var mb = 1024 * 1024;
      var rtSnap = {
        available: true,
        collectedAtMs: nowRt,
        collectDurationMs: 184,
        platform: 'darwin',
        hostname: 'macbook-pro.local',
        memoryMetric: 'footprint',
        targetConversation: { id: convId, title: convTitle },
        totals: {
          processCount: 9,
          totalRssBytes: 1712 * mb,
          totalRawRssBytes: 2480 * mb,
          totalCpuPct: 18.4,
          cpuCores: 12,
          cpuNormalizedPct: 1.5,
          cpuMetricSource: 'ps_pcpu',
          systemTotalMemBytes: 36 * 1024 * mb,
          pctOfSystemMem: 4.6,
          externalHostCount: 2,
          activeSocketCount: 14,
          closeWaitCount: 0,
          listenPortCount: 4,
          liveSubcommandCount: 2,
          totalBytesIn: 148 * mb,
          totalBytesOut: 42 * mb,
          totalRxBytesPerSec: 18400,
          totalTxBytesPerSec: 4200,
          trafficAvailable: true,
        },
        categories: [
          { category: 'ui', count: 3, rssBytes: 910 * mb, cpuPct: 11.2, pctOfRss: 53.2 },
          { category: 'ls', count: 1, rssBytes: 540 * mb, cpuPct: 4.8, pctOfRss: 31.5 },
          { category: 'subcmd', count: 2, rssBytes: 138 * mb, cpuPct: 1.4, pctOfRss: 8.1 },
          { category: 'sidecar', count: 2, rssBytes: 86 * mb, cpuPct: 0.8, pctOfRss: 5.0 },
          { category: 'mcp', count: 1, rssBytes: 38 * mb, cpuPct: 0.2, pctOfRss: 2.2 },
        ],
        processes: [
          { pid: 17216, ppid: 1, depth: 0, category: 'ui', label: 'Antigravity Main', roleDetail: 'Electron Main Process', cpuPct: 1.6, memBytes: 120 * mb, rssBytes: 360 * mb, elapsedSec: 14200, state: 'S', commandRedacted: '/Applications/Antigravity.app/Contents/MacOS/Antigravity', socketCount: 4, closeWaitCount: 0, listenPorts: [59684], attributionKind: 'shared' },
          { pid: 17624, ppid: 17216, depth: 1, category: 'ui', label: 'Antigravity Renderer', roleDetail: 'Window / WebView UI · #7', cpuPct: 5.4, memBytes: 480 * mb, rssBytes: 790 * mb, elapsedSec: 14190, state: 'S', commandRedacted: '/Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper (Renderer)', socketCount: 0, closeWaitCount: 0, listenPorts: [], attributionKind: 'shared' },
          { pid: 17223, ppid: 17216, depth: 1, category: 'ui', label: 'Antigravity GPU', roleDetail: 'GPU Compositor', cpuPct: 4.2, memBytes: 310 * mb, rssBytes: 240 * mb, elapsedSec: 14198, state: 'S', commandRedacted: '/Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper --type=gpu-process', socketCount: 0, closeWaitCount: 0, listenPorts: [], attributionKind: 'shared' },
          { pid: 17618, ppid: 17216, depth: 1, category: 'ls', label: 'Language Server', roleDetail: 'Hub · standalone', cpuPct: 4.8, memBytes: 540 * mb, rssBytes: 710 * mb, elapsedSec: 14180, state: 'S', commandRedacted: '/Applications/Antigravity.app/Contents/Resources/bin/language_server --standalone --subclient_type hub', socketCount: 8, closeWaitCount: 0, listenPorts: [59685], bytesIn: 142 * mb, bytesOut: 38 * mb, rxBytesPerSec: 16200, txBytesPerSec: 3900, attributionKind: 'shared' },
          { pid: 53642, ppid: 17618, depth: 2, category: 'subcmd', label: 'npm run dev', roleDetail: 'Package Runner', cpuPct: 0.2, memBytes: 34 * mb, rssBytes: 62 * mb, elapsedSec: 940, state: 'S', cwd: '/Users/dev/workspace/app', commandRedacted: 'npm run dev --port 5173', socketCount: 0, closeWaitCount: 0, listenPorts: [], conversationId: convId, conversationTitle: convTitle, attributionKind: 'matched' },
          { pid: 53672, ppid: 53642, depth: 3, category: 'subcmd', label: 'vite · app', roleDetail: 'Dev Server · Vite', cpuPct: 1.2, memBytes: 104 * mb, rssBytes: 138 * mb, elapsedSec: 938, state: 'S', cwd: '/Users/dev/workspace/app', commandRedacted: 'node ./node_modules/.bin/vite --port 5173', socketCount: 2, closeWaitCount: 0, listenPorts: [5173], conversationId: convId, conversationTitle: convTitle, attributionKind: 'matched' },
          { pid: 17630, ppid: 17618, depth: 2, category: 'mcp', label: 'MCP · agy-fast', roleDetail: 'MCP Server', mcpServer: 'agy-fast', cpuPct: 0.2, memBytes: 38 * mb, rssBytes: 72 * mb, elapsedSec: 14170, state: 'S', cwd: '/Users/dev/.gemini/config/plugins/agy-fast', commandRedacted: 'node ~/.gemini/config/plugins/agy-fast/dist/mcp-server.mjs', socketCount: 0, closeWaitCount: 0, listenPorts: [], conversationId: convId, conversationTitle: convTitle, attributionKind: 'used_in_chat' },
          { pid: 3237, ppid: 17618, depth: 2, category: 'sidecar', label: 'agy-hud · hud_panel', roleDetail: 'AGY-HUD Sidecar (this panel)', isSelf: true, cpuPct: 0.6, memBytes: 58 * mb, rssBytes: 86 * mb, elapsedSec: 4200, state: 'S', commandRedacted: 'Antigravity Helper --import=.../sidecar_sdk/register_loader.js server.ts', socketCount: 1, closeWaitCount: 0, listenPorts: [55525], attributionKind: 'shared' },
          { pid: 17629, ppid: 17618, depth: 2, category: 'sidecar', label: 'swarm · swarm_board', roleDetail: 'Built-in Sidecar', cpuPct: 0.2, memBytes: 28 * mb, rssBytes: 52 * mb, elapsedSec: 14170, state: 'S', commandRedacted: 'Antigravity Helper --import=.../sidecar_sdk/register_loader.js main.mjs', socketCount: 1, closeWaitCount: 0, listenPorts: [59709], attributionKind: 'shared' },
        ],
        mcpGroups: [
          { server: 'agy-fast', instances: 1, pids: [17630], rssBytes: 38 * mb, cpuPct: 0.2, orphanCount: 0, duplicate: false, sessionCalls: 12, usedInTargetConv: true, recentCalls14d: 84, contextTokens: 1420, unusedToolCount: 0, idleHeavy: false },
        ],
        history: [
          { tsMs: nowRt - 24000, totalRssBytes: 1680 * mb, cpuPct: 14.1, processCount: 9, rxBytesPerSec: 12400, txBytesPerSec: 2800, activeSocketCount: 12 },
          { tsMs: nowRt - 20000, totalRssBytes: 1695 * mb, cpuPct: 22.4, processCount: 9, rxBytesPerSec: 28600, txBytesPerSec: 6100, activeSocketCount: 15 },
          { tsMs: nowRt - 16000, totalRssBytes: 1702 * mb, cpuPct: 19.8, processCount: 9, rxBytesPerSec: 21000, txBytesPerSec: 4900, activeSocketCount: 14 },
          { tsMs: nowRt - 12000, totalRssBytes: 1720 * mb, cpuPct: 16.5, processCount: 9, rxBytesPerSec: 15200, txBytesPerSec: 3400, activeSocketCount: 13 },
          { tsMs: nowRt - 8000, totalRssBytes: 1708 * mb, cpuPct: 17.2, processCount: 9, rxBytesPerSec: 19800, txBytesPerSec: 4700, activeSocketCount: 14 },
          { tsMs: nowRt - 4000, totalRssBytes: 1712 * mb, cpuPct: 18.4, processCount: 9, rxBytesPerSec: 18400, txBytesPerSec: 4200, activeSocketCount: 14 },
        ],
        recentExited: [],
        network: {
          available: true,
          source: 'lsof',
          endpoints: [
            { host: 'sc-in-f132.1e100.net', ip: '172.217.114.4', resolvedName: 'sc-in-f132.1e100.net', category: 'google_ai', connectionCount: 6, establishedCount: 6, ports: [443], states: ['ESTABLISHED'], processes: [{ pid: 17618, label: 'Language Server', category: 'ls', ports: [443], states: ['ESTABLISHED'], count: 6 }] },
            { host: '127.0.0.1', ip: '127.0.0.1', resolvedName: '', category: 'local_ipc', connectionCount: 6, establishedCount: 6, ports: [59685, 55525, 5173], states: ['ESTABLISHED'], processes: [{ pid: 17618, label: 'Language Server', category: 'ls', ports: [59685, 55525], states: ['ESTABLISHED'], count: 4 }, { pid: 53672, label: 'vite · app', category: 'subcmd', ports: [5173], states: ['ESTABLISHED'], count: 2 }] },
          ],
          listenPorts: [
            { port: 5173, protocol: 'tcp', bindAddr: '127.0.0.1', pid: 53672, label: 'vite · app', category: 'subcmd', isDevServer: true, conversationId: convId, conversationTitle: convTitle },
            { port: 55525, protocol: 'tcp', bindAddr: '127.0.0.1', pid: 3237, label: 'agy-hud · hud_panel', category: 'sidecar' },
            { port: 59685, protocol: 'tcp', bindAddr: '127.0.0.1', pid: 17618, label: 'Language Server', category: 'ls' },
            { port: 59709, protocol: 'tcp', bindAddr: '127.0.0.1', pid: 17629, label: 'swarm · swarm_board', category: 'sidecar' },
          ],
          proxyAudit: {
            systemProxy: { httpEnabled: false, httpHost: '', httpPort: 0, httpsEnabled: false, httpsHost: '', httpsPort: 0, socksEnabled: false, socksHost: '', socksPort: 0, pacEnabled: false, pacUrl: '', source: 'scutil' },
            envProxy: { httpProxy: '', httpsProxy: '', allProxy: '', noProxy: '' },
            observedProxyConnections: 0,
            observedDirectExternalConnections: 6,
            proxyMismatch: false,
            summary: 'Direct network (no proxy configured)',
          },
          lastDiagnostics: window.__agyDemoLastDiag || null,
        },
        commands: {
          live: [
            { pid: 53672, ppid: 53642, label: 'vite · app', parentChain: ['Antigravity Main', 'Language Server', 'npm run dev', 'vite · app'], cwd: '/Users/dev/workspace/app', commandRedacted: 'node ./node_modules/.bin/vite --port 5173', elapsedSec: 938, rssBytes: 104 * mb, cpuPct: 1.2, listenPorts: [5173], isOrphan: false, conversationId: convId, conversationTitle: convTitle, attributionKind: 'matched' },
            { pid: 53642, ppid: 17618, label: 'npm run dev', parentChain: ['Antigravity Main', 'Language Server', 'npm run dev'], cwd: '/Users/dev/workspace/app', commandRedacted: 'npm run dev --port 5173', elapsedSec: 940, rssBytes: 34 * mb, cpuPct: 0.2, listenPorts: [], isOrphan: false, conversationId: convId, conversationTitle: convTitle, attributionKind: 'matched' },
          ],
          recent: [
            { commandRedacted: 'npm run dev --port 5173', toolName: 'run_command', tsMs: nowRt - 940000, durationMs: 1200, conversationId: convId, conversationTitle: convTitle },
            { commandRedacted: 'npm test', toolName: 'run_command', tsMs: nowRt - 320000, durationMs: 3400, conversationId: convId, conversationTitle: convTitle },
          ],
        },
        alerts: [],
        markdownReport: '# AGY-HUD Runtime Inspection (darwin)\n\n- **Total Memory (Footprint)**: 1.67 GB (4.6% of 36.00 GB)\n- **Processes**: 9 · **CPU**: 18.4% · **Active Sockets**: 14\n',
      };
      return Promise.resolve(jsonResponse(rtSnap));
    }

    return Promise.resolve(jsonResponse({ ok: false, error: 'demo_unknown_route' }, 404));
  }

  window.sidecar = {
    conversationId: getFx().snapshot.conversationId,
    fetch: demoFetch,
  };

  function applyHostCssVariables(cssVars) {
    var rootStyle = document.documentElement.style;
    for (var i = 0; i < appliedHostVarKeys.length; i++) {
      rootStyle.removeProperty(appliedHostVarKeys[i]);
    }
    appliedHostVarKeys = [];
    if (!cssVars || typeof cssVars !== 'object') return;
    var keys = Object.keys(cssVars);
    for (var j = 0; j < keys.length; j++) {
      var k = keys[j];
      var v = cssVars[k];
      if (typeof v === 'string' && v) {
        rootStyle.setProperty(k, v);
        appliedHostVarKeys.push(k);
      }
    }
  }

  window.addEventListener('message', function (event) {
    var data = event && event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'theme-change' && data.payload) {
      applyHostCssVariables(data.payload.cssVariables);
      if (data.payload.contrast) {
        document.documentElement.style.setProperty('--contrast', String(data.payload.contrast));
      } else {
        document.documentElement.style.removeProperty('--contrast');
      }
    } else if (data.type === 'agy-demo-locale') {
      if (data.lang === 'en' || data.lang === 'zh') {
        currentLang = data.lang;
        etagCounter += 1;
        try {
          localStorage.setItem('agy_hud_lang', currentLang);
          localStorage.setItem('agy_hud_lang_source', 'user');
        } catch (_) {
          /* ignore */
        }
        nudgeHudPoll();
      }
    } else if (data.type === 'agy-demo-navigate') {
      // Deterministic anchor-ID & data-tab navigation for the real embedded 4-tab HUD (live/calls/quota/pulse)
      var seq = ++navActionSeq;
      var action = data.action || '';
      var rawTab = data.tab || 'live';
      var resolvedTab = rawTab === 'account' ? 'quota' : rawTab === 'insights' ? 'pulse' : rawTab;
      if (action === 'global-trend') resolvedTab = 'pulse';
      if (action === 'cache-ttl' || action === 'wrapped' || action === 'quota') resolvedTab = 'quota';

      if (action !== 'wrapped') {
        closeOpenDialogs();
      }
      if (action !== 'simulate-ttft') {
        stopLiveTtftSim();
      }

      var targetTabBtn = document.querySelector('.hud-tabs [data-tab="' + resolvedTab + '"]');
      if (targetTabBtn) targetTabBtn.click();

      if (action) {
        var runAction = function () {
          if (seq !== navActionSeq) return;
          if (action === 'global-trend') {
            window.scrollTo({ top: 0, behavior: 'smooth' });
          } else if (action === 'context') {
            waitForEl('context-window-card', seq, function (ctxCard) {
              scrollSelfTo(ctxCard, 'top', { skipIfVisible: true, liveTab: true });
              flashHighlight(ctxCard);
            });
          } else if (action === 'wrapped') {
            waitForEl('activity-heatmap-card', seq, function (hmCard) {
              scrollSelfTo(hmCard, 'center', { skipIfVisible: true });
              var btns = Array.prototype.slice.call(hmCard.querySelectorAll('button'));
              var shareBtn = btns.find(function (b) {
                var txt = (b.textContent || '').trim();
                var tip = b.getAttribute('data-tip') || '';
                return txt === '战报' || txt === 'Share' || tip.indexOf('Wrapped') >= 0 || tip.indexOf('战报') >= 0;
              });
              if (shareBtn && !document.querySelector('[role="dialog"]')) {
                shareBtn.click();
              }
            });
          } else if (action === 'live-top' || action === 'calls-top') {
            window.scrollTo({ top: 0, behavior: 'smooth' });
          } else if (action === 'quota') {
            window.scrollTo({ top: 0, behavior: 'smooth' });
            setTimeout(function () {
              if (seq !== navActionSeq) return;
              var firstQuotaCard = document.querySelector('.hud-shell section.hud-card');
              if (firstQuotaCard) flashHighlight(firstQuotaCard);
            }, 90);
          } else if (action === 'simulate-ttft') {
            var backToCoord = Array.prototype.slice.call(document.querySelectorAll('button')).find(function (b) {
              return (b.textContent || '').indexOf('@coordinator') >= 0;
            });
            if (backToCoord) backToCoord.click();
            startLiveTtftSim();
            window.scrollTo({ top: 0, behavior: 'smooth' });
          } else if (action === 'swarm') {
            var backCoord = Array.prototype.slice.call(document.querySelectorAll('button')).find(function (b) {
              return (b.textContent || '').indexOf('@coordinator') >= 0;
            });
            if (backCoord) backCoord.click();
            waitForEl('child-sessions-card', seq, function (swCard) {
              scrollSelfTo(swCard, 'center', { skipIfVisible: true, liveTab: true });
              flashHighlight(swCard);
            }, 10);
          } else if (action === 'cache-ttl') {
            waitForEl('cache-ttl-card', seq, function (ttlCard) {
              var expBtn = ttlCard.querySelector('button[aria-expanded="false"]');
              if (expBtn) expBtn.click();
              var settleScroll = function () {
                if (seq !== navActionSeq) return;
                scrollSelfTo(ttlCard, 'top', { skipIfVisible: true });
                flashHighlight(ttlCard);
              };
              if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(function () {
                  requestAnimationFrame(settleScroll);
                });
              } else {
                setTimeout(settleScroll, 50);
              }
            });
          }
        };
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(function () {
            setTimeout(runAction, 45);
          });
        } else {
          setTimeout(runAction, 80);
        }
      }
    }
  });

  // Notify parent website as soon as bridge is installed
  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ type: 'agy-demo-ready' }, '*');
  }
})();
