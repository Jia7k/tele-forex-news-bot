require('dotenv').config({ quiet: true });

const http = require('node:http');
const defaultSchedule = require('node-schedule');
const moment = require('moment-timezone');

const { config, validateConfig } = require('./config');
const { fetchCalendarSnapshot } = require('./scraper');
const { sendTelegramMessage } = require('./telegram');
const store = require('./store');
const {
  buildEventAlertBatches,
  parseDateText,
  parseTimeText,
  getTimedEventTimestampMs,
  formatEventTime,
  escapeHtml,
  getReleaseDedupeId,
  getReleaseUpdateEvents,
  getImpactIcon,
  getTimezoneLabel,
  hasDataValue,
  shouldWaitForActualValue,
} = require('./utils');

const defaultDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const getTargetDateInfo = (now = moment.tz(config.targetTz), targetTz = config.targetTz) => {
  const current = moment.isMoment(now) ? now.clone().tz(targetTz) : moment(now).tz(targetTz);
  const dayOfWeek = current.day();
  const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
  let targetDate = current.clone();
  let displayTitle = current.format('DD MMM');

  if (isWeekend) {
    const daysToAdd = dayOfWeek === 6 ? 2 : 1;
    targetDate = current.clone().add(daysToAdd, 'days');
    displayTitle = `Monday ${targetDate.format('DD MMM')} (Advance View)`;
  }

  return {
    targetDate,
    displayTitle,
    dateQuery: targetDate.format('MMMD.YYYY').toLowerCase(),
  };
};

const getEventDate = (ev, targetTz = config.targetTz) => {
  const timestamp = Number(ev.timestamp);
  if (Number.isFinite(timestamp) && timestamp > 0) {
    const milliseconds = timestamp > 100000000000 ? timestamp : timestamp * 1000;
    return moment(milliseconds).tz(targetTz);
  }

  const dateObj = parseTimeText(ev.dateStr, ev.timeText, ev.year) ||
    parseDateText(ev.dateStr, ev.year);
  return dateObj ? moment(dateObj).tz(targetTz) : null;
};

const getEventsForDate = (events, targetDate, targetTz = config.targetTz) => events.filter((ev) => {
  const eventDate = getEventDate(ev, targetTz);
  return eventDate ? eventDate.isSame(targetDate, 'day') : false;
});

const normalizeFilterValue = (value) => String(value || '').trim().toUpperCase();

const eventMatchesFilters = (ev, filters) => {
  const currencies = (filters?.currencies || []).map(normalizeFilterValue);
  const impacts = (filters?.impacts || []).map(normalizeFilterValue);

  const currencyMatches = currencies.length === 0 || currencies.includes(normalizeFilterValue(ev.currency));
  const impactMatches = impacts.length === 0 || impacts.includes(normalizeFilterValue(ev.impact));

  return currencyMatches && impactMatches;
};

const filterEvents = (events, filters) => events.filter((ev) => eventMatchesFilters(ev, filters));

const buildEventsReport = (events, displayTitle, heading, totalEventCount = events.length) => {
  const timezoneLabel = getTimezoneLabel();
  let report = `${heading} <b>${displayTitle} (${timezoneLabel}):</b>\n`;
  let lastPrintedTime = null;

  for (const ev of events) {
    const icon = getImpactIcon(ev.impact);
    const displayTime = formatEventTime(ev);
    const eventTitle = `<b>${escapeHtml(ev.currency)} - ${escapeHtml(ev.eventName)}</b>`;
    const actual = hasDataValue(ev.actual) ? escapeHtml(ev.actual) : '--';
    const forecast = hasDataValue(ev.forecast) ? escapeHtml(ev.forecast) : '--';
    const previous = hasDataValue(ev.previous) ? escapeHtml(ev.previous) : '--';

    if (displayTime !== lastPrintedTime) {
      report += `${lastPrintedTime === null ? '\n' : '\n\n'}<b>${escapeHtml(displayTime)}</b> ${icon} ${eventTitle}\n`;
      lastPrintedTime = displayTime;
    } else {
      report += `${icon} ${eventTitle}\n`;
    }

    report += `├ Act: ${actual}\n`;
    report += `├ Fcst: ${forecast}\n`;
    report += `└ Prev: ${previous}\n`;
  }

  report += `\n<b>Total events:</b> ${events.length}`;
  if (totalEventCount !== events.length) {
    report += ` of ${totalEventCount} available`;
  }
  return report;
};

const normalizeIdentity = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();

const hasAuthoritativeId = (ev) => Boolean(ev?.id) && !String(ev.id).startsWith('feed:');

const isSameEvent = (first, second) => {
  if (hasAuthoritativeId(first) && hasAuthoritativeId(second)) {
    return String(first.id) === String(second.id);
  }

  const sameLabels = normalizeIdentity(first?.currency) === normalizeIdentity(second?.currency) &&
    normalizeIdentity(first?.eventName) === normalizeIdentity(second?.eventName);
  if (!sameLabels) return false;

  const firstTs = getTimedEventTimestampMs(first);
  const secondTs = getTimedEventTimestampMs(second);
  if (firstTs && secondTs) return firstTs === secondTs;

  return normalizeIdentity(first?.dateStr) === normalizeIdentity(second?.dateStr) &&
    normalizeIdentity(first?.timeText) === normalizeIdentity(second?.timeText);
};

const mergeEventCopy = (existing, incoming) => {
  const preferIncoming = (hasAuthoritativeId(incoming) && !hasAuthoritativeId(existing)) ||
    (hasDataValue(incoming.actual) && !hasDataValue(existing.actual));
  const base = preferIncoming ? existing : incoming;
  const preferred = preferIncoming ? incoming : existing;
  const merged = { ...base, ...preferred };
  ['actual', 'forecast', 'previous'].forEach((field) => {
    if (!hasDataValue(preferred[field]) && hasDataValue(base[field])) {
      merged[field] = base[field];
    }
  });
  return merged;
};

const dedupeEvents = (events) => {
  const unique = [];
  for (const ev of events) {
    const idx = unique.findIndex((candidate) => isSameEvent(candidate, ev));
    if (idx === -1) {
      unique.push(ev);
    } else {
      unique[idx] = mergeEventCopy(unique[idx], ev);
    }
  }
  return unique;
};

const groupEventsByTime = (events) => {
  const groups = {};
  for (const ev of events) {
    const timeMs = getTimedEventTimestampMs(ev);
    if (!timeMs) continue;
    const key = new Date(timeMs).toISOString();
    if (!groups[key]) groups[key] = [];
    groups[key].push(ev);
  }
  return groups;
};

const getDateQueryVariants = (dateQuery, groupEvents, targetTz) => {
  const queries = new Set([dateQuery]);
  const addMomentWithNeighbors = (dateMoment) => {
    if (!dateMoment || !dateMoment.isValid()) return;
    [-1, 0, 1].forEach((days) => {
      queries.add(dateMoment.clone().add(days, 'days').format('MMMD.YYYY').toLowerCase());
    });
  };

  const dateQueryMatch = String(dateQuery || '').match(/^([a-z]{3})(\d{1,2})\.(\d{4})$/i);
  if (dateQueryMatch) {
    addMomentWithNeighbors(moment.tz(
      `${dateQueryMatch[1]} ${dateQueryMatch[2]} ${dateQueryMatch[3]}`,
      'MMM D YYYY',
      true,
      targetTz
    ));
  }

  groupEvents.forEach((ev) => {
    const eventDate = getEventDate(ev, targetTz);
    if (eventDate) addMomentWithNeighbors(eventDate);
  });

  return [...queries];
};

const managedScheduleJobNames = new Set();
const activeResultCheckNames = new Set();

const scheduleOrReplaceManagedJob = (scheduler, jobName, runAt, task) => {
  if (scheduler.scheduledJobs[jobName]) {
    scheduler.scheduledJobs[jobName].cancel();
  }
  scheduler.scheduleJob(jobName, runAt, task);
  managedScheduleJobNames.add(jobName);
};

const cancelStaleManagedJobs = (scheduler, activeJobNames) => {
  for (const jobName of managedScheduleJobNames) {
    if (activeJobNames.has(jobName)) continue;
    if (scheduler.scheduledJobs[jobName]) {
      scheduler.scheduledJobs[jobName].cancel();
    }
    managedScheduleJobNames.delete(jobName);
  }
};

const runDailySummary = async ({
  fetchSnapshot = fetchCalendarSnapshot,
  send = sendTelegramMessage,
  now = () => Date.now(),
  appConfig = config,
} = {}) => {
  const targetTz = appConfig.targetTz;
  const timezoneLabel = targetTz === 'Asia/Singapore' ? 'SGT' : targetTz;
  const { targetDate, displayTitle, dateQuery } = getTargetDateInfo(moment(now()).tz(targetTz), targetTz);
  const snapshot = await fetchSnapshot(dateQuery, { cacheBust: true });
  const events = snapshot?.events || [];

  if (!snapshot?.ok && events.length === 0) {
    const failureMessage = `<b>${escapeHtml(displayTitle)} (${timezoneLabel}):</b>\n` +
      'The calendar source is unavailable; an empty calendar was not confirmed.\n' +
      `Reason: ${escapeHtml(snapshot?.error || 'Refresh failed')}`;
    await send(failureMessage, appConfig.telegram.chatId);
    return;
  }

  const allTargetEvents = getEventsForDate(events, targetDate, targetTz);
  const targetEvents = filterEvents(allTargetEvents, appConfig.summaryFilters);
  const cachedNotice = !snapshot?.ok ?
    '⚠️ <b>Forex Factory refresh failed; showing the last successful calendar snapshot.</b>\n\n' : '';

  if (targetEvents.length === 0) {
    const emptyMessage = allTargetEvents.length === 0 ?
      `📅 <b>${displayTitle} (${timezoneLabel}):</b>\nNo significant events found.` :
      `📅 <b>${displayTitle} (${timezoneLabel}):</b>\nNo events matched summary filters.\n<b>Total available:</b> ${allTargetEvents.length}`;
    await send(emptyMessage, appConfig.telegram.chatId);
    return;
  }

  await send(
    cachedNotice + buildEventsReport(targetEvents, displayTitle, '🌅', allTargetEvents.length),
    appConfig.telegram.chatId
  );
};

const scheduleDailySummary = ({
  scheduler = defaultSchedule,
  appConfig = config,
  ...deps
} = {}) => {
  const rule = new scheduler.RecurrenceRule();
  rule.tz = appConfig.targetTz;
  rule.hour = appConfig.summaryHour;
  rule.minute = 0;
  rule.second = 0;

  return scheduler.scheduleJob(rule, async () => {
    try {
      await runDailySummary({ appConfig, ...deps });
    } catch (err) {
      console.error('Daily summary failed:', err);
    }
  });
};

const loadAndSchedule = async ({
  fetchSnapshot = fetchCalendarSnapshot,
  send = sendTelegramMessage,
  eventStore = store,
  scheduler = defaultSchedule,
  now = () => Date.now(),
  delay = defaultDelay,
  appConfig = config,
} = {}) => {
  const targetTz = appConfig.targetTz;
  const resultRetryAttempts = appConfig.resultRetryAttempts;
  const currentNow = moment(now()).tz(targetTz);
  const scheduleStart = currentNow.clone().subtract(appConfig.releaseCatchupMinutes, 'minutes');
  const scheduleEnd = currentNow.clone().add(24, 'hours');
  const dateQueries = [
    currentNow.clone().subtract(1, 'day'),
    currentNow,
    currentNow.clone().add(1, 'day'),
  ].map((date) => date.format('MMMD.YYYY').toLowerCase());

  const fetched = [];
  for (const query of dateQueries) {
    const snapshot = await fetchSnapshot(query, { cacheBust: true });
    if (snapshot?.events?.length) fetched.push(...snapshot.events);
  }
  const events = dedupeEvents(fetched);

  const targetEvents = filterEvents(events, appConfig.alertFilters).filter((ev) => {
    const timeMs = getTimedEventTimestampMs(ev);
    if (!timeMs) return false;
    return moment(timeMs).tz(targetTz).isBetween(scheduleStart, scheduleEnd, undefined, '[]');
  });

  const eventsByTime = groupEventsByTime(targetEvents);
  const activeJobNames = new Set();

  for (const [timeKey, groupEvents] of Object.entries(eventsByTime)) {
    const eventTime = moment(timeKey).tz(targetTz);
    const warningTime = eventTime.clone().subtract(appConfig.warningMinutes, 'minutes');

    if (warningTime.isAfter(currentNow)) {
      const warningJobName = `warning-${timeKey}`;
      activeJobNames.add(warningJobName);
      scheduleOrReplaceManagedJob(scheduler, warningJobName, warningTime.toDate(), async () => {
        const batches = buildEventAlertBatches(groupEvents, {
          heading: `⏰ <b>${appConfig.warningMinutes} Minutes to Release (${formatEventTime(groupEvents[0])}):</b>\n`,
        });
        for (const batch of batches) {
          await send(batch.text, appConfig.telegram.chatId);
        }
      });
    }

    const scrapeTime = eventTime.clone().add(appConfig.scrapeDelaySeconds, 'seconds');
    const isCatchupRelease = !scrapeTime.isAfter(currentNow) && eventTime.isSameOrAfter(scheduleStart);

    if (scrapeTime.isAfter(currentNow) || isCatchupRelease) {
      const jobName = `result-${timeKey}`;
      activeJobNames.add(jobName);
      const runAt = scrapeTime.isAfter(currentNow) ?
        scrapeTime.toDate() :
        currentNow.clone().add(5, 'seconds').toDate();
      const baseDateQuery = eventTime.format('MMMD.YYYY').toLowerCase();

      scheduleOrReplaceManagedJob(scheduler, jobName, runAt, async () => {
        if (activeResultCheckNames.has(jobName)) {
          console.warn(`Skipped overlapping result check for ${jobName}`);
          return;
        }

        activeResultCheckNames.add(jobName);
        try {
          const retryQueries = getDateQueryVariants(baseDateQuery, groupEvents, targetTz);
          const groupTimeMs = getTimedEventTimestampMs(groupEvents[0]);

          for (let attempt = 0; attempt <= resultRetryAttempts; attempt += 1) {
            const freshList = [];
            for (const query of retryQueries) {
              const snapshot = await fetchSnapshot(query, { cacheBust: true });
              if (snapshot?.events?.length) freshList.push(...snapshot.events);
            }
            const freshEvents = dedupeEvents(freshList);

            const matchedEvents = groupEvents
              .map((oldEv) => freshEvents.find((candidate) => isSameEvent(candidate, oldEv)) || oldEv)
              .filter((ev) => getTimedEventTimestampMs(ev) === groupTimeMs);

            const pendingEvents = matchedEvents.filter(shouldWaitForActualValue);
            const releaseEvents = getReleaseUpdateEvents(matchedEvents, pendingEvents);
            const unsentReleaseEvents = releaseEvents.filter((ev) => !eventStore.hasSent(getReleaseDedupeId(ev)));

            let undeliveredCount = 0;
            if (unsentReleaseEvents.length > 0) {
              const batches = buildEventAlertBatches(unsentReleaseEvents, {
                heading: `📢 <b>Economic Data Release (${formatEventTime(groupEvents[0])}):</b>\n`,
              });
              for (const batch of batches) {
                const sentOk = await send(batch.text, appConfig.telegram.chatId);
                if (sentOk) {
                  for (const ev of batch.events) {
                    eventStore.markSent(getReleaseDedupeId(ev));
                  }
                } else {
                  undeliveredCount += batch.events.length;
                }
              }
            }

            const needsRetry = pendingEvents.length > 0 || undeliveredCount > 0;
            if (!needsRetry) return;
            if (attempt === resultRetryAttempts) {
              if (undeliveredCount > 0) {
                console.warn(`${undeliveredCount} release alert(s) could not be delivered after retries.`);
              }
              if (pendingEvents.length > 0) {
                console.warn(
                  `Actual value still pending after ${attempt + 1} scrape cycle(s): ` +
                  pendingEvents.map((ev) => `${ev.currency} ${ev.eventName}`).join(', ')
                );
              }
              return;
            }

            await delay(appConfig.resultRetryDelaySeconds * 1000);
          }
        } catch (err) {
          console.error(err);
        } finally {
          activeResultCheckNames.delete(jobName);
        }
      });
    }
  }

  cancelStaleManagedJobs(scheduler, activeJobNames);
  return { eventCount: events.length };
};

const createHealthServer = () => http.createServer((req, res) => {
  const pathname = (req.url || '/').split('?')[0];
  if ((req.method === 'GET' || req.method === 'HEAD') && (pathname === '/' || pathname === '/health')) {
    const body = JSON.stringify({ status: 'ok' });
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ error: 'Not found' }));
});

let scheduleRefreshInProgress = false;
const refreshSchedule = async (deps = {}) => {
  if (scheduleRefreshInProgress) return { eventCount: 0 };
  scheduleRefreshInProgress = true;

  try {
    return await loadAndSchedule(deps);
  } catch (err) {
    console.error('Schedule refresh failed:', err);
    return { eventCount: 0 };
  } finally {
    scheduleRefreshInProgress = false;
  }
};

const start = async () => {
  validateConfig();

  const cleanedSentEvents = store.cleanupSentEvents(config.sentEventTtlDays);
  if (cleanedSentEvents > 0) {
    console.log(`Cleaned ${cleanedSentEvents} sent release dedupe entr${cleanedSentEvents === 1 ? 'y' : 'ies'}.`);
  }

  const server = createHealthServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, '0.0.0.0', resolve);
  });
  console.log(`Health server listening on port ${config.port}`);

  const shutdown = async () => {
    await defaultSchedule.gracefulShutdown();
    await new Promise((resolve) => server.close(resolve));
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  scheduleDailySummary();
  const initial = await refreshSchedule();
  if (initial.eventCount === 0) {
    setTimeout(() => refreshSchedule(), 2 * 60 * 1000).unref();
  }

  const midnightRule = new defaultSchedule.RecurrenceRule();
  midnightRule.tz = config.targetTz;
  midnightRule.hour = 0;
  midnightRule.minute = 1;
  defaultSchedule.scheduleJob(midnightRule, () => refreshSchedule());

  if (config.rescheduleIntervalMinutes > 0) {
    setInterval(() => refreshSchedule(), config.rescheduleIntervalMinutes * 60 * 1000);
  }
};

if (require.main === module) {
  start().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = {
  buildEventsReport,
  createHealthServer,
  filterEvents,
  getTargetDateInfo,
  loadAndSchedule,
  refreshSchedule,
  runDailySummary,
  start,
};
