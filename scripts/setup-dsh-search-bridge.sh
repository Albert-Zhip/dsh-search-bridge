#!/usr/bin/env bash
set -euo pipefail

DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
DSH_BIN="${DSH_BIN:-dsh}"
PROFILE="both"
INCLUDE_WEB_SEARCH_BASE="1"
LOCAL_PACKAGE_PATH=""
DRY_RUN="0"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dsh-home) DSH_HOME="$2"; shift 2 ;;
    --dsh-bin) DSH_BIN="$2"; shift 2 ;;
    --profile) PROFILE="$2"; shift 2 ;;
    --no-web-search-base) INCLUDE_WEB_SEARCH_BASE="0"; shift ;;
    --local-package) LOCAL_PACKAGE_PATH="$2"; shift 2 ;;
    --dry-run) DRY_RUN="1"; shift ;;
    -h|--help)
      echo "Usage: $0 [--dsh-home DIR] [--dsh-bin PATH] [--profile both|desktop|headless] [--no-web-search-base] [--local-package PATH] [--dry-run]"
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

CACHE_FILE="$DSH_HOME/cache/dsh-web-search/cache.json"
BRIDGE_SPEC="${LOCAL_PACKAGE_PATH:-dsh-search-bridge}"

run_cmd() {
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "[DryRun] $*"
  else
    echo "[Run] $*"
    DSH_HOME="$DSH_HOME" "$@"
  fi
}

PROFILES=()
if [[ "$PROFILE" == "both" ]]; then
  PROFILES=("desktop" "headless")
else
  PROFILES=("$PROFILE")
fi

for p in "${PROFILES[@]}"; do
  if [[ "$INCLUDE_WEB_SEARCH_BASE" == "1" ]]; then
    run_cmd "$DSH_BIN" plugin --profile "$p" add @fffangchenghao/dsh-web-search
  fi
  run_cmd "$DSH_BIN" plugin --profile "$p" add "$BRIDGE_SPEC"
done

if [[ "$PROFILE" == "both" || "$PROFILE" == "headless" ]]; then
  PATCH_FILE="$DSH_HOME/profiles/headless/cordis.patch.yml"
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "[DryRun] Write $PATCH_FILE (cacheFile: $CACHE_FILE)"
  else
    mkdir -p "$(dirname "$PATCH_FILE")"
    cat > "$PATCH_FILE" <<EOF
# Managed by dsh-search-bridge setup script.
- id: credentials
  disabled: false
- id: authorization
  disabled: false
- id: deepseek-account
  disabled: false
- id: agent-default-model
  config:
    provider: deepseek-account
    model: deepseek-flash
- id: web
  config:
    searchProvider: bing
    fetchProvider: http-proxy
- id: web-search-bing
  config:
    cacheFile: $CACHE_FILE
EOF
  fi
fi

cat <<EOF

=== Setup complete ===
DSH_HOME : $DSH_HOME
Cache    : $CACHE_FILE

MCP servers to register in Claude Code / Codex / Cursor / Antigravity:
{
  "mcpServers": {
    "dsh-search-bridge": {
      "command": "node",
      "args": ["$DSH_HOME/profiles/headless/node_modules/dsh-search-bridge/mcp/server.mjs"]
    },
    "dsh-web-search": {
      "command": "node",
      "args": ["$DSH_HOME/profiles/headless/node_modules/@fffangchenghao/dsh-web-search/mcp/server.mjs"]
    }
  }
}
EOF
