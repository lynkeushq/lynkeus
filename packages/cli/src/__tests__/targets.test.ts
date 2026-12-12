import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Element, Screen } from 'lynkeus-protocol';

import { androidAllowed, parseAdbDevices } from '../device/devices.js';
import { describeScreen } from '../device/driver.js';
import { bareWordNote, expectedOf, isRoute, parseTarget, partMatchNote, routeOf, scopedTarget } from '../targets.js';

test('a #-prefixed string is a testId', () => {
  assert.deepEqual(parseTarget('#next-button'), { testId: 'next-button' });
});
test('an x,y pair is a point', () => {
  assert.deepEqual(parseTarget('100,200'), { x: 100, y: 200 });
});
test('a bare integer is an index', () => {
  assert.deepEqual(parseTarget('12'), { i: 12 });
});
test('anything else is text', () => {
  assert.deepEqual(parseTarget('Some label'), { text: 'Some label' });
});
test('a text in quotes is that text, whatever it looks like', () => {
  assert.deepEqual(parseTarget('"Next"'), { text: 'Next' });
  assert.deepEqual(parseTarget("'12'"), { text: '12' });
  assert.deepEqual(parseTarget('"#tag"[1]'), { text: '#tag', nth: 1 });
  assert.equal(isRoute('"Next"'), false);
});
test('quotes that do not wrap the whole text stay in it', () => {
  assert.deepEqual(parseTarget('"Yes" or "No"'), { text: '"Yes" or "No"' });
});
test('a testId that contains a comma is still a testId, not a point', () => {
  assert.deepEqual(parseTarget('#a,b'), { testId: 'a,b' });
});

test('describeScreen prints the value a QR image carries', () => {
  const screen = {
    route: 'X',
    path: ['X'],
    commit: 1,
    busy: false,
    window: { w: 390, h: 844 },
    costMs: 1,
    elements: [{ i: 0, kind: 'image', frame: { x: 0, y: 0, w: 168, h: 169 }, enabled: true, depth: 0, accessibilityLabel: 'qr', value: 'QR-TEST-0001' }],
  } as unknown as Screen;
  assert.match(describeScreen(screen), /image .*value="QR-TEST-0001"/);
});
test('describeScreen lists a view with a testID and leaves plain layout out', () => {
  const screen = {
    route: 'X',
    path: ['X'],
    commit: 1,
    busy: false,
    window: { w: 390, h: 844 },
    costMs: 1,
    elements: [
      { i: 0, kind: 'view', frame: { x: 0, y: 0, w: 390, h: 844 }, enabled: true, depth: 0 },
      { i: 1, kind: 'view', frame: { x: 0, y: 0, w: 390, h: 400 }, enabled: true, depth: 1, testId: 'intro-page-advances' },
    ],
  } as unknown as Screen;
  const text = describeScreen(screen);
  assert.match(text, /view +#intro-page-advances/);
  assert.doesNotMatch(text, /^0? ?view$/m);
});
test('describeScreen leaves out what is not presented, counts it, and lists it with --all', () => {
  const el = (i: number, over: object) => ({ i, kind: 'button', frame: { x: 0, y: 0, w: 100, h: 40 }, enabled: true, depth: 0, ...over });
  const screen = {
    route: 'X',
    path: ['X'],
    commit: 7,
    busy: false,
    window: { w: 390, h: 844 },
    costMs: 3,
    elements: [
      el(0, { testId: 'tab-a', hidden: 'a11y' }),
      el(1, { testId: 'behind', hidden: 'behind-overlay' }),
      el(2, { testId: 'slide', hidden: 'inert' }),
      el(3, { testId: 'close', enabled: false }),
    ],
  } as unknown as Screen;
  const text = describeScreen(screen);
  assert.equal(text.split('\n')[0] ?? '', 'X · 2 hidden: 1 a11y, 1 behind-overlay');
  assert.doesNotMatch(text, /#tab-a|#behind/);
  assert.match(text, /^button #slide ~inert$/m);
  assert.match(text, /^button #close !disabled$/m);
  assert.match(describeScreen(screen, { all: true }), /#behind ~behind-overlay/);
  assert.match(describeScreen(screen, { frames: true }), /#slide ~inert @50,20$/m);
  assert.match(describeScreen(screen, { verbose: true }).split('\n')[0] ?? '', /commit=7 3ms/);
});
test("describeScreen leaves a button's icon out", () => {
  const screen = {
    route: 'X',
    path: ['X'],
    commit: 1,
    busy: false,
    window: { w: 390, h: 844 },
    costMs: 1,
    elements: [
      { i: 0, kind: 'button', frame: { x: 0, y: 0, w: 100, h: 40 }, enabled: true, depth: 0, testId: 'open' },
      { i: 1, kind: 'view', frame: { x: 0, y: 0, w: 20, h: 20 }, enabled: true, depth: 1, testId: 'SvgArrow', parent: 0 },
      { i: 2, kind: 'view', frame: { x: 0, y: 50, w: 20, h: 20 }, enabled: true, depth: 0, testId: 'page-marker' },
    ],
  } as unknown as Screen;
  assert.doesNotMatch(describeScreen(screen), /SvgArrow/);
  assert.match(describeScreen(screen), /#page-marker/);
  assert.match(describeScreen(screen, { all: true }), /SvgArrow/);
});
test('describeScreen gives an index only to what cannot be named apart', () => {
  const el = (i: number, over: object) => ({ i, kind: 'button', frame: { x: 0, y: 0, w: 100, h: 40 }, enabled: true, depth: 0, ...over });
  const screen = {
    route: 'X',
    path: ['X'],
    commit: 1,
    busy: false,
    window: { w: 390, h: 844 },
    costMs: 1,
    elements: [
      el(0, { testId: 'save' }),
      el(1, { testId: 'like' }),
      el(2, { testId: 'like' }),
      el(3, { kind: 'text', text: 'Hello' }),
      el(4, { kind: 'view', testId: 'marker', accessibilityLabel: 'marker' }),
      el(5, {}),
    ],
  } as unknown as Screen;
  assert.deepEqual(describeScreen(screen).split('\n').slice(1), [
    'button #save',
    '1 button #like',
    '2 button #like',
    'text "Hello"',
    'view #marker',
    '5 button',
  ]);
});
test('a [n] suffix picks the nth match of a testId or text', () => {
  assert.deepEqual(parseTarget('#field[2]'), { testId: 'field', nth: 2 });
  assert.deepEqual(parseTarget('Ciudad[0]'), { text: 'Ciudad', nth: 0 });
});
test('--in and --nth narrow a target', () => {
  assert.deepEqual(scopedTarget('#like-message-button', { in: 'hi from Ana' }), { testId: 'like-message-button', within: { text: 'hi from Ana' } });
  assert.deepEqual(scopedTarget('#like-message-button', { in: '#feed', nth: 2 }), { testId: 'like-message-button', within: { testId: 'feed' }, nth: 2 });
  assert.deepEqual(scopedTarget('100,200', { in: '#feed' }), { x: 100, y: 200 });
});

test('a capitalised word is a route, and route: marks one a router names after a file', () => {
  assert.equal(isRoute('Home.Main'), true);
  assert.equal(isRoute('index'), false);
  assert.equal(isRoute('route:index'), true);
  assert.equal(routeOf('route:(tabs)/settings'), '(tabs)/settings');
  assert.equal(routeOf('Home.Main'), 'Home.Main');
  assert.deepEqual(expectedOf('route:index'), { route: 'index' });
  assert.deepEqual(expectedOf('index'), { text: 'index' });
});

test('adb devices: only what is ready counts, an emulator by its serial', () => {
  const listed = parseAdbDevices('List of devices attached\nemulator-5554\tdevice\nR58M12ABCDE\tunauthorized\n0A1B2C3D\tdevice\n\n');
  assert.deepEqual(
    listed.map((d) => [d.id, d.type, d.platform]),
    [
      ['emulator-5554', 'emulator', 'android'],
      ['0A1B2C3D', 'physical', 'android'],
    ],
  );
  assert.deepEqual(parseAdbDevices('List of devices attached\n\n'), []);
});

test('a bare word that is no known route but a text on screen says it was read as a route, and how to mean the text', () => {
  const known = new Set(['DemoShowroom', 'Login']);
  assert.match(
    bareWordNote('Card', ['Components', 'Card', 'Toggle'], known) ?? '',
    /^Card was read as a route .* no route Card that Lynkeus knows of; "Card" is a text on screen: quote it \('"Card"'\)/,
  );
  assert.match(bareWordNote('Cards', ['Card'], known) ?? '', /the closest text on screen is "Card"/);
  assert.match(bareWordNote('Card', ['card'], new Set()) ?? '', /knows no routes of this app/);
  assert.equal(bareWordNote('Login', ['Login'], known), undefined);
  assert.equal(bareWordNote('route:Card', ['Card'], known), undefined);
  assert.equal(bareWordNote('"Card"', ['Card'], known), undefined);
  assert.equal(bareWordNote('Settings', ['Profile'], known), undefined);
});

test('a text target that matched part of a label names the element pressed', () => {
  const toggle = {
    i: 3,
    kind: 'button',
    text: 'Only Show Favorites',
    testId: 'fav-toggle',
    enabled: true,
    depth: 1,
    frame: { x: 0, y: 0, w: 1, h: 1 },
  } as Element;
  assert.equal(partMatchNote({ text: 'Favorite' }, toggle), '"Favorite" matched only part of "Only Show Favorites" (button #fav-toggle)');
  assert.equal(partMatchNote({ text: 'only show favorites' }, toggle), undefined);
  assert.equal(partMatchNote({ testId: 'fav-toggle' }, toggle), undefined);
  assert.equal(partMatchNote({ text: 'Favorite' }, undefined), undefined);
});

test('Lynkeus changes nothing on a phone on adb nobody asked it to use: only the one named, else the emulators', () => {
  // status ran `adb reverse tcp:8123` on a person's phone that happened to be attached over adb.
  const devices = parseAdbDevices('List of devices attached\nemulator-5554\tdevice\nR58M12ABCDE\tdevice\n\n');
  assert.deepEqual(
    androidAllowed(devices).map((d) => d.id),
    ['emulator-5554'],
  );
  assert.deepEqual(
    androidAllowed(devices, 'R58M12ABCDE').map((d) => d.id),
    ['R58M12ABCDE'],
  );
  // A simulator's name asked for (both platforms driven) is not an Android device: the emulators stay the default.
  assert.deepEqual(
    androidAllowed(devices, 'iPhone 17 Pro').map((d) => d.id),
    ['emulator-5554'],
  );
  assert.deepEqual(androidAllowed(parseAdbDevices('List of devices attached\nR58M12ABCDE\tdevice\n\n')), []);
});
