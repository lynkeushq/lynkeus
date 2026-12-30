import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { EventEmitter } from 'node:events';

type Sent = { id: number; type: 'text' | 'binary'; data: string };
type AppSocket = {
  url: string;
  onmessage: ((event: { data: unknown }) => void) | null;
  addEventListener: (type: string, fn: (event: { data: unknown }) => void) => void;
};
type Command = (params: unknown) => unknown;

const mockNative = {
  connect: jest.fn(),
  close: jest.fn(),
  send: jest.fn(),
  sendBinary: jest.fn(),
  ping: jest.fn(),
  addListener: jest.fn(),
  removeListeners: jest.fn(),
};
jest.mock('react-native/Libraries/WebSocket/NativeWebSocketModule', () => ({ __esModule: true, default: mockNative }));

const CABLE = 'wss://api.example.com/cable?token=1';

/** React Native's own WebSocket, its native module's events sent by hand. */
const app = () => {
  const { DeviceEventEmitter } = require('react-native') as { DeviceEventEmitter: { emit: (name: string, event: unknown) => void } };
  const WebSocket = (jest.requireActual('react-native/Libraries/WebSocket/WebSocket') as { default: new (url: string) => AppSocket }).default;
  (globalThis as { WebSocket?: unknown }).WebSocket = WebSocket;
  const { installSocketmock, leaveSocket } = require('../socketmock') as typeof import('../socketmock');
  const { host } = require('../registry') as typeof import('../registry');
  installSocketmock();
  const open = (url: string) => {
    const socket = new WebSocket(url);
    const id = (socket as unknown as { _socketId: number })._socketId;
    const read: unknown[] = [];
    socket.addEventListener('message', (event) => read.push(event.data));
    DeviceEventEmitter.emit('websocketOpen', { id, protocol: '' });
    const push = (data: string, type: Sent['type'] = 'text') => DeviceEventEmitter.emit('websocketMessage', { id, type, data } satisfies Sent);
    return { socket, read, push, close: () => DeviceEventEmitter.emit('websocketClosed', { id, code: 1000, reason: '' }) };
  };
  return { open, command: host.get('socketmock') as Command, leaveSocket };
};

describe('socketmock', () => {
  beforeEach(() => {
    jest.resetModules();
  });

  it('counts the messages the app read that name a watched word whole, and none it was kept from', () => {
    const { open, command } = app();
    command({ action: 'watch', words: ['campaigns'] });
    const cable = open(CABLE);
    cable.push('{"model":"campaigns","id":1}');
    cable.push('{"model":"old_campaigns"}');
    command({ socket: '/cable', message: 'campaigns', does: 'drop' });
    cable.push('{"model":"campaigns","id":2}');
    expect(cable.read).toHaveLength(2);
    expect(command({ action: 'list' })).toMatchObject({ named: [{ word: 'campaigns', socket: '/cable', messages: 1 }] });
    command({ action: 'clear' });
    expect(command({ action: 'list' })).toMatchObject({ named: [] });
  });

  it('drops the messages that match and leaves the others, on the sockets it names', () => {
    const { open, command } = app();
    const cable = open(CABLE);
    const other = open('wss://other.example.com/live');
    command({ socket: '/cable', message: '"balance"', does: 'drop' });
    for (const s of [cable, other]) {
      s.push('{"type":"balance","value":1}');
      s.push('{"type":"ping"}');
    }
    expect(cable.read).toEqual(['{"type":"ping"}']);
    expect(other.read).toHaveLength(2);
    expect(command({ action: 'list' })).toMatchObject({ sockets: [{ does: 'drop', hits: 1, arrived: 2 }], heldMessages: [] });
    command({ action: 'clear' });
    cable.push('{"type":"balance"}');
    expect(cable.read).toHaveLength(2);
  });

  it('changes the JSON of a message for onmessage too, and says why it left one as it came', () => {
    const { open, command } = app();
    const cable = open(CABLE);
    const heard: unknown[] = [];
    cable.socket.onmessage = (event) => heard.push(event.data);
    command({ socket: '/cable', does: 'patch', patch: { message: { plan: 'free' } }, remove: ['message.offer'] });
    cable.push('{"id":7,"message":{"plan":"pro","offer":{"a":1},"name":"Ada"}}');
    expect(JSON.parse(heard[0] as string)).toEqual({ id: 7, message: { plan: 'free', name: 'Ada' } });
    expect(heard).toEqual(cable.read);
    cable.push('hello');
    expect(heard[1]).toBe('hello');
    expect(command({ action: 'list' })).toMatchObject({ sockets: [{ hits: 2, patched: 1, unchanged: 'the message was not JSON' }] });
  });

  it('holds messages until they are released, in order, and gives none to a socket that closed', () => {
    const { open, command } = app();
    const cable = open(CABLE);
    const gone = open(CABLE);
    command({ socket: '^wss://api[.]', message: '^\\{"n"', does: 'hold' });
    cable.push('{"n":1}');
    cable.push('{"other":1}');
    cable.push('{"n":2}');
    gone.push('{"n":3}');
    gone.close();
    expect(cable.read).toEqual(['{"other":1}']);
    expect(command({ action: 'list' })).toMatchObject({ heldMessages: [{ socket: 'wss://api.example.com/cable' }, {}, {}] });
    expect(command({ action: 'release', socket: '/elsewhere' })).toEqual({ released: 0, held: 3 });
    expect(command({ action: 'release' })).toEqual({ released: 3, held: 0 });
    expect(cable.read).toEqual(['{"other":1}', '{"n":1}', '{"n":2}']);
    expect(gone.read).toEqual([]);
  });

  it('stops after `times`, and never touches the socket the agent dials the driver on', () => {
    const { open, command, leaveSocket } = app();
    const cable = open(CABLE);
    const driver = open('ws://localhost:8123');
    leaveSocket(driver.socket);
    command({ socket: '^', does: 'drop', times: 1 });
    driver.push('a');
    cable.push('b');
    cable.push('c');
    expect(driver.read).toEqual(['a']);
    expect(cable.read).toEqual(['c']);
  });

  it('reads the messages of a Node socket a host gives the app, as bytes or as text', () => {
    const { command } = app();
    const { mockSocketMessages } = require('../socketmock') as typeof import('../socketmock');
    const socket = Object.assign(new EventEmitter(), { url: CABLE, readyState: 1 });
    mockSocketMessages(socket);
    const read: string[] = [];
    socket.on('message', (data: unknown) => read.push(String(data)));
    command({ socket: '/cable', message: '"v"', does: 'patch', patch: { v: 2 } });
    socket.emit('message', Buffer.from('{"v":1}'), false);
    socket.emit('message', '{"v":1}');
    socket.emit('message', Buffer.from('{"v":1}'), true);
    expect(read).toEqual(['{"v":2}', '{"v":2}', '{"v":1}']);
  });
});
