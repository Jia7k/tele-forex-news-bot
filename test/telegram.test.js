const test = require('node:test');
const assert = require('node:assert/strict');

const { createTelegramSender, splitMessage } = require('../src/telegram');

test('splitMessage skips blank strings and chunks long messages by blocks and lines', () => {
  assert.deepEqual(splitMessage('   \n  '), []);
  assert.deepEqual(splitMessage('short text', 100), ['short text']);

  const blockA = 'A'.repeat(20);
  const blockB = 'B'.repeat(20);
  const chunks = splitMessage(`${blockA}\n\n${blockB}`, 25);
  assert.deepEqual(chunks, [blockA, blockB]);

  const lines = 'line1\nline2\nline3';
  const lineChunks = splitMessage(lines, 11);
  assert.deepEqual(lineChunks, ['line1\nline2', 'line3']);
});

test('createTelegramSender is a no-op when disabled', async () => {
  let called = false;
  const sender = createTelegramSender({
    bot: { sendMessage: async () => { called = true; } },
    config: { enabled: false, chatId: '1', sendRetryAttempts: 2, sendRetryDelaySeconds: 1 },
  });

  assert.equal(await sender.sendTelegramMessage('<b>Hi</b>'), false);
  assert.equal(called, false);
});

test('createTelegramSender sends chunked HTML messages', async () => {
  const sent = [];
  const sender = createTelegramSender({
    bot: {
      sendMessage: async (chatId, text, options) => {
        sent.push({ chatId, text, options });
      },
    },
    config: { enabled: true, chatId: '123', sendRetryAttempts: 0, sendRetryDelaySeconds: 1 },
  });

  const longText = `${'A'.repeat(3000)}\n\n${'B'.repeat(2000)}`;
  assert.equal(await sender.sendTelegramMessage(longText), true);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].chatId, '123');
  assert.deepEqual(sent[0].options, { parse_mode: 'HTML' });
});

test('createTelegramSender retries 429 and 5xx without leaking bot tokens in logs', async () => {
  const waits = [];
  const logs = [];
  let attempts = 0;

  const sender = createTelegramSender({
    bot: {
      sendMessage: async () => {
        attempts += 1;
        if (attempts === 1) {
          throw {
            message: 'ETELEGRAM: https://api.telegram.org/botSECRET_TOKEN/sendMessage',
            response: { statusCode: 429, body: { error_code: 429, parameters: { retry_after: 3 } } },
          };
        }
        if (attempts === 2) {
          throw {
            message: 'ETELEGRAM: https://api.telegram.org/botSECRET_TOKEN/sendMessage',
            response: { statusCode: 502, body: { error_code: 502 } },
          };
        }
      },
    },
    config: { enabled: true, chatId: '123', sendRetryAttempts: 2, sendRetryDelaySeconds: 1 },
    delay: async (ms) => { waits.push(ms); },
    logger: { error: (...args) => logs.push(args.join(' ')) },
  });

  assert.equal(await sender.sendTelegramMessage('<b>Retry test</b>'), true);
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [3000, 1000]);
  assert.equal(logs.length, 2);
  assert.ok(logs.every((entry) => !entry.includes('SECRET_TOKEN')));
  assert.match(logs[0], /HTTP 429/);
  assert.match(logs[1], /HTTP 502/);
});

test('createTelegramSender does not retry 400 client errors', async () => {
  let attempts = 0;
  const logs = [];
  const sender = createTelegramSender({
    bot: {
      sendMessage: async () => {
        attempts += 1;
        throw {
          message: 'https://api.telegram.org/botSECRET_TOKEN/sendMessage',
          response: { statusCode: 400, body: { error_code: 400, description: 'Bad Request' } },
        };
      },
    },
    config: { enabled: true, chatId: '123', sendRetryAttempts: 2, sendRetryDelaySeconds: 1 },
    delay: async () => {},
    logger: { error: (...args) => logs.push(args.join(' ')) },
  });

  assert.equal(await sender.sendTelegramMessage('<b>Bad HTML</b>'), false);
  assert.equal(attempts, 1);
  assert.match(logs[0], /HTTP 400/);
  assert.doesNotMatch(logs[0], /SECRET_TOKEN/);
});
