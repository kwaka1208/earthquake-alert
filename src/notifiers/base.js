/**
 * 通知先の共通インターフェース。
 *
 * 新しい通知先（Discord、メール、LINE など）を追加するときは、
 * このクラスを継承して send() を実装し、src/notifiers/index.js の
 * NOTIFIER_TYPES へ登録するだけでよい。
 */

export class Notifier {
  /** @param {object} options config.json の notifiers 要素がそのまま渡る */
  constructor(options = {}) {
    this.options = options;
    this.type = options.type ?? 'unknown';
    // 同じ type の通知先が複数あってもログで見分けられるよう、name で呼び分ける
    this.name = options.name ?? this.type;
    // この通知先へ届ける地震情報の取得元（yahoo / jma）
    this.source = options.source;
  }

  /** 設定不足などを起動時に検出する。問題があれば例外を投げる */
  validate() {}

  /**
   * 1件の通知を送信する。
   * @param {object} _notification formatter.buildNotification() の戻り値
   * @returns {Promise<void>}
   */
  async send(_notification) {
    throw new Error(`${this.type}: send() が実装されていません。`);
  }
}
