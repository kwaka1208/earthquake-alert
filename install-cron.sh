#!/usr/bin/env bash
#
# config.json の checkIntervalSeconds（あれば）か checkIntervalMinutes に従って crontab へ登録する。
# cron は1分より細かく起動できないため、秒単位の間隔は「sleep を付けた行」を1分に複数並べて実現する。
# 対象行は識別用コメントで囲むため、再実行しても重複登録されない。
#
#   ./install-cron.sh            登録内容を表示する（変更しない）
#   ./install-cron.sh --install  crontab へ登録する
#   ./install-cron.sh --uninstall  登録を削除する
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MARKER="earthquake-notifier"
CONFIG="${SCRIPT_DIR}/config.json"
LOG_DIR="${SCRIPT_DIR}/logs"

if [ ! -f "$CONFIG" ]; then
  echo "エラー: config.json がありません。config.example.json をコピーして作成してください。" >&2
  exit 1
fi

# Makefile や cron から NODE_BIN が渡されていればそれを優先する（端末のない実行では
# PATH が最小限になり command -v で見つけられないことがあるため）。
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
if [ -z "$NODE_BIN" ]; then
  echo "エラー: node が見つかりません。" >&2
  exit 1
fi

# 設定から実行間隔とタイムゾーンを読み取る
INTERVAL="$("$NODE_BIN" -p "JSON.parse(require('fs').readFileSync('$CONFIG','utf8')).checkIntervalMinutes ?? 10")"
SECONDS_INTERVAL="$("$NODE_BIN" -p "JSON.parse(require('fs').readFileSync('$CONFIG','utf8')).checkIntervalSeconds ?? ''")"
TZ_NAME="$("$NODE_BIN" -p "JSON.parse(require('fs').readFileSync('$CONFIG','utf8')).timezone ?? 'Asia/Tokyo'")"

COMMAND="cd ${SCRIPT_DIR} && TZ=${TZ_NAME} NODE_BIN=${NODE_BIN} PATH=$(dirname "$NODE_BIN"):/usr/bin:/bin ./run.sh >> ${LOG_DIR}/check.log 2>&1"

# 実行間隔を cron の行へ変換する
CRON_LINES=""
if [ -n "$SECONDS_INTERVAL" ]; then
  case "$SECONDS_INTERVAL" in
    10|12|15|20|30) ;;
    *)
      echo "エラー: checkIntervalSeconds=${SECONDS_INTERVAL} には対応していません（10 / 12 / 15 / 20 / 30 のいずれかを指定してください）。" >&2
      exit 1
      ;;
  esac
  OFFSET=0
  while [ "$OFFSET" -lt 60 ]; do
    if [ "$OFFSET" -eq 0 ]; then
      LINE="* * * * * ${COMMAND}"
    else
      LINE="* * * * * sleep ${OFFSET}; ${COMMAND}"
    fi
    CRON_LINES="${CRON_LINES}${LINE} # ${MARKER}"$'\n'
    OFFSET=$((OFFSET + SECONDS_INTERVAL))
  done
elif [ "$INTERVAL" -lt 60 ]; then
  SCHEDULE="*/${INTERVAL} * * * *"
elif [ $((INTERVAL % 60)) -eq 0 ] && [ $((INTERVAL / 60)) -lt 24 ]; then
  SCHEDULE="0 */$((INTERVAL / 60)) * * *"
else
  echo "エラー: checkIntervalMinutes=${INTERVAL} は cron 式へ変換できません（60未満、または60の倍数で24時間未満を指定してください）。" >&2
  exit 1
fi

if [ -z "$CRON_LINES" ]; then
  CRON_LINES="${SCHEDULE} ${COMMAND} # ${MARKER}"$'\n'
fi

case "${1:---print}" in
  --install)
    mkdir -p "$LOG_DIR"
    # 既存の登録を除去したうえで、マーカー付きで追記する
    { crontab -l 2>/dev/null | grep -v "# ${MARKER}" || true; \
      printf '%s' "$CRON_LINES"; } | crontab -
    echo "crontab へ登録しました:"
    crontab -l | grep "# ${MARKER}"
    ;;
  --uninstall)
    crontab -l 2>/dev/null | grep -v "# ${MARKER}" | crontab - || true
    echo "crontab から削除しました。"
    ;;
  --print)
    echo "以下の内容で登録されます（--install で実際に登録します）:"
    printf '%s' "$CRON_LINES"
    ;;
  *)
    echo "使い方: $0 [--print|--install|--uninstall]" >&2
    exit 1
    ;;
esac
