import { addDefault } from './registry';
import { webViewProps } from './tree';

type WebViewProps = {
  source?: { uri?: string };
  onMessage?: (e: { nativeEvent: { data: string; url: string } }) => void;
  onNavigationStateChange?: (e: { url: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; title: string }) => void;
  onShouldStartLoadWithRequest?: (e: { url: string }) => boolean;
};

/**
 * What a WebView's page would tell the app, for a page that cannot be driven or that the host does not show: a message
 * it posts back, or an address it goes to (a payment page's return URL). Handed to the WebView mounted last. The
 * headless host answers `webview` by itself, through its stub.
 */
export const installWebview = (): void =>
  addDefault('webview', (params) => {
    const p = (params ?? {}) as { action?: string; data?: unknown; url?: unknown };
    const mounted = webViewProps() as WebViewProps[];
    if (p.action === 'list') return { mounted: mounted.map((w) => w.source?.uri ?? 'about:blank') };
    const target = mounted.at(-1);
    if (!target) throw new Error('webview: none mounted');
    const uri = target.source?.uri ?? 'about:blank';
    if (p.action === 'message') {
      if (!target.onMessage) throw new Error(`webview: the app takes no messages from ${uri} (its WebView has no onMessage)`);
      target.onMessage({ nativeEvent: { data: typeof p.data === 'string' ? p.data : JSON.stringify(p.data ?? ''), url: uri } });
      return { delivered: true, to: uri };
    }
    if (p.action === 'navigate') {
      const url = typeof p.url === 'string' ? p.url : '';
      if (!url) throw new Error('webview: navigate needs { url }');
      if (!target.onShouldStartLoadWithRequest && !target.onNavigationStateChange)
        throw new Error(
          `webview: the app does not follow where ${uri} goes (its WebView has neither onShouldStartLoadWithRequest nor onNavigationStateChange)`,
        );
      const allowed = target.onShouldStartLoadWithRequest?.({ url }) ?? true;
      if (allowed) target.onNavigationStateChange?.({ url, loading: false, canGoBack: true, canGoForward: false, title: '' });
      return { navigated: allowed, url };
    }
    throw new Error(`webview: unknown action "${String(p.action)}" (message | navigate | list)`);
  });
