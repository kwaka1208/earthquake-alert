#!/usr/bin/env node
/**
 * 地震情報チェッカー（cron から定期実行するエントリポイント）
 *
 * 設定した取得元（Yahoo!天気・災害 / 気象庁の高頻度フィード）から地震情報を取得し、
 * 設定した震度以上の地震のうち、まだ通知していないものを Slack などへ通知する。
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
import { createSource } from './src/sources/index.js';
import { loadState, saveState } from './src/state.js';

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

  const source = createSource(config);

  if (args.status) {
    printStatus(config, source);
    return;
  }

  if (args.testNotify) {
    await runTestNotify(config, source, args);
    return;
  }

  const statePath = resolvePath(config.stateFile);
  const state = loadState(statePath);

  logger.info(
    `地震情報を確認します（取得元: ${source.label} / 閾値: 震度${config.threshold} / 通知済み: ${state.notifiedIds.length}件）`,
  );

  const quakes = await source.fetchQuakes();
  logger.info(`${source.label}から ${quakes.length} 件の地震を取得しました。`);

  const notifiedIds = new Set(state.notifiedIds);

  // 閾値以上かつ未通知のものだけを対象にする
  const targets = quakes
    .filter((q) => !notifiedIds.has(q.id))
    .filter((q) => meetsThreshold(q.maxIntensity, config.threshold));

  // 初回実行 or --init: 既存の地震をまとめて通知してしまわないよう、記録だけ行う
  if (args.init || (!state.initialized && !config.notifyOnFirstRun)) {
    for (const quake of quakes) notifiedIds.add(quake.id);
    saveState(
      statePath,
      { ...state, initialized: true, lastCheckedAt: new Date().toISOString(), notifiedIds: [...notifiedIds] },
      config.stateHistoryLimit,
    );
    logger.info(`初期化しました。掲載中の ${quakes.length} 件を通知済みとして記録し、通知は行いませんでした。`);
    return;
  }

  if (targets.length === 0) {
    logger.info('通知対象の地震はありませんでした。');
    saveState(
      statePath,
      { ...state, initialized: true, lastCheckedAt: new Date().toISOString(), notifiedIds: [...notifiedIds] },
      config.stateHistoryLimit,
    );
    return;
  }

  logger.info(`通知対象: ${targets.length} 件`);

  // 大量発生時は新しいものを優先して個別通知し、残りは1通にまとめる
  const sortedByNewest = [...targets].sort((a, b) => b.id.localeCompare(a.id));
  const detailed = sortedByNewest.slice(0, config.maxNotificationsPerRun).reverse();
  const overflow = sortedByNewest.slice(config.maxNotificationsPerRun);

  const notifiers = createNotifiers(config, { dryRun: args.dryRun });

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
    logger.info(`個別通知の上限（${config.maxNotificationsPerRun}件）を超えた ${overflow.length} 件はまとめて通知します。`);
    const notice = buildOverflowNotice(overflow, config.threshold, source);
    if (await deliver(notifiers, notice, 'overflow')) {
      for (const quake of overflow) notifiedIds.add(quake.id);
    }
  }

  saveState(
    statePath,
    { ...state, initialized: true, lastCheckedAt: new Date().toISOString(), notifiedIds: [...notifiedIds] },
    config.stateHistoryLimit,
  );

  logger.info('処理を終了しました。');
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
    logger.error(`通知に失敗しました (${notifier.type}, id=${id}):`, result.reason?.message ?? result.reason);
  }

  if (failures.length === 0) {
    logger.info(`通知しました (id=${id}): ${notification.title}`);
    return true;
  }

  return false;
}

/** 現在の設定と状態を表示する（運用時の確認用） */
function printStatus(config, source) {
  const statePath = resolvePath(config.stateFile);
  const enabled = config.notifiers.filter((n) => n.enabled !== false).map((n) => n.type);

  const lines = [
    `取得元      : ${source.label}（${source.name}）`,
    `通知の閾値  : 震度${config.threshold}以上`,
    `チェック間隔: ${config.checkIntervalMinutes}分ごと`,
    `通知先      : ${enabled.join(', ')}`,
    `設定ファイル: ${config.configPath}`,
  ];

  if (!existsSync(statePath)) {
    lines.push('状態        : 未初期化（--init を実行してください）');
  } else {
    const state = loadState(statePath);
    lines.push(
      `最終チェック: ${state.lastCheckedAt ?? 'なし'}`,
      `通知済み件数: ${state.notifiedIds.length}件`,
    );
  }

  process.stdout.write(`${lines.join('\n')}\n`);
}

/** 通知先の設定が正しいかを確認するためのダミー通知 */
async function runTestNotify(config, source, args) {
  const notifiers = createNotifiers(config, { dryRun: args.dryRun });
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
      { label: 'チェック間隔', displayLabel: '🕒 チェック間隔', value: `${config.checkIntervalMinutes}分ごと` },
      { label: '通知先', displayLabel: '📣 通知先', value: notifiers.map((n) => n.type).join(', ') },
    ],
    footer: source.label,
  };

  if (await deliver(notifiers, notification, 'test')) {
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
