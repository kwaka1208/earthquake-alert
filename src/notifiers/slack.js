/**
 * Slack Incoming Webhook への通知。
 * 震度に応じた色バー（attachments の color）と Block Kit で見やすく整形する。
 */

import { Notifier } from './base.js';

/** mention オプションの値と、Slack が展開する特殊メンション記法の対応 */
const MENTIONS = {
  channel: '<!channel>',
  here: '<!here>',
  everyone: '<!everyone>',
  none: '',
};

export class SlackNotifier extends Notifier {
  validate() {
    if (!this.options.webhookUrl) {
      throw new Error(
        'slack: webhookUrl が設定されていません。config.json の notifiers に Incoming Webhook の URL を書いてください。',
      );
    }
    if (!/^https:\/\/hooks\.slack\.com\//.test(this.options.webhookUrl)) {
      throw new Error(`slack: webhookUrl が Incoming Webhook のURL形式ではありません: ${this.options.webhookUrl}`);
    }

    const mention = this.options.mention ?? 'channel';
    if (!Object.hasOwn(MENTIONS, mention)) {
      throw new Error(
        `slack: mention は ${Object.keys(MENTIONS).join(' / ')} のいずれかで指定してください: ${mention}`,
      );
    }
  }

  async send(notification) {
    // attachments 内の blocks を使っているため、この text がメッセージ本文として
    // 表示される。@channel などのメンションはここへ入れないと展開されない。
    // 続報は速報ですでに知らせているため、メンションを付けない
    const mention = notification.isFollowUp ? '' : MENTIONS[this.options.mention ?? 'channel'];

    const payload = {
      // 通知バナーやチャンネル一覧に表示されるテキスト
      text: mention ? `${mention} ${notification.title}` : notification.title,
      // 左端の色バーで緊急度をひと目でわかるようにする
      attachments: [
        {
          color: notification.color,
          fallback: notification.summary ?? notification.title,
          blocks: buildBlocks(notification),
        },
      ],
    };

    if (this.options.username) payload.username = this.options.username;
    if (this.options.iconEmoji) payload.icon_emoji = this.options.iconEmoji;

    const response = await fetch(this.options.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 10000),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`slack: 送信に失敗しました (HTTP ${response.status}) ${body}`.trim());
    }
  }
}

function buildBlocks(notification) {
  const blocks = [
    {
      type: 'header',
      text: { type: 'plain_text', text: truncate(notification.title, 150), emoji: true },
    },
  ];

  if (notification.subtitle) {
    blocks.push({
      type: 'context',
      elements: [{ type: 'mrkdwn', text: notification.subtitle }],
    });
  }

  // 短い項目は2カラムの fields、改行を含む項目（観測地域など）は独立ブロックにする
  const shortFields = notification.fields.filter(
    (f) => f.value && !String(f.value).includes('\n') && String(f.value).length <= 60,
  );
  const longFields = notification.fields.filter((f) => f.value && !shortFields.includes(f));

  // Slack の section fields は最大10要素
  for (let i = 0; i < shortFields.length; i += 10) {
    blocks.push({
      type: 'section',
      fields: shortFields.slice(i, i + 10).map((f) => ({
        type: 'mrkdwn',
        text: `*${f.displayLabel}*\n${f.value}`,
      })),
    });
  }

  for (const f of longFields) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `*${f.displayLabel}*\n${truncate(String(f.value), 2900)}` },
    });
  }

  if (notification.fields.length === 0 && notification.summary) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: truncate(notification.summary, 2900) },
    });
  }

  if (notification.caution) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `❗ *${notification.caution}*` },
    });
  }

  if (notification.imageUrl) {
    blocks.push({
      type: 'image',
      image_url: notification.imageUrl,
      alt_text: '震源地の地図',
    });
  }

  blocks.push({
    type: 'actions',
    elements: [
      {
        type: 'button',
        text: { type: 'plain_text', text: '🔗 詳細を見る', emoji: true },
        url: notification.url,
      },
    ],
  });

  blocks.push({
    type: 'context',
    elements: [
      {
        type: 'mrkdwn',
        text: `出典: <${notification.url}|${notification.footer}>${
          notification.attribution ? `　${notification.attribution}` : ''
        }`,
      },
    ],
  });

  return blocks;
}

function truncate(text, max) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
