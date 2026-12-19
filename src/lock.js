/**
 * 実行の重複を防ぐロック。
 *
 * 取得間隔を1分より短くすると cron が1分に複数回起動するため、前の実行が終わらないうちに
 * 次の実行が始まり、state.json を同時に書き換えるおそれがある。ロックファイルを排他的に作り、
 * 取れなかった実行は何もせずに終わる（次の起動で改めて取得する）。
 *
 * 異常終了でロックファイルが残っても止まり続けないよう、持ち主のプロセスがもういないか、
 * 一定時間より古いロックは取り直す。
 */

import { closeSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';

/** これより古いロックは、持ち主が固まっているとみなして取り直す */
const STALE_MS = 5 * 60 * 1000;

/**
 * @param {string} path ロックファイルのパス
 * @returns {(() => void) | null} 解放する関数。ほかの実行が持っていれば null
 */
export function acquireLock(path) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(path, 'wx');
      writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
      closeSync(fd);
      return () => rmSync(path, { force: true });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (!isStale(path)) return null;
      rmSync(path, { force: true });
    }
  }
  return null;
}

function isStale(path) {
  try {
    if (Date.now() - statSync(path).mtimeMs > STALE_MS) return true;
  } catch {
    // 確かめている間に持ち主が解放した。次の試行で取り直す
    return true;
  }

  let owner;
  try {
    owner = JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    // 書き込み途中か壊れている。古くなるまでは取り直さない
    return false;
  }

  try {
    process.kill(owner.pid, 0);
    return false;
  } catch (error) {
    // ESRCH: そのプロセスはもういない。EPERM: 別ユーザーのプロセスが生きている
    return error.code === 'ESRCH';
  }
}
