/**
 * 取得元: 気象庁防災情報XMLの高頻度フィード（地震火山）。
 *
 * フィードから次の2種類の電文を拾い、Yahoo版の一覧＋詳細と同じ形（quake / quake.detail）へ変換する。
 *   震度速報（VXSE51）              地震の約1分半後。最大震度と地域だけ（震源・規模はまだない）
 *   震源・震度に関する情報（VXSE53）  地震の数分後。震源・規模・市町村ごとの震度まで入る
 * 電文に必要な情報がすべて入っているため、詳細の追加取得は行わない。
 *
 * 相手先の負荷を抑えるため、次の2点を守る。
 *   - フィードは ETag / Last-Modified で条件付き取得し、変わっていなければ本文を受け取らない
 *   - 電文は一度取得したら取り直さない（電文のURLの中身は変わらない）
 * 取得済みの電文とフィードの ETag は、state.json の取得元ごとの cache に保存する。
 *
 * 高頻度フィードは毎分更新され、直近の電文しか載らない。
 * 取りこぼさないよう、cron は短い間隔（1分以下）で回す前提とする。
 */

import { parseIntensity, toIntensityLabel } from '../intensity.js';
import { logger } from '../logger.js';
import { fetchHtml, fetchIfModified } from '../scraper.js';

/** 電文URLの例: .../data/20261009021509_0_VXSE53_270000.xml */
const REPORT_PATTERN = /_VXSE5[13]_/;

/** 解析結果の形を変えたら上げる（古いキャッシュを捨てて取り直す） */
const CACHE_VERSION = 2;

/** 同じ地震に複数の電文があるとき、情報の多いほうを優先する */
const KIND_RANK = { flash: 0, detail: 1 };

/** 地震の詳細を見るページ（電文ごとの人向けページはないため、地震情報の地図へ誘導する） */
const JMA_PAGE_URL = 'https://www.jma.go.jp/bosai/map.html#contents=earthquake_map';

/** 気象庁の留意事項に沿って、電文を編集・加工していることと編集の責任の所在を示す */
const ATTRIBUTION = '気象庁防災情報XMLをもとに編集・加工して作成しています。編集の責任は本通知の配信者にあります。';

export function createJmaSource(config) {
  const fetchOptions = { timeoutMs: config.requestTimeoutMs, userAgent: config.userAgent };

  return {
    name: 'jma',
    label: '気象庁',
    attribution: ATTRIBUTION,
    pageUrl: JMA_PAGE_URL,
    listUrl: JMA_PAGE_URL,

    /**
     * @param {{cache?: object}} [options] cache は state.json に保存され、次回の実行へ引き継がれる
     */
    async fetchQuakes({ cache = {} } = {}) {
      if (cache.version !== CACHE_VERSION) {
        for (const key of Object.keys(cache)) delete cache[key];
        cache.version = CACHE_VERSION;
      }
      cache.reports ??= {};

      const urls = await fetchReportUrls(config.jmaFeedUrl, cache, fetchOptions);

      // フィードから消えた電文はもう使わないので、キャッシュからも消す
      for (const url of Object.keys(cache.reports)) {
        if (!urls.includes(url)) delete cache.reports[url];
      }

      // まだ取得していない電文だけを並列で取得する
      const pending = urls.filter((url) => !cache.reports[url]);
      const results = await Promise.allSettled(
        pending.map(async (url) => parseReport(await fetchHtml(url, fetchOptions), config.timezone)),
      );
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          cache.reports[pending[index]] = result.value;
        } else {
          // 1通の取得失敗で他の地震の通知を止めない（キャッシュしないので次回の実行で再取得される）
          logger.warn(`電文の取得に失敗しました: ${pending[index]}`, result.reason?.message ?? result.reason);
        }
      });

      if (pending.length > 0) logger.info(`[気象庁] 新しい電文を ${pending.length} 通確認しました。`);

      return toQuakes(urls.map((url) => cache.reports[url]).filter(Boolean));
    },
  };
}

/** フィードを条件付きで取得し、対象の電文URLを返す。変わっていなければ前回の一覧を使う */
async function fetchReportUrls(feedUrl, cache, fetchOptions) {
  const previous = cache.feed;
  const canReuse = Array.isArray(previous?.urls);

  const result = await fetchIfModified(feedUrl, {
    ...fetchOptions,
    etag: canReuse ? previous.etag : undefined,
    lastModified: canReuse ? previous.lastModified : undefined,
  });

  if (result.notModified) {
    logger.debug('[気象庁] フィードに更新はありません（304）。');
    return previous.urls;
  }

  const urls = parseFeed(result.body);
  cache.feed = { etag: result.etag, lastModified: result.lastModified, urls };
  return urls;
}

/** フィードから震度速報（VXSE51）と震源・震度に関する情報（VXSE53）の電文URLを取り出す */
export function parseFeed(xml) {
  const urls = new Set();

  for (const entry of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const url = entry[1].match(/<id>([^<]+)<\/id>/)?.[1]?.trim();
    if (url && REPORT_PATTERN.test(url)) urls.add(url);
  }

  return [...urls];
}

/**
 * 同じ地震（EventID）の電文が複数あれば1通にまとめる。
 * 震源・震度に関する情報があればそれを、なければ震度速報を使い、同じ種類なら最新の1通を使う。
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
    if (!current || compareReports(report, current) > 0) {
      latest.set(report.eventId, report);
    }
  }

  return [...latest.values()]
    .filter((report) => !cancelled.has(report.eventId))
    .map((report) => report.quake);
}

function compareReports(a, b) {
  const rank = (KIND_RANK[a.kind] ?? 0) - (KIND_RANK[b.kind] ?? 0);
  if (rank !== 0) return rank;
  return a.reportDateTime.localeCompare(b.reportDateTime);
}

/**
 * 震度速報（VXSE51）か震源・震度に関する情報（VXSE53）の電文を解析する。
 *
 * 地震IDは、震源・震度に関する情報では EventID（Yahoo! の詳細ページURLの14桁と同じ値）、
 * 震度速報では「EventID-flash」とする。震度速報で通知したあとに震源・震度に関する情報が出ると、
 * 別のIDとして続報を送れる（followUpOf で元の速報のIDを示す）。
 */
export function parseReport(xml, timeZone = 'Asia/Tokyo') {
  const control = xml.match(/<Control>([\s\S]*?)<\/Control>/)?.[1] ?? '';
  const head = xml.match(/<Head[\s>][\s\S]*?<\/Head>/)?.[0] ?? '';
  const body = xml.match(/<Body[\s>][\s\S]*?<\/Body>/)?.[0] ?? '';
  const kind = text(control, 'Title') === '震度速報' ? 'flash' : 'detail';

  const eventId = text(head, 'EventID');
  const observation = body.match(/<Observation>([\s\S]*?)<\/Observation>/)?.[1] ?? '';
  // 観測点ごとの MaxInt より前にある、地震全体の最大震度
  const maxIntensity = toIntensityLabel(text(observation.split('<Pref>')[0], 'MaxInt'));
  const regions = parseRegions(observation);

  const report = {
    kind,
    eventId,
    status: text(control, 'Status'),
    infoType: text(head, 'InfoType'),
    reportDateTime: text(head, 'ReportDateTime'),
  };

  if (kind === 'flash') {
    // 震度速報には震源の時刻がないため、揺れを検知した時刻（TargetDateTime）を使う
    const occurredAt = formatOriginTime(text(head, 'TargetDateTime'), timeZone);
    report.quake = {
      id: `${eventId}-flash`,
      eventId,
      preliminary: true,
      url: JMA_PAGE_URL,
      occurredAt,
      epicenter: '',
      magnitude: '',
      maxIntensity,
      detail: { occurredAt, maxIntensity, regions },
    };
    return report;
  }

  const earthquake = body.match(/<Earthquake>([\s\S]*?)<\/Earthquake>/)?.[1] ?? '';
  const hypocenter = earthquake.match(/<Hypocenter>([\s\S]*?)<\/Hypocenter>/)?.[1] ?? '';

  const occurredAt = formatOriginTime(text(body, 'OriginTime'), timeZone);
  const epicenter = text(hypocenter.match(/<Area>([\s\S]*?)<\/Area>/)?.[1] ?? '', 'Name');
  const magnitude = parseMagnitude(earthquake);
  const { coordinates, depth } = parseCoordinate(hypocenter);

  report.quake = {
    id: eventId,
    eventId,
    followUpOf: `${eventId}-flash`,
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
      regions,
    },
  };
  return report;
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
 * 地域ごとの最大震度を、震度の大きい順に Yahoo版と同じ形へまとめる。
 * 震源・震度に関する情報は市町村（City）、震度速報は地域（Area）を単位にする。
 * @returns {Array<{intensity: string, areas: Array<{prefecture: string, cities: string[]}>}>}
 */
function parseRegions(observation) {
  const byIntensity = new Map();

  for (const prefBlock of observation.split('<Pref>').slice(1)) {
    const prefecture = text(prefBlock, 'Name');

    // 「震度５弱以上未入電」の地域は MaxInt を持たないため、ここで自然に除外される
    const unit = prefBlock.includes('<City>') ? 'City' : 'Area';
    const pattern = new RegExp(
      `<${unit}>\\s*<Name>([^<]+)<\\/Name>\\s*<Code>[^<]*<\\/Code>\\s*<MaxInt>([^<]+)<\\/MaxInt>`,
      'g',
    );
    for (const [, name, rawIntensity] of prefBlock.matchAll(pattern)) {
      const intensity = toIntensityLabel(rawIntensity);
      if (!byIntensity.has(intensity)) byIntensity.set(intensity, new Map());

      const areas = byIntensity.get(intensity);
      if (!areas.has(prefecture)) areas.set(prefecture, []);
      areas.get(prefecture).push(name);
    }
  }

  return [...byIntensity.entries()]
    .sort(([a], [b]) => (parseIntensity(b) ?? -1) - (parseIntensity(a) ?? -1))
    .map(([intensity, areas]) => ({
      intensity,
      areas: [...areas.entries()].map(([prefecture, cities]) => ({ prefecture, cities })),
    }));
}
