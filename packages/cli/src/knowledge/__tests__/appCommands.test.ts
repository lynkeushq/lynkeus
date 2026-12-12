import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { calledCommands, sourceCommands, unregisteredCalls } from '../appCommands.js';

const checkout = (files: Record<string, string>) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-commands-'));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  return root;
};

test('the commands a case calls, through its macros, and those the app never registers', () => {
  const steps = [
    { verb: 'app.signIn', value: null },
    { verb: 'app.call', value: { command: 'storage', params: { clear: true } } },
    { verb: 'app.call', value: { command: '{{which}}' } },
  ];
  const called = calledCommands(steps, { 'app.signIn': [{ 'app.call': { command: 'seedUser' } }, { 'app.call': { command: 'webview' } }] });
  assert.deepEqual(called, ['seedUser', 'webview', 'storage']);
  const root = checkout({ 'src/qa.ts': "import { qa } from 'lynkeus-agent'\nqa.register('seedUser', async () => ({}))\n" });
  try {
    const source = sourceCommands(root);
    assert.deepEqual([...source.names], ['seedUser']);
    assert.equal(
      unregisteredCalls(called, source),
      'the app registers no command storage (its source registers seedUser, with qa.register from lynkeus-agent): register it in the app, or drop the step',
    );
    // What the attached app said it has counts too (a library that registers it).
    assert.equal(unregisteredCalls(called, source, ['storage']), undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a source that registers a command by a computed name, or no checkout, says nothing', () => {
  const root = checkout({ 'src/qa.ts': "for (const [name, fn] of Object.entries(commands)) qa.register(name, fn)\nqa.register('a', f)\n" });
  try {
    assert.equal(sourceCommands(root).conclusive, false);
    assert.equal(unregisteredCalls(['storage'], sourceCommands(root)), undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  assert.equal(sourceCommands(os.tmpdir()).conclusive, false);
  const none = checkout({ 'src/app.ts': 'export const x = 1\n' });
  try {
    assert.deepEqual(sourceCommands(none), { names: new Set(), conclusive: true });
    assert.match(unregisteredCalls(['storage'], sourceCommands(none)) ?? '', /registers none/);
  } finally {
    fs.rmSync(none, { recursive: true, force: true });
  }
});

test('a call behind an on, in a case or a macro block, is not required before the case runs', () => {
  const steps = [
    { verb: 'app.login', value: null },
    { verb: 'app.call', value: 'reset', on: 'fastsim' },
  ];
  const macros = {
    'app.login': [{ on: 'has:session', do: [{ 'app.call': { command: 'session' } }] }, { 'app.call': { command: 'seedUser' } }],
  };
  assert.deepEqual(calledCommands(steps, macros), ['seedUser']);
});
