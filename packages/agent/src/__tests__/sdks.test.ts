import { describe, expect, it, jest } from '@jest/globals';

import { readSdkCalls, tapSdks } from '../sdks';

const named = (modules: Record<string, object>) => (name: string) => modules[name] as Record<string, unknown> | undefined;

describe('analytics SDK calls', () => {
  it('are kept from the SDKs’ modules and still reach them', () => {
    const track = jest.fn(() => Promise.resolve());
    const logEvent = jest.fn();
    const modules = { MixpanelReactNative: { track, identify: jest.fn() }, RNAppsFlyer: { logEvent }, Other: { x: jest.fn() } };
    expect(tapSdks(named(modules))).toBe(2);
    (modules.MixpanelReactNative.track as (...a: unknown[]) => unknown)('token', 'Sign Up', { method: 'phone' });
    (modules.RNAppsFlyer.logEvent as (...a: unknown[]) => unknown)('af_login', { channel: 'apple' });
    expect(track).toHaveBeenCalledWith('token', 'Sign Up', { method: 'phone' });
    expect(logEvent).toHaveBeenCalledWith('af_login', { channel: 'apple' });
    expect(readSdkCalls({ take: true })).toEqual([
      { sdk: 'mixpanel', name: 'Sign Up', properties: { method: 'phone' } },
      { sdk: 'appsflyer', name: 'af_login', properties: { channel: 'apple' } },
    ]);
    expect(readSdkCalls({})).toEqual([]);
    // Wrapped once, however often the agent starts.
    expect(tapSdks(named(modules))).toBe(0);
  });

  it('keeps every call of a crash, RUM or support SDK, named as fastsim names it', () => {
    const addAction = jest.fn();
    const modules = {
      DdRum: { addAction, getCurrentSessionId: jest.fn(), constant: 1 },
      RNSentry: { addBreadcrumb: jest.fn(), fetchNativeRelease: jest.fn() },
      IntercomModule: { logEvent: jest.fn() },
    };
    expect(tapSdks(named(modules))).toBe(3);
    (modules.DdRum.addAction as (...a: unknown[]) => unknown)('TAP', 'Continue', { screen: 'Intro' }, 12);
    (modules.DdRum.getCurrentSessionId as (...a: unknown[]) => unknown)();
    (modules.RNSentry.addBreadcrumb as (...a: unknown[]) => unknown)({ category: 'navigation', message: 'Home' });
    (modules.RNSentry.fetchNativeRelease as (...a: unknown[]) => unknown)();
    (modules.IntercomModule.logEvent as (...a: unknown[]) => unknown)('opened_help', { from: 'pin' });
    expect(addAction).toHaveBeenCalledWith('TAP', 'Continue', { screen: 'Intro' }, 12);
    expect(readSdkCalls({ take: true })).toEqual([
      { sdk: 'datadog', name: 'action: Continue', properties: { screen: 'Intro' } },
      { sdk: 'sentry', name: 'breadcrumb: Home', properties: { category: 'navigation', message: 'Home' } },
      { sdk: 'intercom', name: 'logEvent: opened_help', properties: { from: 'pin' } },
    ]);
  });

  it('redacts secrets in analytics properties without changing the SDK call', () => {
    const track = jest.fn(() => Promise.resolve());
    const modules = { MixpanelReactNative: { track } };
    expect(tapSdks(named(modules))).toBe(1);
    (modules.MixpanelReactNative.track as (...a: unknown[]) => unknown)('token', 'Login', { session: { id: 'sdk-secret' }, safe: 'ok' });
    expect(track).toHaveBeenCalledWith('token', 'Login', { session: { id: 'sdk-secret' }, safe: 'ok' });
    expect(readSdkCalls({ take: true })).toEqual([{ sdk: 'mixpanel', name: 'Login', properties: { session: '…', safe: 'ok' } }]);
  });

  it('leaves a module it cannot change alone', () => {
    const frozen = Object.freeze({ track: () => undefined });
    expect(tapSdks(named({ MixpanelReactNative: frozen }))).toBe(0);
  });

  it('reads the errors and messages in a Sentry envelope, not its sessions', () => {
    const captureEnvelope = jest.fn();
    const modules = { RNSentry: { captureEnvelope } };
    expect(tapSdks(named(modules))).toBe(1);
    const item = (type: string, payload: object) =>
      `${JSON.stringify({ type, length: Buffer.byteLength(JSON.stringify(payload)) })}\n${JSON.stringify(payload)}\n`;
    const envelope = `{"event_id":"a"}\n${item('session', { sid: 's' })}${item('event', {
      level: 'fatal',
      exception: { values: [{ type: 'TypeError', value: 'café exploded', mechanism: { handled: false } }] },
    })}${item('event', { message: 'Checkout started', level: 'info' })}`;
    (modules.RNSentry.captureEnvelope as (...a: unknown[]) => unknown)(Buffer.from(envelope).toString('base64'), {});
    expect(captureEnvelope).toHaveBeenCalled();
    expect(readSdkCalls({ take: true })).toEqual([
      { sdk: 'sentry', name: 'error: TypeError: café exploded', properties: { level: 'fatal', handled: false } },
      { sdk: 'sentry', name: 'message: Checkout started', properties: { level: 'info' } },
    ]);
  });

  it('reads AppsFlyer 7’s calls, which all go through executeRpc', () => {
    const modules = { RNAppsFlyer: { executeRpc: jest.fn() } };
    expect(tapSdks(named(modules))).toBe(1);
    const call = modules.RNAppsFlyer.executeRpc as (...a: unknown[]) => unknown;
    call(JSON.stringify({ method: 'init', params: { devKey: 'k' } }));
    call(JSON.stringify({ method: 'logEvent', params: { eventName: 'af_purchase', eventValues: { af_revenue: 42 } } }));
    expect(readSdkCalls({ take: true })).toEqual([{ sdk: 'appsflyer', name: 'af_purchase', properties: { af_revenue: 42 } }]);
  });

  it('wraps a TurboModule, whose methods live on its prototype', () => {
    const logEvent = jest.fn();
    const turbo = Object.create({ logEvent, recordError: jest.fn() }) as Record<string, unknown>;
    const intercom = Object.create({ openMessenger: jest.fn() }) as Record<string, unknown>;
    expect(tapSdks(named({ NativeRNFBTurboAnalytics: turbo, IntercomModule: intercom }))).toBe(2);
    (turbo.logEvent as (...a: unknown[]) => unknown)('purchase_completed', { value: 42 });
    (intercom.openMessenger as (...a: unknown[]) => unknown)();
    expect(logEvent).toHaveBeenCalled();
    expect(readSdkCalls({ take: true })).toEqual([
      { sdk: 'firebase', name: 'purchase_completed', properties: { value: 42 } },
      { sdk: 'intercom', name: 'openMessenger' },
    ]);
  });
});
