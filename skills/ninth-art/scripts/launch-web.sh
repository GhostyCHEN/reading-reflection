#!/usr/bin/env bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
if [ -d "$HOME/.nvm/versions/node" ]; then
  LATEST_NODE=$(ls -1 "$HOME/.nvm/versions/node" | sort -V | tail -n 1)
  if [ -n "$LATEST_NODE" ]; then
    export PATH="$HOME/.nvm/versions/node/$LATEST_NODE/bin:$PATH"
  fi
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WEB_DIR="$(cd "$SCRIPT_DIR/../web" && pwd)"
PORT="${PORT:-3457}"

cd "$WEB_DIR"
if [ ! -d "node_modules/modern-screenshot" ]; then
  echo "[ninth-art] Installing lightweight dependencies..."
  npm install --no-audit --no-fund
fi

echo "[ninth-art] Starting Ninth Art Tri-Media Studio at http://127.0.0.1:${PORT}"
PORT="$PORT" exec node server.mjs
