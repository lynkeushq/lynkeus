import { WebSocket } from 'ws';

// `URL.hostname` keeps the brackets of an IPv6 literal.
const bareHost = (url: URL) => url.hostname.replace(/^\[|\]$/g, '');
// Loopback only. 10.0.2.2 is the Mac from inside an Android emulator; on the Mac itself it can be another machine.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);
const REQUEST_MAX = 1024 * 1024;
const FRAME_MAX_CHARS = Math.ceil((REQUEST_MAX * 4) / 3) + 64 * 1024;
const RESPONSE_MAX = 8 * 1024 * 1024;
const AT_ONCE = 8;
const TIMEOUT_MS = 30_000;
// Hop-by-hop headers belong to one connection, and fetch sets host and content-length itself.
const NOT_FORWARDED = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
]);

export type RelayOptions = {
  cloud: string;
  token: string;
  // The CLI's own secret for the socket. The token names the run and travels in the app's URL; it does not open it.
  socketSecret: string;
  backend: string;
  /** The path prefix requests must be under; every path when unset. */
  prefix?: string;
  /** The request headers forwarded to the backend, by name; every header but hop-by-hop ones when unset. */
  headers?: string[];
  fetch?: typeof fetch;
  socketFactory?: (url: string, authorization: string) => WebSocket;
};

export const relayBackend = (value: string): URL => {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || !LOCAL_HOSTS.has(bareHost(url))) throw new Error('the relay backend must be an HTTP(S) loopback URL');
  if (url.username || url.password) throw new Error('the backend URL must not embed credentials');
  return url;
};

export const relayService = (value: string): URL => {
  const url = new URL(value);
  if (!['https:', 'http:', 'wss:', 'ws:'].includes(url.protocol)) throw new Error('the relay service must use HTTP(S) or WS(S)');
  if (url.username || url.password) throw new Error('the relay service URL must not embed credentials');
  const loopback = LOCAL_HOSTS.has(bareHost(url));
  if (!loopback && !['https:', 'wss:'].includes(url.protocol)) throw new Error('the relay service must use TLS outside loopback');
  return url;
};

const relaySocketUrl = (cloud: string, token: string) => {
  const url = relayService(cloud);
  url.protocol = url.protocol === 'https:' ? 'wss:' : url.protocol === 'http:' ? 'ws:' : url.protocol;
  url.pathname = `/relay/${token}/ws`;
  url.search = '';
  url.hash = '';
  return url.toString();
};

const relayError = (id: string, status: number, message: string) => ({
  id,
  status,
  headers: { 'content-type': 'application/json' },
  body: Buffer.from(JSON.stringify({ error: message })).toString('base64'),
});

const bodyBytes = async (response: Response): Promise<Uint8Array> => {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > RESPONSE_MAX) {
      await reader.cancel();
      throw new Error('the backend response exceeds 8 MB');
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
};

const relayPrefix = (value: string): string => {
  if (!value.startsWith('/') || value.includes('..') || value.includes('\\') || value.includes('\0'))
    throw new Error('the relay prefix must be an absolute path without .., backslashes or NUL');
  return value;
};

export class RelayClient {
  readonly prefix: string;
  readonly headers?: ReadonlySet<string>;
  readonly backend: URL;
  readonly socketUrl: string;
  #socket?: WebSocket;
  #socketFactory: (url: string, authorization: string) => WebSocket;
  #fetch: typeof fetch;
  #socketSecret: string;
  #active = 0;
  #finished: Promise<void>;
  #finish?: () => void;

  constructor(options: RelayOptions) {
    if (!/^relay_[0-9a-f]{64}$/.test(options.token)) throw new Error('the relay token has an invalid shape');
    if (!/^relaysock_[0-9a-f]{64}$/.test(options.socketSecret)) throw new Error('the relay socket secret has an invalid shape');
    this.prefix = relayPrefix(options.prefix ?? '/');
    if (options.headers) this.headers = new Set(options.headers.map((name) => name.toLowerCase()));
    this.backend = relayBackend(options.backend);
    this.socketUrl = relaySocketUrl(options.cloud, options.token);
    this.#socketSecret = options.socketSecret;
    this.#socketFactory = options.socketFactory ?? ((url, authorization) => new WebSocket(url, { headers: { authorization } }));
    this.#fetch = options.fetch ?? fetch;
    this.#finished = new Promise<void>((resolve) => {
      this.#finish = resolve;
    });
  }

  get finished(): Promise<void> {
    return this.#finished;
  }

  async listen(): Promise<void> {
    if (this.#socket) return;
    const socket = this.#socketFactory(this.socketUrl, `Bearer ${this.#socketSecret}`);
    this.#socket = socket;
    socket.on('message', (data, isBinary) => {
      if (isBinary) return;
      const text = String(data);
      if (text.length > FRAME_MAX_CHARS) {
        try {
          const oversized = JSON.parse(text) as { id?: unknown };
          if (typeof oversized.id === 'string') this.#send(relayError(oversized.id, 413, 'the relay request exceeds 1 MB'));
        } catch {
          // A malformed oversized frame has no id to answer.
        }
        return;
      }
      let message: { id?: unknown; method?: unknown; path?: unknown; headers?: unknown; body?: unknown };
      try {
        message = JSON.parse(text);
      } catch {
        return;
      }
      void this.#answer(message);
    });
    socket.on('error', () => this.close());
    socket.on('close', () => this.close());
    await new Promise<void>((resolve, reject) => {
      const open = () => {
        cleanup();
        resolve();
      };
      const fail = () => {
        cleanup();
        reject(new Error('the relay could not connect'));
      };
      const cleanup = () => {
        socket.off('open', open);
        socket.off('error', fail);
      };
      socket.once('open', open);
      socket.once('error', fail);
    });
  }

  close(): void {
    this.#socket?.close();
    this.#finish?.();
  }

  #send(message: unknown): void {
    if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(message));
  }

  async #answer(message: { id?: unknown; method?: unknown; path?: unknown; headers?: unknown; body?: unknown }): Promise<void> {
    const id = typeof message.id === 'string' ? message.id : '';
    if (!id || typeof message.method !== 'string' || typeof message.path !== 'string') return;
    if (this.#active >= AT_ONCE) return this.#send(relayError(id, 429, 'too many relay requests at once'));
    if (!METHODS.has(message.method)) return this.#send(relayError(id, 405, 'method not allowed'));
    // An encoded slash, backslash or dot can be decoded into a traversal by the backend: refused, as the cloud does.
    if (!message.path.startsWith(this.prefix) || message.path.includes('\\') || message.path.includes('\0') || /%(2f|5c|2e|00)/i.test(message.path))
      return this.#send(relayError(id, 403, 'path is outside the relay allowlist'));
    const target = new URL(message.path, this.backend);
    if (target.origin !== this.backend.origin || !target.pathname.startsWith(this.prefix))
      return this.#send(relayError(id, 403, 'path is outside the relay allowlist'));
    const body = typeof message.body === 'string' ? Buffer.from(message.body, 'base64') : Buffer.alloc(0);
    if (body.byteLength > REQUEST_MAX) return this.#send(relayError(id, 413, 'the relay request exceeds 1 MB'));
    this.#active++;
    try {
      const headers = message.headers && typeof message.headers === 'object' ? (message.headers as Record<string, unknown>) : {};
      const forwarded = Object.fromEntries(
        Object.entries(headers)
          .filter(([name]) => !NOT_FORWARDED.has(name.toLowerCase()) && (!this.headers || this.headers.has(name.toLowerCase())))
          .map(([name, value]) => [name, String(value)]),
      );
      const response = await this.#fetch(target, {
        method: message.method,
        headers: forwarded,
        body: ['GET', 'HEAD'].includes(message.method) || body.byteLength === 0 ? undefined : body,
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const bytes = await bodyBytes(response);
      const responseHeaders: Record<string, string> = {};
      for (const name of ['content-type', 'cache-control']) {
        const value = response.headers.get(name);
        if (value) responseHeaders[name] = value;
      }
      this.#send({ id, status: response.status, headers: responseHeaders, body: Buffer.from(bytes).toString('base64') });
    } catch (error) {
      const message = error instanceof Error && error.message.includes('8 MB') ? 'the backend response exceeds 8 MB' : 'the backend did not answer';
      this.#send(relayError(id, error instanceof Error && error.message.includes('8 MB') ? 413 : 504, message));
    } finally {
      this.#active--;
    }
  }
}
