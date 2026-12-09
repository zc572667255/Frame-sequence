#!/bin/bash

cd -- "$(dirname -- "$0")" || exit 1

# Finder's Terminal session may omit Homebrew's bin directory.
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
if ! command -v node >/dev/null 2>&1 || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 18 ? 1 : 0)'; then
  echo '请先安装 Node.js 18 或更新版本：https://nodejs.org/'
  read -r -p '按回车键关闭。'
  exit 1
fi

exec node server/server.js --open
