require('dotenv').config({ quiet: true });

const moment = require('moment-timezone');

const parseInteger = (name, fallback, { min, max } = {}) => {
  const rawValue = process.env[name];
  const value = rawValue === undefined || rawValue === '' ? fallback : Number(rawValue);

  if (!Number.isInteger(value)) {
    throw new Error(`${name} must be an integer`);
  }
  if (min !== undefined && value < min) {
    throw new Error(`${name} must be at least ${min}`);
  }
  if (max !== undefined && value > max) {
    throw new Error(`${name} must be at most ${max}`);
  }

  return value;
};

const parseList = (value) => String(value || '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);

const token = process.env.TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_TOKEN || '';
const chatId = process.env.TELEGRAM_CHAT_ID || process.env.CHAT_ID || '';
const targetTz = process.env.TARGET_TZ || 'Asia/Singapore';

const config = {
  baseUrl: process.env.BASE_URL || 'https://www.forexfactory.com',
  publicCalendarFeedUrl: process.env.PUBLIC_CALENDAR_FEED_URL || 'https://nfs.faireconomy.media/ff_calendar_thisweek.json',
  port: parseInteger('PORT', 3000, { min: 1, max: 65535 }),
  targetTz,
  scrapeDelaySeconds: parseInteger('SCRAPE_DELAY_SECONDS', 5, { min: 0 }),
  resultRetryAttempts: parseInteger('RESULT_RETRY_ATTEMPTS', 60, { min: 0 }),
  resultRetryDelaySeconds: parseInteger('RESULT_RETRY_DELAY_SECONDS', 30, { min: 1 }),
  releaseCatchupMinutes: parseInteger('RELEASE_CATCHUP_MINUTES', 60, { min: 0 }),
  warningMinutes: parseInteger('WARNING_MINUTES', 10, { min: 0 }),
  summaryHour: parseInteger('SUMMARY_HOUR', 6, { min: 0, max: 23 }),
  rescheduleIntervalMinutes: parseInteger('RESCHEDULE_INTERVAL_MINUTES', 30, { min: 0 }),
  sentEventTtlDays: parseInteger('SENT_EVENT_TTL_DAYS', 14, { min: 1 }),
  summaryFilters: {
    currencies: parseList(process.env.SUMMARY_CURRENCIES),
    impacts: parseList(process.env.SUMMARY_IMPACTS),
  },
  alertFilters: {
    currencies: parseList(process.env.ALERT_CURRENCIES || process.env.CURRENCIES),
    impacts: parseList(process.env.ALERT_IMPACTS || process.env.IMPACTS),
  },
  telegram: {
    token,
    chatId,
    enabled: String(process.env.TELEGRAM_MODE || '').toLowerCase().trim() !== 'disabled',
    sendRetryAttempts: parseInteger('TELEGRAM_SEND_RETRY_ATTEMPTS', 2, { min: 0 }),
    sendRetryDelaySeconds: parseInteger('TELEGRAM_SEND_RETRY_DELAY_SECONDS', 2, { min: 1 }),
  },
};

const validateConfig = () => {
  const missing = [];

  if (!config.telegram.token) missing.push('TELEGRAM_BOT_TOKEN');
  if (!config.telegram.chatId) missing.push('TELEGRAM_CHAT_ID');
  if (missing.length > 0) {
    throw new Error(`Missing required environment variable(s): ${missing.join(', ')}`);
  }

  if (!moment.tz.zone(config.targetTz)) {
    throw new Error(`TARGET_TZ is not a valid IANA timezone: ${config.targetTz}`);
  }
};

module.exports = {
  config,
  validateConfig,
  parseInteger,
  parseList,
};
