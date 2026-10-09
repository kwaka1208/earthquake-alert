# 地震情報チェッカー デプロイ用 Makefile
#
# ローカルの作業ディレクトリからクラウドサーバーへ転送し、
# セットアップから cron 登録までを行う。
#
#   make install    一括セットアップ（転送 → 設定 → 疎通確認 → 初期化 → cron登録）
#   make deploy     プログラムの転送のみ
#   make status     稼働状況の確認
#   make help       ターゲット一覧
#
# 接続先は .env に書くか、コマンドラインで渡す（値は引用符で囲まない）。
#   REMOTE_HOST=ubuntu@203.0.113.10      # .env に追記する（~/.ssh/config のホスト名でも可）
#   make deploy REMOTE_HOST=ubuntu@203.0.113.10
#
# REMOTE_HOST を指定しない場合、サーバー上のこのディレクトリで直接実行するモードになる
# （サーバーにログインして make setup / make init などを叩く使い方）。

REMOTE_HOST ?=
REMOTE_DIR  ?=
SSH         ?= ssh
SSH_OPTS    ?=
RSYNC       ?= rsync
# node の実行パス。NODE はローカル（check / dry-run）用、REMOTE_NODE はサーバー用。
# 端末なしの ssh 実行や cron では PATH が最小限になり node を見つけられないことがある。
# その場合は .env の REMOTE_NODE に絶対パスを指定する。
NODE        ?= node
REMOTE_NODE ?= node

# 接続先などの個人設定は .env に置く（存在しなくてもエラーにしない）
-include .env

# deploy-env でサーバーへ転送しない .env の行（接続先の設定）
ENV_DEPLOY_KEYS = ^[[:space:]]*(export[[:space:]]+)?(REMOTE_HOST|REMOTE_DIR|REMOTE_NODE|SSH_OPTS)[[:space:]]*=

# サーバー側の設定・状態・ログは転送しない（上書きして壊さないため）
RSYNC_EXCLUDES = \
	--exclude .git \
	--exclude .DS_Store \
	--exclude node_modules \
	--exclude config.json \
	--exclude state.json \
	--exclude .env \
	--exclude 'logs/*.log'

# REMOTE_HOST の有無で、ssh 経由の実行とその場での実行を切り替える
ifeq ($(strip $(REMOTE_HOST)),)
  run   = cd $(CURDIR) && $(1)
  WHERE = ローカル（$(CURDIR)）
else
  # 空のまま進むと、サーバーのホームディレクトリで転送や cron 登録が行われてしまう
  ifeq ($(strip $(REMOTE_DIR)),)
    $(error REMOTE_DIR が設定されていません。.env に REMOTE_DIR=<インストール先> を追記してください)
  endif
  run   = $(SSH) $(SSH_OPTS) $(REMOTE_HOST) 'cd $(REMOTE_DIR) && $(1)'
  WHERE = $(REMOTE_HOST):$(REMOTE_DIR)
endif

# cron 実行時と同じ条件（.env を読み込む）でコマンドを実行する
RUN_NODE = NODE_BIN=$(REMOTE_NODE) ./run.sh

.DEFAULT_GOAL := help
.NOTPARALLEL:
.PHONY: help check dry-run deploy deploy-env deploy-config setup test-notify \
        init install cron-install cron-uninstall status logs logs-follow \
        shell clean require-remote

help: ## このヘルプを表示する
	@echo "地震情報チェッカー — デプロイ用コマンド"
	@echo ""
	@echo "  実行先: $(WHERE)"
	@echo ""
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) \
		| awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'
	@echo ""
	@echo "  接続先は .env の REMOTE_HOST か、make ... REMOTE_HOST=... で指定します。"

# ---------------------------------------------------------------- ローカル作業

check: ## ローカルで全ファイルの構文をチェックする
	@for f in check-earthquake.js src/*.js src/notifiers/*.js src/sources/*.js; do \
		$(NODE) --check $$f || exit 1; \
	done
	@bash -n install-cron.sh
	@echo "構文チェック: OK"

dry-run: ## ローカルで通知内容を確認する（送信しない）
	@$(NODE) check-earthquake.js --dry-run

clean: ## ローカルの state.json とログを削除する
	@rm -f state.json state.json.tmp logs/*.log
	@echo "ローカルの状態ファイルとログを削除しました。"

# ------------------------------------------------------------------ 転送

deploy: require-remote check ## プログラム一式をサーバーへ転送する
	@echo "==> 転送: $(CURDIR)/ → $(REMOTE_HOST):$(REMOTE_DIR)"
	@$(SSH) $(SSH_OPTS) $(REMOTE_HOST) 'mkdir -p $(REMOTE_DIR)/logs'
	@$(RSYNC) -az --itemize-changes $(RSYNC_EXCLUDES) ./ $(REMOTE_HOST):$(REMOTE_DIR)/
	@echo "==> 転送しました（config.json / state.json / .env / ログは対象外）"

deploy-env: require-remote ## .env（Webhook URL）をサーバーへ転送する（接続先の行は除く）
	@if [ -f .env ]; then \
		echo "==> .env を転送します（接続先の設定は除外）"; \
		grep -Ev '$(ENV_DEPLOY_KEYS)' .env \
			| $(SSH) $(SSH_OPTS) $(REMOTE_HOST) 'umask 077 && cat > $(REMOTE_DIR)/.env && chmod 600 $(REMOTE_DIR)/.env'; \
	else \
		echo "==> ローカルに .env がないため転送をスキップします"; \
		echo "    サーバー側に用意する場合: make shell して .env を作成してください"; \
	fi

deploy-config: require-remote ## config.json をサーバーへ転送する（上書き確認あり）
	@echo "サーバーの設定を上書きします: $(REMOTE_HOST):$(REMOTE_DIR)/config.json"
	@printf "続行しますか? [y/N] "; read ans; \
		[ "$$ans" = "y" ] || [ "$$ans" = "Y" ] || { echo "中止しました。"; exit 1; }
	@$(RSYNC) -az config.json $(REMOTE_HOST):$(REMOTE_DIR)/config.json
	@echo "==> config.json を転送しました。"

# ------------------------------------------------------- サーバー側のセットアップ

setup: ## 実行環境を整える（logs作成・config.json用意・node確認）
	@echo "==> セットアップ: $(WHERE)"
	@$(call run,mkdir -p logs; \
		[ -f config.json ] || { cp config.example.json config.json; echo "config.json を作成しました。"; }; \
		chmod +x check-earthquake.js install-cron.sh run.sh; \
		printf "Node.js: "; $(REMOTE_NODE) -v)

test-notify: ## 通知先へテスト通知を送り、疎通を確認する
	@echo "==> テスト通知: $(WHERE)"
	@$(call run,$(RUN_NODE) --test-notify)

init: ## 掲載中の地震を通知済みとして記録する（初回のみ）
	@echo "==> 初期化: $(WHERE)"
	@$(call run,$(RUN_NODE) --init)

cron-install: ## config.json の間隔で crontab へ登録する
	@echo "==> cron 登録: $(WHERE)"
	@$(call run,NODE_BIN=$(REMOTE_NODE) ./install-cron.sh --install)

cron-uninstall: ## crontab から登録を削除する
	@echo "==> cron 削除: $(WHERE)"
	@$(call run,./install-cron.sh --uninstall)

install: deploy deploy-env setup test-notify init cron-install ## 転送からcron登録まで一括で行う
	@echo ""
	@echo "セットアップが完了しました。"
	@echo "  稼働状況の確認: make status"
	@echo "  ログの確認    : make logs"

# ------------------------------------------------------------------ 運用

status: ## cron の登録状況と最終チェック時刻を表示する
	@echo "==> 稼働状況: $(WHERE)"
	@$(call run,crontab -l 2>/dev/null | grep earthquake-notifier || echo "cron: 未登録（make cron-install で登録します）")
	@$(call run,$(RUN_NODE) --status)

logs: ## 実行ログの末尾を表示する
	@$(call run,tail -n 50 logs/check.log 2>/dev/null || echo "ログはまだありません。")

logs-follow: ## 実行ログを追尾する（Ctrl-C で終了）
	@$(call run,tail -n 20 -f logs/check.log)

shell: require-remote ## サーバーへ ssh 接続する（インストール先へ移動済み）
	@$(SSH) $(SSH_OPTS) -t $(REMOTE_HOST) 'cd $(REMOTE_DIR) && exec $$SHELL -l'

# ------------------------------------------------------------------ 内部用

require-remote:
ifeq ($(strip $(REMOTE_HOST)),)
	@echo "エラー: REMOTE_HOST が設定されていません。" >&2
	@echo "" >&2
	@echo "  .env に接続先を書くか、コマンドラインで指定してください:" >&2
	@echo "    echo 'REMOTE_HOST=ubuntu@<サーバーのアドレス>' >> .env" >&2
	@echo "    make deploy REMOTE_HOST=ubuntu@<サーバーのアドレス>" >&2
	@exit 1
endif
