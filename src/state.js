/**
 * 通知済みの地震IDを保存し、同じ地震を繰り返し通知しないようにする。
 * 保存先は単純なJSONファイル（cron 実行のたびに読み書きする）。
 *
 * 取得元が違っても地震IDは同じ値になるため、通知済みの記録は取得元ごとに分けて持つ。
 * （分けないと、Yahoo! 側で通知した地震が気象庁側の通知先へ届かなくなる）
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const STATE_VERSION = 2;

/** 取得元1つ分の状態 */
export function emptySourceState() {
  return { initialized: false, lastCheckedAt: null, notifiedIds: [], cache: {} };
}

/** 旧形式から引き継ぐ場合もあるため、取得元1つ分の項目だけを取り出す */
function normalizeSourceState(value) {
  return {
    initialized: value?.initialized === true,
    lastCheckedAt: value?.lastCheckedAt ?? null,
    notifiedIds: Array.isArray(value?.notifiedIds) ? value.notifiedIds : [],
    // 取得元が自由に使う保存領域（気象庁: 取得済みの電文とフィードの ETag）
    cache: value?.cache && typeof value.cache === 'object' ? value.cache : {},
  };
}

/**
 * @param {string} path
 * @param {string} legacySource 旧形式（取得元が1つだった頃）の記録を引き継ぐ取得元
 * @returns {{version: number, sources: Record<string, {initialized: boolean, lastCheckedAt: string|null, notifiedIds: string[], cache: object}>}}
 */
export function loadState(path, legacySource) {
  if (!existsSync(path)) return { version: STATE_VERSION, sources: {} };

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf-8'));
  } catch (error) {
    throw new Error(
      `状態ファイルの読み込みに失敗しました: ${path}\n${error.message}\n`
        + '内容を確認するか、ファイルを削除して --init で作り直してください。',
    );
  }

  // 旧形式（トップレベルに notifiedIds）は、当時の取得元の記録として引き継ぐ
  if (!parsed.sources) {
    return { version: STATE_VERSION, sources: { [legacySource]: normalizeSourceState(parsed) } };
  }

  const sources = Object.fromEntries(
    Object.entries(parsed.sources).map(([name, value]) => [name, normalizeSourceState(value)]),
  );
  return { version: STATE_VERSION, sources };
}

/** 書き込み途中の中断で状態ファイルが壊れないよう、一時ファイル経由で保存する */
export function saveState(path, state, historyLimit = 300) {
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

  const sources = Object.fromEntries(
    Object.entries(state.sources).map(([name, value]) => [
      name,
      {
        ...value,
        // 新しいID（数値として大きい）を優先して保持する
        notifiedIds: [...new Set(value.notifiedIds)].sort().slice(-historyLimit),
      },
    ]),
  );

  const tmpPath = `${path}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify({ version: STATE_VERSION, sources }, null, 2)}\n`, 'utf-8');
  renameSync(tmpPath, path);
}
