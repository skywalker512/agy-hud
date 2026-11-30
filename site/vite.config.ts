import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, transformWithEsbuild, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REAL_HUD_UI_DIR = path.resolve(__dirname, '../plugin/sidecars/hud_panel/ui');
const SCRIPTS_DIR = path.resolve(__dirname, '../scripts');
const AGENTS_MD_PATH = path.resolve(__dirname, '../AGENTS.md');
const DEMO_HUD_DIR = path.resolve(__dirname, 'public/hud-demo');
const DIST_DIR = path.resolve(__dirname, 'dist');
const DIST_DEMO_HUD_DIR = path.resolve(__dirname, 'dist/hud-demo');

function syncRealHudBundle(): void {
  if (!fs.existsSync(REAL_HUD_UI_DIR)) return;
  fs.mkdirSync(DEMO_HUD_DIR, { recursive: true });
  for (const file of ['app.js', 'styles.css']) {
    const src = path.join(REAL_HUD_UI_DIR, file);
    const dst = path.join(DEMO_HUD_DIR, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, dst);
    }
  }
}

function syncRealHudPlugin(): Plugin {
  return {
    name: 'sync-real-hud-bundle',
    buildStart() {
      syncRealHudBundle();
    },
    configureServer(server) {
      syncRealHudBundle();
      server.middlewares.use((req, _res, next) => {
        if (req.url && /^\/hud-demo\/(?:\?|$)/.test(req.url)) {
          req.url = req.url.replace(/^\/hud-demo\//, '/hud-demo/index.html');
        }
        next();
      });
    },
    async closeBundle() {
      // Copy canonical installer/uninstaller scripts & AGENTS.md into dist/ so Workers Static Assets can serve h.512.pub at edge
      for (const scriptFile of ['install.sh', 'install.ps1', 'uninstall.sh', 'uninstall.ps1']) {
        const src = path.join(SCRIPTS_DIR, scriptFile);
        const dst = path.join(DIST_DIR, scriptFile);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, dst);
        }
      }
      if (fs.existsSync(AGENTS_MD_PATH)) {
        fs.copyFileSync(AGENTS_MD_PATH, path.join(DIST_DIR, 'AGENTS.md'));
      }
      // Minify demo-fixture.js & demo-bridge.js in dist/ while keeping public/ sources readable
      for (const file of ['demo-fixture.js', 'demo-bridge.js']) {
        const distPath = path.join(DIST_DEMO_HUD_DIR, file);
        if (!fs.existsSync(distPath)) continue;
        const raw = fs.readFileSync(distPath, 'utf8');
        const out = await transformWithEsbuild(raw, distPath, {
          loader: 'js',
          minify: true,
          target: 'es2022',
        });
        fs.writeFileSync(distPath, out.code, 'utf8');
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [syncRealHudPlugin(), tailwindcss()],
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
  },
  resolve: {
    alias: {
      react: 'preact/compat',
      'react-dom': 'preact/compat',
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        pulse: path.resolve(__dirname, 'pulse/index.html'),
      },
    },
  },
});
