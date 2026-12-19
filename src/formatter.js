/**
 * 地震データを「通知先に依存しない中間表現」へ変換する。
 *
 * 各 Notifier はこの中間表現だけを見ればよく、Slack 以外の通知先を
 * 追加するときに文言の組み立てを書き直す必要がない。
 */

import { intensityStyle } from './intensity.js';

/** 項目ごとの絵文字。ひと目で何の情報かわかるようにする */
const FIELD_EMOJI = {
  発生時刻: '🕒',
  震源地: '📍',
  最大震度: '📈',
  マグニチュード: '💥',
  深さ: '⬇️',
  '緯度/経度': '🧭',
  津波情報: '🌊',
  観測地域: '🏘️',
};

/**
 * @param {object} quake 一覧から得た地震情報（detail が付いている場合あり）
 * @param {object} config
 * @param {object} source 取得元（出典の表示に使う）
 * @returns {object} 通知先に依存しない通知内容
 */
export function buildNotification(quake, config, source) {
  const detail = quake.detail ?? {};
  const intensity = detail.maxIntensity || quake.maxIntensity;
  const epicenter = detail.epicenter || quake.epicenter;
  const magnitude = detail.magnitude || quake.magnitude;
  const occurredAt = detail.occurredAt || quake.occurredAt;
  const style = intensityStyle(intensity);

  // 震度速報には震源と規模がまだないため、その項目は出さない
  const fields = [field('発生時刻', occurredAt)];
  if (epicenter) fields.push(field('震源地', epicenter));
  fields.push(field('最大震度', `${style.emoji} 震度${intensity}`));
  if (magnitude) fields.push(field('マグニチュード', `M${magnitude}`));

  if (detail.depth) fields.push(field('深さ', detail.depth));
  if (detail.coordinates) fields.push(field('緯度/経度', detail.coordinates));

  const strongest = detail.regions?.[0];
  if (strongest) {
    fields.push(
      field(
        `震度${strongest.intensity}の観測地域`,
        formatAreas(strongest.areas, config.maxCitiesInNotification),
        FIELD_EMOJI.観測地域,
      ),
    );
  }

  if (detail.info) {
    // 津波の有無で絵文字を変える（「心配はありません」以外は警戒側として扱う）
    const noTsunami = /心配はありません/.test(detail.info);
    fields.push(field('津波情報', detail.info, noTsunami ? '🌊' : '🚨'));
  }

  const label = quake.preliminary ? '震度速報' : quake.isFollowUp ? '続報' : '';
  const place = epicenter || '震源は調査中';
  const subtitle = magnitude ? `${occurredAt}／M${magnitude}` : `${occurredAt}／震源と規模は続報でお知らせします`;

  return {
    title: `${style.emoji} ${label ? `${label} ` : ''}最大震度${intensity} ${place}`,
    subtitle,
    summary: `【${label ? `${label} ` : ''}最大震度${intensity}】${place}${magnitude ? `（M${magnitude}）` : ''} ${occurredAt}`,
    // 続報は速報ですでに全員へ知らせているため、メンションを付けない
    isFollowUp: Boolean(quake.isFollowUp),
    url: quake.url,
    emoji: style.emoji,
    color: style.color,
    caution: style.caution,
    fields,
    imageUrl: detail.mapImageUrl,
    footer: source.label,
    attribution: source.attribution,
  };
}

function field(label, value, emoji) {
  const icon = emoji ?? FIELD_EMOJI[label] ?? '•';
  return { label, value, emoji: icon, displayLabel: `${icon} ${label}` };
}

/** 都道府県ごとの市区町村を、件数上限つきでまとめる */
function formatAreas(areas, maxCities = 10) {
  let remaining = maxCities;
  const lines = [];

  for (const area of areas) {
    if (remaining <= 0) {
      lines.push(`ほか ${areas.length - lines.length} 地域`);
      break;
    }
    const shown = area.cities.slice(0, remaining);
    remaining -= shown.length;
    const omitted = area.cities.length - shown.length;
    lines.push(`${area.prefecture}: ${shown.join('、')}${omitted > 0 ? ` ほか${omitted}件` : ''}`);
  }

  return lines.join('\n');
}

/** 通知件数を絞った際の補足メッセージ */
export function buildOverflowNotice(skipped, threshold, source) {
  const lines = skipped.map((q) => {
    const { emoji } = intensityStyle(q.maxIntensity);
    const place = q.epicenter ? `${q.epicenter}（M${q.magnitude}）` : '震源は調査中（震度速報）';
    return `${emoji} 震度${q.maxIntensity}　${place}　${q.occurredAt}`;
  });

  return {
    title: `📋 ほか ${skipped.length} 件の地震が震度${threshold}以上でした`,
    subtitle: null,
    summary: lines.join('\n'),
    url: source.listUrl,
    emoji: '📋',
    color: '#7b8794',
    caution: null,
    fields: [],
    footer: source.label,
    attribution: source.attribution,
  };
}

/** Slack 以外の通知先やログ出力向けのプレーンテキスト表現 */
export function toPlainText(notification) {
  const lines = [notification.title];
  if (notification.subtitle) lines.push(notification.subtitle);
  lines.push('');

  for (const f of notification.fields) {
    lines.push(`${f.displayLabel}: ${f.value}`);
  }
  if (notification.fields.length === 0 && notification.summary) lines.push(notification.summary);
  if (notification.caution) lines.push('', `❗ ${notification.caution}`);

  lines.push('', `🔗 ${notification.url}`);
  if (notification.attribution) lines.push(`出典: ${notification.footer}（${notification.attribution}）`);
  return lines.join('\n');
}
