// Server contract test (task 2.1). Runs the pinned, unmodified
// @y/websocket-server bin and checks the behaviour the kit's confirmation
// logic relies on (Req 5.4, 5.11, 6.3, 6.6):
//   (a) the first message on a connection is sync step 1 with the server state vector
//   (b) an update sent as sync `update` is echoed back to the same socket
//   (c) re-sending an update the server already holds produces no echo
//   (d) a later connection's step 1 state vector covers the update
// The client is Node's built-in global WebSocket. No ws or y-protocols import:
// the tiny varUint helpers below stand in until the real codec (task 12.1).
// The raw frames are kept in test/fixtures/server-frames.json for the codec
// tests. The client uses a fixed clientID, so the frames are deterministic:
// the test compares against the fixture, and rewrites it when the file is
// missing or RECORD_SERVER_FRAMES=1.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { SERVER_CONTRACT } from '../src/sync/server-contract';

const SERVER_PACKAGE = '@y/websocket-server';
const ROOM = 'contract-room';
const CLIENT_ID = 42;
const START_TIMEOUT_MS = 30_000;
const MESSAGE_TIMEOUT_MS = 5_000;
const NO_ECHO_WINDOW_MS = 1_000;

const testDir = dirname(fileURLToPath(import.meta.url));
const fixturePath = join(testDir, 'fixtures', 'server-frames.json');

// ---------------------------------------------------------------------------
// Minimal lib0-compatible framing: varUint (7-bit groups, continuation bit)
// and varUint8Array (length, then bytes).

const MESSAGE_SYNC = 0;
const SYNC_STEP_1 = 0;
const SYNC_STEP_2 = 1;
const SYNC_UPDATE = 2;

function writeVarUint(out: number[], value: number): void {
  let n = value;
  while (n > 0x7f) {
    out.push(0x80 | (n & 0x7f));
    n = Math.floor(n / 128);
  }
  out.push(n);
}

function readVarUint(bytes: Uint8Array, start: number): { value: number; next: number } {
  let value = 0;
  let mult = 1;
  let pos = start;
  for (;;) {
    const byte = bytes[pos];
    if (byte === undefined) throw new Error('truncated varUint');
    pos += 1;
    value += (byte & 0x7f) * mult;
    if (byte < 0x80) return { value, next: pos };
    mult *= 128;
  }
}

function encodeSync(sub: number, payload: Uint8Array): Uint8Array {
  const out: number[] = [];
  writeVarUint(out, MESSAGE_SYNC);
  writeVarUint(out, sub);
  writeVarUint(out, payload.length);
  return Uint8Array.from([...out, ...payload]);
}

interface DecodedFrame {
  type: number;
  sub: number | null;
  payload: Uint8Array | null;
}

function decodeFrame(bytes: Uint8Array): DecodedFrame {
  const type = readVarUint(bytes, 0);
  if (type.value !== MESSAGE_SYNC) return { type: type.value, sub: null, payload: null };
  const sub = readVarUint(bytes, type.next);
  const len = readVarUint(bytes, sub.next);
  const end = len.next + len.value;
  if (end !== bytes.length) throw new Error(`sync frame length mismatch: ${end} != ${bytes.length}`);
  return { type: type.value, sub: sub.value, payload: bytes.slice(len.next, end) };
}

const toHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

// ---------------------------------------------------------------------------
// Server process and client sockets.

async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (address === null || typeof address === 'string') {
        probe.close();
        reject(new Error('could not read probe port'));
        return;
      }
      probe.close(() => resolvePort(address.port));
    });
  });
}

/** Absolute path of the server's bin, read from the package's own manifest. */
function serverBinPath(): string {
  const require = createRequire(import.meta.url);
  const manifestPath = require.resolve(`${SERVER_PACKAGE}/package.json`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    version: string;
    bin: Record<string, string>;
  };
  const bin = manifest.bin['y-websocket-server'];
  if (bin === undefined) throw new Error(`${SERVER_PACKAGE} has no y-websocket-server bin`);
  return resolve(dirname(manifestPath), bin);
}

function startServer(port: number): Promise<ChildProcess> {
  const env: NodeJS.ProcessEnv = { ...process.env, HOST: '127.0.0.1', PORT: String(port) };
  delete env.YPERSISTENCE;
  delete env.CALLBACK_URL;
  const child = spawn(process.execPath, [serverBinPath()], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  return new Promise((resolveChild, reject) => {
    let output = '';
    const timer = setTimeout(() => {
      reject(new Error(`server did not start within ${START_TIMEOUT_MS} ms. Output:\n${output}`));
    }, START_TIMEOUT_MS);
    const onData = (chunk: Buffer): void => {
      output += chunk.toString();
      if (output.includes('running at')) {
        clearTimeout(timer);
        resolveChild(child);
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early with code ${code}. Output:\n${output}`));
    });
  });
}

async function stopServer(child: ChildProcess | undefined): Promise<void> {
  if (child === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((done) => child.once('exit', () => done()));
  child.kill();
  const timeout = new Promise<'timeout'>((done) => setTimeout(() => done('timeout'), 5_000));
  if ((await Promise.race([exited, timeout])) === 'timeout') {
    child.kill('SIGKILL');
    await Promise.race([exited, new Promise((done) => setTimeout(done, 5_000))]);
  }
}

/** A client socket that queues every frame it receives, from the moment it is created. */
class Peer {
  readonly received: Uint8Array[] = [];
  private cursor = 0;
  private wake: (() => void) | null = null;

  private constructor(private readonly socket: WebSocket) {
    socket.binaryType = 'arraybuffer';
    socket.addEventListener('message', (event: MessageEvent) => {
      this.received.push(new Uint8Array(event.data as ArrayBuffer));
      this.wake?.();
    });
  }

  static open(url: string): Promise<Peer> {
    const peer = new Peer(new WebSocket(url));
    return new Promise((done, reject) => {
      const timer = setTimeout(() => reject(new Error(`no open within ${MESSAGE_TIMEOUT_MS} ms`)), MESSAGE_TIMEOUT_MS);
      peer.socket.addEventListener('open', () => {
        clearTimeout(timer);
        done(peer);
      });
      peer.socket.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error(`socket error connecting to ${url}`));
      });
    });
  }

  send(bytes: Uint8Array): void {
    this.socket.send(bytes);
  }

  /** The next unread frame, waiting up to `timeoutMs`. */
  async next(timeoutMs = MESSAGE_TIMEOUT_MS): Promise<Uint8Array> {
    const deadline = Date.now() + timeoutMs;
    while (this.cursor >= this.received.length) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`no frame within ${timeoutMs} ms`);
      await new Promise<void>((done) => {
        const timer = setTimeout(done, left);
        this.wake = () => {
          clearTimeout(timer);
          done();
        };
      });
      this.wake = null;
    }
    const frame = this.received[this.cursor];
    this.cursor += 1;
    if (frame === undefined) throw new Error('frame queue out of sync');
    return frame;
  }

  /** Every unread frame that arrives within `ms`. */
  async drain(ms: number): Promise<Uint8Array[]> {
    await new Promise((done) => setTimeout(done, ms));
    const frames = this.received.slice(this.cursor);
    this.cursor = this.received.length;
    return frames;
  }

  close(): void {
    this.socket.close();
  }
}

// ---------------------------------------------------------------------------

interface RecordedFrame {
  direction: 'server-to-client' | 'client-to-server';
  type: number;
  sub: number | null;
  hex: string;
}

function record(direction: RecordedFrame['direction'], bytes: Uint8Array): RecordedFrame {
  const decoded = decodeFrame(bytes);
  return { direction, type: decoded.type, sub: decoded.sub, hex: toHex(bytes) };
}

describe(`stock sync server contract (${SERVER_PACKAGE})`, () => {
  let server: ChildProcess | undefined;
  let url = '';
  const peers: Peer[] = [];
  const frames: Record<string, RecordedFrame> = {};

  // The client document and its one update: a single map entry, so the update
  // holds exactly one struct and the server cannot merge it into another shape.
  const client = new Y.Doc();
  client.clientID = CLIENT_ID;
  let update: Uint8Array | undefined;
  client.on('update', (u: Uint8Array) => {
    update = u;
  });
  client.getMap('contract').set('greeting', 'hello');
  const endClock = Y.decodeStateVector(Y.encodeStateVector(client)).get(CLIENT_ID) ?? 0;

  let first: Peer | undefined;
  let firstFrame: Uint8Array | undefined;
  let echo: Uint8Array | undefined;

  beforeAll(async () => {
    const port = await freePort();
    server = await startServer(port);
    url = `ws://127.0.0.1:${port}/${ROOM}`;
    first = await Peer.open(url);
    peers.push(first);
    firstFrame = await first.next();
  }, START_TIMEOUT_MS + MESSAGE_TIMEOUT_MS * 2);

  afterAll(async () => {
    for (const peer of peers) peer.close();
    await stopServer(server);
  }, 15_000);

  it('(a) sends sync step 1 with the server state vector as the first message', () => {
    expect(firstFrame).toBeDefined();
    const bytes = firstFrame as Uint8Array;
    const decoded = decodeFrame(bytes);
    const stepOneOnConnect = decoded.type === MESSAGE_SYNC && decoded.sub === SYNC_STEP_1;
    expect(stepOneOnConnect).toBe(SERVER_CONTRACT.stepOneOnConnect);
    // A fresh room: the payload decodes as an empty state vector.
    const sv = Y.decodeStateVector(decoded.payload ?? new Uint8Array());
    expect(sv.size).toBe(0);
    frames.stepOneOnConnectEmptyRoom = record('server-to-client', bytes);
  });

  it('(b) echoes a sync update back to the socket that sent it', async () => {
    expect(update).toBeDefined();
    const sent = encodeSync(SYNC_UPDATE, update as Uint8Array);
    frames.clientUpdate = record('client-to-server', sent);
    const peer = first as Peer;
    peer.send(sent);

    const reply = await peer.next();
    const decoded = decodeFrame(reply);
    const echoesToSender = decoded.type === MESSAGE_SYNC && decoded.sub === SYNC_UPDATE;
    expect(echoesToSender).toBe(SERVER_CONTRACT.echoesToSender);
    echo = decoded.payload ?? new Uint8Array();
    expect(Y.decodeUpdate(echo)).toEqual(Y.decodeUpdate(update as Uint8Array));
    // The tracker raises the server state vector from the echo's update meta.
    expect(Y.parseUpdateMeta(echo).to.get(CLIENT_ID)).toBe(endClock);
    frames.echoUpdate = record('server-to-client', reply);
  });

  it('(c) sends no echo for an update the server already holds', async () => {
    const peer = first as Peer;
    peer.send(encodeSync(SYNC_UPDATE, update as Uint8Array));
    const after = await peer.drain(NO_ECHO_WINDOW_MS);
    const echoes = after.filter((bytes) => {
      const decoded = decodeFrame(bytes);
      return decoded.type === MESSAGE_SYNC && decoded.sub === SYNC_UPDATE;
    });
    expect(echoes).toEqual([]);
  });

  it('(d) a later connection gets a step 1 whose state vector covers the update', async () => {
    const second = await Peer.open(url);
    peers.push(second);
    const bytes = await second.next();
    const decoded = decodeFrame(bytes);
    expect(decoded.type).toBe(MESSAGE_SYNC);
    expect(decoded.sub).toBe(SYNC_STEP_1);
    const sv = Y.decodeStateVector(decoded.payload ?? new Uint8Array());
    expect(sv.get(CLIENT_ID) ?? 0).toBeGreaterThanOrEqual(endClock);
    frames.stepOneAfterUpdate = record('server-to-client', bytes);

    // The server answers a client step 1 with step 2 holding what the client lacks.
    const stepOne = encodeSync(SYNC_STEP_1, Y.encodeStateVector(new Y.Doc()));
    frames.clientStepOneEmpty = record('client-to-server', stepOne);
    second.send(stepOne);
    const reply = await second.next();
    const replyDecoded = decodeFrame(reply);
    expect(replyDecoded.sub).toBe(SYNC_STEP_2);
    const fresh = new Y.Doc();
    Y.applyUpdate(fresh, replyDecoded.payload ?? new Uint8Array());
    expect(fresh.getMap('contract').get('greeting')).toBe('hello');
    frames.stepTwoReply = record('server-to-client', reply);
  });

  it('keeps the raw frames in test/fixtures/server-frames.json', () => {
    const require = createRequire(import.meta.url);
    const serverVersion = (
      JSON.parse(readFileSync(require.resolve(`${SERVER_PACKAGE}/package.json`), 'utf8')) as { version: string }
    ).version;
    const fixture = {
      description:
        'Raw sync frames exchanged with the unmodified stock server, recorded by test/server-contract.test.ts. ' +
        `Client clientID ${CLIENT_ID}, room "${ROOM}". Frame = varUint type (0 sync), varUint sub (0 step1, 1 step2, 2 update), varUint8Array payload.`,
      server: `${SERVER_PACKAGE}@${serverVersion}`,
      yjs: (JSON.parse(readFileSync(require.resolve('yjs/package.json'), 'utf8')) as { version: string }).version,
      frames,
    };
    expect(Object.keys(frames).sort()).toEqual([
      'clientStepOneEmpty',
      'clientUpdate',
      'echoUpdate',
      'stepOneAfterUpdate',
      'stepOneOnConnectEmptyRoom',
      'stepTwoReply',
    ]);
    if (!existsSync(fixturePath) || process.env.RECORD_SERVER_FRAMES === '1') {
      mkdirSync(dirname(fixturePath), { recursive: true });
      writeFileSync(fixturePath, `${JSON.stringify(fixture, null, 2)}\n`);
    }
    expect(JSON.parse(readFileSync(fixturePath, 'utf8'))).toEqual(fixture);
  });
});
