/**
 * Discord Webhook への通知。
 * Slack 版と同じく、震度に応じた色バー（embed の color）で見やすく整形する。
 */

import { Notifier } from './base.js';

/** mention オプションの値と、Discord のメンション記法の対応 */
const MENTIONS = {
  everyone: '@everyone',
  here: '@here',
  none: '',
};

/** Discord の embed の文字数・件数の上限 */
const LIMITS = {
  title: 256,
  description: 4096,
  fieldName: 256,
  fieldValue: 1024,
  fields: 25,
  footer: 2048,
};

export class DiscordNotifier extends Notifier {
  validate() {
    if (!this.options.webhookUrl) {
      throw new Error(
        'discord: webhookUrl が設定されていません。config.json の notifiers に Webhook の URL を書いてください。',
      );
    }
    if (!/^https:\/\/(discord|discordapp)\.com\/api\/webhooks\//.test(this.options.webhookUrl)) {
      throw new Error(`discord: webhookUrl が Webhook のURL形式ではありません: ${this.options.webhookUrl}`);
    }

    const mention = this.options.mention ?? 'everyone';
    if (!Object.hasOwn(MENTIONS, mention)) {
      throw new Error(
        `discord: mention は ${Object.keys(MENTIONS).join(' / ')} のいずれかで指定してください: ${mention}`,
      );
    }
  }

  async send(notification) {
    // 続報は速報ですでに知らせているため、メンションを付けない
    const mention = notification.isFollowUp ? '' : MENTIONS[this.options.mention ?? 'everyone'];

    const payload = {
      // 通知やチャンネル一覧に表示されるテキスト。メンションは embed 内では展開されないためここへ入れる
      content: mention ? `${mention} ${notification.title}` : notification.title,
      // @everyone / @here を実際に通知させるには明示的な許可が必要（here も everyone で許可される）
      allowed_mentions: { parse: mention ? ['everyone'] : [] },
      embeds: [buildEmbed(notification)],
    };

    if (this.options.username) payload.username = this.options.username;
    if (this.options.avatarUrl) payload.avatar_url = this.options.avatarUrl;

    const response = await fetch(this.options.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 10000),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`discord: 送信に失敗しました (HTTP ${response.status}) ${body}`.trim());
    }
  }
}

function buildEmbed(notification) {
  const description = [];
  if (notification.subtitle) description.push(notification.subtitle);
  if (notification.fields.length === 0 && notification.summary) description.push(notification.summary);
  if (notification.caution) description.push(`❗ **${notification.caution}**`);

  const embed = {
    title: truncate(notification.title, LIMITS.title),
    url: notification.url,
    // 左端の色バーで緊急度をひと目でわかるようにする（"#c0192b" → 整数）
    color: Number.parseInt(notification.color.replace('#', ''), 16),
    // 短い項目は横並び、改行を含む項目（観測地域など）は全幅で表示する
    fields: notification.fields
      .filter((f) => f.value)
      .slice(0, LIMITS.fields)
      .map((f) => ({
        name: truncate(f.displayLabel, LIMITS.fieldName),
        value: truncate(String(f.value), LIMITS.fieldValue),
        inline: !String(f.value).includes('\n') && String(f.value).length <= 60,
      })),
    footer: {
      text: truncate(
        `出典: ${notification.footer}${notification.attribution ? `\n${notification.attribution}` : ''}`,
        LIMITS.footer,
      ),
    },
  };

  if (description.length > 0) embed.description = truncate(description.join('\n\n'), LIMITS.description);
  if (notification.imageUrl) embed.image = { url: notification.imageUrl };

  return embed;
}

function truncate(text, max) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
