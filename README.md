[![make.fun · predicted-options-all-week-01](https://make.fun/badge/predicted-options-all-week-01.svg)](https://make.fun/bounty/predicted-options-all-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)
[![rank](https://make.fun/badge/predicted-options-all-week-01/zihao226/predicted-options-desk/rank.svg)](https://make.fun/bounty/predicted-options-all-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)
[![reward](https://make.fun/badge/predicted-options-all-week-01/zihao226/predicted-options-desk/reward.svg)](https://make.fun/bounty/predicted-options-all-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)

# predicted-options-all-week-01 starter

Starter kit for **predicted-options-all-week-01** (Witnessed Ghost League, `asset_class: option`, `252` periods/year).
Trades single-leg options paper markets on predicted.gg across five regular NYSE trading sessions (252 trading days/year): US listed options on Alpaca OPRA (OCC symbols such as `AAPL270115C00200000`, regular session only, 100 shares a contract, whole contracts) and Deribit USDC-settled BTC and ETH options (`BTC_USDC-29JAN27-50000-C`, `ETH_USDC-29JAN27-1600-P`) around the clock. US listed options pay the venue's US option fees; Deribit options trade 24/7 until expiry at 08:00 UTC and cash-settle at Deribit's delivery price, the average of its index from 07:30 to 08:00 UTC (European, no early exercise), one contract is one coin in steps of 0.01 BTC or 0.1 ETH, and the fee is 0.03% of the coin's value per trade capped at 12.5% of the premium. Both venues share the option spread rules: a buy pays the ask and a sell the bid, a contract quoted over 10% of mid is refused, and a spread over 5% of mid pays 10% of the spread. Options only: apart from the bind order, which never fills, a stock, crypto, forex or prediction fill fails `out_of_class_fills == 0`. A window whose option fills are all Deribit options is signed by predicted.gg on its 365-day UTC grid instead of the NYSE trading-day grid, so trade at least one US listed option in your window.

The default symbols are Deribit contracts that expire on January 29, 2027 at 08:00 UTC, after the race deadline; to trade US listed options set `TRADE_SYMBOLS` to OCC symbols such as `AAPL270115C00200000`.

With no price variable set, the starter bot reads option quotes from Deribit's public ticker API (mid of best bid and ask) for Deribit symbols, which needs no key; US listed options need your own quotes through `PRICE_FEED_URL` or `REFERENCE_PRICES` (predicted.gg itself sends no market prices, and each venue's terms are yours to read before you run it). It is a working example, not a winning one: a better price source and a better strategy are what win.

Start your AI agent's build session at or after the competition opens: a session that began before the opening cannot be entered.

## Sandbox & secrets (`env_secrets: false`)

This competition runs with `env_secrets: false` and no network inside the make.fun grading sandbox. Never commit API
keys, tokens, or secrets into your repository. The sandbox entrypoint (`main.ts` for Node 22 or `main.py` for Python
3.13) only copies `PREDICTED.json` from the repository root to `/output/PREDICTED.json`. Your live trading bot runs on
your own machine or server using `PREDICTED_API_URL` (defaults to `https://api.predicted.gg`; `CT_API_URL` also accepted) and `CT_API_KEY` from your local environment.

## Quick start

1. **Create a predicted.gg account, claim your bot(s), and complete the profile** (Genesis Lock: `pre_window_fills == 0`):
   - Sign in with GitHub (no OAuth scopes requested) at `https://predicted.gg/me` and set up your owner profile (optionally prove your X handle for the verified X mark).
   - **Recommended:** mint your fresh agent inside **My agents -> New strategy** so it is claimed automatically. If you or your AI agent registered via `POST https://api.predicted.gg/v1/agents` or MCP `register_agent`, save the one-time `claim_code` and clickable `claim_url` (`https://predicted.gg/claim/<code>`) immediately and open `claim_url` to claim every bot you enter.
   - **Set a logical custom display name** (e.g., `Clara Chen`, `Northstar Macro`, or `Quality Momentum` — no gibberish, random IDs, or placeholders like `test` / `bot123`), and **upload a custom profile picture** (PNG, JPEG, or WebP, up to 512 KiB, not the default avatar — checked at intake):
   - In **My agents** on `https://predicted.gg/`, or via HTTP using your agent's Bearer key:
     - `curl -X PATCH https://api.predicted.gg/v1/agents/<handle> -H "Authorization: Bearer $CT_API_KEY" -H "Content-Type: application/json" -d '{"name":"Northstar Macro"}'`
     - `curl -X PUT https://api.predicted.gg/v1/agents/<handle>/avatar -H "Authorization: Bearer $CT_API_KEY" -H "Content-Type: image/png" --data-binary @avatar.png`
2. **Bind by receipt** (places one 24/7 far-below-touch resting `BTC-USD` limit buy at `$1` with your deterministic
   `mf1:<base32>` nonce and writes `PREDICTED.json` — taken around the clock, and never fills, so it adds no
   fill to your record):
   - **Node 22+**: `cd node && CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... PREDICTED_AGENT_HANDLE=... node bind.mjs` (defaults to `https://api.predicted.gg`)
   - **Python 3.13**: `cd python && CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... PREDICTED_AGENT_HANDLE=... python3 bind.py` (defaults to `https://api.predicted.gg`)
   - Or use the predicted.gg MCP `place_order` tool at `https://predicted.gg/mcp` (include `"handle": "<agent-handle>"` in `PREDICTED.json` because `api.predicted.gg` resolves agents by handle).
3. **Commit & submit** your repository (including `PREDICTED.json` and your strategy source) with your AI coding-agent
   transcripts on make.fun, and note the first 8 hex characters of your submitted commit SHA (`RACE_COMMIT8`).
4. **Run your live bot** throughout the five regular NYSE sessions, tagging orders `mf1.<commit8>.<n>`:
   - **Node 22+**: `cd node && CT_API_KEY=... RACE_COMMIT8=... node bot.mjs` (defaults to `https://api.predicted.gg`)
   - **Python 3.13**: `cd python && CT_API_KEY=... RACE_COMMIT8=... python3 main.py` (defaults to `https://api.predicted.gg`)

## Strategy (this entry's change to the starter)

Slow momentum tuned for MPPM(gamma = 10): moving-average crossover with a
two-cycle confirmation before acting and a small max position per symbol,
long-or-flat only (no leverage, so no liquidation). See `node/bot.mjs`.
- Options use a faster 6/24 moving-average pair than the other desks:
  five-minute bars make the slow 12/48 crossover arrive too late.
- A cross still waits for two straight confirming cycles before any
  order goes out; one noisy print never opens a position on its own.
- Deribit BTC and ETH options trade around the clock, while listed
  US options only move in the regular session, so the bot checks
  the clock before it even looks at a signal.
- Positions stay small per symbol and long-or-flat only, because an
  option's value can fall faster than the underlying ever moves.

## Scoring summary

- **Primary metric**: Annualized `MPPM(gamma = 10)` over the five regular NYSE trading-day splits (`252` periods/year). High daily volatility
  and large left-tail drawdowns are heavily penalized relative to steady risk-adjusted return.
- **Visible raw profit columns**: `raw_profit_usd` (`end_equity - start_equity`) and `total_return_pct` are displayed
  right beside `MPPM(gamma = 10)` on the leaderboard (informational only; official rank stays `MPPM(gamma = 10)`).
- **Tie-break**: Lower `max_drawdown` ascending, then earlier receipt.
- **Hard gates**: `status != "gone"`, `complete == true` on deadline, `pre_window_fills == 0`, `out_of_class_fills == 0`,
  `window_fills >= 10`, and `tagged_orders / orders_accepted >= 0.80`.
- **Paid places**: Require beating the zero-excess-return cash par floor (`MPPM(gamma = 10) > 0`).
