#!/usr/bin/env node
/**
 * 地震情報チェッカー（cron から定期実行するエントリポイント）
 *
 * 通知先ごとに設定した取得元（Yahoo!天気・災害 / 気象庁の高頻度フィード）から地震情報を取得し、
 * 設定した震度以上の地震のうち、まだ通知していないものを Slack などへ通知する。
 * 取得元は通知先で使われているものだけを取得し、通知済みの記録も取得元ごとに持つ。
 *
 * 使い方:
 *   node check-earthquake.js                 通常実行（cron から呼ぶのはこれ）
 *   node check-earthquake.js --dry-run       通知せず内容を標準出力に表示
 *   node check-earthquake.js --init          既存の地震を通知済みにして初期化
 *   node check-earthquake.js --test-notify   通知先の疎通確認（ダミー内容を1件送信）
 *   node check-earthquake.js --config <path> 設定ファイルを指定
 */

import { existsSync } from 'node:fs';

import { loadConfig, resolvePath } from './src/config.js';
import { buildNotification, buildOverflowNotice } from './src/formatter.js';
import { meetsThreshold } from './src/intensity.js';
import { logger, setLoggerTimeZone } from './src/logger.js';
import { createNotifiers } from './src/notifiers/index.js';
import { acquireLock } from './src/lock.js';
import { createSource } from './src/sources/index.js';
import { emptySourceState, loadState, saveState } from './src/state.js';

/**
 * cron の起動時刻は数秒ずれるため、取得間隔の判定に余裕を持たせる。
 * 余裕が実行間隔の半分を超えると1回早く取得してしまう（20秒ごとの実行で「1分」が40秒になる）ため、
 * 実行間隔の半分を上限にする。
 */
const MAX_INTERVAL_TOLERANCE_MS = 30 * 1000;

function parseArgs(argv) {
  const args = { dryRun: false, init: false, testNotify: false, status: false, configPath: null };

  for (let i = 0; i < argv.length; i += 1) {
    switch (argv[i]) {
      case '--dry-run':
        args.dryRun = true;
        break;
      case '--init':
        args.init = true;
        break;
      case '--test-notify':
        args.testNotify = true;
        break;
      case '--status':
        args.status = true;
        break;
      case '--config':
        args.configPath = argv[i + 1];
        i += 1;
        break;
      case '--help':
      case '-h':
        args.help = true;
        break;
      default:
        throw new Error(`不明な引数です: ${argv[i]}`);
    }
  }

  return args;
}

function printHelp() {
  process.stdout.write(`地震情報チェッカー

  node check-earthquake.js [オプション]

  --dry-run        通知を送らず、内容を標準出力に表示する
  --init           現在掲載中の地震を通知済みとして記録する（初回セットアップ用）
  --test-notify    通知先へダミー通知を1件送り、疎通を確認する
  --status         現在の設定と最終チェック状況を表示する
  --config <path>  設定ファイルのパス（既定: ./config.json）
  --help           このヘルプを表示する
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const config = loadConfig(args.configPath);
  setLoggerTimeZone(config.timezone);

  if (args.status) {
    printStatus(config);
    return;
  }

  const groups = groupBySource(createNotifiers(config, { dryRun: args.dryRun }));

  if (args.testNotify) {
    await runTestNotify(config, groups);
    return;
  }

  const statePath = resolvePath(config.stateFile);

  // 取得間隔を1分より短くすると、前の実行が終わる前に次の実行が始まることがある
  const releaseLock = acquireLock(`${statePath}.lock`);
  if (!releaseLock) {
    logger.info('前回の実行が続いているため、今回は取得しません。');
    return;
  }

  try {
    await checkAllSources(config, groups, statePath, args);
  } finally {
    releaseLock();
  }

  logger.info('処理を終了しました。');
}

async function checkAllSources(config, groups, statePath, args) {
  const state = loadState(statePath, config.source);
  const useTrigger = config.yahooTriggerByJma && groups.has('yahoo');

  // Yahoo! 連動では気象庁の結果を Yahoo! の判定に使うため、気象庁を先に処理する
  const names = [...groups.keys()].sort((a, b) => Number(b === 'jma') - Number(a === 'jma'));
  let jmaQuakes = null;

  // 気象庁の通知先がなくても、Yahoo! 連動のために気象庁のフィードだけは読む（通知はしない）
  if (useTrigger && !groups.has('jma')) {
    state.sources.jma ??= emptySourceState();
    try {
      jmaQuakes = await createSource('jma', config).fetchQuakes({ cache: state.sources.jma.cache });
    } catch (error) {
      logger.warn('[気象庁] Yahoo! 連動のためのフィードの取得に失敗しました:', error.message ?? error);
    }
  }

  for (const name of names) {
    const notifiers = groups.get(name);
    const source = createSource(name, config);
    state.sources[name] ??= emptySourceState();
    const sourceState = state.sources[name];

    try {
      const options = {};
      if (name === 'yahoo' && useTrigger) {
        options.minIntervalMinutes = updateYahooTrigger(sourceState, jmaQuakes, config);
      }

      const quakes = await checkSource(source, notifiers, sourceState, config, args, options);

      if (name === 'jma') jmaQuakes = quakes;
      if (name === 'yahoo' && useTrigger && quakes) resolveYahooTrigger(sourceState, quakes);
    } catch (error) {
      // 片方の取得元が失敗しても、もう片方の通知は止めない
      logger.error(`[${source.label}] 処理に失敗しました:`, error.message ?? error);
      if (process.env.EQ_DEBUG) logger.error(error);
      process.exitCode = 1;
    }

    saveState(statePath, state, config.stateHistoryLimit);
  }
}

/**
 * 気象庁で閾値以上の地震を見つけたら、Yahoo! に載るまで Yahoo! を短い間隔で確かめる。
 * 待っている地震は Yahoo! の cache.pending に「EventID → 見つけた時刻」で持つ。
 * @returns {number|undefined} 今回の Yahoo! の最短取得間隔（分）。待っている地震がなければ undefined（通常の間隔）
 */
function updateYahooTrigger(yahooState, jmaQuakes, config) {
  const pending = (yahooState.cache.pending ??= {});
  const now = Date.now();
  const notified = new Set(yahooState.notifiedIds);
  const windowMs = config.yahooTriggerMinutes * 60 * 1000;

  // 初期化前は、掲載中の地震を通知済みとして記録するだけなので待つ必要がない
  const candidates = yahooState.initialized ? (jmaQuakes ?? []) : [];

  for (const quake of candidates) {
    const eventId = quake.eventId ?? quake.id;
    if (!eventId || pending[eventId] || notified.has(eventId)) continue;
    if (!meetsThreshold(quake.maxIntensity, config.threshold)) continue;

    // 古い地震は Yahoo! の一覧からすでに外れていることがあり、待っても載らない
    const occurredMs = eventIdToTime(eventId);
    if (occurredMs === null || now - occurredMs > windowMs) continue;

    pending[eventId] = new Date(now).toISOString();
    logger.info(
      `[Yahoo!天気・災害] 気象庁で震度${quake.maxIntensity}の地震を検知したため、`
        + `Yahoo! に載るまで${config.yahooTriggerIntervalMinutes}分ごとに確かめます（id=${eventId}）。`,
    );
  }

  // Yahoo! に載らないまま時間が経った地震は待つのをやめる
  for (const [eventId, detectedAt] of Object.entries(pending)) {
    if (notified.has(eventId) || now - Date.parse(detectedAt) > windowMs) {
      delete pending[eventId];
    }
  }

  return Object.keys(pending).length > 0 ? config.yahooTriggerIntervalMinutes : undefined;
}

/** EventID（日本時間の YYYYMMDDhhmmss）を時刻へ変換する。形式が違えば null */
function eventIdToTime(eventId) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(eventId);
  if (!m) return null;
  const time = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+09:00`);
  return Number.isNaN(time) ? null : time;
}

/** Yahoo! の一覧に載った地震は待つのをやめる（閾値を下回って通知しなかった場合も含む） */
function resolveYahooTrigger(yahooState, yahooQuakes) {
  const pending = yahooState.cache.pending ?? {};
  for (const quake of yahooQuakes) delete pending[quake.id];
}

/** 通知先を取得元ごとにまとめる */
function groupBySource(notifiers) {
  const groups = new Map();
  for (const notifier of notifiers) {
    if (!groups.has(notifier.source)) groups.set(notifier.source, []);
    groups.get(notifier.source).push(notifier);
  }
  return groups;
}

/**
 * 1つの取得元について、取得から通知までを行う。
 * 結果は sourceState（state.json の取得元1つ分）へ書き戻す。
 */
async function checkSource(source, notifiers, sourceState, config, args, options = {}) {
  const prefix = `[${source.label}]`;
  const minIntervalMinutes = options.minIntervalMinutes ?? source.minIntervalMinutes;

  if (!args.init && !args.dryRun && isTooSoon(minIntervalMinutes, sourceState, config)) {
    logger.info(`${prefix} 前回の取得から${minIntervalMinutes}分経っていないため、今回は取得しません。`);
    return null;
  }

  logger.info(
    `${prefix} 地震情報を確認します（閾値: 震度${config.threshold} / 通知済み: ${sourceState.notifiedIds.length}件`
      + ` / 通知先: ${notifiers.map((n) => n.name).join(', ')}）`,
  );

  // 取得間隔の判定に使うため、処理の終了時刻ではなく取得の開始時刻を記録する
  const checkedAt = new Date().toISOString();
  const quakes = await source.fetchQuakes({ cache: sourceState.cache });
  logger.info(`${prefix} ${quakes.length} 件の地震を取得しました。`);

  const notifiedIds = new Set(sourceState.notifiedIds);
  const commit = () => Object.assign(sourceState, {
    initialized: true,
    lastCheckedAt: checkedAt,
    notifiedIds: [...notifiedIds],
  });

  // 初回実行 or --init: 既存の地震をまとめて通知してしまわないよう、記録だけ行う
  if (args.init || (!sourceState.initialized && !config.notifyOnFirstRun)) {
    for (const quake of quakes) {
      notifiedIds.add(quake.id);
      // 震度速報を記録したら、あとから出る同じ地震の続報も送らない
      if (quake.preliminary && quake.eventId) notifiedIds.add(quake.eventId);
    }
    commit();
    logger.info(`${prefix} 初期化しました。掲載中の ${quakes.length} 件を通知済みとして記録し、通知は行いませんでした。`);
    return quakes;
  }

  // 震度速報で通知済みの地震の詳しい情報は「続報」として扱う
  for (const quake of quakes) {
    quake.isFollowUp = Boolean(quake.followUpOf && notifiedIds.has(quake.followUpOf));
    if (quake.isFollowUp && !config.jmaFollowUp) notifiedIds.add(quake.id);
  }

  // 閾値以上かつ未通知のものだけを対象にする。
  // 続報は、震度が見直されて閾値を下回っても、速報を受け取った人へ詳細を届けるため送る
  const targets = quakes
    .filter((q) => !notifiedIds.has(q.id))
    .filter((q) => q.isFollowUp || meetsThreshold(q.maxIntensity, config.threshold));

  if (targets.length === 0) {
    logger.info(`${prefix} 通知対象の地震はありませんでした。`);
    commit();
    return quakes;
  }

  logger.info(`${prefix} 通知対象: ${targets.length} 件`);

  // 大量発生時は新しいものを優先して個別通知し、残りは1通にまとめる
  const sortedByNewest = [...targets].sort((a, b) => b.id.localeCompare(a.id));
  const detailed = sortedByNewest.slice(0, config.maxNotificationsPerRun).reverse();
  const overflow = sortedByNewest.slice(config.maxNotificationsPerRun);

  // 途中で例外が起きても、送信済みの地震は通知済みとして残す（二重通知を防ぐ）
  try {
    for (const quake of detailed) {
      if (config.fetchDetail && source.fetchDetail) {
        quake.detail = await fetchDetailSafely(quake, source);
      }

      const notification = buildNotification(quake, config, source);
      const delivered = await deliver(notifiers, notification, quake.id);

      // 全通知先へ送れたものだけ通知済みにする（失敗分は次回の実行で再試行される）
      if (delivered) notifiedIds.add(quake.id);
    }

    if (overflow.length > 0) {
      logger.info(
        `${prefix} 個別通知の上限（${config.maxNotificationsPerRun}件）を超えた ${overflow.length} 件はまとめて通知します。`,
      );
      const notice = buildOverflowNotice(overflow, config.threshold, source);
      if (await deliver(notifiers, notice, 'overflow')) {
        for (const quake of overflow) notifiedIds.add(quake.id);
      }
    }
  } finally {
    commit();
  }

  return quakes;
}

/** チェック間隔（秒）。checkIntervalSeconds があればそちらを使う */
function intervalSeconds(config) {
  return config.checkIntervalSeconds || config.checkIntervalMinutes * 60;
}

function toleranceMs(config) {
  return Math.min(MAX_INTERVAL_TOLERANCE_MS, (intervalSeconds(config) * 1000) / 2);
}

/** 最短の取得間隔があり、前回の取得からその時間が経っていなければ true */
function isTooSoon(minIntervalMinutes, sourceState, config) {
  if (!minIntervalMinutes || !sourceState.lastCheckedAt) return false;
  const elapsedMs = Date.now() - Date.parse(sourceState.lastCheckedAt);
  return elapsedMs < minIntervalMinutes * 60 * 1000 - toleranceMs(config);
}

/**
 * 最短の取得間隔（分）を指定したとき、実際に取得する間隔（秒）。
 * 取得はプログラムが起動したときしか行わないため、実行間隔の倍数に切り上がる。
 */
function effectiveSeconds(minIntervalMinutes, config) {
  const run = intervalSeconds(config);
  if (!minIntervalMinutes) return run;
  const steps = Math.ceil((minIntervalMinutes * 60 - toleranceMs(config) / 1000) / run);
  return run * Math.max(1, steps);
}

/** 秒数を「20秒」「1分」「1分40秒」の形にする */
function formatDuration(seconds) {
  if (seconds < 60) return `${seconds}秒`;
  const rest = seconds % 60;
  return rest === 0 ? `${seconds / 60}分` : `${Math.floor(seconds / 60)}分${rest}秒`;
}

/** 詳細ページの取得失敗で通知そのものを止めないよう、失敗しても一覧の情報で通知を続ける */
async function fetchDetailSafely(quake, source) {
  try {
    return await source.fetchDetail(quake);
  } catch (error) {
    logger.warn(`詳細ページの取得に失敗しました（一覧の情報のみで通知します）: ${quake.url}`, error.message);
    return {};
  }
}

/**
 * 全通知先へ送信する。1つでも失敗したら false を返し、次回の実行で再送させる。
 */
async function deliver(notifiers, notification, id) {
  const results = await Promise.allSettled(notifiers.map((n) => n.send(notification)));
  const failures = results
    .map((result, index) => ({ result, notifier: notifiers[index] }))
    .filter(({ result }) => result.status === 'rejected');

  for (const { result, notifier } of failures) {
    logger.error(`通知に失敗しました (${notifier.name}, id=${id}):`, result.reason?.message ?? result.reason);
  }

  if (failures.length === 0) {
    logger.info(`通知しました (${notifiers.map((n) => n.name).join(', ')}, id=${id}): ${notification.title}`);
    return true;
  }

  return false;
}

/** 現在の設定と状態を表示する（運用時の確認用） */
function printStatus(config) {
  const statePath = resolvePath(config.stateFile);
  const enabled = config.notifiers.filter((n) => n.enabled !== false);
  const sourceNames = [...new Set(enabled.map((n) => n.source))];
  const labels = Object.fromEntries(sourceNames.map((name) => [name, createSource(name, config).label]));

  // 設定値ではなく、実行間隔に合わせて実際に取得する間隔を表示する
  let interval = `${formatDuration(intervalSeconds(config))}ごと`;
  const yahooSeconds = effectiveSeconds(config.yahooIntervalMinutes, config);
  if (sourceNames.includes('yahoo') && yahooSeconds > intervalSeconds(config)) {
    interval += `（Yahoo!天気・災害は${formatDuration(yahooSeconds)}ごと`;
    if (config.yahooTriggerByJma) {
      const triggerSeconds = Math.min(effectiveSeconds(config.yahooTriggerIntervalMinutes, config), yahooSeconds);
      interval += `。気象庁で検知したら${formatDuration(triggerSeconds)}ごと`;
    }
    interval += '）';
  }

  const lines = [
    `通知の閾値  : 震度${config.threshold}以上`,
    `チェック間隔: ${interval}`,
    '通知先      :',
    ...enabled.map((n) => `  - ${n.name ?? n.type}（${n.type} / 取得元: ${labels[n.source]}）`),
    `設定ファイル: ${config.configPath}`,
  ];

  if (!existsSync(statePath)) {
    lines.push('状態        : 未初期化（--init を実行してください）');
  } else {
    const state = loadState(statePath, config.source);
    lines.push('状態        :');
    for (const name of sourceNames) {
      const sourceState = state.sources[name];
      lines.push(
        sourceState?.initialized
          ? `  - ${labels[name]}: 最終チェック ${sourceState.lastCheckedAt ?? 'なし'} / 通知済み ${sourceState.notifiedIds.length}件`
          : `  - ${labels[name]}: 未初期化（次回の実行か --init で初期化されます）`,
      );
    }
  }

  process.stdout.write(`${lines.join('\n')}\n`);
}

/** 通知先の設定が正しいかを確認するためのダミー通知（各通知先へ、その取得元の名前を載せて送る） */
async function runTestNotify(config, groups) {
  let ok = true;

  for (const [name, notifiers] of groups) {
    const source = createSource(name, config);
    const interval = formatDuration(effectiveSeconds(source.minIntervalMinutes, config));
    const notification = {
      title: '✅ テスト通知（地震情報チェッカー）',
      subtitle: 'この通知が届いていれば、通知先の設定は正しく動作しています。',
      summary: 'この通知が届いていれば、通知先の設定は正しく動作しています。',
      url: source.pageUrl,
      emoji: '✅',
      color: '#2eb886',
      caution: null,
      fields: [
        { label: '取得元', displayLabel: '📡 取得元', value: source.label },
        { label: '通知の閾値', displayLabel: '📈 通知の閾値', value: `震度${config.threshold}以上` },
        { label: 'チェック間隔', displayLabel: '🕒 チェック間隔', value: `${interval}ごと` },
        { label: '通知先', displayLabel: '📣 通知先', value: notifiers.map((n) => n.name).join(', ') },
      ],
      footer: source.label,
      attribution: source.attribution,
    };

    if (!(await deliver(notifiers, notification, 'test'))) ok = false;
  }

  if (ok) {
    logger.info('テスト通知に成功しました。');
  } else {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  logger.error(error.message ?? error);
  if (process.env.EQ_DEBUG) logger.error(error);
  process.exitCode = 1;
});
