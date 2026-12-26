/**
 * The commands an app registers with the agent (`qa.register('reset', …)`), read from its source, so a case that calls
 * one the app never registers (`app.call: { command: storage }`) fails before it runs instead of at that step.
 */
import { execFileSync } from 'node:child_process';

import { expandMacros, type Step } from '../cases/format.js';

/**
 * What Lynkeus's agent and its hosts answer on their own, on some target or other: never the app's to register. `reset`
 * is here too, as a host that remounts the app resets it without the app's command; whether a device has it is said
 * when the step runs.
 */
export const HOST_COMMANDS = new Set(
  [
    // the agent
    'events stores profile traceContext networkBodies analytics logbox logs nativeHttp netmock netpatch socketmock',
    // headless
    'notificationLaunch memory heap exit deeplink appstate clock network biometrics webview scan gallery keychain nativeMocks nativeValues',
    // FastSim and the rest a driver probes
    'alert busy record relaunch reset screenshot shared still stores profile',
  ]
    .join(' ')
    .split(' '),
);

const REGISTER = /\bregister\(\s*(['"`])([A-Za-z][\w.-]*)\1/g;
// A registration whose name is not written out (`qa.register(name, fn)` in a loop): the source then cannot say.
const COMPUTED = /\bqa\.register\(\s*(?!['"`])/;

export type SourceCommands = { names: Set<string>; conclusive: boolean };

/**
 * The command names the app's tracked source registers: `conclusive` is false when one is computed (`qa.register(name,
 * fn)` in a loop or a wrapper), or outside a git checkout: nothing can be said then.
 */
export const sourceCommands = (root: string): SourceCommands => {
  let out: string;
  try {
    out = execFileSync('git', ['grep', '-h', '-I', '-F', 'register(', '--', '*.ts', '*.tsx', '*.js', '*.jsx', ':!node_modules', ':!**/__tests__/**'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 3000,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (error) {
    // 1: no line registers anything, which is an answer.
    if ((error as { status?: number }).status === 1) return { names: new Set(), conclusive: true };
    return { names: new Set(), conclusive: false };
  }
  const names = new Set([...out.matchAll(REGISTER)].map((m) => m[2]!));
  return { names, conclusive: !COMPUTED.test(out) };
};

/** The command names a case's `app.call` steps give as written, its macros' included; one filled in at run time is left out. */
export const calledCommands = (steps: Step[], macros: Record<string, unknown[]> = {}): string[] => [
  ...new Set(
    expandMacros(steps, macros).flatMap((s) => {
      // A step behind an `on` may not run on this target (`has:` exists for commands an app may lack): it fails when it runs.
      if (s.verb !== 'app.call' || s.on) return [];
      const v = s.value as { command?: unknown } | string | null;
      const name = typeof v === 'string' ? v : v && typeof v === 'object' ? v.command : undefined;
      return typeof name === 'string' && /^[A-Za-z][\w.-]*$/.test(name) ? [name] : [];
    }),
  ),
];

/**
 * Why a case cannot run: the commands it calls that neither the app's source registers nor a host answers, nor the
 * app said it has (`registered`, from its hello, when attached). Undefined when the source cannot say, or none is missing.
 */
export const unregisteredCalls = (called: string[], source: SourceCommands, registered: string[] = []): string | undefined => {
  if (!source.conclusive) return undefined;
  const missing = called.filter((n) => !source.names.has(n) && !HOST_COMMANDS.has(n) && !registered.includes(n));
  if (!missing.length) return undefined;
  const known = [...source.names].sort();
  return `the app registers no command ${missing.join(', ')} (its source registers ${known.length ? known.join(', ') : 'none'}, with qa.register from lynkeus-agent): register ${missing.length === 1 ? 'it' : 'them'} in the app, or drop the step`;
};
