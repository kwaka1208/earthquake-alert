/**
 * Yahoo!天気・災害の地震情報ページから地震データを取得する。
 *
 * 対象ページはテーブルベースの静的HTMLであり、外部ライブラリなしで
 * 解析できる。ページ構造が変わった場合は parseList / parseDetail の
 * 正規表現のみを直せばよいよう、パース処理をここへ閉じ込めている。
 */

import { logger } from './logger.js';

/** 詳細ページURL（= 地震の一意ID）の形式: .../earthquake/20260823224502.html */
const DETAIL_URL_PATTERN = /https?:\/\/[^"']*\/weather\/jp\/earthquake\/(\d{14})\.html/;

const HTML_ENTITIES = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
  '&yen;': '¥',
};

function decodeEntities(text) {
  return text
    .replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp|yen);/g, (m) => HTML_ENTITIES[m] ?? m)
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)));
}

/** HTMLの断片からタグとコメントを除いたテキストを取り出す */
function toText(html) {
  return decodeEntities(
    String(html)
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[\s　]+/g, ' ')
    .trim();
}

/** HTTP GET。タイムアウトとUser-Agentを明示する */
export async function fetchHtml(url, { timeoutMs = 15000, userAgent } = {}) {
  const response = await fetch(url, {
    headers: {
      'User-Agent': userAgent,
      'Accept-Language': 'ja,en;q=0.8',
      Accept: 'text/html,application/xhtml+xml',
    },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'follow',
  });

  if (!response.ok) {
    throw new Error(`取得に失敗しました (HTTP ${response.status}): ${url}`);
  }

  return await response.text();
}

/**
 * 条件付き HTTP GET。前回の ETag / Last-Modified を送り、変わっていなければ本文を受け取らない。
 * @returns {Promise<{notModified: boolean, body?: string, etag?: string, lastModified?: string}>}
 */
export async function fetchIfModified(url, { etag, lastModified, timeoutMs = 15000, userAgent } = {}) {
  const headers = {
    'User-Agent': userAgent,
    Accept: 'application/atom+xml,application/xml,text/xml',
  };
  // ETag のほうが正確なので、あれば ETag だけを送る（Last-Modified は秒単位で、同じ秒の更新を見分けられない）
  if (etag) headers['If-None-Match'] = etag;
  else if (lastModified) headers['If-Modified-Since'] = lastModified;

  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'follow',
  });

  if (response.status === 304) return { notModified: true };
  if (!response.ok) {
    throw new Error(`取得に失敗しました (HTTP ${response.status}): ${url}`);
  }

  return {
    notModified: false,
    body: await response.text(),
    etag: response.headers.get('etag') ?? undefined,
    lastModified: response.headers.get('last-modified') ?? undefined,
  };
}

/**
 * 一覧ページの「地震の履歴」テーブルを解析する。
 * @returns {Array<{id: string, url: string, occurredAt: string, epicenter: string, magnitude: string, maxIntensity: string}>}
 */
export function parseList(html) {
  const quakes = [];
  const seen = new Set();

  // <tr>…</tr> を1行ずつ切り出し、詳細ページへのリンクを持つ行だけを対象にする
  // （ヘッダ行や他テーブルの行は自然に除外される）
  for (const rowMatch of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const row = rowMatch[1];
    const linkMatch = row.match(DETAIL_URL_PATTERN);
    if (!linkMatch) continue;

    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => toText(m[1]));
    if (cells.length < 4) continue;

    const [occurredAt, epicenter, magnitude, maxIntensity] = cells;
    const id = linkMatch[1];
    if (seen.has(id)) continue;
    seen.add(id);

    quakes.push({
      id,
      url: linkMatch[0],
      occurredAt,
      epicenter,
      magnitude,
      maxIntensity,
    });
  }

  if (quakes.length === 0) {
    logger.warn('一覧ページから地震情報を1件も抽出できませんでした。ページ構造が変わった可能性があります。');
  }

  return quakes;
}

/**
 * 詳細ページを解析し、深さ・緯度経度・津波情報・各地の震度などを取り出す。
 * 一覧から得られる情報の補完が目的なので、取得できない項目は undefined のままにする。
 */
export function parseDetail(html) {
  const detail = {};

  // 「発生時刻 / 震源地 / 深さ …」はラベルと値の2カラム構成
  for (const rowMatch of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...rowMatch[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => toText(m[1]));
    if (cells.length !== 2) continue;

    const [label, value] = cells;
    switch (label) {
      case '発生時刻':
        detail.occurredAt = value;
        break;
      case '震源地':
        detail.epicenter = value;
        break;
      case '最大震度':
        detail.maxIntensity = value;
        break;
      case 'マグニチュード':
        detail.magnitude = value;
        break;
      case '深さ':
        detail.depth = value;
        break;
      case '緯度/経度':
        detail.coordinates = value;
        break;
      case '情報':
        detail.info = value;
        break;
      default:
        break;
    }
  }

  detail.regions = parseRegions(html);

  // 震源地マップ画像（Slackの添付に利用する）
  const image = html.match(/<meta[^>]+property="og:image"[^>]*content="([^"]+)"/i)
    ?? html.match(/<meta[^>]+content="([^"]+)"[^>]*property="og:image"/i);
  if (image) detail.mapImageUrl = decodeEntities(image[1]);

  return detail;
}

/**
 * 「各地の震度」テーブルを解析する。
 * 震度ごとのブロックに分割し、その中の 都道府県 → 市区町村 の行を拾う。
 * @returns {Array<{intensity: string, areas: Array<{prefecture: string, cities: string[]}>}>}
 */
function parseRegions(html) {
  const regions = [];

  // 「<small>震度4</small>」のような見出しセルの位置でブロックを分割する
  const headings = [...html.matchAll(/<small>\s*震度([0-7][弱強]?)\s*<\/small>/g)];

  for (let i = 0; i < headings.length; i += 1) {
    const start = headings[i].index + headings[i][0].length;
    const end = i + 1 < headings.length ? headings[i + 1].index : html.length;
    const block = html.slice(start, end);

    const areas = [];
    // 内側テーブルの行は「<tr valign=top>」で始まり、都道府県名が <b> で囲まれる
    for (const areaRow of block.matchAll(/<tr[^>]*valign=["']?top["']?[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const prefecture = toText(areaRow[1].match(/<b>([\s\S]*?)<\/b>/i)?.[1] ?? '');
      const citiesCell = areaRow[1].match(/<td[^>]*width=["']?99%["']?[^>]*>([\s\S]*?)<\/td>/i);
      if (!prefecture || !citiesCell) continue;

      const cities = toText(citiesCell[1]).split(/[\s　]+/).filter(Boolean);
      areas.push({ prefecture, cities });
    }

    if (areas.length > 0) {
      regions.push({ intensity: headings[i][1], areas });
    }
  }

  return regions;
}
