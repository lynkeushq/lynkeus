import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { takeHostPlace } from '../cases/hostSlots.js';

const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-places-'));

test('runs side by side share the machine’s places: a case past them waits until one is left', async () => {
  const dir = folder();
  const first = await takeHostPlace(2, { dir });
  const second = await takeHostPlace(2, { dir });
  assert.ok(first && second);
  const waiting = takeHostPlace(2, { dir, everyMs: 5 });
  assert.equal(await Promise.race([waiting, new Promise((r) => setTimeout(r, 40, 'still waiting'))]), 'still waiting');
  second.leave();
  const third = await waiting;
  assert.ok(third && third.waitedMs >= 30, JSON.stringify(third));
  // A run that asked for more jobs than the machine has places sees places of its own past them.
  assert.ok(await takeHostPlace(3, { dir }));
});

test('a place whose process is gone is taken over, and a stopped run waits no longer', async () => {
  const dir = folder();
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  fs.writeFileSync(path.join(dir, '0'), String(gone));
  assert.ok(await takeHostPlace(1, { dir }));
  const stop = new AbortController();
  const waiting = takeHostPlace(1, { dir, signal: stop.signal, everyMs: 5 });
  stop.abort();
  assert.equal(await waiting, undefined);
});
