#!/bin/sh
# AGY-HUD one-line uninstaller for macOS and Linux (POSIX sh compatible).
#
# Usage:
#   curl -fsSL https://h.512.pub/u | sh
#   # or direct GitHub raw:
#   curl -fsSL https://raw.githubusercontent.com/skywalker512/agy-hud/main/scripts/uninstall.sh | sh
#
# Optional environment variables:
#   AGY_HUD_TARGET    Custom plugin install directory (default: ~/.gemini/config/plugins/agy-hud)
#   AGY_HUD_SETTINGS  Custom Antigravity CLI settings.json (default: ~/.gemini/antigravity-cli/settings.json)
#   AGY_HUD_PURGE=1   Also remove local calibration & cache under ~/.gemini/antigravity/sidecar_data/agy-hud
#   AGY_HUD_FORCE=1   Override plugin.json safety check when removing a corrupted target directory

set -eu

TARGET="${AGY_HUD_TARGET:-${HOME}/.gemini/config/plugins/agy-hud}"
SETTINGS="${AGY_HUD_SETTINGS:-${HOME}/.gemini/antigravity-cli/settings.json}"
APP_DATA_DIR="${ANTIGRAVITY_APP_DATA_DIR:-${HOME}/.gemini/antigravity}"
PURGE="${AGY_HUD_PURGE:-0}"
FORCE="${AGY_HUD_FORCE:-0}"

for arg in "$@"; do
  case "$arg" in
    --purge) PURGE=1 ;;
    --force) FORCE=1 ;;
  esac
done

log_info() {
  printf '[agy-hud] %s\n' "$1"
}

log_warn() {
  printf '[agy-hud] WARNING: %s\n' "$1" >&2
}

log_err() {
  printf '[agy-hud] ERROR: %s\n' "$1" >&2
}

is_truthy() {
  case "${1:-}" in
    1|true|TRUE|yes|YES) return 0 ;;
    *) return 1 ;;
  esac
}

cleanup_statusline() {
  if [ ! -f "$SETTINGS" ]; then
    return 0
  fi

  if ! command -v node >/dev/null 2>&1; then
    if grep -Eq 'agy-hud|hud_panel[/\\]statusline' "$SETTINGS" 2>/dev/null; then
      log_warn "Node.js not found; please remove the AGY-HUD \"statusLine\" entry manually from: ${SETTINGS}"
    fi
    return 0
  fi

  OUT="$(node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const settingsPath = process.argv[1];
    try {
      const raw = fs.readFileSync(settingsPath, "utf8");
      const trimmed = raw.trim();
      if (!trimmed) { console.log("skip"); process.exit(0); }
      const obj = JSON.parse(trimmed);
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) { console.log("skip"); process.exit(0); }
      const cmd = obj.statusLine && typeof obj.statusLine === "object" && typeof obj.statusLine.command === "string"
        ? obj.statusLine.command
        : "";
      if (!cmd) { console.log("skip"); process.exit(0); }
      const isAgyHud = /agy-hud/i.test(cmd) || /hud_panel[\\/]statusline\.(?:ts|mjs|js)/i.test(cmd);
      if (!isAgyHud) { console.log("foreign"); process.exit(0); }
      delete obj.statusLine;
      const tmp = path.join(path.dirname(settingsPath), `.settings.agy-hud-${process.pid}-${Date.now()}.tmp`);
      fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
      try { fs.chmodSync(tmp, 0o600); } catch {}
      fs.renameSync(tmp, settingsPath);
      console.log("removed");
    } catch (err) {
      console.error(err && err.message ? err.message : String(err));
      process.exit(2);
    }
  ' "$SETTINGS" 2>/dev/null || echo "error")"

  case "$OUT" in
    removed)
      log_info "Removed AGY-HUD /statusline entry from: ${SETTINGS}"
      ;;
    foreign)
      log_info "Preserved non-AGY-HUD /statusline configuration in: ${SETTINGS}"
      ;;
    error)
      log_warn "Could not update ${SETTINGS} automatically; check \"statusLine\" manually if enabled."
      ;;
  esac
}

remove_plugin() {
  case "$TARGET" in
    ""|"/"|"$HOME"|"$HOME/")
      log_err "Refused to remove unsafe target path: '${TARGET}'"
      exit 1
      ;;
  esac

  if [ -L "$TARGET" ]; then
    rm -f "$TARGET"
    log_info "Removed AGY-HUD dev symlink: ${TARGET}"
    return 0
  fi

  if [ ! -e "$TARGET" ]; then
    log_info "Plugin directory not found (already removed): ${TARGET}"
    return 0
  fi

  if ! is_truthy "$FORCE"; then
    MANIFEST="${TARGET}/plugin.json"
    if [ ! -f "$MANIFEST" ] || ! grep -Eq '"name"[[:space:]]*:[[:space:]]*"agy-hud"' "$MANIFEST"; then
      log_err "Refused to remove ${TARGET}: not an agy-hud plugin directory (set AGY_HUD_FORCE=1 to override)."
      exit 1
    fi
  fi

  rm -rf "$TARGET"
  log_info "Removed AGY-HUD plugin from: ${TARGET}"
}

cleanup_data() {
  SIDECAR_DATA="${APP_DATA_DIR}/sidecar_data/agy-hud"
  LOCALE_CACHE="${APP_DATA_DIR}/.agy-hud-cache/locale.json"
  LOCALE_DIR="${APP_DATA_DIR}/.agy-hud-cache"

  if is_truthy "$PURGE"; then
    if [ -e "$SIDECAR_DATA" ]; then
      rm -rf "$SIDECAR_DATA"
      log_info "Purged local sidecar data: ${SIDECAR_DATA}"
    fi
    if [ -f "$LOCALE_CACHE" ]; then
      rm -f "$LOCALE_CACHE"
      rmdir "$LOCALE_DIR" 2>/dev/null || true
      log_info "Purged locale cache: ${LOCALE_CACHE}"
    fi
  elif [ -e "$SIDECAR_DATA" ]; then
    log_info "Kept local calibration/cache at ${SIDECAR_DATA} (re-run with AGY_HUD_PURGE=1 to wipe)."
  fi
}

main() {
  log_info "Uninstalling AGY-HUD..."
  cleanup_statusline
  remove_plugin
  cleanup_data
  log_info "AGY-HUD uninstalled cleanly. Restart Antigravity if the side pane is still open."
}

main "$@"
