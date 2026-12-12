import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { claimPorts, freePorts, lockDir } from '../cases/portClaim.js';

test('unit tests claim ports in a folder of their own, pick free ports away from real runs, and cannot listen on a real port', async () => {
  assert.ok(process.env.LYNKEUS_LOCK_DIR, 'the test script loads isolate.ts');
  assert.notEqual(path.resolve(lockDir()), path.resolve(os.tmpdir()));
  const claim = claimPorts([8123]);
  assert.ok('release' in claim, JSON.stringify(claim));
  assert.ok(fs.existsSync(path.join(lockDir(), 'lynkeus-port-8123.pid')));
  assert.ok(
    !fs.existsSync(path.join(os.tmpdir(), 'lynkeus-port-8123.pid')) ||
      fs.readFileSync(path.join(os.tmpdir(), 'lynkeus-port-8123.pid'), 'utf8').trim() !== String(process.pid),
  );
  claim.release();
  const [port] = await freePorts(1, 8123);
  assert.ok(port! >= Number(process.env.LYNKEUS_PICK_PORTS_FROM), String(port));
  for (const real of [8123, 8765, 8081]) assert.throws(() => net.createServer().listen(real, '127.0.0.1'), /a unit test listened on port/);
});
