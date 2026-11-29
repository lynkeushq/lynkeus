import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import { render } from '@testing-library/react-native';
import { Component, createElement, Fragment, type ReactElement, type ReactNode } from 'react';
import {
  host,
  noNavigation,
  qa,
  requestsHeld,
  requestsInFlight,
  start,
  traceRecord,
  type ClientOptions,
  type NavigationAdapter,
  type Socket,
} from 'lynkeus-agent';
import { autoWrapper } from 'lynkeus-agent/auto';
import * as wsModule from 'ws';

import { headlessBackend } from './backend.js';
import { loadYoga } from './layout.js';
import { frameNow, listenerCounts, setSettleProbe } from './mocks/controls.js';
import { NativeMockScreen } from './mocks/native.js';
import { discoveredNavigation, entryNavigation } from './navigation.js';
import { installRuntime, log, mounted, onReset, reset } from './runtime.js';
import { type Fiber, hostRoot, type ReactTestInstance } from './tree.js';

// The host test imports this package before the app's entry.
installRuntime();

export type HostOptions = Omit<ClientOptions, 'navigation' | 'backend' | 'createSocket'> & {
  /**
   * What the entry exports as `navigation`: a function that builds an adapter after render (when the app's ref
   * exists), an adapter, or a React Navigation container ref. Without one, a React Navigation container (Expo Router
   * included) is found in the rendered tree.
   */
  navigation?: unknown;
  window?: { w: number; h: number };
  /** Composites whose string `value` prop is what they draw (default /qr|barcode/i), listed as the element's value. */
  valueComponents?: RegExp;
  /** Controls whose contents move on their own, by testID: their text stops counting as a commit, so `idle` can settle. */
  live?: RegExp;
  /** Keep React.StrictMode. Off by default: production has none, and its double renders double what the host measures. */
  strictMode?: boolean;
};

const FOREVER = 2_147_483_647;

const NO_NAVIGATION =
  'no navigation: the rendered tree has no React Navigation container (Expo Router included), and the headless entry exports no `navigation` (an adapter, a function returning one, or the container ref)';
const withoutNavigation: NavigationAdapter = {
  ...noNavigation,
  navigate: () => {
    throw new Error(NO_NAVIGATION);
  },
  goBack: () => {
    throw new Error(NO_NAVIGATION);
  },
};
const FORGET_MOCK_CALLS_MS = 10_000;

/**
 * A jest.fn() keeps the arguments and result of every call, for a test to assert on. A host runs for hours and nothing
 * reads them, so they only grow: in a real app some 20 MB for each sign-in and screen, and its 4 GB heap ran out after
 * about 30 cases. Clearing them keeps every mock's implementation and its once-queue; only the record goes.
 */
// jest hands each module it runs its `jest` object as a module-scope binding, not as a global: `globalThis.jest` is
// undefined in a host, and the clearing below looked there and never ran.
declare const jest: { clearAllMocks?: () => unknown } | undefined;
/** The `jest` of the test this host runs in; undefined outside jest. */
export const hostJest = (): { clearAllMocks?: () => unknown } | undefined => (typeof jest === 'undefined' ? undefined : jest);

// A heap reading worth comparing between cases is one taken after a collection. Node exposes gc only with
// --expose-gc, which NODE_OPTIONS refuses; V8 still hands it to a new context once the flag is set.
let collector: (() => void) | undefined;
const collect = (): void => {
  const g = globalThis as { gc?: () => void };
  if (!collector && !g.gc) {
    v8.setFlagsFromString('--expose_gc');
    collector = vm.runInNewContext('gc') as () => void;
  }
  (g.gc ?? collector)?.();
};

export const forgetMockCalls = (j: { clearAllMocks?: () => unknown } | undefined, everyMs = FORGET_MOCK_CALLS_MS): (() => void) => {
  if (!j?.clearAllMocks) return () => undefined;
  const timer = setInterval(() => j.clearAllMocks?.(), everyMs);
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
};

const errorText = (error: unknown) => (error instanceof Error ? (error.stack ?? error.message) : String(error));

// What the app throws where it catches nothing reaches the trace, so `why` can name the cause.
const recordCrash = (what: string, error: unknown, where = '') => {
  const e = error instanceof Error ? error : undefined;
  const message = e?.message ?? String(error);
  log(`${what}: ${e?.stack ?? message}${where ? `\n  in${where}` : ''}`);
  traceRecord({ kind: 'crash', message: message.slice(0, 500), stack: (e?.stack ?? where).slice(0, 2000) || undefined });
};

// Without it one screen that throws unmounts the whole tree, and the driver
// reads an empty screen with no route and no clue why.
// The boundary is the root of what the host renders; its fiber is where the app's navigation container is looked for.
let mountedRoot: CrashBoundary | undefined;

class CrashBoundary extends Component<{ children?: ReactNode }, { crashed: boolean }> {
  state = { crashed: false };

  componentDidMount() {
    mountedRoot = this;
  }

  componentWillUnmount() {
    if (mountedRoot === this) mountedRoot = undefined;
  }

  static getDerivedStateFromError() {
    return { crashed: true };
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    recordCrash('render error', error, info.componentStack?.split('\n').slice(1, 4).join('\n'));
  }

  render() {
    return this.state.crashed ? null : this.props.children;
  }
}

// React Native's WebSocket is a mock under jest; the agent dials out through Node's.
// ws 8 exports the class as `WebSocket`; an older ws an app hoists over ours (6 and 7) is the class itself.
const NodeWebSocket = ((wsModule as unknown as { WebSocket?: typeof wsModule.WebSocket }).WebSocket ??
  (wsModule as unknown as { default?: typeof wsModule.WebSocket }).default ??
  wsModule) as unknown as typeof wsModule.WebSocket;

const nodeSocket = (url: string): Socket => {
  const ws = new NodeWebSocket(url);
  const socket: Socket = {
    get readyState() {
      return ws.readyState;
    },
    send: (data) => ws.send(data),
    close: () => ws.close(),
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  ws.on('open', () => {
    log(`connected to ${url}`);
    socket.onopen?.();
  });
  ws.on('message', (data) => socket.onmessage?.({ data: String(data) }));
  ws.on('close', () => socket.onclose?.());
  ws.on('error', (error) => {
    // Node tries IPv4 and IPv6 in turn and reports a driver that is not up yet as an AggregateError of refusals.
    const codes = [error, ...((error as { errors?: unknown[] }).errors ?? [])].map((e) => (e as { code?: string }).code);
    if (!codes.includes('ECONNREFUSED') && !/ECONNREFUSED/.test(String(error))) log(`socket error: ${String(error)}`);
    socket.onerror?.();
  });
  return socket;
};

// The preset binds requestAnimationFrame to the fake setTimeout current when
// it loaded, so it stays dead after useRealTimers; apps defer navigation and
// overlay dismissal to the next frame, and nothing would ever move.
const useRealFrames = () => {
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    writable: true,
    // Read at each call, so the timers the clock command can advance (installed later) carry the frames too.
    value: (callback: (time: number) => void) => setTimeout(() => callback(frameNow()), 0),
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    writable: true,
    value: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  });
};

const RENDER_LOOP = { max: 2000, windowMs: 5000 };

// An effect and a store that feed each other render without end: on a device
// a frame lets the state settle, under jest nothing does, and React's depth
// limit only trips when the updates nest. Each render logs "An update to X
// inside a test"; past a rate no real screen reaches, throw from inside the
// loop, the only place that still runs, and leave the host to `reset`. The rate
// is per component: a remount and a login re-render dozens of components a few
// hundred times each in a second or two, which is busy but ends, and a loop
// keeps one or two going.
const guardConsole = () => {
  const renders = new Map<string, number>();
  // Monotonic: `lynkeus clock` moves Date, and a window measured on it never
  // closes after a jump backwards.
  let windowStart = performance.now();
  onReset(() => {
    renders.clear();
    windowStart = performance.now();
  });
  const countRender = (message: string, formatArgs: unknown[]) => {
    const now = performance.now();
    if (now - windowStart > RENDER_LOOP.windowMs) {
      renders.clear();
      windowStart = now;
    }
    // React passes the component name as the next argument; only a pre-formatted message carries it inline.
    const component = (typeof formatArgs[0] === 'string' ? formatArgs[0] : undefined) ?? /An update to (\S+) inside a test/.exec(message)?.[1];
    const count = (renders.get(component ?? '') ?? 0) + 1;
    renders.set(component ?? '', count);
    if (count < RENDER_LOOP.max) return;
    const windowMs = Math.round(now - windowStart);
    traceRecord({ kind: 'stall', renders: count, windowMs, component });
    log(`render loop: ${count} updates${component ? ` to ${component}` : ''} in ${windowMs}ms; breaking it (the screen is dead until reset)`);
    renders.clear();
    windowStart = now;
    throw new Error(`lynkeus headless broke a render loop${component ? ` in ${component}` : ''}`);
  };
  for (const level of ['error', 'warn'] as const) {
    const original = console[level];
    console[level] = (...args: unknown[]) => {
      const message = args.map((a) => (a instanceof Error ? (a.stack ?? a.message) : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
      if (level === 'error' && message.includes('inside a test was not wrapped in act')) {
        countRender(message, args.slice(1));
        return; // one line per render is what filled a log to 900 MB
      }
      log(`console.${level}: ${message.slice(0, 2000)}`);
      original(...args);
    };
  }
};

const reportCrashes = (g: { reportError?: (error: unknown) => void }) => {
  process.on('unhandledRejection', (reason) => recordCrash('unhandled rejection', reason));
  process.on('uncaughtException', (error) => recordCrash('uncaught exception', error));
  const reported = g.reportError;
  g.reportError = (error: unknown) => {
    recordCrash('uncaught render error', error);
    reported?.(error);
  };
};

const startHost = async (make: () => ReactElement, options: HostOptions) => {
  host.claim();
  log('rendering the app');
  let rendered = await render(make());
  mounted();
  let resets = 0;
  // Between the unmount and the next render the old renderer throws on every read; what idle and waitFor
  // poll meanwhile is an empty screen, which changes as soon as the app is back.
  let remounting = false;
  // A reset wipes the mocked native state and mounts the app again: a process
  // that never relaunches still gets a fresh tree, and a dead navigator a way back.
  host.onReset(async (o) => {
    resets += 1;
    reset(o);
    remounting = true;
    try {
      try {
        // Rendering again before the unmount settles leaves an empty tree.
        await rendered.unmount();
      } catch (error) {
        log(`reset: unmount failed (${error instanceof Error ? error.message : String(error)})`);
      }
      rendered = await render(make());
    } finally {
      remounting = false;
    }
    log('reset: app re-rendered');
  });
  qa.register('memory', () => {
    // What survives a collection: the garbage of the last case says nothing about the next.
    collect();
    const m = process.memoryUsage();
    // One fiber root per live tree; more than one after resets is a leak.
    const hook = (globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: { renderers?: unknown; getFiberRoots?: (id: number) => Set<unknown> } })
      .__REACT_DEVTOOLS_GLOBAL_HOOK__;
    // React's own hook keeps a Map; the stand-in an app's dev tools (or jest-expo) install may keep an object or nothing.
    const renderers = hook?.renderers instanceof Map ? [...hook.renderers.keys()] : Object.keys(hook?.renderers ?? {}).map(Number);
    let roots = 0;
    for (const id of renderers) roots += hook?.getFiberRoots?.(id)?.size ?? 0;
    return {
      heapUsedMb: Math.round(m.heapUsed / 1048576),
      heapTotalMb: Math.round(m.heapTotal / 1048576),
      // Where V8 gives up ("Reached heap limit"): about 4 GB on a 64-bit node unless --max-old-space-size says.
      heapLimitMb: Math.round(v8.getHeapStatistics().heap_size_limit / 1048576),
      rssMb: Math.round(m.rss / 1048576),
      resets,
      roots,
      listeners: listenerCounts(),
      commands: qa.commands().length,
    };
  });
  // V8 writes it; anything that reads .heapsnapshot can diff two of them.
  qa.register('heap', (params) => {
    const where = (params as { out?: string } | undefined)?.out ?? path.join(os.tmpdir(), `lynkeus-${Date.now()}.heapsnapshot`);
    collect();
    const file = v8.writeHeapSnapshot(where);
    log(`heap snapshot: ${file}`);
    return { file };
  });
  const fromEntry = entryNavigation(options.navigation);
  const discovered = discoveredNavigation(() => (mountedRoot as unknown as { _reactInternals?: Fiber } | undefined)?._reactInternals ?? null);
  const navigationSource = fromEntry
    ? 'the entry'
    : host.navigation()
      ? '<Lynkeus>'
      : discovered()
        ? 'the React Navigation container in the tree'
        : 'none yet (no navigation container found; `app.nav` waits for one)';
  log(`rendered; navigation from ${navigationSource}; dialing ws://${options.host ?? '127.0.0.1'}:${options.port ?? 8123}`);
  const yoga = await loadYoga(log);
  log(yoga ? 'layout: Yoga loaded (approximate real coordinates)' : 'layout: none (synthetic frames)');
  const blank = { type: 'View', props: {}, children: [], parent: null } as unknown as ReactTestInstance;
  const backend = headlessBackend(() => (remounting ? blank : hostRoot(rendered)), {
    window: options.window,
    yoga,
    valueComponents: options.valueComponents,
    live: options.live,
  });
  setSettleProbe({ commits: () => backend.commitCount(), inFlight: requestsInFlight, held: requestsHeld });
  // A remount registers a new adapter (a new navigation ref): resolve it on every call.
  const current = (): NavigationAdapter => fromEntry?.() ?? host.navigation() ?? discovered() ?? withoutNavigation;
  const navigation: NavigationAdapter = {
    isReady: () => current().isReady(),
    currentRoute: () => current().currentRoute(),
    path: () => current().path(),
    navigate: (name, params) => current().navigate(name, params),
    canGoBack: () => current().canGoBack(),
    goBack: () => current().goBack(),
    resetToRoot: () => current().resetToRoot?.(),
    resetTo: (name, params) => current().resetTo?.(name, params),
    subscribe: (listener) => current().subscribe(listener),
  };
  return start({
    // Node resolves `localhost` to ::1 first; the driver listens on IPv4.
    host: '127.0.0.1',
    ...options,
    navigation,
    backend,
    createSocket: nodeSocket,
    onError: (error, context) => log(`${context}: ${errorText(error)}`),
  });
};

// Hosts the app for a driver from a jest test that ends only on the `exit` command or a signal.
export const hostApp = (makeApp: () => ReactElement, options: HostOptions = {}): void => {
  const g = globalThis as {
    it?: (name: string, fn: () => Promise<void>, timeout?: number) => void;
    jest?: { setTimeout: (ms: number) => void; useRealTimers?: () => void; clearAllMocks?: () => unknown };
    reportError?: (error: unknown) => void;
  };
  if (!g.it) throw new Error('hostApp must be called from a jest test file');
  // The app reads StrictMode off the react module when it renders.
  if (!options.strictMode) (require('react') as { StrictMode: unknown }).StrictMode = Fragment;
  // An app mounted with `auto()` has no <Lynkeus> of its own: host it under the root a device build gets.
  const make = (): ReactElement => {
    const Root = autoWrapper();
    const app = Root ? createElement(Root, null, makeApp()) : makeApp();
    // A mocked native SDK's page goes over the whole app, as the SDK presents over it on a device.
    return createElement(CrashBoundary, null, app, createElement(NativeMockScreen));
  };
  g.jest?.setTimeout(FOREVER);
  // Reconnects, waits and pacing are all timers; fake ones would freeze the host.
  g.jest?.useRealTimers?.();
  useRealFrames();
  guardConsole();
  reportCrashes(g);
  g.it(
    'hosts the app for Lynkeus',
    async () => {
      const done = new Promise<void>((resolve) => {
        qa.register('exit', () => {
          setTimeout(resolve, 50);
          return true;
        });
        process.on('SIGTERM', () => resolve());
        process.on('SIGINT', () => resolve());
      });
      let stop: () => void;
      try {
        stop = await startHost(make, options);
      } catch (error) {
        log(`failed to start: ${errorText(error)}`);
        throw error;
      }
      log('hosting; waiting for a driver (press Ctrl-C or call the exit command to stop)');
      const remember = forgetMockCalls(hostJest() ?? g.jest);
      await done;
      remember();
      stop();
    },
    FOREVER,
  );
};
