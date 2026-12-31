import type { RequestRecord, Screen } from 'lynkeus-protocol';

import { allowedUrl } from './allowedHosts.js';

export const withoutHost = (url: string) => url.replace(/^https?:\/\/[^/]+/, '');

export const pathOf = (url: string) => withoutHost(url).split('?')[0]!;

const IMAGE = /\.(png|jpe?g|gif|webp|svg|avif|heic|bmp|ico)$/i;
const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|10\.0\.2\.2)(:\d+)?\//i;

/**
 * What a person would call broken on a screen: nothing on it, the app's own error copy, a request that failed, each
 * said once. `noNetwork` (a FastSim host, which reaches only this machine): a remote image that never got an answer is
 * that limit, not the screen's fault.
 */
export const problemsOf = (screen: Screen, requests: RequestRecord[], errorCopy?: RegExp, o: { noNetwork?: boolean; allowHosts?: string[] } = {}): string[] => [
  ...new Set([
    ...(screen.elements.length === 0 ? ['blank screen'] : []),
    ...screen.elements.flatMap((e) => (errorCopy && e.kind === 'text' && e.text && errorCopy.test(e.text) ? [`copy: ${e.text.slice(0, 80)}`] : [])),
    ...requests
      .filter((r) => (r.status ?? 0) >= 500 || r.error)
      .filter((r) => !(o.noNetwork && !r.status && !r.mocked && !LOCAL.test(r.url) && !allowedUrl(o.allowHosts, r.url) && IMAGE.test(pathOf(r.url))))
      .map((r) => `${r.status ?? 'ERR'} ${r.method} ${withoutHost(r.url)}`),
  ]),
];
