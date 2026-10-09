/**
 * 気象庁の震度階級を比較可能な数値へ変換する。
 *
 * 震度は「1〜4」「5弱」「5強」「6弱」「6強」「7」と文字列が混在するため、
 * そのままでは大小比較ができない。ここで内部順序値へ正規化する。
 */

const INTENSITY_TO_VALUE = new Map([
  ['0', 0],
  ['1', 1],
  ['2', 2],
  ['3', 3],
  ['4', 4],
  ['5弱', 5.0],
  ['5強', 5.5],
  ['6弱', 6.0],
  ['6強', 6.5],
  ['7', 7],
]);

/** 表記ゆれ（半角/全角、5-/5+、「震度」接頭辞など）を吸収する */
function normalize(raw) {
  if (raw === null || raw === undefined) return '';

  return String(raw)
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\s+/g, '')
    .replace(/^震度/, '')
    .replace(/^([5-6])[-−ー]$/, '$1弱')
    .replace(/^([5-6])\+$/, '$1強')
    .replace(/^([5-6])弱$/, '$1弱')
    .replace(/^([5-6])強$/, '$1強');
}

/**
 * 震度表記を「4」「5弱」の形にそろえる（気象庁XMLの「5-」「6+」を表示用に直す）。
 * 解釈できない表記はそのまま返す。
 */
export function toIntensityLabel(raw) {
  const key = normalize(raw);
  return INTENSITY_TO_VALUE.has(key) ? key : String(raw ?? '');
}

/**
 * 震度表記を数値へ変換する。解釈できない場合は null を返す。
 * @param {string} raw 「4」「5弱」「震度6強」など
 * @returns {number|null}
 */
export function parseIntensity(raw) {
  const key = normalize(raw);
  if (!key) return null;

  const value = INTENSITY_TO_VALUE.get(key);
  if (value !== undefined) return value;

  // 「5弱程度以上」のような将来的な表記に備え、先頭の数値だけでも拾う
  const fallback = key.match(/^([0-7])/);
  return fallback ? Number(fallback[1]) : null;
}

/**
 * 震度が閾値以上かどうかを判定する。
 * @param {string} target 判定対象の震度表記
 * @param {string} threshold 閾値の震度表記
 */
export function meetsThreshold(target, threshold) {
  const targetValue = parseIntensity(target);
  const thresholdValue = parseIntensity(threshold);

  if (targetValue === null || thresholdValue === null) return false;
  return targetValue >= thresholdValue;
}

/**
 * 設定ファイルの閾値が妥当かを検証する。
 * 設定ミスに気づけるよう、parseIntensity() のような曖昧な解釈は行わず、
 * 実在する震度階級と完全に一致する場合のみ受け付ける。
 */
export function assertValidIntensity(raw, label = 'threshold') {
  const key = normalize(raw);
  if (!INTENSITY_TO_VALUE.has(key)) {
    const valid = [...INTENSITY_TO_VALUE.keys()].join(', ');
    throw new Error(`${label} の震度表記が不正です: "${raw}" （指定可能な値: ${valid}）`);
  }
  return key;
}

/**
 * 震度ごとの見た目（絵文字・色・注意文）をまとめて返す。
 * 通知先に依存しない情報なので、Slack以外の実装からも利用できる。
 */
export function intensityStyle(raw) {
  const value = parseIntensity(raw);

  if (value === null) {
    return { emoji: '❓', color: '#9b9b9b', caution: null };
  }
  if (value >= 6.0) {
    return { emoji: '🚨', color: '#c0192b', caution: '身の安全を最優先に確保してください。' };
  }
  if (value >= 5.0) {
    return { emoji: '⚠️', color: '#e8730c', caution: '落下物や家具の転倒に注意してください。' };
  }
  if (value >= 4) {
    return { emoji: '🔔', color: '#e5b700', caution: null };
  }
  return { emoji: 'ℹ️', color: '#3d84c6', caution: null };
}
