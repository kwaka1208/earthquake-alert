/**
 * 取得元: 気象庁防災情報XMLの高頻度フィード（地震火山）。
 *
 * フィードから「震源・震度に関する情報」（VXSE53）の電文を拾い、
 * Yahoo版の一覧＋詳細と同じ形（quake / quake.detail）へ変換する。
 * 電文に必要な情報がすべて入っているため、詳細の追加取得は行わない。
 *
 * 高頻度フィードは毎分更新され、直近の電文しか載らない。
 * 取りこぼさないよう、cron は短い間隔（1〜数分）で回す前提とする。
 */

import { parseIntensity, toIntensityLabel } from '../intensity.js';
import { logger } from '../logger.js';
import { fetchHtml } from '../scraper.js';

/** 震源・震度に関する情報 の電文URL: .../data/20261009021509_0_VXSE53_270000.xml */
const VXSE53_PATTERN = /_VXSE53_/;

/** 地震の詳細を見るページ（電文ごとの人向けページはないため、地震情報の地図へ誘導する） */
const JMA_PAGE_URL = 'https://www.jma.go.jp/bosai/map.html#contents=earthquake_map';

export function createJmaSource(config) {
  const fetchOptions = { timeoutMs: config.requestTimeoutMs, userAgent: config.userAgent };

  return {
    name: 'jma',
    label: '気象庁',
    pageUrl: JMA_PAGE_URL,
    listUrl: JMA_PAGE_URL,

    async fetchQuakes() {
      const feed = await fetchHtml(config.jmaFeedUrl, fetchOptions);
      const urls = parseFeed(feed);

      const reports = [];
      for (const url of urls) {
        try {
          reports.push(parseReport(await fetchHtml(url, fetchOptions), config.timezone));
        } catch (error) {
          // 1通の取得失敗で他の地震の通知を止めない（次回の実行で再取得される）
          logger.warn(`電文の取得に失敗しました: ${url}`, error.message);
        }
      }

      return toQuakes(reports);
    },
  };
}

/** フィードから VXSE53 の電文URLを取り出す */
export function parseFeed(xml) {
  const urls = new Set();

  for (const entry of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const url = entry[1].match(/<id>([^<]+)<\/id>/)?.[1]?.trim();
    if (url && VXSE53_PATTERN.test(url)) urls.add(url);
  }

  return [...urls];
}

/**
 * 同じ地震（EventID）の電文が複数あれば最新の1通にまとめる。
 * 訓練・試験の電文と、取り消された地震は除外する。
 */
function toQuakes(reports) {
  const cancelled = new Set();
  const latest = new Map();

  for (const report of reports) {
    if (report.status !== '通常' || !report.eventId) continue;
    if (report.infoType === '取消') {
      cancelled.add(report.eventId);
      continue;
    }

    const current = latest.get(report.eventId);
    if (!current || report.reportDateTime > current.reportDateTime) {
      latest.set(report.eventId, report);
    }
  }

  return [...latest.values()]
    .filter((report) => !cancelled.has(report.eventId))
    .map((report) => report.quake);
}

/** VXSE53 の電文を解析する */
export function parseReport(xml, timeZone = 'Asia/Tokyo') {
  const head = xml.match(/<Head[\s>][\s\S]*?<\/Head>/)?.[0] ?? '';
  const body = xml.match(/<Body[\s>][\s\S]*?<\/Body>/)?.[0] ?? '';

  const eventId = text(head, 'EventID');
  const earthquake = body.match(/<Earthquake>([\s\S]*?)<\/Earthquake>/)?.[1] ?? '';
  const hypocenter = earthquake.match(/<Hypocenter>([\s\S]*?)<\/Hypocenter>/)?.[1] ?? '';
  const observation = body.match(/<Observation>([\s\S]*?)<\/Observation>/)?.[1] ?? '';

  const occurredAt = formatOriginTime(text(body, 'OriginTime'), timeZone);
  const epicenter = text(hypocenter.match(/<Area>([\s\S]*?)<\/Area>/)?.[1] ?? '', 'Name');
  const magnitude = parseMagnitude(earthquake);
  // 観測点ごとの MaxInt より前にある、地震全体の最大震度
  const maxIntensity = toIntensityLabel(text(observation.split('<Pref>')[0], 'MaxInt'));
  const { coordinates, depth } = parseCoordinate(hypocenter);

  const quake = {
    id: eventId,
    url: JMA_PAGE_URL,
    occurredAt,
    epicenter,
    magnitude,
    maxIntensity,
    detail: {
      occurredAt,
      epicenter,
      magnitude,
      maxIntensity,
      depth,
      coordinates,
      info: toHalfWidth(body.match(/<ForecastComment[^>]*>[\s\S]*?<Text>([^<]*)<\/Text>/)?.[1] ?? '') || undefined,
      regions: parseRegions(observation),
    },
  };

  return {
    eventId,
    status: text(xml, 'Status'),
    infoType: text(head, 'InfoType'),
    reportDateTime: text(head, 'ReportDateTime'),
    quake,
  };
}

/** 最初に現れる <tag>値</tag> の値を返す */
function text(xml, tag) {
  return xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1]?.trim() ?? '';
}

/** 全角英数字・記号を半角に、全角スペースを半角スペースにする */
function toHalfWidth(value) {
  return value
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/　/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "2026-10-09T11:12:00+09:00" → "2026年10月9日 11時12分ごろ"（Yahoo版と同じ表記） */
function formatOriginTime(iso, timeZone) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;

  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('ja-JP', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );

  return `${parts.year}年${parts.month}月${parts.day}日 ${parts.hour}時${parts.minute}分ごろ`;
}

/** 「3.5」。値が NaN（M不明・M8を超える巨大地震）の場合は description の表記を使う */
function parseMagnitude(earthquake) {
  const match = earthquake.match(/<jmx_eb:Magnitude[^>]*description="([^"]*)"[^>]*>([^<]*)</);
  if (!match) return '';

  const [, description, value] = match;
  if (value && !Number.isNaN(Number(value))) return value;
  return toHalfWidth(description).replace(/^M/, '');
}

/** description="北緯３２．４度　東経１３０．５度　深さ　１０ｋｍ" を緯度経度と深さに分ける */
function parseCoordinate(hypocenter) {
  const description = hypocenter.match(/<jmx_eb:Coordinate[^>]*description="([^"]*)"/)?.[1];
  if (!description) return {};

  const normalized = toHalfWidth(description);
  const position = normalized.match(/([北南]緯[\d.]+度)\s*([東西]経[\d.]+度)/);
  const depth = normalized.match(/深さ\s*(.+)$/)?.[1];

  return {
    coordinates: position ? `${position[1]}/${position[2]}` : undefined,
    depth: depth || undefined,
  };
}

/**
 * 市町村ごとの最大震度を、震度の大きい順に Yahoo版と同じ形へまとめる。
 * @returns {Array<{intensity: string, areas: Array<{prefecture: string, cities: string[]}>}>}
 */
function parseRegions(observation) {
  const byIntensity = new Map();

  for (const prefBlock of observation.split('<Pref>').slice(1)) {
    const prefecture = text(prefBlock, 'Name');

    // 「震度５弱以上未入電」の市町村は MaxInt を持たないため、ここで自然に除外される
    const cityPattern = /<City>\s*<Name>([^<]+)<\/Name>\s*<Code>[^<]*<\/Code>\s*<MaxInt>([^<]+)<\/MaxInt>/g;
    for (const [, city, rawIntensity] of prefBlock.matchAll(cityPattern)) {
      const intensity = toIntensityLabel(rawIntensity);
      if (!byIntensity.has(intensity)) byIntensity.set(intensity, new Map());

      const areas = byIntensity.get(intensity);
      if (!areas.has(prefecture)) areas.set(prefecture, []);
      areas.get(prefecture).push(city);
    }
  }

  return [...byIntensity.entries()]
    .sort(([a], [b]) => (parseIntensity(b) ?? -1) - (parseIntensity(a) ?? -1))
    .map(([intensity, areas]) => ({
      intensity,
      areas: [...areas.entries()].map(([prefecture, cities]) => ({ prefecture, cities })),
    }));
}
