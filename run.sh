#!/bin/sh
#
# cron から呼ばれる実行ラッパー。
# 同じディレクトリに .env があれば環境変数として読み込んでから本体を起動する。
# （Node のバージョンによる --env-file オプションの有無に影響されないようにするため）
#
set -eu

cd "$(dirname "$0")"

if [ -f .env ]; then
  set -a
  . ./.env
  set +a
fi

# 端末のない実行（cron・ssh のコマンド実行）では PATH が最小限になり node を
# 見つけられないことがあるため、NODE_BIN が渡されていればそれを使う。
exec "${NODE_BIN:-node}" check-earthquake.js "$@"
