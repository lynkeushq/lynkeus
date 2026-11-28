import { redactValue } from './redact';
import { SDK_MODULES, sdkReader, type SdkModule } from './sdkReaders';

// What the app tells its analytics, crash and support SDKs, on a simulator, an emulator or a phone. The SDKs' JavaScript
// calls their native modules; each call is kept here and goes on to the SDK as it would have. fastsim and the
// headless host record the same calls in their stand-ins for those modules; the `analytics` command reads them
// the same way from all three.
type Native = Record<string, unknown>;
export type SdkCall = { sdk: string; name: string; properties?: Record<string, unknown> };

const sent: SdkCall[] = [];
const KEEP = 5000;

const note = (sdk: string, name: unknown, properties?: unknown) => {
  if (typeof name !== 'string' || !name) return;
  sent.push({
    sdk,
    name,
    ...(properties && typeof properties === 'object' && !Array.isArray(properties) ? { properties: redactValue(properties) as Record<string, unknown> } : {}),
  });
  if (sent.length > KEEP) sent.shift();
};

// A TurboModule's methods sit on its prototype (a host object): `for in` finds them where Object.keys does not.
const methodsOf = (module: Native, spec: SdkModule): string[] => {
  const found = new Set(Object.keys(spec.methods ?? {}));
  if (spec.every) for (const method in module) found.add(method);
  return [...found];
};

// Kept for the app's life: a TurboModule's JavaScript object is held weakly, and a new one would come unwrapped.
const held: Native[] = [];

/** Wraps the analytics modules the app has; answers how many it could wrap. */
export const tapSdks = (moduleNamed: (name: string) => Native | null | undefined): number => {
  let tapped = 0;
  for (const [name, spec] of Object.entries(SDK_MODULES)) {
    let module: Native | null | undefined;
    try {
      module = moduleNamed(name);
    } catch {
      continue;
    }
    if (!module || held.includes(module)) continue;
    let any = false;
    for (const method of methodsOf(module, spec)) {
      const read = sdkReader(spec, method);
      const original = module[method];
      if (!read || typeof original !== 'function') continue;
      const target = module;
      const wrapped = (...args: unknown[]) => {
        try {
          for (const [event, properties] of read(args)) note(spec.sdk, event, properties);
        } catch {}
        return (original as (...a: unknown[]) => unknown).apply(target, args);
      };
      try {
        module[method] = wrapped;
      } catch {}
      // A module the runtime keeps frozen cannot be wrapped: its calls stay unseen.
      if (module[method] === wrapped) any = true;
    }
    if (any) {
      held.push(module);
      tapped += 1;
    }
  }
  return tapped;
};

/** `analytics`: what the SDKs were told, oldest first; `{ take: true }` empties it after reading. */
export const readSdkCalls = (params: unknown): SdkCall[] => {
  const out = [...sent];
  if ((params as { take?: boolean } | undefined)?.take) sent.length = 0;
  return out;
};
