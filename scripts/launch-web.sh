#!/usr/bin/env bash
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="$SKILL_DIR/web"
PORT="${PORT:-3456}"

# Load user Node/Homebrew paths if running inside a minimal non-login shell
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
if [[ -d "$HOME/.nvm/versions/node" ]]; then
  LATEST_NVM_BIN="$(ls -1d "$HOME/.nvm/versions/node"/*/bin 2>/dev/null | tail -n 1 || true)"
  if [[ -n "$LATEST_NVM_BIN" ]]; then
    export PATH="$LATEST_NVM_BIN:$PATH"
  fi
fi

if lsof -iTCP:"$PORT" -sTCP:LISTEN -t >/dev/null 2>&1; then
  echo "微信读书·深读共创 Web 工作台已在运行: http://127.0.0.1:${PORT}"
  exit 0
fi

cd "$APP_DIR"
if [[ ! -d "$APP_DIR/node_modules/modern-screenshot" ]]; then
  echo "首次启动：正在安装前端截图依赖 (modern-screenshot)…"
  npm install --no-audit --no-fund
fi

nohup node server.mjs >> /tmp/weread-reflection.log 2>&1 &
sleep 0.6
echo "已启动微信读书·深读共创 Web 工作台: http://127.0.0.1:${PORT}"
