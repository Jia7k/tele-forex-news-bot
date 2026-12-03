# Telegram Forex News Bot

A minimal Node.js bot that crawls the Forex Factory economic calendar and sends scheduled Telegram messages:

- **Daily summary** at `SUMMARY_HOUR` in `TARGET_TZ` (with weekend Monday advance view)
- **Pre-release warnings** `WARNING_MINUTES` before each timed release
- **Post-release updates** scraped after release with retries until `Actual` values publish, deduplicated via `data/store.json`

## Requirements

- Node.js 20 or newer
- A Telegram bot token and target chat ID

## Quick Start

```bash
npm ci
cp .env.example .env
```

Edit `.env` with `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`, then start:

```bash
npm start
```

For local dry runs without sending Telegram messages:

```bash
TELEGRAM_MODE=disabled npm start
```

## Configuration

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | Yes | | Telegram bot token (`TELEGRAM_TOKEN` also supported). |
| `TELEGRAM_CHAT_ID` | Yes | | Target Telegram chat ID (`CHAT_ID` also supported). |
| `TARGET_TZ` | No | `Asia/Singapore` | IANA timezone for parsing, formatting, and scheduling. |
| `PORT` | No | `3000` | HTTP port bound on `0.0.0.0` for `/` and `/health` checks. |
| `TELEGRAM_MODE` | No | enabled | Set to `disabled` to skip Telegram delivery. |
| `TELEGRAM_SEND_RETRY_ATTEMPTS` | No | `2` | Retries on transient Telegram API failures. |
| `TELEGRAM_SEND_RETRY_DELAY_SECONDS` | No | `2` | Delay between Telegram send retries. |
| `STORE_PATH` | No | `data/store.json` | Persistent dedupe store path. |
| `PUBLIC_CALENDAR_FEED_URL` | No | `https://nfs.faireconomy.media/ff_calendar_thisweek.json` | Public feed baseline enriched with Forex Factory HTML when available. |
| `BASE_URL` | No | `https://www.forexfactory.com` | Forex Factory base URL. |
| `SUMMARY_HOUR` | No | `6` | Daily summary hour (`0`–`23`) in `TARGET_TZ`. |
| `WARNING_MINUTES` | No | `10` | Pre-release warning lead time in minutes. |
| `SCRAPE_DELAY_SECONDS` | No | `5` | Delay after release before first result scrape. |
| `RESULT_RETRY_ATTEMPTS` | No | `60` | Result scrape retries while actual values remain blank. |
| `RESULT_RETRY_DELAY_SECONDS` | No | `30` | Delay in seconds between result retries. |
| `RELEASE_CATCHUP_MINUTES` | No | `60` | On startup/reschedule, catch up on releases from this many minutes back. |
| `RESCHEDULE_INTERVAL_MINUTES` | No | `30` | Interval in minutes to refresh calendar schedules (`0` disables). |
| `SENT_EVENT_TTL_DAYS` | No | `14` | Retention days for sent release dedupe entries. |
| `SUMMARY_CURRENCIES` | No | all | Comma-separated currency filter for daily summaries. |
| `SUMMARY_IMPACTS` | No | all | Comma-separated impact filter for daily summaries. |
| `ALERT_CURRENCIES` | No | all | Comma-separated currency filter for warnings/results (`CURRENCIES` also supported). |
| `ALERT_IMPACTS` | No | all | Comma-separated impact filter for warnings/results (`IMPACTS` also supported). |

## Scripts

- `npm start` — Run the crawler and scheduler (`node src/index.js`).
- `npm run check` — Syntax-check all `src/*.js` files.
- `npm test` — Run syntax checks and `node --test`.
