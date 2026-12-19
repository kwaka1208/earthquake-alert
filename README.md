# 地震情報チェッカー

地震情報を定期的にチェックし、指定した震度以上の地震が発生したら Slack や Discord へ通知します。
cron からの定期実行を想定しています。

通知先は複数登録でき、通知先ごとに地震情報の取得元を次の2つから選べます
（[通知先と取得元の設定](#通知先と取得元の設定)を参照）。

| `source` | 取得元 | 特徴 |
|---|---|---|
| `"yahoo"`（既定） | [Yahoo!天気・災害の地震情報](https://typhoon.yahoo.co.jp/weather/jp/earthquake/) | 公開ページを解析する。震源地の地図画像が付く |
| `"jma"` | [気象庁防災情報XMLの高頻度フィード](https://www.data.jma.go.jp/developer/xml/feed/eqvol.xml) | 気象庁の電文「震度速報」と「震源・震度に関する情報」を直接読む。地震の約1分半後に通知でき、ページ構造の変更に左右されない |

- `"yahoo"` の通知先も、気象庁で地震を検知したらすぐに Yahoo! を確かめるため、早く届きます
  （[Yahoo! と気象庁の連動](#yahoo-と気象庁の連動)を参照）
- 外部ライブラリへの依存はありません（Node.js の標準機能のみ。v22.23.2 で動作確認）
- 同じ地震を繰り返し通知しません（通知済みIDを取得元ごとに `state.json` へ記録）
- 通知先は差し替え可能な構造で、Slack・Discord 以外も追加できます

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

Slack・Discord では上記に加えて、震度に応じた色バー（震度6以上は赤、5クラスはオレンジ、震度4は黄）、
震源地の地図画像（取得元が `"yahoo"` の場合のみ）、詳細ページへのリンクが付きます。
また、通知の先頭に `@channel`（Discord は `@everyone`）が付き、チャンネル全員へ通知されます
（`notifiers` の `mention` で変更可能）。

## make で一括セットアップ（推奨）

手元の作業ディレクトリから、転送・設定・疎通確認・cron 登録までを `make` で行えます。

### 1. `config.json` を用意

作業ディレクトリで `config.example.json` をコピーし、`notifiers` に通知先と Webhook URL を書きます
（書き方は[通知先と取得元の設定](#通知先と取得元の設定)を参照）。`config.json` は `.gitignore` 対象です。

```bash
cp config.example.json config.json
chmod 600 config.json
```

### 2. `.env` を用意

作業ディレクトリに `.env` を作成し、接続先を書きます（`.gitignore` 対象です）。

```bash
cat > .env <<'ENV'
REMOTE_HOST=myserver
REMOTE_DIR=/path/to/dn
# REMOTE_NODE=/path/to/node
# SSH_OPTS=-i ~/.ssh/id_ed25519
ENV
chmod 600 .env
```

| キー | 必須 | 説明 |
|---|---|---|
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

### 3. 一括セットアップ

```bash
make install
```

次の順に実行され、途中で失敗すればそこで止まります。

1. `deploy` — プログラム一式を転送（構文チェック付き）
2. `deploy-config` — `config.json` を転送し、パーミッションを 600 にする（上書きの確認あり）
3. `setup` — `logs/` の作成、`config.json` の確認、Node.js の確認
4. `test-notify` — すべての通知先へテスト通知を送り、疎通を確認
5. `init` — 掲載中の地震を、取得元ごとに通知済みとして記録
6. `cron-install` — `checkIntervalMinutes` の間隔で crontab へ登録

### 4. 稼働確認

```bash
make status   # cron の登録状況、通知先と取得元、取得元ごとの最終チェック時刻
make logs     # 実行ログの末尾
```

### make ターゲット一覧

`make help` で一覧を表示できます。

| ターゲット | 内容 |
|---|---|
| `make install` | 転送から cron 登録まで一括で行う |
| `make deploy` | プログラム一式を転送する（設定・状態・ログは対象外） |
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
make deploy-config                        # 閾値・通知先・取得元を変えた場合
make deploy                               # プログラムを修正した場合
```

`REMOTE_HOST` を指定しない場合は「その場で実行するモード」になります。
サーバーにログインして直接 `make setup` や `make status` を叩く使い方もできます
（`.env` はサーバーへ転送されないため、サーバー上ではこの動きになります）。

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

### 3. 通知先の Webhook を用意

**Slack の場合**

1. https://api.slack.com/apps から「Create New App」→「From scratch」
2. 「Incoming Webhooks」を On にする
3. 「Add New Webhook to Workspace」で通知したいチャンネルを選ぶ
4. 発行された `https://hooks.slack.com/services/...` を控える

**Discord の場合**

1. 通知したいチャンネルの「チャンネルの編集」→「連携サービス」→「ウェブフック」を開く
2. 「新しいウェブフック」を作成する
3. 「ウェブフックURLをコピー」で `https://discord.com/api/webhooks/...` を控える

### 4. 設定ファイルを作成

```bash
cd /path/to/dn
cp config.example.json config.json
chmod 600 config.json
```

`notifiers` の各通知先の `webhookUrl` に、手順3で控えた URL を書きます
（書き方は[通知先と取得元の設定](#通知先と取得元の設定)を参照）。
`config.json` は `.gitignore` 済みです。

### 5. 通知先の疎通確認

```bash
cd /path/to/dn
./run.sh --test-notify
```

すべての通知先にテスト通知が届けば設定完了です。通知には、その通知先の取得元が表示されます。

### 6. 初期化

現在掲載されている地震をまとめて通知しないよう、初回に一度だけ実行します。
使われている取得元ごとに初期化されます。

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

`checkIntervalSeconds` を指定すると、そちらが優先されます。cron は1分より細かく起動できないため、
`sleep` を付けた行を1分に複数並べます（20秒なら次の3行）。

```
* * * * * cd /path/to/dn && ... ./run.sh >> /path/to/dn/logs/check.log 2>&1 # earthquake-notifier
* * * * * sleep 20; cd /path/to/dn && ... ./run.sh >> /path/to/dn/logs/check.log 2>&1 # earthquake-notifier
* * * * * sleep 40; cd /path/to/dn && ... ./run.sh >> /path/to/dn/logs/check.log 2>&1 # earthquake-notifier
```

前の実行が終わらないうちに次の実行が始まった場合は、後の実行が何もせずに終わります
（`state.json.lock` で重複を防ぎます）。

間隔を変えるときは `config.json` を書き換えて `./install-cron.sh --install` を再実行します
（同じ行が置き換わるため重複登録されません）。解除は `./install-cron.sh --uninstall` です。

## 設定項目（config.json）

| キー | 既定値 | 説明 |
|---|---|---|
| `source` | `"yahoo"` | 通知先で `source` を省略したときの取得元。`"yahoo"` または `"jma"` |
| `sourceUrl` | Yahoo!の地震情報ページ | 取得元が `"yahoo"` のときに読むページ |
| `jmaFeedUrl` | 気象庁の高頻度フィード（地震火山） | 取得元が `"jma"` のときに読むフィード |
| `threshold` | `"4"` | この震度以上を通知する。`"1"`〜`"4"`, `"5弱"`, `"5強"`, `"6弱"`, `"6強"`, `"7"` |
| `checkIntervalMinutes` | `10` | チェック間隔（分）。`install-cron.sh` がこの値で cron へ登録する |
| `checkIntervalSeconds` | `null` | 1分より短いチェック間隔（秒）。`10`、`12`、`15`、`20`、`30` のいずれか。指定すると `checkIntervalMinutes` より優先される |
| `yahooIntervalMinutes` | `10` | Yahoo! を取得する最短の間隔（分）。前回の取得からこの時間が経つまで Yahoo! の取得を見送る。`0` で毎回取得する |
| `yahooTriggerByJma` | `true` | 気象庁で閾値以上の地震を検知したら、`yahooIntervalMinutes` を待たずに Yahoo! を確かめる |
| `yahooTriggerIntervalMinutes` | `1` | 上の連動で、Yahoo! に載るまで確かめる間隔（分） |
| `yahooTriggerMinutes` | `30` | 上の連動で、Yahoo! に載らないまま待つのをやめるまでの時間（分） |
| `jmaFollowUp` | `true` | 震度速報で通知した地震に「震源・震度に関する情報」が出たら、震源や規模を載せた続報を送る（`"jma"` のみ）。`false` なら速報だけを送る |
| `fetchDetail` | `true` | 詳細ページも取得し、深さ・各地の震度・地図画像を通知に含める（`"yahoo"` のみ。`"jma"` では電文に含まれるため使わない） |
| `maxNotificationsPerRun` | `5` | 1回の実行で個別通知する上限。超過分は1通にまとめる（余震連発時の対策） |
| `maxCitiesInNotification` | `10` | 通知に載せる市区町村名の上限 |
| `notifyOnFirstRun` | `false` | 初回実行時に既存の地震を通知するか |
| `stateHistoryLimit` | `300` | 通知済みIDの保持件数 |
| `timezone` | `"Asia/Tokyo"` | ログの時刻表示と cron に渡す TZ |
| `requestTimeoutMs` | `15000` | HTTP リクエストのタイムアウト（ミリ秒） |
| `notifiers` | なし（必須） | 通知先の一覧。複数指定できる |

通知先（`notifiers` の各要素）では、次のキーを指定できます。

| キー | 既定値 | 説明 |
|---|---|---|
| `type` | なし（必須） | 通知先の種類。`"slack"`、`"discord"`、`"stdout"` のいずれか |
| `name` | `type` の値 | ログやテスト通知に表示する名前。同じ種類の通知先が複数あるときに付けておくと見分けやすい |
| `source` | トップレベルの `source` | この通知先へ届ける地震情報の取得元。`"yahoo"` または `"jma"` |
| `enabled` | `true` | `false` にすると、その通知先だけ無効にできる |

Slack の通知先（`type: "slack"`）では、さらに次のキーを指定できます。

| キー | 既定値 | 説明 |
|---|---|---|
| `webhookUrl` | なし（必須） | Incoming Webhook の URL |
| `username` | `"地震情報"` | 表示名 |
| `iconEmoji` | `":earth_asia:"` | アイコン |
| `mention` | `"channel"` | 通知の先頭に付けるメンション。`"channel"`（@channel）、`"here"`（@here）、`"everyone"`（@everyone）、`"none"`（付けない） |

Discord の通知先（`type: "discord"`）では、さらに次のキーを指定できます。

| キー | 既定値 | 説明 |
|---|---|---|
| `webhookUrl` | なし（必須） | Webhook の URL |
| `username` | Webhook に設定した名前 | 表示名 |
| `avatarUrl` | Webhook に設定したアイコン | アイコン画像の URL |
| `mention` | `"everyone"` | 通知の先頭に付けるメンション。`"everyone"`（@everyone）、`"here"`（@here）、`"none"`（付けない） |

`checkIntervalMinutes` は 60 未満、または 60 の倍数（24時間未満）を指定してください。
それ以外の値は cron 式へ変換できないため `install-cron.sh` がエラーになります。

## 通知先と取得元の設定

通知先ごとに `source` で取得元を選びます。次の例では、チャンネルAへ Yahoo! の情報を、
チャンネルBへ気象庁の情報を送ります。同じ取得元の通知先を複数並べることもできます。

```json
{
  "checkIntervalMinutes": 1,
  "checkIntervalSeconds": 20,
  "yahooIntervalMinutes": 10,
  "notifiers": [
    {
      "name": "channel-a",
      "type": "slack",
      "source": "yahoo",
      "webhookUrl": "https://hooks.slack.com/services/XXX/YYY/ZZZ"
    },
    {
      "name": "channel-b",
      "type": "slack",
      "source": "jma",
      "webhookUrl": "https://hooks.slack.com/services/AAA/BBB/CCC"
    }
  ]
}
```

変更後は `make deploy-config && make cron-install` で、サーバーの設定と cron の間隔を更新します。

- 取得するのは、有効な通知先で使われている取得元だけです。ただし Yahoo! と気象庁の連動を使う場合は、Yahoo! の通知先しかなくても気象庁のフィードを読みます。
- 通知済みの記録は取得元ごとに持ちます。Yahoo! 側で通知した地震も、気象庁側の通知先へは別に通知されます。
- 新しく使い始めた取得元は、最初の実行で掲載中の地震を通知済みとして記録するだけで、通知は送りません
  （`notifyOnFirstRun` が `false` の場合）。
- 片方の取得元で取得に失敗しても、もう片方の通知は続けます。
- 同じ取得元の通知先のうち1つでも送信に失敗すると、その地震は次回の実行で同じ取得元の通知先すべてへ再送されます。
- 旧バージョンの `state.json`（取得元が1つだった頃の形式）は、トップレベルの `source` の記録として自動で引き継ぎます。

### Yahoo! と気象庁の連動

Yahoo! はふだん `yahooIntervalMinutes`（既定10分）ごとにしか見に行かないため、通知が最大10分遅れます。
`yahooTriggerByJma` が `true`（既定）なら、次のように動いてこの遅れを縮めます。

1. 実行のたびに気象庁の高頻度フィードを読む。気象庁の通知先がなくても読む（気象庁からは通知しない）
2. 発生から `yahooTriggerMinutes`（既定30分）以内で閾値以上の地震を気象庁で検知したら、その地震が Yahoo! に載るまで、
   `yahooTriggerIntervalMinutes`（既定1分）ごとに Yahoo! を確かめる。
   それより古い地震や、Yahoo! の初回実行（初期化）のときは連動しない
3. Yahoo! に載ったら通知し、ふだんの間隔に戻す。`yahooTriggerMinutes`（既定30分）たっても載らなければ待つのをやめる

- 遅れは最大10分から、Yahoo! に地震が載るまでの時間＋1分ほどに縮みます。
  Yahoo! に載るのは気象庁の震源・震度に関する情報が出たあとと考えられるため、気象庁の震度速報よりは遅くなります。
- Yahoo! を見に行く回数が増えるのは、閾値以上の地震があったときだけです。
  連動を使う場合は、`yahooIntervalMinutes` を長くしても通知は遅れにくくなり、Yahoo! への負荷をふだんより減らせます。
- 気象庁のフィードを読むため、チェック間隔は `checkIntervalSeconds` の20秒をおすすめします
  （[気象庁を使うときの注意](#気象庁jmaを使うときの注意)を参照）。
- 連動で待っている地震は、`state.json` の Yahoo! の記録（`cache.pending`）に保存します。
- 気象庁の取得に失敗したときや、サーバーが10分以上止まっていたときは、連動できません。
  このときの取りこぼしは、ふだんの定期取得で拾います。連動を使う場合も `yahooIntervalMinutes` は `0` にせず、
  `60` 程度の長い間隔で残しておくのがおすすめです（`0` は「止める」ではなく「毎回取得する」という意味です）。

### 気象庁（`"jma"`）を使うときの注意

- **チェック間隔は `checkIntervalSeconds` の20秒をおすすめします。** 高頻度フィードは毎分更新され、
  載るのは直近10分ほどの電文だけです。間隔が長いと地震を取りこぼします。
  フィードは配信側で最大60秒キャッシュされるため、20秒より短くしても速くはなりません。
  Yahoo! と併用する場合も、Yahoo! はふだん `yahooIntervalMinutes`（既定10分）ごとにしか取得しません。
  間隔が短くなるのは、気象庁で地震を検知して Yahoo! に載るのを待っている間だけです。
- 読むのは次の2つの電文です。

  | 電文 | 発表 | 通知の内容 |
  |---|---|---|
  | 震度速報（VXSE51） | 地震の約1分半後 | 最大震度と、それを観測した地域。震源と規模はまだない |
  | 震源・震度に関する情報（VXSE53） | 地震の数分後 | 震源・規模・深さ・市町村ごとの震度・津波の有無 |

  震度速報で通知した地震は、震源・震度に関する情報が出たときに続報を送ります（`jmaFollowUp`）。
  続報にはメンションを付けません。続報は、震度が見直されて閾値を下回っても送ります。
  両方の電文がそろってから取得した場合は、震源・震度に関する情報だけを1回通知します。
- 相手先への負荷を抑えるため、フィードは ETag を使って条件付きで取得し（変わっていなければ本文を受け取らない）、
  一度取得した電文は取り直しません。取得済みの電文は `state.json` に保存します。
  気象庁は、1日10GB以上ダウンロードするアクセス元を遮断しています。この作りでは1日数十MBに収まります。
- 訓練・試験の電文は通知しません。同じ地震の訂正は通知しません。取り消された地震は通知しません。
- 通知の出典欄に、気象庁の電文を編集・加工していることと、編集の責任が配信者にあることを載せます
  （[気象庁の留意事項](https://xml.kishou.go.jp/considerationforxml.pdf)に沿うため）。
- 通知に地図画像は付きません。「詳細を見る」のリンク先は、気象庁の地震情報の地図ページです。
- 地震IDには電文の `EventID` を使います。これは Yahoo! の詳細ページURLの14桁と同じ値です。
  震度速報は `EventID-flash` として記録します。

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

以下を、通知先で使われている取得元ごとに行います。

気象庁の取得元を先に処理します。Yahoo! と気象庁の連動を使う場合、気象庁の通知先がなくても気象庁のフィードを読みます。

1. 取得元から地震情報を読み取る（`"yahoo"` は前回の取得から `yahooIntervalMinutes` 分経っていなければ見送る。
   気象庁で閾値以上の地震を検知して Yahoo! に載るのを待っている間は `yahooTriggerIntervalMinutes` 分）
   - `"yahoo"`: 一覧ページの「地震の履歴」テーブルから10件程度を読み取る。
     詳細ページURLに含まれる14桁の数値（例 `20260823224502`）を地震の一意IDとして扱う
   - `"jma"`: 高頻度フィードから「震度速報」と「震源・震度に関する情報」の電文のうち、まだ取得していないものを取得して読み取る。
     電文の `EventID`（同じく14桁）を地震の一意IDとして扱う
2. `state.json` のその取得元の記録に未記録で、かつ `threshold` 以上の地震を通知対象にする
3. `"yahoo"` の場合は、対象のみ詳細ページを追加取得する（サイトへの負荷を抑えるため）
4. その取得元を選んだ通知先へ通知を送る
5. それらすべての通知先へ送信できたものだけ通知済みとして記録する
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

以下は、JSON の `{ "text": "..." }` を受け付ける架空のチャットサービスへ送る例です。
実装の参考には `src/notifiers/slack.js` と `src/notifiers/discord.js` も使えます。

1. `src/notifiers/base.js` の `Notifier` を継承したクラスを作る

```js
// src/notifiers/mychat.js
import { Notifier } from './base.js';
import { toPlainText } from '../formatter.js';

export class MyChatNotifier extends Notifier {
  validate() {
    if (!this.options.webhookUrl) throw new Error('mychat: webhookUrl が未設定です。');
  }

  async send(notification) {
    const response = await fetch(this.options.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: toPlainText(notification) }),
    });
    // 例外を投げると、その地震は次回の実行で再送される
    if (!response.ok) throw new Error(`mychat: 送信に失敗しました (HTTP ${response.status})`);
  }
}
```

2. `src/notifiers/index.js` の `NOTIFIER_TYPES` に追加する

```js
const NOTIFIER_TYPES = {
  slack: SlackNotifier,
  discord: DiscordNotifier,
  stdout: StdoutNotifier,
  mychat: MyChatNotifier,  // 追加
};
```

3. `config.json` の `notifiers` に追記する

```json
{ "name": "mychat-jma", "type": "mychat", "source": "jma", "webhookUrl": "https://mychat.example.com/hooks/..." }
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
| `imageUrl` | 震源地の地図画像URL（取得元が `"jma"` の場合はなし） |
| `footer` | 出典の名前（`気象庁` など） |
| `attribution` | 出典に添える注記（取得元が `"jma"` の場合のみ。編集・加工していることと編集の責任の所在） |
| `isFollowUp` | 震度速報の続報なら `true`。メンションを付けないときの判定に使う |

## 構成

```
.
├── check-earthquake.js     エントリポイント（cron から実行）
├── config.json             設定と Webhook URL（.gitignore 対象。example からコピーして作る）
├── config.example.json     設定のひな形
├── .env                    接続先（.gitignore 対象）
├── Makefile                デプロイ・運用コマンド
├── install-cron.sh         crontab への登録・解除
├── state.json              取得元ごとの通知済みの地震ID、取得済みの電文、連動で待っている地震（自動生成）
├── state.json.lock         実行中を示すロック（実行中だけ作られる）
├── logs/check.log          cron 実行ログ
└── src/
    ├── config.js           設定の読み込みと検証、${ENV} の展開
    ├── scraper.js          ページの取得とHTML解析（Yahoo!）
    ├── intensity.js        震度の比較（5弱 < 5強 < 6弱 …）と絵文字・色
    ├── formatter.js        通知内容の組み立て（通知先に依存しない中間表現）
    ├── state.js            通知済みIDの保存（取得元ごと）
    ├── lock.js             実行の重複を防ぐロック
    ├── logger.js           タイムスタンプ付きログ
    ├── sources/
    │   ├── index.js        取得元のファクトリ（通知先の source で切り替え）
    │   ├── yahoo.js        Yahoo!天気・災害
    │   └── jma.js          気象庁の高頻度フィードと電文の解析
    └── notifiers/
        ├── index.js        通知先のファクトリ（追加時はここに登録）
        ├── base.js         通知先の共通インターフェース
        ├── slack.js        Slack Incoming Webhook
        ├── discord.js      Discord Webhook
        └── stdout.js       標準出力（動作確認・実装の雛形）
```

## 注意事項

- `"yahoo"` は Yahoo!天気・災害の公開ページを解析しているため、ページ構造の変更で動作しなくなる可能性があります。
  その場合は `src/scraper.js` の `parseList()` / `parseDetail()` を修正してください。
  抽出できなかった場合はログに警告が出ます。
- 一覧ページに掲載されるのは直近10件程度です。チェック間隔が長すぎると取りこぼす可能性があるため、
  10分程度を目安にしてください（`"jma"` の場合は20秒）。
- このプログラムは緊急地震速報ではありません。地震発生後、取得元に情報が掲載されてから
  最大でチェック間隔ぶんの遅れが生じます（`"jma"` では配信側のキャッシュでさらに最大60秒）。防災上の一次情報源としては使用しないでください。
