# 地震情報チェッカー

地震情報を定期的にチェックし、指定した震度以上の地震が発生したら Slack へ通知します。
cron からの定期実行を想定しています。

地震情報の取得元は、設定の `source` で次の2つから選べます。

| `source` | 取得元 | 特徴 |
|---|---|---|
| `"yahoo"`（既定） | [Yahoo!天気・災害の地震情報](https://typhoon.yahoo.co.jp/weather/jp/earthquake/) | 公開ページを解析する。震源地の地図画像が付く |
| `"jma"` | [気象庁防災情報XMLの高頻度フィード](https://www.data.jma.go.jp/developer/xml/feed/eqvol.xml) | 気象庁の電文「震源・震度に関する情報」を直接読む。ページ構造の変更に左右されない |

- 外部ライブラリへの依存はありません（Node.js の標準機能のみ。v22.23.2 で動作確認）
- 同じ地震を繰り返し通知しません（通知済みIDを `state.json` に記録）
- 通知先は差し替え可能な構造で、Slack 以外を追加できます

## 通知の例

```
🔔 最大震度4 浦河沖
2026年8月23日 22時45分ごろ／M6.0

🕒 発生時刻: 2026年8月23日 22時45分ごろ
📍 震源地: 浦河沖
📈 最大震度: 🔔 震度4
💥 マグニチュード: M6.0
⬇️ 深さ: 40km
🧭 緯度/経度: 北緯41.8度/東経142.9度
🏘️ 震度4の観測地域: 北海道: 函館市、浦河町、様似町、えりも町、十勝大樹町、広尾町、幕別町、浦幌町
🌊 津波情報: この地震による津波の心配はありません。

🔗 https://typhoon.yahoo.co.jp/weather/jp/earthquake/20260823224502.html
```

Slack では上記に加えて、震度に応じた色バー（震度6以上は赤、5クラスはオレンジ、震度4は黄）、
震源地の地図画像（`source` が `"yahoo"` の場合のみ）、詳細ページを開くボタンが付きます。
また、通知の先頭に `@channel` が付き、チャンネル全員へ通知されます
（`notifiers` の `mention` で変更可能）。

## make で一括セットアップ（推奨）

手元の作業ディレクトリから、転送・設定・疎通確認・cron 登録までを `make` で行えます。

### 1. `.env` を用意

作業ディレクトリに `.env` を作成し、Webhook URL と接続先を書きます。
接続先などの秘匿したい情報はすべてこのファイルにまとめます（`.gitignore` 対象です）。

```bash
cat > .env <<'ENV'
SLACK_WEBHOOK_URL=https://hooks.slack.com/services/XXX/YYY/ZZZ
REMOTE_HOST=myserver
REMOTE_DIR=/path/to/dn
# REMOTE_NODE=/path/to/node
# SSH_OPTS=-i ~/.ssh/id_ed25519
ENV
chmod 600 .env
```

| キー | 必須 | 説明 |
|---|---|---|
| `SLACK_WEBHOOK_URL` | ○ | Slack の Incoming Webhook の URL |
| `REMOTE_HOST` | ○ | 接続先。`~/.ssh/config` のホスト名か `ユーザー名@アドレス` |
| `REMOTE_DIR` | ○ | サーバー上のインストール先 |
| `REMOTE_NODE` | | サーバーの node の絶対パス。cron や ssh 経由で node が見つからない場合に指定する |
| `SSH_OPTS` | | ssh に渡す追加オプション（鍵やポートの指定など） |

- 値は引用符で囲まずに書きます（`Makefile` が引用符も値の一部として読むため）。
- `REMOTE_HOST` は `~/.ssh/config` のホスト名で指定するのがおすすめです。
  IP アドレスだけを書くと `~/.ssh/config` のユーザー名や鍵が使われず、ログインに失敗することがあります。
- `REMOTE_HOST` を書いたら `REMOTE_DIR` も必ず書きます。空のままだと `make` がエラーで止まります。
- 鍵にパスフレーズがある場合は、事前に `ssh-add --apple-use-keychain ~/.ssh/id_ed25519`（macOS）などで
  ssh-agent に読み込んでおきます。`make` は ssh を何度も呼ぶため、読み込んでいないとそのたびに
  パスフレーズを聞かれます。端末のない環境から実行した場合はログインに失敗します。

### 2. 一括セットアップ

```bash
make install
```

次の順に実行され、途中で失敗すればそこで止まります。

1. `deploy` — プログラム一式を転送（構文チェック付き）
2. `deploy-env` — `.env` を転送し、パーミッションを 600 にする（`REMOTE_HOST` など接続先の行は除く）
3. `setup` — `logs/` の作成、`config.json` の用意、Node.js の確認
4. `test-notify` — Slack へテスト通知を送り、疎通を確認
5. `init` — 掲載中の地震を通知済みとして記録
6. `cron-install` — `checkIntervalMinutes` の間隔で crontab へ登録

### 3. 稼働確認

```bash
make status   # cron の登録状況、通知の閾値、最終チェック時刻
make logs     # 実行ログの末尾
```

### make ターゲット一覧

`make help` で一覧を表示できます。

| ターゲット | 内容 |
|---|---|
| `make install` | 転送から cron 登録まで一括で行う |
| `make deploy` | プログラム一式を転送する（設定・状態・ログは対象外） |
| `make deploy-env` | `.env` を転送する（接続先の行は除く） |
| `make deploy-config` | `config.json` を転送する（上書き確認あり） |
| `make setup` | 実行環境を整える |
| `make test-notify` | テスト通知を送る |
| `make init` | 掲載中の地震を通知済みとして記録する |
| `make cron-install` / `cron-uninstall` | crontab への登録・削除 |
| `make status` | 稼働状況を表示する |
| `make logs` / `logs-follow` | ログの表示・追尾 |
| `make shell` | サーバーへ ssh 接続する（インストール先へ移動済み） |
| `make check` | ローカルで全ファイルの構文をチェックする |
| `make dry-run` | ローカルで通知内容を確認する（送信しない） |
| `make clean` | ローカルの `state.json` とログを削除する |

設定を変更したときは、変更内容に応じて次を実行します。

```bash
make deploy-config && make cron-install   # チェック間隔を変えた場合
make deploy-config                        # 閾値だけ変えた場合
make deploy                               # プログラムを修正した場合
```

`REMOTE_HOST` を指定しない場合は「その場で実行するモード」になります。
サーバーにログインして直接 `make setup` や `make status` を叩く使い方もできます
（サーバーへ転送される `.env` には接続先の行が含まれないため、この動きになります）。

```bash
make shell    # または ssh <接続先> して cd <インストール先>
make status
```

## セットアップ（make を使わず手動で行う場合）

### 1. Node.js の確認

```bash
node -v   # v22.23.2 で動作確認（v20 以上であれば動作します）
```

入っていない場合（Ubuntu 22.04 / 24.04）:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
```

### 2. ファイルを配置

```bash
# 手元からサーバーへ転送する例
rsync -av --exclude node_modules --exclude state.json --exclude logs/ \
  ./earthquake/ <ユーザー>@<サーバー>:/path/to/dn/
```

### 3. Slack の Incoming Webhook を用意

1. https://api.slack.com/apps から「Create New App」→「From scratch」
2. 「Incoming Webhooks」を On にする
3. 「Add New Webhook to Workspace」で通知したいチャンネルを選ぶ
4. 発行された `https://hooks.slack.com/services/...` を控える

### 4. 設定ファイルを作成

```bash
cd /path/to/dn
cp config.example.json config.json
```

Webhook URL は次のどちらかの方法で渡します。

**方法A: `.env` に置く（推奨）**

```bash
echo 'SLACK_WEBHOOK_URL=https://hooks.slack.com/services/XXX/YYY/ZZZ' > .env
chmod 600 .env
```

`config.json` の `webhookUrl` は `"${SLACK_WEBHOOK_URL}"` のままにしておきます。
cron からは `run.sh` 経由で実行され、`.env` があれば自動的に読み込まれます。

**方法B: `config.json` に直接書く**

```json
"webhookUrl": "https://hooks.slack.com/services/XXX/YYY/ZZZ"
```

`config.json` と `.env` は `.gitignore` 済みです。

### 5. 通知先の疎通確認

```bash
cd /path/to/dn
./run.sh --test-notify
```

Slack にテスト通知が届けば設定完了です。

### 6. 初期化

現在ページに掲載されている地震をまとめて通知しないよう、初回に一度だけ実行します。

```bash
node check-earthquake.js --init
```

### 7. cron へ登録

```bash
./install-cron.sh            # 登録される内容を確認する
./install-cron.sh --install  # 実際に登録する
```

`config.json` の `checkIntervalMinutes` から cron 式を組み立てます。
登録内容は次のようになります（タイムゾーンを明示するので、サーバーが UTC でも問題ありません）。

```
*/10 * * * * cd /path/to/dn && TZ=Asia/Tokyo PATH=/usr/bin:/usr/bin:/bin ./run.sh >> /path/to/dn/logs/check.log 2>&1 # earthquake-notifier
```

間隔を変えるときは `config.json` を書き換えて `./install-cron.sh --install` を再実行します
（同じ行が置き換わるため重複登録されません）。解除は `./install-cron.sh --uninstall` です。

## 設定項目（config.json）

| キー | 既定値 | 説明 |
|---|---|---|
| `source` | `"yahoo"` | 地震情報の取得元。`"yahoo"` または `"jma"`（[取得元を気象庁にする](#取得元を気象庁にする)を参照） |
| `sourceUrl` | Yahoo!の地震情報ページ | `source` が `"yahoo"` のときに読むページ |
| `jmaFeedUrl` | 気象庁の高頻度フィード（地震火山） | `source` が `"jma"` のときに読むフィード |
| `threshold` | `"4"` | この震度以上を通知する。`"1"`〜`"4"`, `"5弱"`, `"5強"`, `"6弱"`, `"6強"`, `"7"` |
| `checkIntervalMinutes` | `10` | チェック間隔（分）。`install-cron.sh` がこの値で cron へ登録する |
| `fetchDetail` | `true` | 詳細ページも取得し、深さ・各地の震度・地図画像を通知に含める（`"yahoo"` のみ。`"jma"` では電文に含まれるため使わない） |
| `maxNotificationsPerRun` | `5` | 1回の実行で個別通知する上限。超過分は1通にまとめる（余震連発時の対策） |
| `maxCitiesInNotification` | `10` | 通知に載せる市区町村名の上限 |
| `notifyOnFirstRun` | `false` | 初回実行時に既存の地震を通知するか |
| `stateHistoryLimit` | `300` | 通知済みIDの保持件数 |
| `timezone` | `"Asia/Tokyo"` | ログの時刻表示と cron に渡す TZ |
| `requestTimeoutMs` | `15000` | HTTP リクエストのタイムアウト（ミリ秒） |
| `notifiers` | Slack 1件 | 通知先の一覧。複数指定でき、`enabled: false` で個別に無効化できる |

Slack の通知先（`notifiers` の `type: "slack"`）では、次のキーを指定できます。

| キー | 既定値 | 説明 |
|---|---|---|
| `webhookUrl` | `"${SLACK_WEBHOOK_URL}"` | Incoming Webhook の URL |
| `username` | `"地震情報"` | 表示名 |
| `iconEmoji` | `":earth_asia:"` | アイコン |
| `mention` | `"channel"` | 通知の先頭に付けるメンション。`"channel"`（@channel）、`"here"`（@here）、`"everyone"`（@everyone）、`"none"`（付けない） |

`checkIntervalMinutes` は 60 未満、または 60 の倍数（24時間未満）を指定してください。
それ以外の値は cron 式へ変換できないため `install-cron.sh` がエラーになります。

## 取得元を気象庁にする

`config.json` に次のように書きます。

```json
{
  "source": "jma",
  "checkIntervalMinutes": 1
}
```

変更後は `make deploy-config && make cron-install` で、サーバーの設定と cron の間隔を更新します。

- **チェック間隔は1〜2分にしてください。** 高頻度フィードは毎分更新されますが、
  載るのは直近10分ほどの電文だけです。間隔が長いと地震を取りこぼします。
- 読むのは「震源・震度に関する情報」（VXSE53）だけです。地震から数分後に発表されます。
  「震度速報」（VXSE51）は使いません。
- 訓練・試験の電文は通知しません。同じ地震の続報や訂正は、最初の1回だけ通知します。
  取り消された地震は通知しません。
- 通知に地図画像は付きません。「詳細を見る」のリンク先は、気象庁の地震情報の地図ページです。
- 地震IDには電文の `EventID` を使います。これは Yahoo! の詳細ページURLの14桁と同じ値なので、
  取得元を切り替えても同じ地震を二重に通知することはありません。

## コマンド

```bash
node check-earthquake.js               # 通常実行（cron から呼ばれる）
node check-earthquake.js --dry-run     # 通知せず内容を標準出力に表示
node check-earthquake.js --init        # 掲載中の地震を通知済みとして記録
./run.sh --test-notify                 # 通知先へダミー通知を送る（.env を読み込む）
node check-earthquake.js --status      # 設定と最終チェック状況を表示
node check-earthquake.js --config /path/to/config.json
EQ_DEBUG=1 node check-earthquake.js    # デバッグログとスタックトレースを出す
```

## 動作の流れ

1. 取得元から地震情報を読み取る
   - `"yahoo"`: 一覧ページの「地震の履歴」テーブルから10件程度を読み取る。
     詳細ページURLに含まれる14桁の数値（例 `20260823224502`）を地震の一意IDとして扱う
   - `"jma"`: 高頻度フィードから「震源・震度に関する情報」の電文を取得して読み取る。
     電文の `EventID`（同じく14桁）を地震の一意IDとして扱う
2. `state.json` に未記録かつ `threshold` 以上の地震を通知対象にする
3. `"yahoo"` の場合は、対象のみ詳細ページを追加取得する（サイトへの負荷を抑えるため）
4. 通知を送る
5. すべての通知先へ送信できたものだけ通知済みとして記録する
   （送信に失敗した地震は記録されないため、次回の実行で再送されます）

## ログ

cron 実行時のログは `logs/check.log` に追記されます。放置すると肥大化するので、
必要に応じて logrotate を設定してください。

```bash
sudo tee /etc/logrotate.d/earthquake-notifier > /dev/null <<'CONF'
/path/to/dn/logs/check.log {
    weekly
    rotate 4
    compress
    missingok
    notifempty
    copytruncate
}
CONF
```

## 通知先を追加する

`src/notifiers/` に1ファイル追加して登録するだけで拡張できます。

1. `src/notifiers/base.js` の `Notifier` を継承したクラスを作る

```js
// src/notifiers/discord.js
import { Notifier } from './base.js';
import { toPlainText } from '../formatter.js';

export class DiscordNotifier extends Notifier {
  validate() {
    if (!this.options.webhookUrl) throw new Error('discord: webhookUrl が未設定です。');
  }

  async send(notification) {
    await fetch(this.options.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: toPlainText(notification) }),
    });
  }
}
```

2. `src/notifiers/index.js` の `NOTIFIER_TYPES` に追加する

```js
const NOTIFIER_TYPES = {
  slack: SlackNotifier,
  stdout: StdoutNotifier,
  discord: DiscordNotifier,  // 追加
};
```

3. `config.json` の `notifiers` に追記する

```json
{ "type": "discord", "enabled": true, "webhookUrl": "${DISCORD_WEBHOOK_URL}" }
```

`send()` が受け取る通知内容（`src/formatter.js` の `buildNotification()` が返すもの）は
通知先に依存しない形式です。プレーンテキストが欲しい場合は `toPlainText()` を使えます。

| プロパティ | 内容 |
|---|---|
| `title` | `🔔 最大震度4 浦河沖` |
| `subtitle` | `2026年8月23日 22時45分ごろ／M6.0` |
| `summary` | 1行の要約テキスト |
| `fields` | `{ label, value, emoji, displayLabel }` の配列 |
| `url` | 詳細ページのURL |
| `color` | 震度に応じた色（`#c0192b` など） |
| `caution` | 震度5以上のときの注意文（それ以外は `null`） |
| `imageUrl` | 震源地の地図画像URL（`"jma"` の場合はなし） |

## 構成

```
.
├── check-earthquake.js     エントリポイント（cron から実行）
├── config.json             設定（.gitignore 対象。example からコピーして作る）
├── config.example.json     設定のひな形
├── .env                    Webhook URL と接続先（.gitignore 対象）
├── Makefile                デプロイ・運用コマンド
├── install-cron.sh         crontab への登録・解除
├── state.json              通知済みの地震ID（自動生成）
├── logs/check.log          cron 実行ログ
└── src/
    ├── config.js           設定の読み込みと検証、${ENV} の展開
    ├── scraper.js          ページの取得とHTML解析（Yahoo!）
    ├── intensity.js        震度の比較（5弱 < 5強 < 6弱 …）と絵文字・色
    ├── formatter.js        通知内容の組み立て（通知先に依存しない中間表現）
    ├── state.js            通知済みIDの保存
    ├── logger.js           タイムスタンプ付きログ
    ├── sources/
    │   ├── index.js        取得元のファクトリ（config の source で切り替え）
    │   ├── yahoo.js        Yahoo!天気・災害
    │   └── jma.js          気象庁の高頻度フィードと電文の解析
    └── notifiers/
        ├── index.js        通知先のファクトリ（追加時はここに登録）
        ├── base.js         通知先の共通インターフェース
        ├── slack.js        Slack Incoming Webhook
        └── stdout.js       標準出力（動作確認・実装の雛形）
```

## 注意事項

- `"yahoo"` は Yahoo!天気・災害の公開ページを解析しているため、ページ構造の変更で動作しなくなる可能性があります。
  その場合は `src/scraper.js` の `parseList()` / `parseDetail()` を修正してください。
  抽出できなかった場合はログに警告が出ます。
- 一覧ページに掲載されるのは直近10件程度です。チェック間隔が長すぎると取りこぼす可能性があるため、
  10分程度を目安にしてください（`"jma"` の場合は1〜2分）。
- このプログラムは緊急地震速報ではありません。地震発生後、取得元に情報が掲載されてから
  最大で `checkIntervalMinutes` 分の遅れが生じます。防災上の一次情報源としては使用しないでください。
