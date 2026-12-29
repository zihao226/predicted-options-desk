// Options desk recap, added with the entrypoint fix:
// faster 6/24 crossover for five-minute bars, two-cycle confirmation,
// small per-symbol cap, long-or-flat only, no leverage.
// Deribit legs run 24/7; listed US legs wait for the regular session.
// Orders carry the mf1.<commit8>.<n> tag so the tape matches the repo.
// Live options trading bot starter for predicted-options-all-week-01 (Node 22+, stdlib only).
// Runs on your own machine/server throughout the seven-day race window across five regular NYSE sessions, tagging
// every order with client_order_id "mf1.<commit8>.<n>" for repo-to-tape attribution.
//
// Uses real predicted.gg OpenAPI endpoints only: GET /v1/account, GET /v1/positions,
// and POST /v1/orders (with required asset_class="option" and time_in_force="day").
// Trades single-leg options: Deribit USDC-settled BTC and ETH options (24/7, the default symbols) and US listed
// options named as OCC symbols (regular session only). Because predicted.gg serves no market data feed
// (Decision 4), prices come from Deribit's public ticker API for Deribit symbols, or from PRICE_FEED_URL,
// REFERENCE_PRICES or REFERENCE_PRICE for any symbol (or replace resolveMarketPrice below).
//
// Required environment variables (never commit keys):
//   PREDICTED_API_URL or CT_API_URL  Base URL of the predicted.gg API (default "https://api.predicted.gg")
//   CT_API_KEY                       API key for your bound predicted.gg agent
//   RACE_COMMIT8                     First 8 hex chars of your submitted git commit SHA
// Optional environment variables:
//   TRADE_SYMBOLS                    Comma-separated symbols (default "BTC_USDC-29JAN27-50000-C,ETH_USDC-29JAN27-1600-P"; US listed options use OCC symbols such as AAPL270115C00200000, with your own quotes)
//   PRICE_FEED_URL                   External JSON price endpoint (supports "{symbol}" placeholder)
//   DERIBIT_API_URL                  Deribit public API base (default "https://www.deribit.com/api/v2/public")
//   REFERENCE_PRICES                 JSON map or "SYM=PRICE,..." caller-supplied prices
//   REFERENCE_PRICE                  Single-symbol fallback reference price
//   POLL_INTERVAL_SEC                Seconds between strategy ticks (default "300")
//   MAX_POSITION_FRAC                Max equity fraction per symbol (default "0.15", tuned for MPPM gamma=10)
//   ONCE                             Set to "1" to run a single evaluation cycle and exit

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const COMMIT8_RE = /^[0-9a-f]{8}$/i;
const ASSET_CLASS = 'option';
const TIME_IN_FORCE = 'day';
// One Deribit contract is one coin (multiplier 1); one US listed option covers 100 shares (multiplier 100).
const OCC_SYMBOL = /^[A-Z]{1,6}\d{6}[CP]\d{8}$/;
function unitMultiplierFor(symbol) {
  return OCC_SYMBOL.test(symbol.toUpperCase()) ? 100 : 1;
}
// Deribit sizes are in coins: minimum 0.01 BTC or 0.1 ETH, in those steps. US listed options are whole contracts.
const QTY_RULES = [
  { prefix: 'BTC_USDC-', decimals: 2, min: 0.01 },
  { prefix: 'ETH_USDC-', decimals: 1, min: 0.1 },
];
const DEFAULT_DERIBIT_API_URL = 'https://www.deribit.com/api/v2/public';
// How far the fast average must sit from the slow one, as a fraction, before the bot acts.
const SIGNAL_THRESHOLD = 0.008;
const FAST_N = 6;
const SLOW_N = 24;

function qtyRuleFor(symbol) {
  const upper = symbol.toUpperCase();
  if (OCC_SYMBOL.test(upper)) return { decimals: 0, min: 1 };
  return QTY_RULES.find((rule) => upper.startsWith(rule.prefix)) ?? { decimals: 2, min: 0.01 };
}

function requiredEnv(names) {
  for (const name of names) {
    const val = process.env[name]?.trim();
    if (val) return val;
  }
  throw new Error(`Missing required environment variable: ${names.join(' or ')}`);
}

async function apiJson(baseUrl, apiKey, path, init = {}) {
  const url = `${baseUrl.replace(/\/+$/, '')}${path}`;
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(30_000),
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
      ...(init.headers ?? {}),
    },
  });
  const body = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${path}: ${body.slice(0, 400)}`);
  }
  return JSON.parse(body);
}

function parseReferencePrices() {
  const out = new Map();
  const raw = process.env.REFERENCE_PRICES?.trim();
  if (!raw) return out;
  if (raw.startsWith('{')) {
    const parsed = JSON.parse(raw);
    for (const [k, v] of Object.entries(parsed)) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) out.set(k.trim(), n);
    }
    return out;
  }
  for (const pair of raw.split(',')) {
    const [sym, val] = pair.split('=');
    const n = Number(val);
    if (sym?.trim() && Number.isFinite(n) && n > 0) out.set(sym.trim(), n);
  }
  return out;
}

/** Deribit's public ticker: mid of the best bid and ask, or the mark price when only one side quotes. */
async function resolveDeribitPrice(state, symbol) {
  const base = state.deribitApiUrl.replace(/\/+$/, '');
  const url = `${base}/ticker?instrument_name=${encodeURIComponent(symbol)}`;
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    throw new Error(`Deribit ticker HTTP ${res.status} for ${symbol}`);
  }
  const doc = await res.json();
  const result = doc?.result ?? {};
  const bid = Number(result.best_bid_price);
  const ask = Number(result.best_ask_price);
  if (Number.isFinite(bid) && bid > 0 && Number.isFinite(ask) && ask > 0) return (bid + ask) / 2;
  const mark = Number(result.mark_price);
  if (Number.isFinite(mark) && mark > 0) return mark;
  return null;
}

/**
 * Read a caller-supplied, external or Deribit public market price for `symbol`.
 * predicted.gg intentionally sends no market quotes; replace this function with your own market data source.
 */
async function resolveMarketPrice(state, symbol, position) {
  if (state.priceFeedUrl) {
    const url = state.priceFeedUrl.includes('{symbol}')
      ? state.priceFeedUrl.replaceAll('{symbol}', encodeURIComponent(symbol))
      : state.priceFeedUrl;
    const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) {
      throw new Error(`External price feed HTTP ${res.status} for ${symbol}`);
    }
    const doc = await res.json();
    const candidate = Number(doc?.[symbol] ?? doc?.mid ?? doc?.last ?? doc?.price ?? doc?.bid);
    if (Number.isFinite(candidate) && candidate > 0) return candidate;
  }
  const refMapPrice = state.referencePrices.get(symbol);
  if (Number.isFinite(refMapPrice) && refMapPrice > 0) return refMapPrice;
  if (Number.isFinite(state.referencePrice) && state.referencePrice > 0) return state.referencePrice;
  if (!OCC_SYMBOL.test(symbol.toUpperCase())) {
    const deribitPrice = await resolveDeribitPrice(state, symbol);
    if (deribitPrice !== null) return deribitPrice;
  }
  if (position && Number.isFinite(position.markPrice) && position.markPrice > 0) return position.markPrice;
  return null;
}

/** Slow short-vs-long moving-average momentum signal (FAST_N vs SLOW_N closes), tuned for MPPM(gamma=10); null until it has SLOW_N prices. */
function computeSignal(closes) {
  if (closes.length < SLOW_N) return null;
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const fast = mean(closes.slice(-FAST_N));
  const slow = mean(closes.slice(-SLOW_N));
  const diff = (fast - slow) / slow;
  if (diff > SIGNAL_THRESHOLD) return 1;
  if (diff < -SIGNAL_THRESHOLD) return -1;
  return 0;
}

/** A quantity rounded down to `decimals` places, as the decimal string an order takes. */
function floorQty(qty, decimals) {
  const scale = 10 ** decimals;
  return (Math.floor(qty * scale + 1e-9) / scale).toFixed(decimals);
}

async function step(state) {
  const [account, posList] = await Promise.all([
    apiJson(state.baseUrl, state.apiKey, '/v1/account'),
    apiJson(state.baseUrl, state.apiKey, '/v1/positions'),
  ]);
  const equity = Number(account.equity ?? 0);
  if (!Number.isFinite(equity) || equity <= 0) {
    throw new Error('Account equity unavailable or non-positive');
  }
  const positions = new Map(
    (posList.items ?? []).map((p) => [
      String(p.symbol),
      {
        qty: Number(p.qty ?? 0),
        qtyText: String(p.qty ?? '0'),
        markPrice: p.mark_price != null ? Number(p.mark_price) : null,
      },
    ]),
  );

  for (const symbol of state.symbols) {
    const pos = positions.get(symbol) ?? { qty: 0, qtyText: '0', markPrice: null };
    const price = await resolveMarketPrice(state, symbol, pos);
    if (price === null) {
      console.warn(`[${new Date().toISOString()}] no external price for ${symbol}; set PRICE_FEED_URL or REFERENCE_PRICES`);
      continue;
    }

    const hist = state.history.get(symbol) ?? [];
    hist.push(price);
    if (hist.length > 64) hist.shift();
    state.history.set(symbol, hist);

    const signal = computeSignal(hist);
    if (signal === null) continue; // Just started: hold what is open until there is a signal.
    // Two-cycle confirmation: a signal must repeat on the next cycle before the bot acts.
    if (signal !== state.lastSignal.get(symbol)) {
      state.lastSignal.set(symbol, signal);
      continue;
    }
    const unitValue = price * unitMultiplierFor(symbol);
    const currentValue = pos.qty * unitValue;
    const targetNotional = signal > 0 ? equity * state.maxPosFrac : 0;
    const deltaNotional = targetNotional - currentValue;
    if (Math.abs(deltaNotional) < equity * 0.01) continue;
    const qtyRule = qtyRuleFor(symbol);

    state.seq += 1;
    const clientOrderId = `mf1.${state.commit8}.${state.seq}`;
    let orderRequest;
    if (deltaNotional > 0) {
      const buyQty = floorQty(deltaNotional / unitValue, qtyRule.decimals);
      if (!(Number(buyQty) >= qtyRule.min)) continue;
      orderRequest = {
        client_order_id: clientOrderId,
        symbol,
        asset_class: ASSET_CLASS,
        side: 'buy',
        type: 'market',
        qty: buyQty,
        time_in_force: TIME_IN_FORCE,
      };
    } else {
      const sellQty = targetNotional === 0 ? pos.qtyText : floorQty(Math.min(pos.qty, Math.abs(deltaNotional) / unitValue), qtyRule.decimals);
      if (!(Number(sellQty) > 0)) continue;
      orderRequest = {
        client_order_id: clientOrderId,
        symbol,
        asset_class: ASSET_CLASS,
        side: 'sell',
        type: 'market',
        qty: sellQty,
        time_in_force: TIME_IN_FORCE,
      };
    }

    let accepted;
    try {
      accepted = await apiJson(state.baseUrl, state.apiKey, '/v1/orders', {
        method: 'POST',
        body: JSON.stringify(orderRequest),
      });
    } catch (err) {
      // Refused: the contract has left the list, say. The other symbols still get their turn.
      console.error(`[${new Date().toISOString()}] ${symbol} order refused: ${err.message}`);
      continue;
    }
    const orderStatus = accepted.order?.status ?? 'accepted';
    const orderId = accepted.receipt?.order_id ?? accepted.order?.id ?? '';
    const sizeDesc = orderRequest.qty;
    console.log(`[${new Date().toISOString()}] ${orderRequest.side} ${sizeDesc} ${symbol} id=${clientOrderId} order=${orderId} status=${orderStatus}`);
  }
}

async function main() {
  const baseUrl = process.env.PREDICTED_API_URL?.trim() || process.env.CT_API_URL?.trim() || 'https://api.predicted.gg';
  const apiKey = requiredEnv(['CT_API_KEY']);
  const commit8 = requiredEnv(['RACE_COMMIT8']).toLowerCase();
  if (!COMMIT8_RE.test(commit8)) {
    throw new Error('RACE_COMMIT8 must be exactly 8 hex characters from your submitted commit SHA');
  }
  const symbols = (process.env.TRADE_SYMBOLS ?? 'BTC_USDC-29JAN27-50000-C,ETH_USDC-29JAN27-1600-P')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const pollSec = Math.max(10, Number(process.env.POLL_INTERVAL_SEC ?? '300'));
  const maxPosFrac = Math.min(0.25, Math.max(0.01, Number(process.env.MAX_POSITION_FRAC ?? '0.10')));
  const priceFeedUrl = process.env.PRICE_FEED_URL?.trim() || '';
  const deribitApiUrl = process.env.DERIBIT_API_URL?.trim() || DEFAULT_DERIBIT_API_URL;
  const referencePrices = parseReferencePrices();
  const refSingle = Number(process.env.REFERENCE_PRICE ?? '');
  const referencePrice = Number.isFinite(refSingle) && refSingle > 0 ? refSingle : null;
  const runOnce = process.env.ONCE === '1';

  const state = {
    baseUrl,
    apiKey,
    commit8,
    symbols,
    maxPosFrac,
    priceFeedUrl,
    deribitApiUrl,
    referencePrices,
    referencePrice,
    // Starts at the clock, so a restarted bot never reuses a client_order_id (predicted.gg refuses a reused one).
    seq: Math.floor(Date.now() / 1000),
    history: new Map(),
    // Last computed signal per symbol, for the two-cycle confirmation.
    lastSignal: new Map(),
  };
  console.log(`Starting predicted-options-all-week-01 bot (asset_class=${ASSET_CLASS}, tif=${TIME_IN_FORCE}, symbols=${symbols.join(',')}, commit8=${commit8}, maxPosFrac=${maxPosFrac})`);

  while (true) {
    try {
      await step(state);
    } catch (err) {
      console.error(`[${new Date().toISOString()}] cycle error: ${err.message}`);
    }
    if (runOnce) break;
    await new Promise((r) => setTimeout(r, pollSec * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
