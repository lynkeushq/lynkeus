import { describe, expect, it } from '@jest/globals';
import { host } from 'lynkeus-agent';
import { NativeModules } from 'react-native';

import { installAnalytics } from '../mocks/analytics.js';

type Native = Record<string, (...args: unknown[]) => unknown>;
const analytics = (params?: unknown) => (host.get('analytics') as (p: unknown) => { sdk: string; name: string }[])(params);

describe('analytics SDKs', () => {
  it('records what the app sends each SDK, by SDK, and hands it over once', () => {
    installAnalytics();
    (NativeModules.MixpanelReactNative as Native).track!('token', 'View Screen - Home', { 'Screen Name': 'Home' });
    (NativeModules.RNAppsFlyer as Native).logEvent!('af_login', { method: 'google' });
    (NativeModules.DdRum as Native).startView!('home', 'Home', {});
    (NativeModules.RNSentry as Native).captureEnvelope!(Buffer.from('{}\n{"type":"event"}\n{"message":"hi"}\n').toString('base64'));
    expect(analytics({ take: true }).map((e) => [e.sdk, e.name])).toEqual([
      ['mixpanel', 'View Screen - Home'],
      ['appsflyer', 'af_login'],
      ['datadog', 'view: Home'],
      ['sentry', 'message: hi'],
    ]);
    expect(analytics({})).toEqual([]);
  });

  it('leaves alone a module the app already mocks', () => {
    const own = { track: () => 'mine' };
    (NativeModules as Record<string, unknown>).MixpanelReactNative = own;
    installAnalytics();
    expect(NativeModules.MixpanelReactNative).toBe(own);
  });

  it('answers React Native Firebase what it reads at start, with methods `for in` finds', async () => {
    delete (NativeModules as Record<string, unknown>).NativeRNFBTurboAnalytics;
    installAnalytics();
    const analyticsModule = NativeModules.NativeRNFBTurboAnalytics as Native;
    const methods: string[] = [];
    for (const method in analyticsModule) methods.push(method);
    expect(methods).toContain('logEvent');
    await analyticsModule.logEvent!('purchase_completed', { value: 42 });
    expect(analytics({ take: true }).map((e) => [e.sdk, e.name])).toEqual([['firebase', 'purchase_completed']]);
    const app = NativeModules.NativeRNFBTurboApp as unknown as { getConstants: () => { NATIVE_FIREBASE_APPS: unknown[] } };
    expect(app.getConstants().NATIVE_FIREBASE_APPS).toHaveLength(1);
  });
});
