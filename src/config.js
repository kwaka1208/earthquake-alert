/**
 * 設定ファイル（JSON）の読み込みと検証。
 *
 * 値に "${ENV_NAME}" と書くと環境変数の値へ置き換わる。
 * Webhook URL のような秘匿値を設定ファイルへ直接書きたくない場合に使う。
 */

import { readFileSync, existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertValidIntensity } from './intensity.js';
import { SOURCE_NAMES } from './sources/index.js';

export const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 1分を等分でき、相手先へ負荷をかけすぎない間隔（install-cron.sh と同じ値） */
const VALID_INTERVAL_SECONDS = [10, 12, 15, 20, 30];

const DEFAULT_CONFIG = {
  // 通知先で source を省略したときの取得元（yahoo: Yahoo!天気・災害 / jma: 気象庁の高頻度フィード）
  source: 'yahoo',

  // source が yahoo のときの監視対象ページ
  sourceUrl: 'https://typhoon.yahoo.co.jp/weather/jp/earthquake/',

  // source が jma のときのフィード（毎分更新・直近の電文のみ掲載）
  jmaFeedUrl: 'https://www.data.jma.go.jp/developer/xml/feed/eqvol.xml',

  // この震度以上の地震を通知する（"1"〜"4", "5弱", "5強", "6弱", "6強", "7"）
  threshold: '4',

  // cron へ登録する実行間隔（分）。install-cron.sh がこの値を参照する
  checkIntervalMinutes: 10,

  // 1分より短い間隔（秒）で実行したいときに指定する（10, 12, 15, 20, 30 のいずれか）。
  // 指定すると checkIntervalMinutes より優先される。null なら使わない
  checkIntervalSeconds: null,

  // Yahoo! を取得する最短の間隔（分）。jma に合わせて cron を短くしても Yahoo! へは負荷をかけない
  yahooIntervalMinutes: 10,

  // 気象庁で閾値以上の地震を検知したら、Yahoo! に載るまで Yahoo! を短い間隔で確かめるか
  yahooTriggerByJma: true,

  // 上の連動で Yahoo! を確かめる間隔（分）と、待つのをやめるまでの時間（分）
  yahooTriggerIntervalMinutes: 1,
  yahooTriggerMinutes: 30,

  // 震度速報で通知した地震に、震源・震度に関する情報が出たら続報を送るか（jma のみ）
  jmaFollowUp: true,

  // 1回の実行で個別通知する最大件数。超過分はまとめて1通で知らせる（余震連発時のスパム防止）
  maxNotificationsPerRun: 5,

  // 詳細ページを追加取得して深さ・各地の震度などを通知へ含めるか（yahoo のみ。jma は電文に含まれる）
  fetchDetail: true,

  // 通知に載せる「各地の震度」の市区町村数の上限
  maxCitiesInNotification: 10,

  // 初回実行時に既存の地震を通知するか。false なら通知済みとして記録するだけ
  notifyOnFirstRun: false,

  // 通知済みIDの保持件数
  stateHistoryLimit: 300,

  stateFile: 'state.json',
  timezone: 'Asia/Tokyo',
  requestTimeoutMs: 15000,
  userAgent: 'earthquake-notifier/1.0 (+https://typhoon.yahoo.co.jp/weather/jp/earthquake/)',

  // 通知先。type ごとに src/notifiers/ の実装が対応する。
  // Webhook URL などは通知先ごとに異なるため既定値は持たず、config.json に書いてもらう
  notifiers: [],
};

/** "${ENV_NAME}" 形式の文字列を環境変数の値へ展開する */
function expandEnv(value) {
  if (typeof value === 'string') {
    return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => process.env[name] ?? '');
  }
  if (Array.isArray(value)) return value.map(expandEnv);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expandEnv(v)]));
  }
  return value;
}

/** 相対パスは設定ファイルではなくプロジェクトルート基準で解決する */
export function resolvePath(value) {
  return isAbsolute(value) ? value : join(ROOT_DIR, value);
}

export function loadConfig(configPath) {
  const path = configPath ? resolve(configPath) : join(ROOT_DIR, 'config.json');

  if (!existsSync(path)) {
    throw new Error(
      `設定ファイルが見つかりません: ${path}\n`
        + 'config.example.json をコピーして config.json を作成してください。',
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf-8'));
  } catch (error) {
    throw new Error(`設定ファイルの解析に失敗しました: ${path}\n${error.message}`);
  }

  const config = expandEnv({ ...DEFAULT_CONFIG, ...parsed });
  config.configPath = path;

  validate(config);
  return config;
}

function validate(config) {
  config.threshold = assertValidIntensity(config.threshold, 'threshold');

  const interval = Number(config.checkIntervalMinutes);
  if (!Number.isFinite(interval) || interval < 1) {
    throw new Error(`checkIntervalMinutes は1以上の数値で指定してください: ${config.checkIntervalMinutes}`);
  }
  config.checkIntervalMinutes = Math.floor(interval);

  if (config.checkIntervalSeconds !== null && config.checkIntervalSeconds !== undefined) {
    const seconds = Number(config.checkIntervalSeconds);
    if (!VALID_INTERVAL_SECONDS.includes(seconds)) {
      throw new Error(
        `checkIntervalSeconds は ${VALID_INTERVAL_SECONDS.join(' / ')} のいずれか、`
          + `または null で指定してください: ${config.checkIntervalSeconds}`,
      );
    }
    config.checkIntervalSeconds = seconds;
  } else {
    config.checkIntervalSeconds = null;
  }

  const yahooInterval = Number(config.yahooIntervalMinutes);
  if (!Number.isFinite(yahooInterval) || yahooInterval < 0) {
    throw new Error(`yahooIntervalMinutes は0以上の数値で指定してください: ${config.yahooIntervalMinutes}`);
  }
  config.yahooIntervalMinutes = yahooInterval;

  for (const key of ['yahooTriggerIntervalMinutes', 'yahooTriggerMinutes']) {
    const value = Number(config[key]);
    if (!Number.isFinite(value) || value < 1) {
      throw new Error(`${key} は1以上の数値で指定してください: ${config[key]}`);
    }
    config[key] = value;
  }
  config.yahooTriggerByJma = config.yahooTriggerByJma !== false;

  if (!SOURCE_NAMES.includes(config.source)) {
    throw new Error(`source は ${SOURCE_NAMES.join(' / ')} のいずれかで指定してください: ${config.source}`);
  }

  if (!Array.isArray(config.notifiers) || config.notifiers.length === 0) {
    throw new Error('notifiers を1つ以上設定してください（config.example.json を参照）。');
  }

  for (const [index, notifier] of config.notifiers.entries()) {
    // 取得元を省略した通知先は、トップレベルの source を使う
    notifier.source ??= config.source;
    if (!SOURCE_NAMES.includes(notifier.source)) {
      throw new Error(
        `notifiers[${index}].source は ${SOURCE_NAMES.join(' / ')} のいずれかで指定してください: ${notifier.source}`,
      );
    }
  }

  const active = config.notifiers.filter((n) => n.enabled !== false);
  if (active.length === 0) {
    throw new Error('有効な通知先がありません。notifiers のいずれかで enabled: true を設定してください。');
  }
}
