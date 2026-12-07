import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { hostHintsNote, nativeRequestsNote } from '../../commands/cases.js';
import { describeKept } from '../../runtime.js';
import { describeNativeValues } from '../nativeValues.js';
import { hostNativeHints, nativeRequestHints } from '../hostCrash.js';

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

test('a request header a FastSim host says carries a native value it does not know is said once per header, with its nativeMocks entry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-native-request-'));
  const log = path.join(dir, 'host.err');
  const line = (url: string) =>
    `[native-values] a request to ${url} sends X-BundleVersion: undefined, most likely a native constant FastSim does not know (it answers one as absent): AppUpdater.BUNDLE_VERSION: give the device's in lynkeus.config.json's cases.nativeMocks, e.g. "AppUpdater.BUNDLE_VERSION": { "value": ... }`;
  fs.writeFileSync(log, `${line('http://localhost:3000/api/settings')}\nother\n${line('http://localhost:3000/api/home')}\n`);
  const hints = nativeRequestHints(log);
  assert.equal(hints.length, 1);
  assert.match(
    hints[0]!,
    /^X-BundleVersion: undefined, most likely .*"AppUpdater\.BUNDLE_VERSION": \{ "value": \.\.\. \} \(in a request to http:\/\/localhost:3000\/api\/settings\)$/,
  );
  const note = nativeRequestsNote([
    { id: 'a', nativeRequests: hints },
    { id: 'b', nativeRequests: hints },
  ]);
  assert.match(note[0]!, /^⚠ X-BundleVersion carries a native value the host does not know .*cases\.nativeMocks/);
  assert.match(note[0]!, /\(a, b\)$/);
  const kept = describeKept({ at: 1, case: 'a', failed: 'x: y', nativeRequests: hints });
  assert.match(kept, /a native value the host does not know reaches what the app sends \(its log\):\n {4}X-BundleVersion: undefined/);
  // A SCREAMING_CASE constant read as undefined (FastSim from 2026.12.07) is said to reach requests; a function read stays as before.
  const told = describeNativeValues([
    { module: 'AppUpdater', property: 'BUNDLE_VERSION', platform: 'ios', host: 'fastsim', readAs: 'undefined' },
    { module: 'RNFoo', property: 'isTablet', platform: 'ios', host: 'fastsim', readAs: 'function' },
  ]).join('\n');
  assert.match(
    told,
    /AppUpdater\.BUNDLE_VERSION on ios, which Lynkeus FastSim does not know; it read as undefined, a constant: one the app sends on .* request header/,
  );
  assert.match(told, /RNFoo\.isTablet on ios, .*it read as a function and was never called/);
});
