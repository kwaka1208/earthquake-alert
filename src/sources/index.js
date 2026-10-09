/**
 * 取得元の名前（yahoo / jma）から地震情報の取得元を組み立てる。
 *
 * 取得元は次の形のオブジェクトを返す。
 *   name / label     識別名と、通知の出典に表示する名前
 *   pageUrl/listUrl  テスト通知やまとめ通知のリンク先
 *   fetchQuakes()    地震の一覧（id, url, occurredAt, epicenter, magnitude, maxIntensity）
 *   fetchDetail()    任意。通知対象の詳細を追加取得する（ない場合は一覧の quake.detail を使う）
 *   minIntervalMinutes 任意。前回の取得からこの分数が経つまで取得を見送る（相手先への負荷対策）
 */

import { createJmaSource } from './jma.js';
import { createYahooSource } from './yahoo.js';

const SOURCE_TYPES = {
  yahoo: createYahooSource,
  jma: createJmaSource,
};

export const SOURCE_NAMES = Object.keys(SOURCE_TYPES);

export function createSource(name, config) {
  const create = SOURCE_TYPES[name];
  if (!create) {
    throw new Error(`未対応の取得元です: "${name}" （利用可能: ${SOURCE_NAMES.join(', ')}）`);
  }
  return create(config);
}
