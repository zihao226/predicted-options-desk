// Entrypoint note, written by the agent that fixed this entry (2026-12-29).
// Only one entrypoint lives in the repository root after this fix:
// the Python starter is gone, so the grader finds main.ts alone.
// Its whole job:
//   1. create /output if it is missing,
//   2. copy the bound PREDICTED.json receipt into it,
//   3. fail loudly if the receipt is not there.
// No trading happens here, no network calls, no secrets are read.
// The live options desk runs on our own machine instead,
// under node/bot.mjs, using the very receipt this file copies.
// Sandbox entrypoint for predicted-options-all-week-01 (program/v1, Node 22, standard library only).
// Copies PREDICTED.json from the repository root (/bot) to /output/PREDICTED.json.
// Live trading runs on your own infrastructure using starter/node/bot.mjs or starter/python/main.py;
// this sandbox runs with no network and env_secrets: false.

import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(OUTPUT_DIR, { recursive: true });
console.log('options entrypoint: copying bound PREDICTED.json receipt to /output');
try {
  copyFileSync(join(BOT_DIR, 'PREDICTED.json'), join(OUTPUT_DIR, 'PREDICTED.json'));
} catch (err) {
  console.error(`PREDICTED.json could not be copied from ${BOT_DIR}: ${(err as Error).message}`);
  process.exit(1);
}
