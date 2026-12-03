const test = require('node:test');
const assert = require('node:assert/strict');

const { parseInteger, parseList } = require('../src/config');

const loadConfigFresh = (envOverrides) => {
  const keys = Object.keys(envOverrides);
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  const resolved = require.resolve('../src/config');
  delete require.cache[resolved];
  try {
    return require('../src/config');
  } finally {
    delete require.cache[resolved];
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
};

test('parseList trims comma-separated filter values', () => {
  assert.deepEqual(parseList('USD, EUR, High ,'), ['USD', 'EUR', 'High']);
  assert.deepEqual(parseList(''), []);
});

test('parseInteger validates bounds and falls back when unset', () => {
  const previous = process.env.TEST_INT;
  try {
    delete process.env.TEST_INT;
    assert.equal(parseInteger('TEST_INT', 5, { min: 0 }), 5);

    process.env.TEST_INT = '12';
    assert.equal(parseInteger('TEST_INT', 5, { min: 0, max: 23 }), 12);

    process.env.TEST_INT = '-1';
    assert.throws(() => parseInteger('TEST_INT', 5, { min: 0 }), /at least 0/);

    process.env.TEST_INT = '24';
    assert.throws(() => parseInteger('TEST_INT', 5, { min: 0, max: 23 }), /at most 23/);

    process.env.TEST_INT = 'abc';
    assert.throws(() => parseInteger('TEST_INT', 5), /must be an integer/);
  } finally {
    if (previous === undefined) delete process.env.TEST_INT;
    else process.env.TEST_INT = previous;
  }
});

test('TELEGRAM_MODE=disabled disables Telegram delivery while polling/unset keeps it enabled', () => {
  const disabled = loadConfigFresh({ TELEGRAM_MODE: 'disabled' });
  assert.equal(disabled.config.telegram.enabled, false);

  const polling = loadConfigFresh({ TELEGRAM_MODE: 'polling' });
  assert.equal(polling.config.telegram.enabled, true);

  const unset = loadConfigFresh({ TELEGRAM_MODE: undefined });
  assert.equal(unset.config.telegram.enabled, true);
});

test('validateConfig requires token, chat id, and valid TARGET_TZ', () => {
  const missingToken = loadConfigFresh({
    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_TOKEN: '',
    TELEGRAM_CHAT_ID: '123',
  });
  assert.throws(() => missingToken.validateConfig(), /TELEGRAM_BOT_TOKEN/);

  const badTz = loadConfigFresh({
    TELEGRAM_BOT_TOKEN: 'token',
    TELEGRAM_CHAT_ID: '123',
    TARGET_TZ: 'Invalid/Zone',
  });
  assert.throws(() => badTz.validateConfig(), /TARGET_TZ/);

  const valid = loadConfigFresh({
    TELEGRAM_BOT_TOKEN: 'token',
    TELEGRAM_CHAT_ID: '123',
    TARGET_TZ: 'Asia/Singapore',
  });
  assert.doesNotThrow(() => valid.validateConfig());
});

test('PORT defaults to 3000 and accepts custom port numbers', () => {
  const defaultPort = loadConfigFresh({ PORT: undefined });
  assert.equal(defaultPort.config.port, 3000);

  const customPort = loadConfigFresh({ PORT: '10000' });
  assert.equal(customPort.config.port, 10000);
});
