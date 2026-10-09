/**
 * 設定に書かれた通知先を組み立てるファクトリ。
 * 通知先を増やす場合はここへ1行追加する。
 */

import { logger } from '../logger.js';
import { SlackNotifier } from './slack.js';
import { StdoutNotifier } from './stdout.js';

const NOTIFIER_TYPES = {
  slack: SlackNotifier,
  stdout: StdoutNotifier,
};

/**
 * @param {object} config
 * @param {{dryRun?: boolean}} options dryRun の場合は実送信せず標準出力へ切り替える
 * @returns {import('./base.js').Notifier[]}
 */
export function createNotifiers(config, { dryRun = false } = {}) {
  if (dryRun) {
    logger.info('ドライラン: 実際の通知は行わず、内容を標準出力に表示します。');
    return [new StdoutNotifier({ type: 'stdout' })];
  }

  const notifiers = [];

  for (const entry of config.notifiers) {
    if (entry.enabled === false) continue;

    const NotifierClass = NOTIFIER_TYPES[entry.type];
    if (!NotifierClass) {
      throw new Error(
        `未対応の通知先です: "${entry.type}" （利用可能: ${Object.keys(NOTIFIER_TYPES).join(', ')}）`,
      );
    }

    const notifier = new NotifierClass(entry);
    notifier.validate();
    notifiers.push(notifier);
  }

  return notifiers;
}
