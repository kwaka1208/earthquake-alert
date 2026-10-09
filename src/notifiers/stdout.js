/**
 * 標準出力へ書き出すだけの通知先。
 * 動作確認や cron ログへの記録に使うほか、Notifier を自作するときの雛形にもなる。
 */

import { toPlainText } from '../formatter.js';
import { Notifier } from './base.js';

export class StdoutNotifier extends Notifier {
  async send(notification) {
    process.stdout.write(`\n----- 通知内容 -----\n${toPlainText(notification)}\n--------------------\n\n`);
  }
}
