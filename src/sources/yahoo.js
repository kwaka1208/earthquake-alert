/**
 * 取得元: Yahoo!天気・災害の地震情報ページ（HTMLのスクレイピング）。
 * 一覧で震度を判定し、通知対象だけ詳細ページを追加取得する。
 */

import { fetchHtml, parseDetail, parseList } from '../scraper.js';

export function createYahooSource(config) {
  const fetchOptions = { timeoutMs: config.requestTimeoutMs, userAgent: config.userAgent };

  return {
    name: 'yahoo',
    label: 'Yahoo!天気・災害',
    pageUrl: config.sourceUrl,
    listUrl: 'https://typhoon.yahoo.co.jp/weather/jp/earthquake/list/',
    minIntervalMinutes: config.yahooIntervalMinutes,

    async fetchQuakes() {
      return parseList(await fetchHtml(config.sourceUrl, fetchOptions));
    },

    async fetchDetail(quake) {
      return parseDetail(await fetchHtml(quake.url, fetchOptions));
    },
  };
}
