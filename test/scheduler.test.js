const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const moment = require('moment-timezone');

const {
  buildEventsReport,
  createHealthServer,
  filterEvents,
  getTargetDateInfo,
  loadAndSchedule,
} = require('../src/index');

const createFakeScheduler = () => {
  const scheduledJobs = {};
  return {
    scheduledJobs,
    scheduleJob(name, runAt, task) {
      scheduledJobs[name] = {
        runAt,
        task,
        cancel() {
          delete scheduledJobs[name];
        },
      };
      return scheduledJobs[name];
    },
  };
};

test('getTargetDateInfo returns current day on weekdays and Monday advance view on weekends', () => {
  const wednesday = moment.tz('2026-09-09T06:00:00', 'Asia/Singapore');
  const wedInfo = getTargetDateInfo(wednesday, 'Asia/Singapore');
  assert.equal(wedInfo.displayTitle, '09 Sep');
  assert.equal(wedInfo.dateQuery, 'sep9.2026');

  const saturday = moment.tz('2026-09-12T06:00:00', 'Asia/Singapore');
  const satInfo = getTargetDateInfo(saturday, 'Asia/Singapore');
  assert.equal(satInfo.displayTitle, 'Monday 14 Sep (Advance View)');
  assert.equal(satInfo.dateQuery, 'sep14.2026');

  const sunday = moment.tz('2026-09-13T06:00:00', 'Asia/Singapore');
  const sunInfo = getTargetDateInfo(sunday, 'Asia/Singapore');
  assert.equal(sunInfo.displayTitle, 'Monday 14 Sep (Advance View)');
  assert.equal(sunInfo.dateQuery, 'sep14.2026');
});

test('filterEvents filters by currency and impact case-insensitively', () => {
  const events = [
    { currency: 'USD', impact: 'High', eventName: 'CPI m/m' },
    { currency: 'EUR', impact: 'Low', eventName: 'Retail Sales' },
    { currency: 'JPY', impact: 'Medium', eventName: 'PPI y/y' },
  ];

  assert.deepEqual(
    filterEvents(events, { currencies: ['usd', 'jpy'], impacts: ['high', 'medium'] }),
    [events[0], events[2]]
  );
  assert.deepEqual(filterEvents(events, { currencies: [], impacts: [] }), events);
});

test('buildEventsReport formats daily summary HTML without Gold outlook', () => {
  const report = buildEventsReport(
    [{
      currency: 'USD',
      impact: 'High',
      eventName: 'CPI m/m',
      dateStr: 'Wed Sep 9',
      year: 2026,
      timeText: '8:30pm',
      timestamp: 1788957000,
      actual: '0.4%',
      forecast: '0.3%',
      previous: '0.2%',
    }],
    '09 Sep',
    '🌅',
    3
  );

  assert.match(report, /🌅 <b>09 Sep \(SGT\):<\/b>/);
  assert.match(report, /USD - CPI m\/m/);
  assert.match(report, /<b>Total events:<\/b> 1 of 3 available/);
  assert.doesNotMatch(report, /Gold/);
});

test('loadAndSchedule sends pre-release warning, retries result until actual arrives, and dedupes re-runs', async () => {
  const nowMs = Date.parse('2026-09-09T12:00:00Z');
  const releaseTs = Math.floor(Date.parse('2026-09-09T12:30:00Z') / 1000);
  const baseEvent = {
    id: '123',
    currency: 'USD',
    eventName: 'CPI m/m',
    dateStr: 'Wed Sep 9',
    year: 2026,
    timeText: '8:30pm',
    timestamp: releaseTs,
    impact: 'High',
    forecast: '0.3%',
    previous: '0.2%',
    actual: '',
  };

  let scrapeCount = 0;
  let currentEvent = { ...baseEvent };
  const fetchCalls = [];
  const sent = [];
  const sentIds = new Set();
  const scheduler = createFakeScheduler();

  const appConfig = {
    targetTz: 'Asia/Singapore',
    scrapeDelaySeconds: 5,
    resultRetryAttempts: 2,
    resultRetryDelaySeconds: 1,
    releaseCatchupMinutes: 60,
    warningMinutes: 10,
    alertFilters: { currencies: ['USD'], impacts: ['High'] },
    telegram: { chatId: 'chat-1', enabled: true },
  };

  const deps = {
    fetchSnapshot: async (query, options) => {
      fetchCalls.push({ query, options });
      return {
        ok: true,
        events: [
          { ...currentEvent },
          // Duplicate feed copy and cancelled row should not duplicate or schedule jobs.
          { ...currentEvent, id: 'feed:wed sep 9|8:30pm|usd|cpi m/m' },
          { ...baseEvent, id: '999', eventName: 'Cancelled Speech', timeText: 'Cancelled', timestamp: releaseTs + 60 },
        ],
      };
    },
    send: async (text, chatId) => {
      sent.push({ text, chatId });
      return true;
    },
    eventStore: {
      hasSent: (id) => sentIds.has(id),
      markSent: (id) => { sentIds.add(id); return true; },
    },
    scheduler,
    now: () => nowMs,
    delay: async () => {
      scrapeCount += 1;
      if (scrapeCount >= 1) {
        currentEvent = { ...baseEvent, actual: '0.4%' };
      }
    },
    appConfig,
  };

  const result = await loadAndSchedule(deps);
  assert.equal(result.eventCount, 2);

  assert.ok(fetchCalls.every((call) => call.options?.cacheBust === true));
  const warningKey = 'warning-2026-09-09T12:30:00.000Z';
  const resultKey = 'result-2026-09-09T12:30:00.000Z';
  assert.ok(scheduler.scheduledJobs[warningKey]);
  assert.ok(scheduler.scheduledJobs[resultKey]);
  assert.equal(Object.keys(scheduler.scheduledJobs).length, 2);

  await scheduler.scheduledJobs[warningKey].task();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /10 Minutes to Release/);
  assert.match(sent[0].text, /USD - CPI m\/m/);
  assert.doesNotMatch(sent[0].text, /Gold/);

  await scheduler.scheduledJobs[resultKey].task();
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /Economic Data Release/);
  assert.match(sent[1].text, /<b>0\.4%<\/b>/);
  assert.ok(sentIds.has(`release:usd:cpi m/m:${releaseTs}:actual:0.4%`));

  // Re-running result check with a feed-sourced copy of the same release must not duplicate.
  currentEvent = { ...currentEvent, id: 'feed:wed sep 9|8:30pm|usd|cpi m/m' };
  await scheduler.scheduledJobs[resultKey].task();
  assert.equal(sent.length, 2);
});

test('loadAndSchedule stops after configured resultRetryAttempts when actual remains blank', async () => {
  const nowMs = Date.parse('2026-09-09T12:00:00Z');
  const releaseTs = Math.floor(Date.parse('2026-09-09T12:30:00Z') / 1000);
  const event = {
    id: '456',
    currency: 'EUR',
    eventName: 'ECB Rate',
    dateStr: 'Wed Sep 9',
    year: 2026,
    timeText: '8:30pm',
    timestamp: releaseTs,
    impact: 'High',
    forecast: '3.00%',
    previous: '3.25%',
    actual: '',
  };

  let delayCalls = 0;
  let retryScrapeCalls = 0;
  let inResultJob = false;
  const sent = [];
  const scheduler = createFakeScheduler();

  await loadAndSchedule({
    fetchSnapshot: async () => {
      if (inResultJob) retryScrapeCalls += 1;
      return { ok: true, events: [{ ...event }] };
    },
    send: async (text, chatId) => {
      sent.push({ text, chatId });
      return true;
    },
    eventStore: { hasSent: () => false, markSent: () => true },
    scheduler,
    now: () => nowMs,
    delay: async () => { delayCalls += 1; },
    appConfig: {
      targetTz: 'Asia/Singapore',
      scrapeDelaySeconds: 5,
      resultRetryAttempts: 2,
      resultRetryDelaySeconds: 1,
      releaseCatchupMinutes: 60,
      warningMinutes: 10,
      alertFilters: { currencies: [], impacts: [] },
      telegram: { chatId: 'chat-1', enabled: true },
    },
  });

  inResultJob = true;
  await scheduler.scheduledJobs['result-2026-09-09T12:30:00.000Z'].task();
  assert.equal(delayCalls, 2);
  // 3 retry queries * (1 initial + 2 retries) = 9 fetchSnapshot calls inside the result job.
  assert.equal(retryScrapeCalls, 9);
  assert.equal(sent.length, 0);
});

test('createHealthServer responds 200 ok on / and /health and 404 elsewhere', async (t) => {
  const server = createHealthServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const healthRes = await fetch(`${baseUrl}/health`);
  assert.equal(healthRes.status, 200);
  assert.deepEqual(await healthRes.json(), { status: 'ok' });

  const rootRes = await fetch(`${baseUrl}/`);
  assert.equal(rootRes.status, 200);
  assert.deepEqual(await rootRes.json(), { status: 'ok' });

  const missingRes = await fetch(`${baseUrl}/unknown`);
  assert.equal(missingRes.status, 404);
});
