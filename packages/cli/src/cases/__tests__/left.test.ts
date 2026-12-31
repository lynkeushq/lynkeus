import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { NOTHING_LEFT, noteRunEnd, pickLeft } from '../left.js';

const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lk-left-'));
const cases = (...ids: string[]) => ids.map((id) => ({ id }));
const all = new Set(['a', 'b', 'c', 'd']);
const stopped = (dir: string, asked: string[], ran: string[], left: string[]) =>
  noteRunEnd(dir, { ran: cases(...ran), left: cases(...left), asked, resumed: false });

test('the one stopped run is finished, and said; then nothing is left', () => {
  const dir = root();
  assert.deepEqual(pickLeft(dir, all, false), { none: NOTHING_LEFT });
  stopped(dir, [], ['a'], ['b', 'c']);
  const picked = pickLeft(dir, all, false);
  assert.ok('left' in picked);
  assert.deepEqual(picked.left, cases('b', 'c'));
  assert.match(picked.note, /^--left: the run stopped at \d\d:\d\d \(every case\) left b, c$/);
  // Stopped again part way, what is still left stays in the same entry.
  noteRunEnd(dir, { ran: cases('b'), left: cases('c'), asked: [], resumed: true });
  const rest = pickLeft(dir, all, false);
  assert.deepEqual('left' in rest && rest.left, cases('c'));
  noteRunEnd(dir, { ran: cases('c'), left: [], asked: [], resumed: true });
  assert.deepEqual(pickLeft(dir, all, false), { none: NOTHING_LEFT });
});

test("two agents' stopped runs: neither is taken until the cases are named", () => {
  const dir = root();
  stopped(dir, ['cases/pay'], [], ['a']);
  stopped(dir, ['cases/home'], [], ['c']);
  const picked = pickLeft(dir, all, false);
  assert.ok('refused' in picked);
  assert.match(picked.refused, /2 stopped runs left cases, so nothing was run/);
  assert.match(picked.refused, /asked for cases\/pay\) left a\n.*asked for cases\/home\) left c$/);
  const mine = pickLeft(dir, new Set(['c', 'd']), true);
  assert.deepEqual('left' in mine && mine.left, cases('c'));
  // Finished, it leaves the other's alone.
  noteRunEnd(dir, { ran: cases('c'), left: [], asked: ['cases/home'], resumed: true });
  const other = pickLeft(dir, all, false);
  assert.deepEqual('left' in other && other.left, cases('a'));
});

test('a run another live process stopped is not taken; one whose process is gone is', async () => {
  const dir = root();
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  stopped(dir, [], [], ['a']);
  const file = path.join(dir, '.lynkeus', 'last-run.left.json');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(`"pid":${process.pid}`, `"pid":${other.pid}`));
  const live = pickLeft(dir, all, false);
  assert.ok('refused' in live);
  assert.match(live.refused, /belongs to another Lynkeus process still running/);
  await new Promise((resolve) => {
    other.once('exit', resolve);
    other.kill();
  });
  assert.ok('left' in pickLeft(dir, all, false));
});

test('the same suite stopped twice is one run to finish, and a pass elsewhere clears only its own target', () => {
  const dir = root();
  stopped(dir, [], ['a'], ['b', 'c', 'd']);
  stopped(dir, [], ['a', 'b'], ['c', 'd']);
  const picked = pickLeft(dir, all, false);
  assert.deepEqual('left' in picked && picked.left, cases('c', 'd'));
  const two = root();
  const on = (target: string) => [{ id: 'a', target }];
  noteRunEnd(two, { ran: [], left: [...on('fastsim:ios'), ...on('headless')], asked: [], resumed: false });
  noteRunEnd(two, { ran: on('headless'), left: [], asked: [], resumed: false });
  const rest = pickLeft(two, all, false);
  assert.deepEqual('left' in rest && rest.left, on('fastsim:ios'));
});

test('what an earlier Lynkeus kept, one list of cases, is still finished', () => {
  const dir = root();
  fs.mkdirSync(path.join(dir, '.lynkeus'));
  fs.writeFileSync(path.join(dir, '.lynkeus', 'last-run.left.json'), JSON.stringify([{ id: 'b', target: 'headless' }]));
  const picked = pickLeft(dir, all, false);
  assert.deepEqual('left' in picked && picked.left, [{ id: 'b', target: 'headless' }]);
});
