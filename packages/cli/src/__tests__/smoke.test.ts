import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { smoke } from '../commands/smoke.js';
import type { Device } from '../device/driver.js';

test('a phone’s smoke picture is taken once the screen stops moving', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-smoke-'));
  // Mid-push twice, then the screen at rest.
  const pictures = ['previous', 'half', 'about', 'about'];
  const device = {
    server: { connected: true, hello: { platform: 'ios', native: true, commands: [] } },
    requests: async () => ({ requests: [] }),
    navigate: async () => undefined,
    idle: async () => ({ idle: true }),
    screen: async () => ({ route: 'About', path: ['About'], elements: [], window: { w: 390, h: 844 } }),
    screenshot: async (file: string) => fs.writeFileSync(file, pictures.shift() ?? 'about'),
  } as unknown as Device;
  const results = await smoke({ device, graph: { screens: { About: {} } } as never, appRoot: outDir, outDir, routeParams: [], screenshots: true });
  assert.equal(fs.readFileSync(results[0]!.screenshot!, 'utf8'), 'about');
});
