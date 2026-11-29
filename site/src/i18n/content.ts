export type Locale = 'en' | 'zh';

export interface CreditProject {
  name: string;
  href: string;
  role: string;
}

export interface FeatureQuestionItem {
  id: string;
  tag: string;
  question: string;
  summary: string;
  bullets: readonly string[];
  tab: 'live' | 'calls' | 'quota' | 'pulse';
  action: 'live-top' | 'context' | 'simulate-ttft' | 'swarm' | 'calls-top' | 'global-trend' | 'quota' | 'cache-ttl' | 'wrapped';
}

export interface AlsoIncludedItem {
  id: string;
  title: string;
  desc: string;
}

export interface FaqItem {
  q: string;
  a: string;
}

export interface SiteCopy {
  nav: {
    overview: string;
    pulse: string;
    docs: string;
    install: string;
    github: string;
  };
  hero: {
    badgeSuffix: string;
    headline: string;
    subhead: string;
    trustBadges: readonly string[];
    copy: string;
    copied: string;
    autoDetected: string;
    tabs: {
      unix: string;
      windows: string;
      agent: string;
      manual: string;
    };
    doctorTip: string;
    agentHint: string;
    uninstallToggle: string;
    backToInstall: string;
    uninstallHint: string;
    licenseTip: string;
  };
  highlights: {
    eyebrow: string;
    heading: string;
    subhead: string;
    tryLive: string;
    questions: readonly FeatureQuestionItem[];
    swarm: {
      eyebrow: string;
      title: string;
      desc: string;
      bullets: readonly string[];
      cta: string;
      cliLabel: string;
      cliCmd: string;
    };
    pulseStrip: {
      eyebrow: string;
      title: string;
      desc: string;
      openFull: string;
      liveTag: string;
      fallbackTag: string;
      colModel: string;
      colOr: string;
      colVercel: string;
      colUptime: string;
    };
    also: {
      heading: string;
      items: readonly AlsoIncludedItem[];
    };
    faq: {
      heading: string;
      items: readonly FaqItem[];
    };
    closing: {
      heading: string;
      subhead: string;
    };
  };
  credits: {
    heading: string;
    lead: string;
    items: readonly CreditProject[];
  };
  footer: {
    guideLink: string;
    installGuideLink: string;
    changelogLink: string;
    releasesLink: string;
    issuesLink: string;
    note: string;
  };
}

export const COPY: Record<Locale, SiteCopy> = {
  en: {
    nav: {
      overview: 'Features',
      pulse: 'Gemini Pulse',
      docs: 'Docs',
      install: 'Install',
      github: 'GitHub',
    },
    hero: {
      badgeSuffix: 'Official Sidecar · Zero Patching',
      headline: 'See what Antigravity is really doing.',
      subhead:
        'A native side-pane telemetry cockpit for Google Antigravity — live GEN/E2E speed, context X-Ray, cache survival, calibrated quota runway, and Swarm visibility.',
      trustBadges: ['Read-only SQLite', 'Zero app.asar patch', 'Zero CDP'],
      copy: 'Copy',
      copied: 'Copied',
      autoDetected: 'Recommended',
      tabs: {
        unix: 'macOS / Linux',
        windows: 'Windows',
        agent: 'AI Agent',
        manual: 'Source',
      },
      doctorTip: 'Installs strictly into ~/.gemini/config/plugins/agy-hud · Node.js 22.18+ · zero deps',
      agentHint: 'Paste into Antigravity, Claude Code, or Codex — installs and runs --doctor via AGENTS.md',
      uninstallToggle: 'Uninstall',
      backToInstall: '← Install',
      uninstallHint: 'Removes plugin & CLI /statusline cleanly (keeps conversations) · or uninstall in Antigravity Plugins Manager',
      licenseTip: 'MIT License',
    },
    highlights: {
      eyebrow: 'FOUR QUESTIONS ANSWERED',
      heading: 'Every Antigravity blind spot, visible in one calm pane.',
      subhead:
        'Scroll or click any question — the real side-pane HUD beside it switches straight to the live view.',
      tryLive: 'Show in live HUD',
      questions: [
        {
          id: 'quota',
          tag: 'QUOTA & SPEND',
          question: 'Will my 5h / 7d quota last?',
          summary: 'Calibrated per-pool runway bars and local vs account spend across Gemini and Claude/GPT pools.',
          bullets: [
            'Hatched projected burn showing how fast this session drains 5h & 7d pools',
            'Exact reset countdowns plus Local vs Account spend across Today / 7d / Month / Total',
            'Zero account credentials touched — inferred strictly from local read-only state',
          ],
          tab: 'quota',
          action: 'quota',
        },
        {
          id: 'context',
          tag: 'CONTEXT X-RAY',
          question: 'How many turns until compaction?',
          summary: 'Token-exact breakdown of system prompts, tool & MCP schemas, tool outputs, and remaining headroom.',
          bullets: [
            'Splits system prompt, tool definitions (incl. MCP tools), tool outputs, and conversation history',
            'Compaction & checkpoint markers aligned directly on the call timeline',
            'Live window utilization bar with estimated safe turns remaining',
          ],
          tab: 'live',
          action: 'context',
        },
        {
          id: 'cache',
          tag: 'CACHE SURVIVAL',
          question: 'When does my prompt cache expire?',
          summary: 'Empirical Log-Logistic TTL survival curve fitted from your own idle gaps.',
          bullets: [
            'Tracks empirical cache hit rates across <1m, 1–5m, 5–10m, and 10–20m+ idle buckets',
            'Quantifies exact USD saved by prompt caching across every priced call',
            'Flags cold prefill spikes immediately when cache misses occur',
          ],
          tab: 'quota',
          action: 'cache-ttl',
        },
        {
          id: 'ttft',
          tag: 'TTFT ATTRIBUTION',
          question: 'Why was this turn slow?',
          summary: 'Cross-checks your local TTFT against dual-source global Gemini Pulse (OpenRouter + Vercel).',
          bullets: [
            'Separates cold cache, local concurrency, large context, and upstream degradation',
            'Live waiting-for-first-token stopwatch with inline global P50 reference',
            'Context-bucketed 7-day personal baseline for apples-to-apples comparison',
          ],
          tab: 'live',
          action: 'simulate-ttft',
        },
      ],
      swarm: {
        eyebrow: 'SWARM & MULTI-SESSION',
        title: 'Full visibility across @coordinator and every Swarm worker.',
        desc: 'When Antigravity fans out parallel subagents or Swarm workers, AGY-HUD rolls up combined spend, token volume, and live status in one tree — click any worker to drill into its own calls.',
        bullets: [
          'Unified cost & token rollup across coordinator + all child sessions',
          'Live running / waiting / done badges with one-click drill-down and back navigation',
          'Optional terminal /statusline for Antigravity CLI (agy) sessions',
        ],
        cta: 'Inspect Swarm tree',
        cliLabel: 'Antigravity CLI /statusline',
        cliCmd: 'node plugin/install.mjs --statusline',
      },
      pulseStrip: {
        eyebrow: 'LIVE DUAL-SOURCE TELEMETRY',
        title: 'Gemini Pulse — Live Global Baseline',
        desc: 'Public 5-minute telemetry combining OpenRouter (30m rolling) and Vercel AI Gateway (1h Vertex) plus Google Cloud Status — interactive right here or overlaid with your local calls inside the plugin.',
        openFull: 'Open full /pulse/ dashboard',
        liveTag: 'Live feed',
        fallbackTag: 'Direct fallback',
        colModel: 'Model',
        colOr: 'OpenRouter (30m)',
        colVercel: 'Vercel AI (1h)',
        colUptime: 'Status',
      },
      also: {
        heading: 'Also included out of the box',
        items: [
          {
            id: 'wrapped',
            title: '2× Wrapped Poster',
            desc: 'Exportable retina coding summary card with activity heatmap and cache savings.',
          },
          {
            id: 'trend',
            title: 'Minimap Call Zoom',
            desc: 'Drag-to-zoom call timeline for TTFT, GEN TPS, context growth, and slow anomalies.',
          },
          {
            id: 'export',
            title: 'Markdown & JSON Export',
            desc: 'Copy clean session telemetry reports or export structured snapshots.',
          },
          {
            id: 'themes',
            title: '16 Official Themes + HC',
            desc: 'Automatically mirrors Antigravity light, dark, and high-contrast host tokens.',
          },
          {
            id: 'cli',
            title: 'Zero-Dep Sidecar',
            desc: 'Runs natively on Node.js 22.18+ built-in node:sqlite with in-app updates.',
          },
        ],
      },
      faq: {
        heading: 'Security & common questions',
        items: [
          {
            q: 'Does AGY-HUD patch app.asar or open a remote debugging port?',
            a: 'Never. It installs solely as an official Antigravity sidecar plugin in ~/.gemini/config/plugins/agy-hud and reads local SQLite databases strictly in read-only (?mode=ro) mode.',
          },
          {
            q: 'Does it send my prompts, code, or credentials anywhere?',
            a: 'No. All conversation parsing happens 100% locally. Optional outbound GET requests fetch only public Gemini Pulse benchmarks (OpenRouter, Vercel AI Gateway, Google Cloud Status) and GitHub release checks — both can be toggled off anytime.',
          },
          {
            q: 'How do I update or uninstall?',
            a: 'Update in one click inside AGY-HUD, or re-run the one-line installer. Uninstall anytime in Antigravity Plugins Manager, or run curl -fsSL https://h.512.pub/u | sh (PowerShell: irm https://h.512.pub/u | iex) to cleanly remove both the plugin and any CLI /statusline entry.',
          },
        ],
      },
      closing: {
        heading: 'Ready in 10 seconds.',
        subhead: 'Pure official sidecar plugin for macOS, Linux, and Windows.',
      },
    },
    credits: {
      heading: 'Built with inspiration from the community',
      lead: 'AGY-HUD started as a fork and grew alongside great open-source work around Google Antigravity.',
      items: [
        {
          name: 'adahime/agy-hud',
          href: 'https://github.com/adahime/agy-hud',
          role: 'Upstream origin — read-only local SQLite telemetry & Antigravity sidecar foundation',
        },
        {
          name: 'ATtacK030130/antigrative-dashboard',
          href: 'https://github.com/ATtacK030130/antigrative-dashboard',
          role: 'Inspired the hatched quota runway bar, token iceberg chart, and visual restraint',
        },
        {
          name: 'yuhuan-dev/antigravity-usage-monitor',
          href: 'https://github.com/yuhuan-dev/antigravity-usage-monitor',
          role: 'Inspired the borderless dark surfaces, 2-column context table, and slim sidebar',
        },
        {
          name: 'WhiteBr1ck/agy-powertools',
          href: 'https://github.com/WhiteBr1ck/agy-powertools',
          role: 'Inspired the bottom-anchored speed sparkline and borderless activity heatmap',
        },
        {
          name: 'AGI-is-going-to-arrive/Antigravity-Context-Window-Monitor',
          href: 'https://github.com/AGI-is-going-to-arrive/Antigravity-Context-Window-Monitor',
          role: 'Inspired the one-sentence AGENTS.md agent-assisted installation flow',
        },
      ],
    },
    footer: {
      guideLink: 'User Guide',
      installGuideLink: 'Installation',
      changelogLink: 'Changelog',
      releasesLink: 'Releases',
      issuesLink: 'Issues',
      note: 'MIT License · 100% local read-only telemetry',
    },
  },
  zh: {
    nav: {
      overview: '核心能力',
      pulse: 'Gemini 大盘',
      docs: '文档',
      install: '安装',
      github: 'GitHub',
    },
    hero: {
      badgeSuffix: '纯官方 Sidecar · 零改包',
      headline: '看清 Antigravity 正在发生的一切。',
      subhead:
        'Google Antigravity 原生侧边栏遥测面板——实时洞察 GEN/E2E 速度、上下文 X-Ray、缓存存活曲线、校准配额续航与 Swarm 蜂群状态。',
      trustBadges: ['只读 SQLite', '零改 app.asar', '零 CDP 注入'],
      copy: '复制',
      copied: '已复制',
      autoDetected: '推荐',
      tabs: {
        unix: 'macOS / Linux',
        windows: 'Windows',
        agent: 'AI 一句话安装',
        manual: '源码安装',
      },
      doctorTip: '仅安装至 ~/.gemini/config/plugins/agy-hud · Node.js 22.18+ · 零运行时依赖',
      agentHint: '直接发给 Antigravity / Claude Code / Codex，按仓库 AGENTS.md 自动安装并执行 --doctor 验收',
      uninstallToggle: '卸载',
      backToInstall: '← 返回安装',
      uninstallHint: '自动移除插件与 CLI /statusline 配置（不动对话数据）· 也可在 Antigravity 插件管理器直接卸载',
      licenseTip: 'MIT 开源',
    },
    highlights: {
      eyebrow: '直击四个核心盲区',
      heading: '把 Antigravity 的每个黑盒，变成透明仪表盘。',
      subhead:
        '向下滚动或点击任意问题——右侧真实侧边栏会同步切到对应视图，直接看活界面。',
      tryLive: '在右侧面板中查看',
      questions: [
        {
          id: 'quota',
          tag: '配额与账单',
          question: '5 小时 / 7 天配额够用吗？',
          summary: '按模型池校准的续航进度条，以及本机实测与账号总账单的同表对比。',
          bullets: [
            '斜纹预计消耗段直观展示当前会话对 5h / 7d 配额的燃烧速度',
            '精确重置倒计时 + 本机 vs 账号（今日 / 7d / 本月 / 累计）对照表',
            '不触碰任何登录凭证，完全基于本地只读状态反推校准',
          ],
          tab: 'quota',
          action: 'quota',
        },
        {
          id: 'context',
          tag: '上下文 X-Ray',
          question: '上下文还能撑几轮？',
          summary: '精确拆解系统提示词、工具与 MCP 定义、工具返回与对话历史占用的每一段 Token。',
          bullets: [
            '按系统提示、工具定义（含 MCP 工具总计）、工具返回与历史对话逐段拆解',
            '压缩（Compaction）与回退标记自动对齐到调用时间轴',
            '实时显示窗口占用率与剩余安全轮次估算',
          ],
          tab: 'live',
          action: 'context',
        },
        {
          id: 'cache',
          tag: '缓存存活曲线',
          question: '停几分钟会掉 Prompt 缓存？',
          summary: '基于你自己的真实停顿间隔拟合的 Log-Logistic 缓存存活概率曲线。',
          bullets: [
            '按 <1m、1–5m、5–10m、10–20m+ 停顿分桶统计各模型族实际命中率',
            '精确统计每次调用 Prompt Caching 省下的费用金额',
            '一旦发生缓存冷启未命中，实时标出冷预填充耗时',
          ],
          tab: 'quota',
          action: 'cache-ttl',
        },
        {
          id: 'ttft',
          tag: '慢首字归因',
          question: '这轮为什么突然卡顿？',
          summary: '将本机首字延迟与 OpenRouter + Vercel 双源 Gemini 大盘自动交叉比对。',
          bullets: [
            '清晰区分缓存冷启、本地并发、大上下文、上游大盘降级还是网络/账号问题',
            '等待首字时实时跳表，并内联对照全球大盘 P50 参考值',
            '按上下文分桶构建 7 天个人基线，做到同量级公平对比',
          ],
          tab: 'live',
          action: 'simulate-ttft',
        },
      ],
      swarm: {
        eyebrow: 'SWARM 与多会话蜂群',
        title: '一屏看透 @coordinator 与全部并发 Worker。',
        desc: '当 Antigravity 拉起多个子代理或 Swarm 并发协作时，AGY-HUD 自动汇总总花费、Token 与实时状态树——点击任意 Worker 即可下钻查看它的每轮调用。',
        bullets: [
          '主控 + 全部子会话总花费与 Token 一键汇总',
          '运行中 / 等待 / 已完成状态实时同步，支持一键下钻与返回主控',
          '配套 Antigravity CLI (agy) 终端状态栏 /statusline',
        ],
        cta: '在面板中查看 Swarm 树',
        cliLabel: 'Antigravity CLI 终端状态栏',
        cliCmd: 'node plugin/install.mjs --statusline',
      },
      pulseStrip: {
        eyebrow: '双源实时公开大盘',
        title: 'Gemini 大盘 — 全球实时速度与健康基线',
        desc: '每 5 分钟同步 OpenRouter (30m 滚动) 与 Vercel AI Gateway (1h Vertex) 以及 Google Cloud 官方故障通告——这里就能直接交互看曲线，插件内还可叠加本机实测。',
        openFull: '打开完整 /pulse/ 监控站',
        liveTag: '实时数据',
        fallbackTag: '直连日均',
        colModel: '模型',
        colOr: 'OpenRouter (30m)',
        colVercel: 'Vercel AI (1h)',
        colUptime: '状态',
      },
      also: {
        heading: '开箱即用的更多细节',
        items: [
          {
            id: 'wrapped',
            title: '2× 高清战报海报',
            desc: '一键生成带年度活跃热力图与缓存省钱额的可分享海报。',
          },
          {
            id: 'trend',
            title: '缩略图框选缩放',
            desc: '框选调用时间轴放大查看 TTFT、吐字速度、上下文增长与慢调用。',
          },
          {
            id: 'export',
            title: 'Markdown / JSON 导出',
            desc: '一键复制结构化会话遥测报告，方便复盘瓶颈或提交 Issue。',
          },
          {
            id: 'themes',
            title: '16 套官方主题 + 高对比度',
            desc: '自动跟随 Antigravity 浅色、深色与高对比度主题 CSS 变量。',
          },
          {
            id: 'cli',
            title: '零依赖纯原生 Sidecar',
            desc: '直接运行于 Node.js 22.18+ 内置 node:sqlite，支持插件内一键更新。',
          },
        ],
      },
      faq: {
        heading: '安全边界与常见问题',
        items: [
          {
            q: '会修改 Antigravity 的 app.asar 或开启 CDP 调试端口吗？',
            a: '绝不会。插件仅作为官方 Sidecar 安装在 ~/.gemini/config/plugins/agy-hud 目录，并以严格只读模式（?mode=ro）读取本地 SQLite 遥测数据。',
          },
          {
            q: '会上传我的提示词、代码或账号凭证吗？',
            a: '不会。所有会话解析与统计 100% 在本机完成。仅有的可选外部 GET 请求只拉取公开的 Gemini 大盘数据（OpenRouter、Vercel AI Gateway、Google Cloud Status）与 GitHub 版本检查，随时可一键关闭。',
          },
          {
            q: '如何更新或彻底卸载？',
            a: '可在插件内点击「立即更新」或重新执行一行安装命令。随时可在 Antigravity 插件管理器卸载，或执行一行卸载命令 curl -fsSL https://h.512.pub/u | sh（Windows PowerShell：irm https://h.512.pub/u | iex），会自动移除插件并清理 CLI /statusline 配置。',
          },
        ],
      },
      closing: {
        heading: '10 秒完成安装。',
        subhead: '支持 macOS、Linux 与 Windows，零第三方运行时依赖。',
      },
    },
    credits: {
      heading: '站在社区的肩膀上',
      lead: 'AGY-HUD 源于上游社区并在众多优秀的 Antigravity 开源项目启发下持续打磨。',
      items: [
        {
          name: 'adahime/agy-hud',
          href: 'https://github.com/adahime/agy-hud',
          role: '上游 Fork 源项目——开创本地只读 SQLite 遥测与初代侧边栏底座',
        },
        {
          name: 'ATtacK030130/antigrative-dashboard',
          href: 'https://github.com/ATtacK030130/antigrative-dashboard',
          role: '启发了斜纹配额续航条、单色 Token 冰山图与克制的极简美学',
        },
        {
          name: 'yuhuan-dev/antigravity-usage-monitor',
          href: 'https://github.com/yuhuan-dev/antigravity-usage-monitor',
          role: '启发了无边框明度分层卡片、双列对齐上下文表与紧凑侧边栏',
        },
        {
          name: 'WhiteBr1ck/agy-powertools',
          href: 'https://github.com/WhiteBr1ck/agy-powertools',
          role: '启发了 Hero 底部渐变折线与无描边柔和热力图设计',
        },
        {
          name: 'AGI-is-going-to-arrive/Antigravity-Context-Window-Monitor',
          href: 'https://github.com/AGI-is-going-to-arrive/Antigravity-Context-Window-Monitor',
          role: '启发了 AGENTS.md 一句话 AI 助手自动安装流程',
        },
      ],
    },
    footer: {
      guideLink: '使用指南',
      installGuideLink: '安装说明',
      changelogLink: '更新日志',
      releasesLink: '版本发布',
      issuesLink: '问题反馈',
      note: 'MIT 开源 · 100% 本地只读遥测',
    },
  },
};

const STORAGE_KEY = 'agy-hud-site-locale';

export function detectInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {
    /* ignore */
  }
  if (typeof navigator !== 'undefined') {
    const langs = [navigator.language, ...(navigator.languages || [])].filter(Boolean);
    if (langs.some((l) => l.toLowerCase().startsWith('zh'))) return 'zh';
  }
  return 'en';
}

export function saveLocale(locale: Locale): void {
  try {
    localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    /* ignore */
  }
}
