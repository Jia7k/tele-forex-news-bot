process.env.TARGET_TZ = 'Asia/Singapore';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildEventAlertBatches,
  formatEventMessage,
  formatEventTime,
  getReleaseUpdateEvents,
  getReleaseDedupeId,
  getTimedEventTimestampMs,
  hasDataValue,
  parseDateText,
  parseTimeText,
  shouldSendReleaseUpdate,
  shouldWaitForActualValue,
} = require('../src/utils');

test('parseTimeText parses current Forex Factory date formats', () => {
  assert.equal(
    parseTimeText('Thu Jul 2', '8:30am', 2026).toISOString(),
    '2026-07-02T00:30:00.000Z'
  );
  assert.equal(
    parseTimeText('ThuJul 2', '8:30am', 2026).toISOString(),
    '2026-07-02T00:30:00.000Z'
  );
  assert.equal(
    parseTimeText('Thu Jul 2Thu Jul 2', '3:15am', 2026).toISOString(),
    '2026-07-01T19:15:00.000Z'
  );
  assert.equal(
    parseTimeText('Jul 2', 'All Day', 2026).toISOString(),
    '2026-07-01T16:00:00.000Z'
  );
});

test('parseTimeText ignores tentative events', () => {
  assert.equal(parseTimeText('Thu Jul 2', 'Tentative', 2026), null);
});

test('getTimedEventTimestampMs ignores All Day, Tentative, and Cancelled events', () => {
  assert.equal(
    getTimedEventTimestampMs({ dateStr: 'Thu Jul 2', timeText: 'All Day', year: 2026, timestamp: 1782950400 }),
    null
  );
  assert.equal(
    getTimedEventTimestampMs({ dateStr: 'Thu Jul 2', timeText: 'Day 1', year: 2026 }),
    null
  );
  assert.equal(
    getTimedEventTimestampMs({ dateStr: 'Thu Jul 2', timeText: 'Tentative', year: 2026 }),
    null
  );
  assert.equal(
    getTimedEventTimestampMs({ dateStr: 'Thu Jul 2', timeText: 'Cancelled', year: 2026, timestamp: 1782950400 }),
    null
  );
  assert.equal(
    getTimedEventTimestampMs({ dateStr: 'Thu Jul 2', timeText: '8:30am', year: 2026 }),
    Date.parse('2026-07-02T00:30:00.000Z')
  );
});

test('parseDateText keeps tentative events on the Singapore report date', () => {
  assert.equal(
    parseDateText('Thu Jul 2', 2026).toISOString(),
    '2026-07-01T16:00:00.000Z'
  );
});

test('formatEventTime labels output in Singapore time', () => {
  assert.equal(
    formatEventTime({ dateStr: 'Thu Jul 2', timeText: '8:30pm', year: 2026 }),
    '8:30pm SGT'
  );
  assert.equal(
    formatEventTime({
      dateStr: 'Thu Jul 9',
      timeText: '7:50pm',
      year: 2026,
      timestamp: 1783641000,
    }),
    '7:50am SGT'
  );
  assert.equal(
    formatEventTime({ dateStr: 'Thu Jul 2', timeText: 'Tentative', year: 2026 }),
    'Tentative'
  );
});

test('formatEventMessage escapes Telegram HTML values without Gold outlook lines', () => {
  const message = formatEventMessage({
    impact: 'High',
    currency: 'USD',
    eventName: 'A & B <Test>',
    actual: '1 < 2',
    forecast: 'A&B',
    previous: '',
  });

  assert.match(message, /USD - A &amp; B &lt;Test&gt;/);
  assert.match(message, /<b>1 &lt; 2<\/b>/);
  assert.match(message, /A&amp;B/);
  assert.doesNotMatch(message, /Gold :/);
});

test('formatEventMessage treats placeholder actual values as missing', () => {
  const message = formatEventMessage({
    impact: 'Medium',
    currency: 'CAD',
    eventName: 'Trade Balance',
    actual: '--',
    forecast: '2.8B',
    previous: '2.7B',
  });

  assert.match(message, /├ Act: --/);
  assert.doesNotMatch(message, /<b>--<\/b>/);
});

test('buildEventAlertBatches splits events when exceeding maxLength', () => {
  const events = [
    { impact: 'High', currency: 'USD', eventName: 'CPI m/m', actual: '0.4%', forecast: '0.3%', previous: '0.2%' },
    { impact: 'High', currency: 'USD', eventName: 'Core CPI m/m', actual: '0.3%', forecast: '0.3%', previous: '0.2%' },
  ];
  const heading = '📢 <b>Release:</b>\n';
  const singleSize = heading.length + formatEventMessage(events[0]).length;

  const batches = buildEventAlertBatches(events, { heading, maxLength: singleSize + 5 });
  assert.equal(batches.length, 2);
  assert.equal(batches[0].events.length, 1);
  assert.equal(batches[1].events.length, 1);
});

test('hasDataValue rejects common calendar placeholders', () => {
  assert.equal(hasDataValue(''), false);
  assert.equal(hasDataValue('-'), false);
  assert.equal(hasDataValue('--'), false);
  assert.equal(hasDataValue('—'), false);
  assert.equal(hasDataValue('–'), false);
  assert.equal(hasDataValue('N/A'), false);
  assert.equal(hasDataValue('-78.3B'), true);
  assert.equal(hasDataValue('0.0%'), true);
  assert.equal(hasDataValue(0), true);
});

test('shouldWaitForActualValue waits only for value-bearing events', () => {
  assert.equal(shouldWaitForActualValue({
    actual: '--',
    forecast: '2.50%',
    previous: '2.25%',
  }), true);

  assert.equal(shouldWaitForActualValue({
    actual: '',
    forecast: '',
    previous: '',
  }), false);

  assert.equal(shouldWaitForActualValue({
    actual: '2.25%',
    forecast: '2.50%',
    previous: '2.25%',
  }), false);
});

test('shouldSendReleaseUpdate only sends rows with actual values', () => {
  assert.equal(shouldSendReleaseUpdate({
    actual: '2.25%',
    forecast: '2.50%',
    previous: '2.25%',
  }), true);

  assert.equal(shouldSendReleaseUpdate({
    actual: '',
    forecast: '',
    previous: '',
  }), false);

  assert.equal(shouldSendReleaseUpdate({
    actual: '--',
    forecast: '2.50%',
    previous: '2.25%',
  }), false);
});

test('getReleaseUpdateEvents includes statement rows after value-bearing releases are ready', () => {
  const rateDecision = {
    currency: 'NZD',
    eventName: 'Official Cash Rate',
    actual: '2.25%',
    forecast: '2.50%',
    previous: '2.25%',
  };
  const rateStatement = {
    currency: 'NZD',
    eventName: 'RBNZ Rate Statement',
    actual: '',
    forecast: '',
    previous: '',
  };
  const pendingInflation = {
    currency: 'NZD',
    eventName: 'Inflation Expectations q/q',
    actual: '--',
    forecast: '2.1%',
    previous: '2.0%',
  };

  assert.deepEqual(
    getReleaseUpdateEvents([rateDecision, rateStatement, pendingInflation], [pendingInflation]),
    [rateDecision]
  );

  assert.deepEqual(
    getReleaseUpdateEvents([rateDecision, rateStatement], []),
    [rateDecision, rateStatement]
  );

  assert.deepEqual(
    getReleaseUpdateEvents([rateStatement], []),
    []
  );
});

test('getReleaseDedupeId is source-independent across feed and HTML IDs and includes actual value', () => {
  const htmlEvent = {
    id: '148862',
    currency: 'NZD',
    eventName: 'Official Cash Rate',
    dateStr: 'Wed Jul 8',
    year: 2026,
    timeText: '10:00am',
    timestamp: 1783476000,
    actual: '2.25%',
  };
  const feedEvent = {
    ...htmlEvent,
    id: 'feed:wed jul 8|10:00am|nzd|official cash rate',
  };

  assert.equal(
    getReleaseDedupeId(htmlEvent),
    'release:nzd:official cash rate:1783476000:actual:2.25%'
  );
  assert.equal(getReleaseDedupeId(feedEvent), getReleaseDedupeId(htmlEvent));
  assert.equal(
    getReleaseDedupeId({ ...htmlEvent, actual: '2.50%' }),
    'release:nzd:official cash rate:1783476000:actual:2.50%'
  );
});
