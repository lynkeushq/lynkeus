import assert from 'node:assert/strict';
import { test } from 'node:test';

import { caseClock, caseLaunch, caseLocale, clockInstant, fillLaunch, ignoredByHost, launchEnv, recordLaunch, resolveLaunch } from '../launch.js';

test('flags win over the config, the config over the environment', () => {
  const launch = resolveLaunch(
    { seed: 'flag' },
    { launch: { seed: 'config', locale: 'de-DE', timeZone: 'Europe/Berlin' } },
    { LYNKEUS_SEED: 'env', LYNKEUS_LOCALE: 'fr-FR', LYNKEUS_TIME_ZONE: 'UTC', LYNKEUS_EPOCH: '1772355600000' },
  );
  assert.deepEqual(launch, { seed: 'flag', locale: 'de-DE', timeZone: 'Europe/Berlin', epoch: '2026-03-01T09:00:00.000Z' });
});

test('a run that asks for nothing launches with nothing', () => {
  assert.deepEqual(resolveLaunch({}, {}, {}), {});
  assert.equal(recordLaunch({}, true), undefined);
});

test('a value that cannot be used stops the run with what to write instead', () => {
  assert.match(resolveLaunch({ 'time-zone': 'Mars/Base' }, {}, {}) as string, /not an IANA time zone/);
  assert.match(resolveLaunch({ locale: 'es_AR' }, {}, {}) as string, /not a language tag/);
  assert.match(resolveLaunch({ epoch: 'tomorrow' }, {}, {}) as string, /not an instant/);
});

test('a host the run starts gets every fact, in the environment and in the command', () => {
  const launch = { seed: '7', locale: 'es-AR', timeZone: 'America/Argentina/Buenos_Aires', epoch: '2026-03-01T09:00:00.000Z' };
  assert.deepEqual(launchEnv(launch), {
    LYNKEUS_SEED: '7',
    LYNKEUS_LOCALE: 'es-AR',
    LYNKEUS_TIME_ZONE: 'America/Argentina/Buenos_Aires',
    TZ: 'America/Argentina/Buenos_Aires',
    LYNKEUS_EPOCH: '2026-03-01T09:00:00.000Z',
  });
  assert.equal(
    fillLaunch('fastsim --locale {locale} --timezone {time-zone} --epoch {epoch} --seed {seed}', launch),
    'fastsim --locale es-AR --timezone America/Argentina/Buenos_Aires --epoch 2026-03-01T09:00:00.000Z --seed 7',
  );
  assert.equal(recordLaunch(launch, true), launch);
});

test('an attached app keeps its own random values, locale, time zone and clock, and the manifest says so', () => {
  const launch = { seed: '7', locale: 'es-AR', epoch: '2026-03-01T09:00:00.000Z' };
  assert.deepEqual(recordLaunch(launch, false), { ...launch, unsupported: ['seed', 'locale', 'epoch'] });
  assert.deepEqual(recordLaunch({ seed: '7' }, false), { seed: '7', unsupported: ['seed'] });
});

test('a host started for a case draws its own values, the same on every run', () => {
  const launch = { seed: '7', locale: 'es-AR' };
  assert.deepEqual(caseLaunch(launch, 'sign-up'), { seed: '7:sign-up', locale: 'es-AR' });
  assert.equal(caseLaunch(launch, 'sign-up', 2)?.seed, '7:sign-up:2');
  assert.notEqual(caseLaunch(launch, 'sign-up')?.seed, caseLaunch(launch, 'onboarding')?.seed);
  assert.deepEqual(caseLaunch({ locale: 'es-AR' }, 'sign-up'), { locale: 'es-AR' });
  assert.equal(caseLaunch(undefined, 'sign-up'), undefined);
});

test('a FastSim host that does not apply the locale has it listed as unsupported, until its kit says launch-locale', () => {
  const launch = { locale: 'es-AR', timeZone: 'America/Argentina/Buenos_Aires', seed: 's' };
  // The app on FastSim still read "Log In" while run.json claimed es-AR.
  assert.deepEqual(ignoredByHost(true, []), ['locale']);
  assert.deepEqual(recordLaunch(launch, true, ignoredByHost(true, ['host-token']))?.unsupported, ['locale']);
  assert.deepEqual(ignoredByHost(true, ['launch-locale']), []);
  assert.equal(recordLaunch(launch, true, ignoredByHost(true, ['launch-locale'])), launch);
  // Headless applies it; a run with no locale lists nothing.
  assert.equal(recordLaunch(launch, true, ignoredByHost(false, [])), launch);
  assert.equal(recordLaunch({ seed: 's' }, true, ['locale'])?.unsupported, undefined);
});

test("a case's own clock: a time of day on today's date in its offset, or an instant; the run's other facts stay", () => {
  const now = Date.parse('2026-12-09T04:30:00Z');
  assert.equal(clockInstant({ time: '12:00' }, now), '2026-12-09T12:00:00.000Z');
  assert.equal(clockInstant({ time: '12:00:30Z' }, now), '2026-12-09T12:00:30.000Z');
  assert.equal(clockInstant({ time: '12:00-03:00' }, now), '2026-12-09T15:00:00.000Z');
  // At 02:00 UTC it is still the 8th at UTC-3: noon there is the 8th's.
  assert.equal(clockInstant({ time: '12:00-03:00' }, Date.parse('2026-12-09T02:00:00Z')), '2026-12-08T15:00:00.000Z');
  assert.equal(clockInstant({ time: '09:15+0530' }, now), '2026-12-09T03:45:00.000Z');
  assert.equal(clockInstant({ epoch: '2026-03-01T09:00:00.000Z' }, now), '2026-03-01T09:00:00.000Z');

  const run = { seed: 's', locale: 'es-AR', epoch: '2026-01-01T00:00:00.000Z' };
  assert.deepEqual(caseLaunch(run, 'withdraw', 1, { clock: { time: '12:00' } }, now), {
    seed: 's:withdraw',
    locale: 'es-AR',
    epoch: '2026-12-09T12:00:00.000Z',
  });
  assert.deepEqual(caseLaunch(undefined, 'withdraw', 2, { clock: { time: '12:00' } }, now), { epoch: '2026-12-09T12:00:00.000Z' });
  assert.deepEqual(caseLaunch(run, 'other', 1, undefined, now), { ...run, seed: 's:other' });
});

test("a case's launch is read from its frontmatter, and what it cannot be is said with the form to write", () => {
  assert.equal(caseClock({}), undefined);
  assert.deepEqual(caseClock({ launch: { time: ' 12:00 ' } }), { time: '12:00' });
  assert.deepEqual(caseClock({ launch: { epoch: '2026-03-01T09:00:00Z' } }), { epoch: '2026-03-01T09:00:00.000Z' });
  assert.deepEqual(caseClock({ launch: { epoch: new Date('2026-03-01T09:00:00Z') } }), { epoch: '2026-03-01T09:00:00.000Z' });
  assert.match(caseClock({ launch: { time: 720 } }, 'w.md') as string, /^w\.md: launch\.time is a number \(720\): quote it, time: "12:00"/);
  assert.match(caseClock({ launch: { time: '25:00' } }) as string, /not a time of day/);
  assert.match(caseClock({ launch: { epoch: 'tomorrow' } }) as string, /not an instant/);
  assert.match(caseClock({ launch: { time: '12:00', epoch: '2026-03-01T09:00:00Z' } }) as string, /epoch or time, not both/);
  assert.match(caseClock({ launch: { seed: 'x' } }) as string, /launch has no seed: a case sets only its clock .* hold for the whole run/);
  assert.equal(caseClock({ launch: { locale: 'de-DE' } }), undefined);
  assert.deepEqual(caseClock({ launch: { locale: 'de-DE', time: '12:00' } }), { time: '12:00' });
  assert.match(caseClock({ launch: '12:00' }) as string, /launch is an object/);
});

test("a case's own language wins over the run's, and leaves the other facts alone", () => {
  assert.deepEqual(caseLocale({}), {});
  assert.deepEqual(caseLocale({ launch: { time: '12:00' } }), {});
  assert.deepEqual(caseLocale({ launch: { locale: 'es-ar' } }), { locale: 'es-AR' });
  for (const locale of ['', 7, 'not a tag', null])
    assert.match(caseLocale({ launch: { locale } }, 'w.md').problem!, /^w\.md: launch\.locale .* is not a language tag/);
  const run = { locale: 'en-US', timeZone: 'UTC' };
  assert.deepEqual(caseLaunch(run, 'a', 1, { locale: 'es-AR' }), { locale: 'es-AR', timeZone: 'UTC' });
  assert.deepEqual(caseLaunch(run, 'a', 1, {}), run);
  assert.deepEqual(caseLaunch(undefined, 'a', 1, { locale: 'es-AR' }), { locale: 'es-AR' });
});
