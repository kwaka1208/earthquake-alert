/**
 * 通知済みの地震IDを保存し、同じ地震を繰り返し通知しないようにする。
 * 保存先は単純なJSONファイル（cron 実行のたびに読み書きする）。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const EMPTY_STATE = {
  version: 1,
  initialized: false,
  lastCheckedAt: null,
  notifiedIds: [],
};

export function loadState(path) {
  if (!existsSync(path)) return { ...EMPTY_STATE, notifiedIds: [] };

  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8'));
    return {
      ...EMPTY_STATE,
      ...parsed,
      notifiedIds: Array.isArray(parsed.notifiedIds) ? parsed.notifiedIds : [],
    };
  } catch (error) {
    // 壊れた状態ファイルで停止させず、初回扱いに戻して動作を継続する
    throw new Error(
      `状態ファイルの読み込みに失敗しました: ${path}\n${error.message}\n`
        + '内容を確認するか、ファイルを削除して --init で作り直してください。',
    );
  }
}

/** 書き込み途中の中断で状態ファイルが壊れないよう、一時ファイル経由で保存する */
export function saveState(path, state, historyLimit = 300) {
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

  const trimmed = {
    ...state,
    // 新しいID（数値として大きい）を優先して保持する
    notifiedIds: [...new Set(state.notifiedIds)].sort().slice(-historyLimit),
  };

  const tmpPath = `${path}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(trimmed, null, 2)}\n`, 'utf-8');
  renameSync(tmpPath, path);
}
