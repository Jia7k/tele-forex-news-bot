const moment = require('moment-timezone');
require('dotenv').config({ quiet: true });

const { config } = require('./config');

const TARGET_TZ = config.targetTz;
const MONTHS = {
  jan: 'Jan',
  feb: 'Feb',
  mar: 'Mar',
  apr: 'Apr',
  may: 'May',
  jun: 'Jun',
  jul: 'Jul',
  aug: 'Aug',
  sep: 'Sep',
  oct: 'Oct',
  nov: 'Nov',
  dec: 'Dec',
};

const TIME_FORMATS = [
  'YYYY MMM D h:mma',
  'YYYY MMM D ha',
  'YYYY MMM D H:mm',
  'YYYY MMM D HH:mm',
];

const normalizeText = (text) => (
  text === null || text === undefined ? '' : String(text)
).replace(/\s+/g, ' ').trim();
const getTimezoneLabel = () => (TARGET_TZ === 'Asia/Singapore' ? 'SGT' : TARGET_TZ);

const PLACEHOLDER_VALUES = new Set(['', '-', '--', '—', '–', 'n/a', 'na']);

const hasDataValue = (value) => {
  const normalized = normalizeText(value).toLowerCase();
  return !PLACEHOLDER_VALUES.has(normalized);
};

const shouldWaitForActualValue = (ev) => (
  !hasDataValue(ev.actual) &&
  (hasDataValue(ev.forecast) || hasDataValue(ev.previous))
);

const shouldSendReleaseUpdate = (ev) => hasDataValue(ev.actual);

const getReleaseUpdateEvents = (events, pendingEvents = []) => {
  const actualEvents = events.filter(shouldSendReleaseUpdate);

  if (pendingEvents.length > 0 || actualEvents.length === 0) {
    return actualEvents;
  }

  return events.filter((ev) => shouldSendReleaseUpdate(ev) || !shouldWaitForActualValue(ev));
};

const getReleaseDedupeId = (ev) => {
  const timeMs = getTimedEventTimestampMs(ev);
  const timeKey = timeMs ?
    String(Math.floor(timeMs / 1000)) :
    [ev.dateStr, ev.timeText].map((v) => normalizeText(v).toLowerCase()).filter(Boolean).join(':');
  const currency = normalizeText(ev.currency).toLowerCase();
  const eventName = normalizeText(ev.eventName).toLowerCase();
  const actual = hasDataValue(ev.actual) ? normalizeText(ev.actual) : 'pending';

  return `release:${currency}:${eventName}:${timeKey}:actual:${actual}`;
};

const extractDatePart = (dateStr) => {
  const cleanDate = normalizeText(dateStr)
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/(\d)([A-Za-z])/g, '$1 $2');
  const match = cleanDate.match(
    /(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/i
  );

  if (!match) return null;

  const month = MONTHS[match[1].slice(0, 3).toLowerCase()];
  return `${month} ${Number(match[2])}`;
};

const parseDateText = (dateStr, year) => {
  const datePart = extractDatePart(dateStr);
  if (!datePart) return null;

  const m = moment.tz(`${year} ${datePart} 00:00`, 'YYYY MMM D HH:mm', true, TARGET_TZ);
  return m.isValid() ? m.toDate() : null;
};

const parseTimeText = (dateStr, timeText, year) => {
  const cleanTime = normalizeText(timeText).toLowerCase().replace(/\./g, '');
  const datePart = extractDatePart(dateStr);

  if (!cleanTime || cleanTime.includes('tentative') || !datePart) {
    return null;
  }

  if (cleanTime.includes('day')) {
    const m = moment.tz(`${year} ${datePart} 00:00`, 'YYYY MMM D HH:mm', true, TARGET_TZ);
    return m.isValid() ? m.toDate() : null;
  }

  const fullString = `${year} ${datePart} ${cleanTime.replace(/\s+/g, '')}`;
  const m = moment.tz(fullString, TIME_FORMATS, true, TARGET_TZ);

  if (!m.isValid()) return null;
  return m.toDate();
};

const getTimestampMoment = (ev) => {
  const timestamp = Number(ev.timestamp);

  if (!Number.isFinite(timestamp) || timestamp <= 0) return null;

  const milliseconds = timestamp > 100000000000 ? timestamp : timestamp * 1000;
  const m = moment(milliseconds).tz(TARGET_TZ);

  return m.isValid() ? m : null;
};

const getTimedEventTimestampMs = (ev) => {
  const cleanTime = normalizeText(ev.timeText).toLowerCase();
  if (cleanTime.includes('tentative') || cleanTime.includes('day') || cleanTime.includes('cancel')) return null;

  return (
    getTimestampMoment(ev)?.valueOf() ??
    parseTimeText(ev.dateStr, ev.timeText, ev.year)?.getTime() ??
    null
  );
};

const formatEventTime = (ev) => {
  const cleanTime = normalizeText(ev.timeText).toLowerCase();
  const timezoneLabel = getTimezoneLabel();

  if (!cleanTime) return `Unscheduled (${timezoneLabel})`;
  if (cleanTime.includes('tentative')) return 'Tentative';
  if (cleanTime.includes('day')) return `All Day (${timezoneLabel})`;

  const timestampMoment = getTimestampMoment(ev);
  if (timestampMoment) return `${timestampMoment.format('h:mma')} ${timezoneLabel}`;

  const parsedTime = parseTimeText(ev.dateStr, ev.timeText, ev.year);
  if (!parsedTime) return `${normalizeText(ev.timeText)} ${timezoneLabel}`;

  return `${moment(parsedTime).tz(TARGET_TZ).format('h:mma')} ${timezoneLabel}`;
};

const escapeHtml = (value) => normalizeText(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

const getImpactIcon = (impact) => {
  if (impact === 'High') return '🔴';
  if (impact === 'Medium') return '🟠';
  if (impact === 'Low') return '🟡';
  return '⚪️';
};

const formatEventMessage = (ev) => {
  const impactIcon = getImpactIcon(ev.impact);
  const actual = hasDataValue(ev.actual) ? `<b>${escapeHtml(ev.actual)}</b>` : '--';
  const forecast = hasDataValue(ev.forecast) ? escapeHtml(ev.forecast) : '--';
  const previous = hasDataValue(ev.previous) ? escapeHtml(ev.previous) : '--';
  const currency = escapeHtml(ev.currency);
  const eventName = escapeHtml(ev.eventName);

  return `\n${impactIcon} <b>${currency} - ${eventName}</b>\n├ Act: ${actual}\n├ Fcst: ${forecast}\n└ Prev: ${previous}\n`;
};

const buildEventAlertBatches = (events, {
  heading,
  maxLength = 3800,
}) => {
  const batches = [];
  let batch = { text: heading, events: [] };
  for (const ev of events) {
    const message = formatEventMessage(ev);
    if (batch.events.length > 0 && batch.text.length + message.length > maxLength) {
      batches.push(batch);
      batch = { text: heading, events: [] };
    }
    batch.text += message;
    batch.events.push(ev);
  }
  if (batch.events.length > 0) batches.push(batch);
  return batches;
};

module.exports = {
  buildEventAlertBatches,
  parseDateText,
  parseTimeText,
  getTimestampMoment,
  getTimedEventTimestampMs,
  formatEventMessage,
  formatEventTime,
  escapeHtml,
  getImpactIcon,
  getTimezoneLabel,
  hasDataValue,
  getReleaseDedupeId,
  getReleaseUpdateEvents,
  shouldWaitForActualValue,
  shouldSendReleaseUpdate,
};
