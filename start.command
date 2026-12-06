#!/bin/bash
# Mac：雙擊執行（Linux 也可以用 ./start.command）
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "找不到 Node.js，請先到 https://nodejs.org 下載安裝 LTS 版本，再重新執行。"
  read -r -p "按 Enter 關閉…"
  exit 1
fi
if [ ! -d node_modules ]; then
  echo "第一次執行，正在安裝套件…"
  npm install --omit=dev
fi
node server/index.js
