require('dotenv').config({ quiet: true });
const TelegramBot = require('node-telegram-bot-api');

const { config } = require('./config');

const splitByUnit = (text, maxLength, separator) => {
  const parts = text.split(separator);
  const chunks = [];
  let current = '';

  const pushOversized = (part) => {
    for (let i = 0; i < part.length; i += maxLength) {
      chunks.push(part.slice(i, i + maxLength));
    }
  };

  for (const part of parts) {
    if (!part && !current) continue;
    const candidate = current ? `${current}${separator}${part}` : part;
    if (candidate.length <= maxLength) {
      current = candidate;
      continue;
    }

    if (current) {
      chunks.push(current);
      current = '';
    }

    if (part.length <= maxLength) {
      current = part;
    } else if (separator === '\n\n') {
      chunks.push(...splitByUnit(part, maxLength, '\n'));
    } else {
      pushOversized(part);
    }
  }

  if (current) chunks.push(current);
  return chunks;
};

const splitMessage = (text, maxLength = 3800) => {
  if (!Number.isSafeInteger(maxLength) || maxLength <= 0) {
    throw new RangeError('Invalid Telegram chunk limit');
  }
  if (typeof text !== 'string') {
    throw new TypeError('Telegram message must be a string');
  }
  if (!text.trim()) return [];
  if (text.length <= maxLength) return [text];

  return splitByUnit(text, maxLength, '\n\n');
};

const createTelegramSender = ({
  bot,
  config: telegramConfig,
  delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  logger = console,
}) => {
  const retryAttempts = telegramConfig.sendRetryAttempts ?? 2;
  const retryDelayMs = (telegramConfig.sendRetryDelaySeconds ?? 2) * 1000;

  const sendChunk = async (recipient, chunk) => {
    let retries = 0;
    while (true) {
      try {
        await bot.sendMessage(recipient, chunk, { parse_mode: 'HTML' });
        return true;
      } catch (error) {
        const body = error?.response?.body;
        const status = Number(body?.error_code || error?.response?.statusCode);
        // Never log raw error messages or SDK URLs, which can contain the bot token.
        const statusLabel = Number.isInteger(status) && status >= 100 && status <= 599 ?
          `HTTP ${status}` : 'network error';
        logger.error(`Telegram Send failed (${retries + 1}/${retryAttempts + 1}; ${statusLabel})`);

        const transient = !status || status === 429 || (status >= 500 && status < 600);
        if (!transient || retries >= retryAttempts) return false;

        retries += 1;
        const retryAfterMs = Number(body?.parameters?.retry_after) * 1000;
        await delay(Number.isFinite(retryAfterMs) && retryAfterMs >= 0 ?
          Math.max(retryDelayMs, retryAfterMs) : retryDelayMs);
      }
    }
  };

  const sendTelegramMessage = async (text, targetChatId = telegramConfig.chatId) => {
    const recipient = targetChatId ?? telegramConfig.chatId;
    if (!telegramConfig.enabled || !bot || !recipient) return false;

    const chunks = splitMessage(text, 3800);
    if (chunks.length === 0) return false;

    for (const chunk of chunks) {
      const ok = await sendChunk(recipient, chunk);
      if (!ok) return false;
    }
    return true;
  };

  return { sendTelegramMessage };
};

const defaultBot = config.telegram.token ?
  new TelegramBot(config.telegram.token, {
    polling: false,
    request: { agentOptions: { family: 4 } },
  }) :
  null;

const { sendTelegramMessage } = createTelegramSender({
  bot: defaultBot,
  config: config.telegram,
});

module.exports = {
  createTelegramSender,
  splitMessage,
  sendTelegramMessage,
};
