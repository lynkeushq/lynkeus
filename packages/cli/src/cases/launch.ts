import type { RunLaunch, RunLaunchFact } from 'lynkeus-protocol';

import type { LynkeusConfig } from '../config.js';

type Flags = Record<string, unknown>;

/**
 * The seed, locale, time zone and epoch a run launches with: the flag, else `launch` in lynkeus.config.json, else the
 * environment (`LYNKEUS_SEED` has always been one) and, for the locale, the one the config says the app speaks.
 * Returns the problem as text when a value cannot be used, so a typo stops the run before it starts.
 */
export const resolveLaunch = (flags: Flags, config: LynkeusConfig, env: NodeJS.ProcessEnv = process.env): RunLaunch | string => {
  const text = (value: unknown): string | undefined => {
    if (typeof value === 'number') return String(value);
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  };
  const launch: RunLaunch = {};
  const seed = text(flags.seed) ?? text(config.launch?.seed) ?? text(env.LYNKEUS_SEED);
  if (seed) launch.seed = seed;
  const locale = text(flags.locale) ?? text(config.launch?.locale) ?? text(env.LYNKEUS_LOCALE);
  if (locale) {
    try {
      launch.locale = Intl.getCanonicalLocales(locale)[0];
    } catch {
      return `--locale ${locale}: not a language tag (es-AR, de-DE, en-US)`;
    }
  }
  const timeZone = text(flags['time-zone']) ?? text(config.launch?.timeZone) ?? text(env.LYNKEUS_TIME_ZONE);
  if (timeZone) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone });
    } catch {
      return `--time-zone ${timeZone}: not an IANA time zone (America/Argentina/Buenos_Aires, Europe/Madrid, UTC)`;
    }
    launch.timeZone = timeZone;
  }
  const epoch = text(flags.epoch) ?? text(config.launch?.epoch) ?? text(env.LYNKEUS_EPOCH);
  if (epoch) {
    const ms = /^\d+$/.test(epoch) ? Number(epoch) : Date.parse(epoch);
    if (Number.isNaN(ms) || Number.isNaN(new Date(ms).getTime())) return `--epoch ${epoch}: not an instant (2026-03-01T09:00:00Z, or milliseconds since 1970)`;
    launch.epoch = new Date(ms).toISOString();
  }
  return launch;
};

/**
 * What a host the run starts reads at launch (`TZ` too, which Node and Hermes read from the process).
 */
export const launchEnv = (launch: RunLaunch | undefined): Record<string, string> => ({
  ...(launch?.seed ? { LYNKEUS_SEED: launch.seed } : {}),
  ...(launch?.locale ? { LYNKEUS_LOCALE: launch.locale } : {}),
  ...(launch?.timeZone ? { LYNKEUS_TIME_ZONE: launch.timeZone, TZ: launch.timeZone } : {}),
  ...(launch?.epoch ? { LYNKEUS_EPOCH: launch.epoch } : {}),
});

/**
 * A case's own clock, from `launch` in its frontmatter: `epoch`, an instant, or `time`, a time of day on the date the
 * case starts (UTC unless it carries an offset, `12:00-03:00`). The run's other launch facts hold for it as for any.
 */
export type CaseClock = { epoch: string } | { time: string };

const TIME_OF_DAY = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?$/;

/** A case's `launch` read, undefined without one, or what is wrong with it as a sentence. */
export const caseClock = (meta: Record<string, unknown>, file = 'a case'): CaseClock | string | undefined => {
  const given = meta.launch;
  if (given === undefined || given === null) return undefined;
  const form = 'launch: { time: "12:00" } (a time of day, UTC unless it says its offset, as "12:00-03:00") or launch: { epoch: "2026-03-01T12:00:00Z" }';
  if (typeof given !== 'object' || Array.isArray(given)) return `${file}: launch is an object, ${form}`;
  const keys = Object.keys(given);
  const other = keys.filter((k) => k !== 'epoch' && k !== 'time' && k !== 'locale');
  if (other.length)
    return `${file}: launch has no ${other.join(', ')}: a case sets only its clock (${form}) and its locale (launch: { locale: es-AR }); the seed and time zone hold for the whole run (launch in lynkeus.config.json, or the run's flags)`;
  const { epoch, time } = given as { epoch?: unknown; time?: unknown };
  if (epoch === undefined && time === undefined && 'locale' in given) return undefined;
  if (epoch !== undefined && time !== undefined) return `${file}: launch takes epoch or time, not both`;
  if (epoch !== undefined) {
    const raw = epoch instanceof Date ? epoch.toISOString() : typeof epoch === 'string' || typeof epoch === 'number' ? String(epoch).trim() : '';
    const ms = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw);
    if (!raw || Number.isNaN(ms)) return `${file}: launch.epoch ${JSON.stringify(epoch)} is not an instant (2026-03-01T09:00:00Z, or milliseconds since 1970)`;
    return { epoch: new Date(ms).toISOString() };
  }
  // YAML 1.1 readers turn an unquoted 12:00 into 720 (minutes): said with the quotes that keep it a time.
  if (typeof time === 'number') return `${file}: launch.time is a number (${time}): quote it, time: "12:00"`;
  if (typeof time !== 'string' || !TIME_OF_DAY.test(time.trim()))
    return `${file}: launch.time ${JSON.stringify(time)} is not a time of day: "HH:MM" or "HH:MM:SS", UTC unless it ends in an offset ("12:00-03:00", "12:00Z")`;
  return { time: time.trim() };
};

/** The language tag a case's app starts in, from `launch: { locale }` in its frontmatter; `problem` says what is wrong with one. */
export const caseLocale = (meta: Record<string, unknown>, file = 'a case'): { locale?: string; problem?: string } => {
  const given = meta.launch;
  if (typeof given !== 'object' || given === null || !('locale' in given)) return {};
  const { locale } = given as { locale?: unknown };
  try {
    if (typeof locale === 'string' && locale.trim()) return { locale: Intl.getCanonicalLocales(locale.trim())[0] };
  } catch {
    // said below, with the ones that are no text at all
  }
  return { problem: `${file}: launch.locale ${JSON.stringify(locale)} is not a language tag (es-AR, de)` };
};

/** The instant a case's clock starts at: its epoch, or its time of day on the date it is now in that time's offset. */
export const clockInstant = (clock: CaseClock, now = Date.now()): string => {
  if ('epoch' in clock) return clock.epoch;
  const [, h, m, sec, zone] = TIME_OF_DAY.exec(clock.time)!;
  const offset = !zone || zone === 'Z' ? 0 : (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2)));
  const there = new Date(now + offset * 60_000);
  const at = Date.UTC(there.getUTCFullYear(), there.getUTCMonth(), there.getUTCDate(), Number(h), Number(m), Number(sec ?? 0)) - offset * 60_000;
  return new Date(at).toISOString();
};

/** How a case's clock is said in its log and its warnings. */
export const clockSaid = (clock: CaseClock): string => ('epoch' in clock ? `launch.epoch ${clock.epoch}` : `launch.time ${clock.time}`);

/**
 * The launch facts of the host started for one attempt at one case. A host seeded with the run's seed alone would draw
 * the same values in every case, so an id the app keeps for its install (sent to the backend as the device's identity)
 * would repeat, and the backend would see every case's user on one phone; a simulator or emulator installs afresh
 * per case and draws a new one. The case's id (and the attempt, after the first) keeps each case repeatable from run
 * to run while making cases differ, as `{{random.*}}` does.
 */
export const caseLaunch = (
  launch: RunLaunch | undefined,
  caseId: string,
  attempt = 1,
  own: { clock?: CaseClock; locale?: string } = {},
  now = Date.now(),
): RunLaunch | undefined => {
  const seeded = launch?.seed ? { ...launch, seed: `${launch.seed}:${caseId}${attempt > 1 ? `:${attempt}` : ''}` } : launch;
  // A case with a clock or a language of its own starts with it; the run's hold for every other case.
  return own.clock || own.locale
    ? { ...seeded, ...(own.locale ? { locale: own.locale } : {}), ...(own.clock ? { epoch: clockInstant(own.clock, now) } : {}) }
    : seeded;
};

/** `{seed}`, `{locale}`, `{time-zone}` and `{epoch}` in a `--host-command`, empty when the run did not set them. */
export const fillLaunch = (command: string, launch: RunLaunch | undefined): string =>
  command
    .replaceAll('{seed}', launch?.seed ?? '')
    .replaceAll('{locale}', launch?.locale ?? '')
    .replaceAll('{time-zone}', launch?.timeZone ?? '')
    .replaceAll('{epoch}', launch?.epoch ?? '');

/**
 * What the manifest records. With a host the run started (`--host`, `--host-command`) every fact is passed on. An app
 * that was attached (a simulator, an emulator) keeps the Mac's time zone and clock, its own language and its own
 * `Math.random`: all four are listed as `unsupported`. The seed still makes the case's own `{{random.*}}` repeatable,
 * which the CLI draws, but nothing the app draws.
 */
export const recordLaunch = (launch: RunLaunch | undefined, startedHost: boolean, hostIgnores: RunLaunchFact[] = []): RunLaunch | undefined => {
  if (!launch || Object.keys(launch).length === 0) return undefined;
  // A host the run started passes every fact on, but one may not apply them all: a FastSim without `launch-locale`
  // leaves the app's language as it was, and the run must say so.
  const facts = startedHost ? hostIgnores : (['seed', 'locale', 'timeZone', 'epoch'] as RunLaunchFact[]);
  const unsupported = facts.filter((fact) => launch[fact] !== undefined);
  return unsupported.length ? { ...launch, unsupported } : launch;
};

const FLAG_OF: Record<RunLaunchFact, string> = { seed: 'seed', locale: 'locale', timeZone: 'time-zone', epoch: 'epoch' };

/** Whether this run's own flags set the fact, rather than lynkeus.config.json's `launch` or the environment, which are for hosts. */
export const askedByFlag = (flags: Flags, fact: RunLaunchFact): boolean => {
  const value = flags[FLAG_OF[fact]];
  return typeof value === 'number' || (typeof value === 'string' && value.trim() !== '');
};

/** The launch facts a host command passes on and its host does not apply: the locale, on a FastSim without `launch-locale`. */
export const ignoredByHost = (startsFastsim: boolean, capabilities: string[]): RunLaunchFact[] =>
  startsFastsim && !capabilities.includes('launch-locale') ? ['locale'] : [];
