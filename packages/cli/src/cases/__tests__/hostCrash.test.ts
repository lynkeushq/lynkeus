import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { hostHintsNote } from '../../commands/cases.js';
import { hostNativeHints } from '../hostCrash.js';

const CONSTANTS =
  '[FastSim: CameraDevices.getConstants() (or StatusBarManager.setStyle()) answered nothing, as no stand-in serves CameraDevices: give its values in lynkeus.config.json\'s cases.nativeMocks, e.g. "CameraDevices.<name>": { "value": ... }]';
const CALL =
  '[FastSim: ConfigModule.getConfig() answered nothing, as no stand-in serves ConfigModule: give what it returns in lynkeus.config.json\'s cases.nativeMocks, e.g. "ConfigModule.getConfig": { "result": ..., "sync": true } (without "sync" when it returns a Promise)]';

test('every native call a host log says it answered nothing for is read from the mark on, once each', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-host-hints-'));
  const log = path.join(dir, '7001.err');
  fs.writeFileSync(log, `[js] booting\n${CALL}\n`);
  const mark = fs.statSync(log).size;
  fs.appendFileSync(log, `${CONSTANTS}\n[js] { [TypeError: Cannot read property 'filter' of undefined] ${CONSTANTS} }\n`);
  const hints = hostNativeHints(log, mark);
  assert.equal(hints.length, 1);
  assert.match(hints[0]!, /^CameraDevices\.getConstants\(\) .*answered nothing.*cases\.nativeMocks/);
  assert.equal(hostNativeHints(log).length, 2);
  assert.deepEqual(hostNativeHints(path.join(dir, 'none.err')), []);
});

test('the run names every hinted call on its first line, and each hint with its cases under it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-host-hints-'));
  const log = path.join(dir, '7002.err');
  fs.writeFileSync(log, `${CALL}\n${CONSTANTS}\n`);
  const hints = hostNativeHints(log);
  const [note] = hostHintsNote([{ id: 'scan-qr', hostHints: hints }, { id: 'open-app', hostHints: hints.slice(0, 1) }, { id: 'home' }]);
  const [first, ...rest] = note!.split('\n');
  assert.match(first!, /answered nothing for ConfigModule\.getConfig\(\), CameraDevices\.getConstants\(\) \(said only in its log\)/);
  assert.equal(rest.length, 2);
  assert.match(rest[0]!, /ConfigModule\.getConfig.*\(scan-qr, open-app\)$/);
  assert.deepEqual(hostHintsNote([{ id: 'home' }]), []);
});
