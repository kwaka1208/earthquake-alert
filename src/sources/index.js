/**
 * 設定の source に応じて地震情報の取得元を組み立てる。
 *
 * 取得元は次の形のオブジェクトを返す。
 *   name / label     識別名と、通知の出典に表示する名前
 *   pageUrl/listUrl  テスト通知やまとめ通知のリンク先
 *   fetchQuakes()    地震の一覧（id, url, occurredAt, epicenter, magnitude, maxIntensity）
 *   fetchDetail()    任意。通知対象の詳細を追加取得する（ない場合は一覧の quake.detail を使う）
 */

import { createJmaSource } from './jma.js';
import { createYahooSource } from './yahoo.js';

const SOURCE_TYPES = {
  yahoo: createYahooSource,
  jma: createJmaSource,
};

export const SOURCE_NAMES = Object.keys(SOURCE_TYPES);

export function createSource(config) {
  const create = SOURCE_TYPES[config.source];
  if (!create) {
    throw new Error(`未対応の取得元です: "${config.source}" （利用可能: ${SOURCE_NAMES.join(', ')}）`);
  }
  return create(config);
}
