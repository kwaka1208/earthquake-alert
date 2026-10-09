/**
 * タイムスタンプ付きの簡易ロガー。
 * cron から実行されログファイルへリダイレクトされることを前提に、
 * サーバーのロケールに依存せず設定のタイムゾーンで時刻を出力する。
 */

let timeZone = 'Asia/Tokyo';

export function setLoggerTimeZone(tz) {
  if (tz) timeZone = tz;
}

function timestamp() {
  const parts = new Intl.DateTimeFormat('ja-JP', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date());

  const get = (type) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
}

function write(stream, level, args) {
  stream.write(`[${timestamp()}] [${level}] ${args.map(stringify).join(' ')}\n`);
}

function stringify(value) {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack ?? value.message;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export const logger = {
  info: (...args) => write(process.stdout, 'INFO', args),
  warn: (...args) => write(process.stderr, 'WARN', args),
  error: (...args) => write(process.stderr, 'ERROR', args),
  debug: (...args) => {
    if (process.env.EQ_DEBUG) write(process.stdout, 'DEBUG', args);
  },
};
