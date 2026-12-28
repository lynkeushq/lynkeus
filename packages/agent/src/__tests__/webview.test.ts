import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { host } from '../registry';
import { installWebview } from '../webview';

const g = globalThis as Record<string, unknown>;

/** The tree react-native-webview renders: the app's props on its component, `RNCWebView` under it with its own. */
const mount = (...webViews: Record<string, unknown>[]) => {
  const fibers = webViews.map((app) => {
    const native = { tag: 5, type: 'RNCWebView', memoizedProps: { newSource: app.source }, child: null, sibling: null as unknown, return: null as unknown };
    const component = { tag: 0, type: () => null, memoizedProps: app, child: native, sibling: null as unknown, return: null };
    native.return = component;
    return component;
  });
  fibers.forEach((f, i) => {
    f.sibling = fibers[i + 1] ?? null;
  });
  g.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    renderers: new Map([[1, {}]]),
    getFiberRoots: () => new Set([{ current: { tag: 3, child: fibers[0] ?? null, sibling: null } }]),
    onCommitFiberRoot: () => undefined,
  };
};

const webview = (params: unknown) => host.get('webview')!(params);

describe('webview', () => {
  afterEach(() => {
    delete g.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  });

  it('hands the app a message and an address, as the page of the WebView mounted last would', () => {
    installWebview();
    const onMessage = jest.fn();
    const onNavigationStateChange = jest.fn();
    mount({ source: { uri: 'https://a.test' } }, { source: { uri: 'https://pay.test' }, onMessage, onNavigationStateChange });
    expect(webview({ action: 'list' })).toEqual({ mounted: ['https://a.test', 'https://pay.test'] });
    expect(webview({ action: 'message', data: { status: 'paid' } })).toEqual({ delivered: true, to: 'https://pay.test' });
    expect(onMessage).toHaveBeenCalledWith({ nativeEvent: { data: '{"status":"paid"}', url: 'https://pay.test' } });
    expect(webview({ action: 'navigate', url: 'app://done' })).toEqual({ navigated: true, url: 'app://done' });
    expect(onNavigationStateChange).toHaveBeenCalledTimes(1);
  });

  it('keeps to an app that refuses an address, and says what a WebView does not listen to', () => {
    installWebview();
    const onNavigationStateChange = jest.fn();
    mount({ source: { uri: 'https://pay.test' }, onNavigationStateChange, onShouldStartLoadWithRequest: () => false });
    expect(webview({ action: 'navigate', url: 'app://done' })).toEqual({ navigated: false, url: 'app://done' });
    expect(onNavigationStateChange).not.toHaveBeenCalled();
    expect(() => webview({ action: 'message', data: 'x' })).toThrow(/has no onMessage/);
    mount();
    expect(() => webview({ action: 'message', data: 'x' })).toThrow(/none mounted/);
  });
});
