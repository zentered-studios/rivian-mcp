import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, mock, test } from 'node:test'
import { emptySession, type Session } from '../../src/rivian-api.ts'
import { METRICS_DAILY_CAP } from '../src/metrics.ts'
import { RVMS } from '../src/parallax.ts'
import { TOPIC_RVMS } from '../src/topics.ts'
import {
  VEHICLE_STATE_LOCK_SUBSCRIPTION,
  VEHICLE_STATE_SUBSCRIPTION,
} from '../src/vehicle-state.ts'
import { double, float, message, payload as proto, varint } from './support/proto.ts'
import './support/cloudflare-stub.ts'

// The Recorder extends a class from `cloudflare:workers`, which the stub provides.
const { Recorder } = await import('../src/recorder.ts')
type Recorder = InstanceType<typeof Recorder>

/** The members the tests reach into. They are private in the class. */
interface Internals {
  onMessage(ws: unknown, vehicles: unknown[], data: string): Promise<void>
  flush(vehicleId: string): Promise<void>
  onCharging(vehicleId: string, ts: number, rvm: string, payload: string): Promise<void>
  flushAll(): Promise<void>
  states: Map<string, { drive: { id: string; endedAt: number | null } | null }>
  alarm(): Promise<void>
  activate(session: Session, email: string): Promise<void>
  onClose(ws: unknown, code: number, reason: string): Promise<void>
  ws: unknown
}

const VEHICLE = { id: 'v', name: null, model: 'R1S', modelYear: 2025 }

class Gate {
  promise: Promise<void>
  open!: () => void
  /** Resolves when a batch has reached the gate. */
  reached = Promise.withResolvers<void>()
  constructor() {
    this.promise = new Promise((resolve) => {
      this.open = resolve
    })
  }
}

/** D1 on node:sqlite, with hooks to hold or fail a batch. */
function fakeD1() {
  const sqlite = new DatabaseSync(':memory:')
  const dir = join(import.meta.dirname, '../migrations')
  for (const f of readdirSync(dir).sort()) sqlite.exec(readFileSync(join(dir, f), 'utf8'))
  const hooks = { gate: null as Gate | null, failNext: false, batches: 0 }
  const statement = (sql: string, args: SQLInputValue[] = []) => ({
    bind: (...bound: SQLInputValue[]) => statement(sql, bound),
    // Shaped like D1Result: the recorder reads meta.changes.
    run: async () => ({
      success: true,
      meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) },
    }),
    all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
    exec: () => sqlite.prepare(sql).run(...args),
  })
  const db = {
    prepare: (sql: string) => statement(sql),
    batch: async (statements: ReturnType<typeof statement>[]) => {
      hooks.batches++
      if (hooks.gate) {
        hooks.gate.reached.resolve()
        await hooks.gate.promise
      }
      if (hooks.failNext) {
        hooks.failNext = false
        throw new Error('D1 unavailable')
      }
      sqlite.exec('BEGIN')
      try {
        for (const s of statements) s.exec()
        sqlite.exec('COMMIT')
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
  }
  return { db, sqlite, hooks }
}

function fakeStorage() {
  const data = new Map<string, unknown>()
  let alarm: number | null = null
  return {
    data,
    get: async (key: string) => structuredClone(data.get(key)),
    put: async (key: string, value: unknown) => void data.set(key, structuredClone(value)),
    delete: async (keys: string | string[]) => {
      for (const key of [keys].flat()) data.delete(key)
    },
    list: async ({ prefix }: { prefix: string }) =>
      new Map([...data].filter(([key]) => key.startsWith(prefix))),
    getAlarm: async () => alarm,
    setAlarm: async (at: number) => {
      alarm = at
    },
  }
}

async function setup(email: string | null = 'owner@example.com') {
  const { db, sqlite, hooks } = fakeD1()
  const storage = fakeStorage()
  await storage.put('session', { ...emptySession(), userSessionToken: 'token' })
  await storage.put('vehicles', [VEHICLE])
  const ctx = { storage, waitUntil: (p: Promise<unknown>) => void p.catch(() => {}) }
  const env = { DB: db, RIVIAN_EMAIL: email ?? undefined }
  const recorder = new Recorder(ctx as never, env as never)
  const internals = recorder as unknown as Internals
  const sent: { id?: string; type: string; payload?: { query?: string } }[] = []
  const socket = { send: (m: string) => void sent.push(JSON.parse(m)), close() {} }
  const send = (message: object) => {
    internals.ws = socket
    return internals.onMessage(socket, [VEHICLE], JSON.stringify(message))
  }
  const gps = (lat: number, ts: number) =>
    send({
      id: 'state:v',
      type: 'next',
      payload: {
        data: {
          vehicleState: {
            gnssLocation: {
              latitude: lat,
              longitude: 0,
              timeStamp: new Date(ts).toISOString(),
              isAuthorized: true,
            },
          },
        },
      },
    })
  const power = (payload: string, ts: number) =>
    send({
      id: 'v',
      type: 'next',
      payload: {
        data: { parallaxMessages: { payload, timestamp: ts, rvm: 'vehicle.power.state' } },
      },
    })
  /** One vehicleState update with door lock fields; null leaves a door out, as Rivian does. */
  const doors = (values: (string | null)[], ts: number, extra: object = {}) =>
    send({
      id: 'state:v',
      type: 'next',
      payload: {
        data: {
          vehicleState: {
            gnssLocation: null,
            ...Object.fromEntries(
              DOOR_FIELDS.map((d, i) => [
                d,
                values[i] === null
                  ? null
                  : { timeStamp: new Date(ts).toISOString(), value: values[i] },
              ]),
            ),
            ...extra,
          },
        },
      },
    })
  const events = () => storedEvents(sqlite)
  return {
    recorder,
    internals,
    sqlite,
    hooks,
    storage,
    gps,
    power,
    doors,
    events,
    sent,
    send,
    ctx,
    env,
  }
}

const DOOR_FIELDS = [
  'doorFrontLeftLocked',
  'doorFrontRightLocked',
  'doorRearLeftLocked',
  'doorRearRightLocked',
]
const LOCKED = ['locked', 'locked', 'locked', 'locked']

/** Stored state events as [kind, ts, value], lock rows first. */
function storedEvents(sqlite: DatabaseSync) {
  return sqlite
    .prepare('SELECT kind, ts, value FROM state_events ORDER BY kind, ts')
    .all()
    .map((r) => [r.kind, r.ts, r.value])
}

/** Parked at lat 0, then 0.001 degree (~111 m) north: opens drive `v-<startTs>`. */
async function openDrive(t: Awaited<ReturnType<typeof setup>>, parkTs: number, startTs: number) {
  await t.gps(0, parkTs)
  await t.gps(0.001, startTs)
}

const SLEEP = 'CAE='
const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
  mock.restoreAll()
})

test('a replayed power sample older than the drive does not close it', async () => {
  const t = await setup()
  await openDrive(t, 1_000_000, 1_005_000)
  await t.gps(0.001, 1_010_000)
  await t.power(SLEEP, 1_000)
  assert.ok(t.internals.states.get('v')?.drive)
})

test('a power sample after the last move still closes the drive', async () => {
  const t = await setup()
  await openDrive(t, 1_000_000, 1_005_000)
  await t.power(SLEEP, 1_020_000)
  assert.equal(t.internals.states.get('v')?.drive, null)
})

test('a point that arrives while a drive closes waits and is not carried into a later drive', async () => {
  const t = await setup()
  await openDrive(t, 1_000, 6_000)
  const gate = new Gate()
  t.hooks.gate = gate
  const closing = t.power(SLEEP, 7_000)
  await gate.reached.promise
  let handled = false
  const moving = t.gps(0.002, 12_000).then(() => {
    handled = true
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(handled, false)
  t.hooks.gate = null
  gate.open()
  await Promise.all([closing, moving])
  await t.internals.flushAll()
  const rows = t.sqlite.prepare('SELECT drive_id, ts FROM points ORDER BY ts').all()
  assert.deepEqual(
    rows.map((r) => [r.drive_id, r.ts]),
    [
      ['v-6000', 6_000],
      ['v-12000', 12_000],
    ],
  )
})

test('points survive a rejected D1 batch', async () => {
  const t = await setup()
  await openDrive(t, 1_000, 6_000)
  t.hooks.failNext = true
  await assert.rejects(t.internals.flush('v'), /D1 unavailable/)
  await t.internals.flush('v')
  const rows = t.sqlite.prepare('SELECT ts FROM points').all()
  assert.deepEqual(
    rows.map((r) => r.ts),
    [6_000],
  )
})

test('an early watchdog alarm does not reconnect during a backoff', async () => {
  const t = await setup()
  let attempts = 0
  globalThis.fetch = (async () => {
    attempts++
    throw new Error('offline')
  }) as typeof fetch
  await t.internals.alarm()
  assert.equal(attempts, 1)
  await t.internals.alarm()
  assert.equal(attempts, 1)
})

test('a power-down close that fails to write is retried as a close', async () => {
  const t = await setup()
  await openDrive(t, 1_000, 6_000)
  t.hooks.failNext = true
  await assert.rejects(t.power(SLEEP, 7_000), /D1 unavailable/)
  // Inside the park grace period, so only the pending close can end the drive.
  mock.method(Date, 'now', () => 8_000)
  ;(t.recorder as unknown as { ws: object }).ws = {}
  await t.internals.alarm()
  const row = t.sqlite.prepare('SELECT ended_at FROM drives WHERE id = ?').get('v-6000')
  assert.equal(row?.ended_at, 6_000)
})

test('a point after a failed close ends the old drive before it opens a new one', async () => {
  const t = await setup()
  await openDrive(t, 1_000, 6_000)
  t.hooks.failNext = true
  await assert.rejects(t.power(SLEEP, 7_000), /D1 unavailable/)
  await t.gps(0.002, 12_000)
  const ended = t.sqlite.prepare('SELECT ended_at FROM drives WHERE id = ?').get('v-6000')
  assert.equal(ended?.ended_at, 6_000)
  assert.equal(t.internals.states.get('v')?.drive?.id, 'v-12000')
})

/** Rivian accepts every code. Anything after sign-in fails, which `activate` records as `lastError`. */
function acceptCodes() {
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    if (!String(init?.body).includes('LoginWithOTP')) throw new Error('offline')
    const tokens = {
      __typename: 'MobileLoginResponse',
      accessToken: 'a',
      refreshToken: 'r',
      userSessionToken: 'u',
    }
    return new Response(JSON.stringify({ data: { loginWithOTP: tokens } }))
  }) as typeof fetch
}

const BINDING = 'b'.repeat(64)
const REDIRECT = 'https://claude.ai/callback?code=c'

const pendingLogin = (email: string) => ({
  session: { ...emptySession(), otpToken: 'otp' },
  email,
  createdAt: Date.now(),
  oauth: { request: { clientId: 'c' }, origin: 'https://worker.test', binding: BINDING },
})

/** Tests have no OAuth KV, so authorization completion returns a fixed redirect. */
function withCompletion<R extends Recorder>(recorder: R): R {
  ;(recorder as unknown as { completeSignIn: () => Promise<string> }).completeSignIn = async () =>
    REDIRECT
  return recorder
}

const signIn = (recorder: Recorder, pendingId: string) =>
  withCompletion(recorder).finishPendingLogin(pendingId, BINDING, '123456')

test('the first sign-in claims the worker and a different account is then refused', async () => {
  acceptCodes()
  const t = await setup(null)
  await t.storage.put('session', emptySession())
  await t.storage.put('pending:a', pendingLogin('First@Example.com'))
  await t.storage.put('pending:b', pendingLogin('other@example.com'))
  assert.equal(await t.recorder.ownerEmail(), null)
  assert.deepEqual(await signIn(t.recorder, 'a'), { result: 'done', redirectTo: REDIRECT })
  assert.equal(await t.recorder.ownerEmail(), 'first@example.com')
  const claimed = await t.storage.get('session')

  const restarted = new Recorder(
    { storage: t.storage, waitUntil() {} } as never,
    { DB: {}, RIVIAN_EMAIL: undefined } as never,
  )
  await assert.rejects(signIn(restarted, 'b'), /different Rivian account/)
  assert.equal(await restarted.ownerEmail(), 'first@example.com')
  assert.deepEqual(await t.storage.get('session'), claimed)
  assert.equal(((await t.storage.get('session')) as Session).userSessionToken, 'u')
})

test('two posts of one code reach Rivian once and get the same redirect', async () => {
  acceptCodes()
  const accept = globalThis.fetch
  let otpCalls = 0
  globalThis.fetch = (async (url: unknown, init?: { body?: string }) => {
    if (String(init?.body).includes('LoginWithOTP')) otpCalls++
    return accept(url as string, init as RequestInit)
  }) as typeof fetch
  const t = await setup('owner@example.com')
  await t.storage.put('pending:a', pendingLogin('owner@example.com'))
  const done = { result: 'done', redirectTo: REDIRECT }
  assert.deepEqual(await Promise.all([signIn(t.recorder, 'a'), signIn(t.recorder, 'a')]), [
    done,
    done,
  ])
  assert.equal(otpCalls, 1)
  // A post that arrives after the check finished gets the stored redirect.
  assert.deepEqual(await signIn(t.recorder, 'a'), done)
  assert.equal(otpCalls, 1)
  assert.equal(((await t.storage.get('session')) as Session).userSessionToken, 'u')
})

test('a configured RIVIAN_EMAIL refuses another account before it claims', async () => {
  acceptCodes()
  const t = await setup('owner@example.com')
  await t.storage.put('pending:b', pendingLogin('other@example.com'))
  await assert.rejects(signIn(t.recorder, 'b'), /different Rivian account/)
  assert.equal(t.storage.data.has('owner'), false)
  assert.equal(((await t.storage.get('session')) as Session).userSessionToken, 'token')
})

test('the owner stays after RIVIAN_EMAIL is removed', async () => {
  acceptCodes()
  const t = await setup('Owner@Example.com')
  await t.storage.put('pending:a', pendingLogin('owner@example.com'))
  await signIn(t.recorder, 'a')
  const restarted = new Recorder(
    { storage: t.storage, waitUntil() {} } as never,
    { DB: {}, RIVIAN_EMAIL: undefined } as never,
  )
  assert.equal(await restarted.ownerEmail(), 'owner@example.com')
})

test('a charging sample retries after its D1 write fails', async () => {
  let attempts = 0
  const db = {
    prepare: () => ({
      bind: () => ({
        run: async () => {
          if (++attempts === 1) throw new Error('D1 unavailable')
        },
      }),
    }),
  }
  const recorder = new Recorder({} as never, { DB: db } as never) as unknown as Internals
  const write = () => recorder.onCharging('v', 1_000, 'charging.session.status', 'CAE=')
  await assert.rejects(write(), /D1 unavailable/)
  await write()
  assert.equal(attempts, 2)
  await write()
  assert.equal(attempts, 2, 'only a successful write advances the sampling watermark')
})

test('a restored drive ignores GPS replay older than its persisted progress', async () => {
  const t = await setup()
  await openDrive(t, 1_000, 6_000)
  await t.gps(0.002, 11_000)
  // Movement updates can be newer than the most recent stored route point.
  await t.gps(0.003, 13_000)
  await t.internals.flush('v')
  const before = await t.storage.get('drive:v')
  const restarted = new Recorder(
    { storage: t.storage, waitUntil() {} } as never,
    { DB: {} } as never,
  ) as unknown as Internals
  const socket = { send() {} }
  restarted.ws = socket
  await restarted.onMessage(
    socket,
    [VEHICLE],
    JSON.stringify({
      id: 'state:v',
      type: 'next',
      payload: {
        data: {
          vehicleState: {
            gnssLocation: {
              latitude: 0,
              longitude: 0,
              timeStamp: new Date(12_000).toISOString(),
            },
          },
        },
      },
    }),
  )
  assert.deepEqual(restarted.states.get('v')?.drive, before)
})

test('an old socket auth rejection cannot erase a freshly accepted login', async () => {
  const t = await setup()
  const oldSocket = { close() {} }
  t.internals.ws = oldSocket
  const discovery = new Gate()
  globalThis.fetch = (async () => {
    discovery.reached.resolve()
    await discovery.promise
    throw new Error('discovery offline')
  }) as typeof fetch
  const login = t.internals.activate(
    { ...emptySession(), userSessionToken: 'fresh-token' },
    'owner@example.com',
  )
  await discovery.reached.promise
  const closed = t.internals.onClose(oldSocket, 4401, 'Expired')
  discovery.open()
  await Promise.all([login, closed])
  assert.equal(((await t.storage.get('session')) as Session).userSessionToken, 'fresh-token')
  assert.equal(t.internals.ws, null)
})

test('the watchdog waits for an in-progress session activation', async () => {
  const t = await setup()
  const discovery = new Gate()
  let requests = 0
  globalThis.fetch = (async () => {
    requests++
    discovery.reached.resolve()
    await discovery.promise
    throw new Error('discovery offline')
  }) as typeof fetch
  const login = t.internals.activate(
    { ...emptySession(), userSessionToken: 'fresh-token' },
    'owner@example.com',
  )
  await discovery.reached.promise
  const alarm = t.internals.alarm()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(requests, 1, 'the watchdog must not open a competing socket')
  discovery.open()
  await Promise.all([login, alarm])
})

test('messages queued from a replaced socket do not affect the current connection', async () => {
  const t = await setup()
  t.internals.ws = { send() {} }
  await t.internals.onMessage(
    { send() {} },
    [VEHICLE],
    JSON.stringify({
      id: 'v',
      type: 'error',
      payload: { message: 'Old subscription rejected' },
    }),
  )
  assert.equal((await t.recorder.status()).lastError, null)
})

const stateSubscriptions = (sent: { id?: string; type: string; payload?: { query?: string } }[]) =>
  sent.filter((m) => m.type === 'subscribe' && m.id === 'state:v').map((m) => m.payload?.query)

test('the vehicleState subscription asks for the door locks', async () => {
  const t = await setup()
  await t.send({ type: 'connection_ack' })
  assert.deepEqual(stateSubscriptions(t.sent), [VEHICLE_STATE_LOCK_SUBSCRIPTION])
})

const VALIDATION = [
  {
    message: 'Cannot query field "doorFrontLeftLocked" on type "VehicleState".',
    extensions: { code: 'GRAPHQL_VALIDATION_FAILED' },
  },
]

test('a rejected lock subscription falls back to GPS only and is not retried', async () => {
  const t = await setup()
  await t.send({ type: 'connection_ack' })
  await t.send({ id: 'state:v', type: 'error', payload: VALIDATION })
  assert.deepEqual(stateSubscriptions(t.sent), [
    VEHICLE_STATE_LOCK_SUBSCRIPTION,
    VEHICLE_STATE_SUBSCRIPTION,
  ])
  const status = await t.recorder.status()
  assert.match(status.lastError ?? '', /Lock fields rejected, recording GPS only/)
  assert.equal(status.lockRecording.state, 'off')

  // An error on the GPS-only subscription is only reported.
  await t.send({ id: 'state:v', type: 'error', payload: [{ message: 'other' }] })
  assert.equal(stateSubscriptions(t.sent).length, 2)
  assert.match((await t.recorder.status()).lastError ?? '', /^Subscription error/)

  // The next connection (Rivian closes every ~3 minutes) stays on GPS only.
  await t.send({ type: 'connection_ack' })
  assert.deepEqual(stateSubscriptions(t.sent).at(-1), VEHICLE_STATE_SUBSCRIPTION)

  // GPS still records drives.
  await openDrive(t, 1_000, 6_000)
  assert.equal(t.internals.states.get('v')?.drive?.id, 'v-6000')
})

test('a next message with errors on the lock subscription falls back to GPS only', async () => {
  const t = await setup()
  await t.send({ type: 'connection_ack' })
  await t.send({ id: 'state:v', type: 'next', payload: { errors: VALIDATION, data: null } })
  // The operation stays open after execution errors, so it is completed before the retry.
  assert.deepEqual(
    t.sent.filter((m) => m.id === 'state:v').map((m) => m.type),
    ['subscribe', 'complete', 'subscribe'],
  )
  assert.deepEqual(stateSubscriptions(t.sent), [
    VEHICLE_STATE_LOCK_SUBSCRIPTION,
    VEHICLE_STATE_SUBSCRIPTION,
  ])
  const status = await t.recorder.status()
  assert.equal(status.lockRecording.state, 'off')
  assert.match(status.lockRecording.detail ?? '', /GRAPHQL_VALIDATION_FAILED/)
  assert.match(status.lastError ?? '', /Lock fields rejected/)
  await openDrive(t, 1_000, 6_000)
  assert.equal(t.internals.states.get('v')?.drive?.id, 'v-6000')
})

test('lock recording reads as waiting until a lock value arrives, then on', async () => {
  const t = await setup()
  await t.send({ type: 'connection_ack' })
  assert.equal((await t.recorder.status()).lockRecording.state, 'waiting')
  // An update without door values does not count.
  await t.doors([null, null, null, null], 1_000)
  assert.equal((await t.recorder.status()).lockRecording.state, 'waiting')
  await t.doors(['locked', null, null, null], 2_000)
  assert.deepEqual((await t.recorder.status()).lockRecording, { state: 'on', detail: null })
})

const TRANSIENT = [{ message: 'Upstream timeout', extensions: { code: 'INTERNAL_SERVER_ERROR' } }]

test('a transient lock query failure uses GPS only for this connection and retries on the next', async () => {
  const t = await setup()
  await t.send({ type: 'connection_ack' })
  await t.send({ id: 'state:v', type: 'error', payload: TRANSIENT })
  assert.deepEqual(stateSubscriptions(t.sent), [
    VEHICLE_STATE_LOCK_SUBSCRIPTION,
    VEHICLE_STATE_SUBSCRIPTION,
  ])
  const status = await t.recorder.status()
  assert.equal(status.lockRecording.state, 'waiting')
  assert.match(status.lockRecording.detail ?? '', /1 of 3/)
  assert.match(status.lastError ?? '', /attempt 1 of 3/)
  await t.send({ type: 'connection_ack' })
  assert.deepEqual(stateSubscriptions(t.sent).at(-1), VEHICLE_STATE_LOCK_SUBSCRIPTION)
  await openDrive(t, 1_000, 6_000)
  assert.equal(t.internals.states.get('v')?.drive?.id, 'v-6000')
})

test('three lock query failures in a row stop the retries', async () => {
  const t = await setup()
  for (let i = 0; i < 3; i++) {
    await t.send({ type: 'connection_ack' })
    await t.send({ id: 'state:v', type: 'next', payload: { errors: TRANSIENT, data: null } })
  }
  const status = await t.recorder.status()
  assert.equal(status.lockRecording.state, 'off')
  assert.match(status.lockRecording.detail ?? '', /3 lock queries in a row failed/)
  assert.match(status.lastError ?? '', /3 times in a row/)
  await t.send({ type: 'connection_ack' })
  assert.deepEqual(stateSubscriptions(t.sent).at(-1), VEHICLE_STATE_SUBSCRIPTION)
})

test('a lock value resets the failure count', async () => {
  const t = await setup()
  const fail = async () => {
    await t.send({ type: 'connection_ack' })
    await t.send({ id: 'state:v', type: 'error', payload: TRANSIENT })
  }
  await fail()
  await fail()
  await t.send({ type: 'connection_ack' })
  await t.doors(LOCKED, 1_000)
  await fail()
  await fail()
  await t.send({ type: 'connection_ack' })
  assert.deepEqual(stateSubscriptions(t.sent).at(-1), VEHICLE_STATE_LOCK_SUBSCRIPTION)
  const status = await t.recorder.status()
  assert.equal(status.lockRecording.state, 'on')
  assert.match(status.lockRecording.detail ?? '', /2 of 3/)
})

test('SUBSCRIPTION_LIMIT_EXCEEDED is reported and is not a lock rejection', async () => {
  const t = await setup()
  await t.send({ type: 'connection_ack' })
  const limit = [
    {
      message: 'Subscription with given values already exists',
      extensions: { code: 'BAD_REQUEST_ERROR', reason: 'SUBSCRIPTION_LIMIT_EXCEEDED' },
    },
  ]
  await t.send({ id: 'state:v', type: 'error', payload: limit })
  await t.send({ id: 'state:v', type: 'next', payload: { errors: limit, data: null } })
  assert.deepEqual(
    t.sent.filter((m) => m.id === 'state:v').map((m) => m.type),
    ['subscribe'],
  )
  const status = await t.recorder.status()
  assert.match(status.lastError ?? '', /^Subscription error/)
  assert.deepEqual(status.lockRecording, { state: 'waiting', detail: null })
})

test('lock changes are stored once each, with the vehicle timestamp', async () => {
  const t = await setup()
  await t.doors(LOCKED, 1_000)
  // Rivian replays the current values on every reconnect.
  await t.doors(LOCKED, 1_000)
  // A later update with the same values is not a change either.
  await t.doors(LOCKED, 1_500)
  // Partial updates: unchanged doors arrive as null.
  await t.doors(['unlocked', null, null, null], 2_000)
  await t.doors([null, null, null, null], 2_500)
  await t.doors(['locked', null, null, null], 3_000)
  assert.deepEqual(t.events(), [
    ['lock', 1_000, 'locked'],
    ['lock', 2_000, 'unlocked'],
    ['lock', 3_000, 'locked'],
  ])
  assert.equal((await t.recorder.status()).vehicleStates[0].lock, 'locked')
})

test('a replayed older door value neither adds nor reorders events', async () => {
  const t = await setup()
  await t.doors(LOCKED, 5_000)
  await t.doors(['unlocked', null, null, null], 4_000)
  assert.deepEqual(t.events(), [['lock', 5_000, 'locked']])
  assert.equal((await t.recorder.status()).vehicleStates[0].lock, 'locked')
})

test('no lock event while a door is unknown', async () => {
  const t = await setup()
  await t.doors(['locked', 'locked', 'locked', null], 1_000)
  assert.deepEqual(t.events(), [])
  assert.equal((await t.recorder.status()).vehicleStates[0].lock, null)
  await t.doors([null, null, null, 'locked'], 2_000)
  assert.deepEqual(t.events(), [['lock', 2_000, 'locked']])
})

test('after an eviction the latest stored event keeps a replay from adding a row', async () => {
  const t = await setup()
  await t.doors(LOCKED, 1_000)
  await t.power('CAE=', 1_000)
  const restarted = new Recorder(t.ctx as never, t.env as never) as unknown as Internals
  const socket = { send() {} }
  restarted.ws = socket
  const send = (message: object) => restarted.onMessage(socket, [VEHICLE], JSON.stringify(message))
  const update = (value: string, ts: number) =>
    send({
      id: 'state:v',
      type: 'next',
      payload: {
        data: {
          vehicleState: Object.fromEntries(
            DOOR_FIELDS.map((d) => [d, { timeStamp: new Date(ts).toISOString(), value }]),
          ),
        },
      },
    })
  const power = (payload: string, ts: number) =>
    send({
      id: 'v',
      type: 'next',
      payload: {
        data: { parallaxMessages: { payload, timestamp: ts, rvm: 'vehicle.power.state' } },
      },
    })
  await update('locked', 1_000)
  await update('locked', 9_000)
  await power('CAE=', 1_000)
  assert.deepEqual(t.events(), [
    ['lock', 1_000, 'locked'],
    ['power', 1_000, 'sleep'],
  ])
  await update('unlocked', 10_000)
  assert.deepEqual(t.events(), [
    ['lock', 1_000, 'locked'],
    ['lock', 10_000, 'unlocked'],
    ['power', 1_000, 'sleep'],
  ])
})

test('power changes are stored on change only', async () => {
  const t = await setup()
  const READY = 'CAM='
  await t.power(SLEEP, 1_000)
  await t.power(SLEEP, 2_000)
  await t.power(READY, 3_000)
  // An older replay after a newer sample is dropped.
  await t.power(SLEEP, 2_500)
  assert.deepEqual(t.events(), [
    ['power', 1_000, 'sleep'],
    ['power', 3_000, 'ready'],
  ])
  assert.equal((await t.recorder.status()).vehicleStates[0].power, 'ready')
})

test('a failed lock event write does not stop GPS recording and is retried', async () => {
  const t = await setup()
  t.sqlite.exec('ALTER TABLE state_events RENAME TO broken')
  const fix = (lat: number, ts: number) => ({
    gnssLocation: {
      latitude: lat,
      longitude: 0,
      timeStamp: new Date(ts).toISOString(),
      isAuthorized: true,
    },
  })
  await t.doors(LOCKED, 1_000, fix(0, 1_000))
  await t.doors([null, null, null, null], 6_000, fix(0.001, 6_000))
  assert.equal(t.internals.states.get('v')?.drive?.id, 'v-6000')
  assert.match((await t.recorder.status()).lastError ?? '', /State event write failed/)
  t.sqlite.exec('ALTER TABLE broken RENAME TO state_events')
  await t.doors([null, null, null, null], 7_000)
  assert.deepEqual(t.events(), [['lock', 1_000, 'locked']])
})

/** Locked doors and sleep power at `now`, with the vehicle's own timestamps at 1 s. */
async function knownState(t: Awaited<ReturnType<typeof setup>>, now: number) {
  mock.method(Date, 'now', () => now)
  await t.doors(LOCKED, 1_000)
  await t.power(SLEEP, 1_000)
  mock.restoreAll()
}
const at = (now: number) => mock.method(Date, 'now', () => now)
const MINUTE = 60_000
const GATEWAY = 'https://rivian.com/api/gql/gateway/graphql'

/** Mocks fetch: the gateway gets `answer`, the websocket upgrade fails. Returns the calls. */
function rivianAnswers(answer: () => Response) {
  const calls: string[] = []
  globalThis.fetch = (async (url: string | URL) => {
    calls.push(String(url))
    return String(url) === GATEWAY ? answer() : new Response('no upgrade', { status: 426 })
  }) as typeof fetch
  return calls
}
const VEHICLES_OK = () =>
  new Response(
    JSON.stringify({
      data: {
        currentUser: {
          vehicles: [{ id: 'v', name: null, vehicle: { model: 'R1S', modelYear: 2025 } }],
        },
      },
    }),
  )
const UNAUTHENTICATED = () =>
  new Response(
    JSON.stringify({
      errors: [{ message: 'Unauthenticated', extensions: { code: 'UNAUTHENTICATED' } }],
    }),
  )
const token = async (t: Awaited<ReturnType<typeof setup>>) =>
  ((await t.storage.get('session')) as Session).userSessionToken

test('a lock fallback writes an unknown lock marker and the next value lands after it', async () => {
  const t = await setup()
  await knownState(t, 10_000)
  at(15_000)
  await t.send({ type: 'connection_ack' })
  mock.restoreAll()
  at(20_000)
  await t.send({ id: 'state:v', type: 'error', payload: TRANSIENT })
  assert.equal((await t.recorder.status()).vehicleStates[0].lock, null)
  // The retry replays the doors with their old timestamp: stored at receipt, after the marker.
  await t.send({ type: 'connection_ack' })
  mock.restoreAll()
  at(30_000)
  await t.doors(LOCKED, 1_000)
  assert.deepEqual(t.events(), [
    ['lock', 1_000, 'locked'],
    ['lock', 20_000, 'unknown'],
    ['lock', 30_000, 'locked'],
    ['power', 1_000, 'sleep'],
  ])
})

test('clearing the session writes unknown markers at the last message time', async () => {
  const t = await setup()
  await knownState(t, 10_000)
  rivianAnswers(() => new Response('', { status: 401 }))
  at(50_000)
  await t.internals.onClose(t.internals.ws, 4401, 'Expired')
  assert.deepEqual(t.events(), [
    ['lock', 1_000, 'locked'],
    ['lock', 10_000, 'unknown'],
    ['power', 1_000, 'sleep'],
    ['power', 10_000, 'unknown'],
  ])
})

test('a reconnect after a long silence writes one marker per kind at the last message time', async () => {
  const t = await setup()
  await knownState(t, 10_000)
  at(10_000 + 11 * MINUTE)
  await t.send({ type: 'connection_ack' })
  await t.send({ type: 'connection_ack' })
  assert.deepEqual(t.events(), [
    ['lock', 1_000, 'locked'],
    ['lock', 10_000, 'unknown'],
    ['power', 1_000, 'sleep'],
    ['power', 10_000, 'unknown'],
  ])
  // The replay after the marker is known true at receipt.
  await t.doors(LOCKED, 1_000)
  await t.power(SLEEP, 1_000)
  assert.deepEqual(t.events(), [
    ['lock', 1_000, 'locked'],
    ['lock', 10_000, 'unknown'],
    ['lock', 10_000 + 11 * MINUTE, 'locked'],
    ['power', 1_000, 'sleep'],
    ['power', 10_000, 'unknown'],
    ['power', 10_000 + 11 * MINUTE, 'sleep'],
  ])
})

test('the normal reconnect every few minutes writes no marker and no row', async () => {
  const t = await setup()
  await knownState(t, 10_000)
  at(10_000 + 3 * MINUTE)
  await t.send({ type: 'connection_ack' })
  await t.doors(LOCKED, 1_000)
  await t.power(SLEEP, 1_000)
  assert.deepEqual(t.events(), [
    ['lock', 1_000, 'locked'],
    ['power', 1_000, 'sleep'],
  ])
})

test('after an eviction the persisted message time finds the gap', async () => {
  const t = await setup()
  await knownState(t, 10_000)
  assert.equal(t.storage.data.has('lastMessageAt'), false, 'no write per message')
  at(15_000)
  await t.internals.alarm()
  assert.equal(t.storage.data.get('lastMessageAt'), 10_000)
  mock.restoreAll()
  const restarted = new Recorder(t.ctx as never, t.env as never) as unknown as Internals
  const socket = { send() {} }
  restarted.ws = socket
  at(10_000 + 20 * MINUTE)
  await restarted.onMessage(socket, [VEHICLE], JSON.stringify({ type: 'connection_ack' }))
  assert.deepEqual(t.events(), [
    ['lock', 1_000, 'locked'],
    ['lock', 10_000, 'unknown'],
    ['power', 1_000, 'sleep'],
    ['power', 10_000, 'unknown'],
  ])
})

test('an auth close keeps a session that still works over HTTP and backs off', async () => {
  const t = await setup()
  await knownState(t, 10_000)
  const calls = rivianAnswers(VEHICLES_OK)
  await t.internals.onClose(t.internals.ws, 4403, 'Forbidden')
  assert.deepEqual(calls, [GATEWAY])
  assert.equal(await token(t), 'token')
  const status = await t.recorder.status()
  assert.match(status.lastError ?? '', /4403 Forbidden.*still works over HTTP/)
  assert.ok(((await t.storage.getAlarm()) ?? 0) > Date.now(), 'a backoff is scheduled')
})

test('an Unauthenticated close reason checks the session like 4401', async () => {
  const t = await setup()
  await knownState(t, 10_000)
  rivianAnswers(UNAUTHENTICATED)
  await t.internals.onClose(t.internals.ws, 4500, 'Unauthenticated')
  assert.equal(await token(t), '')
  assert.match((await t.recorder.status()).lastError ?? '', /Reconnect the Rivian connector/)
})

test('an UNAUTHENTICATED subscription update ends the session, not the lock fields', async () => {
  const t = await setup()
  await knownState(t, 10_000)
  rivianAnswers(UNAUTHENTICATED)
  at(20_000)
  await t.send({
    id: 'state:v',
    type: 'next',
    payload: {
      data: null,
      errors: [{ message: 'Unauthenticated', extensions: { code: 'UNAUTHENTICATED' } }],
    },
  })
  assert.equal(t.internals.ws, null)
  assert.equal(await token(t), '')
  const status = await t.recorder.status()
  assert.match(
    status.lastError ?? '',
    /^Rivian rejected the session \(subscription state:v: UNAUTHENTICATED\)/,
  )
  assert.equal(status.lockRecording.state, 'on', 'the lock fields are not blamed')
})

test('an update with errors and no data does not count as a message', async () => {
  const t = await setup()
  await knownState(t, 10_000)
  at(20_000)
  await t.send({
    id: 'state:v',
    type: 'next',
    payload: { data: { vehicleState: null }, errors: [{ message: 'Internal error' }] },
  })
  assert.equal((await t.recorder.status()).lastMessageAt, 10_000)
})

test('a silent feed is stale, writes markers, checks the session once and reconnects', async () => {
  const t = await setup()
  await knownState(t, 10_000)
  const calls = rivianAnswers(VEHICLES_OK)
  at(10_000 + 11 * MINUTE)
  assert.equal((await t.recorder.status()).stale, true)
  await t.internals.alarm()
  assert.equal(calls.filter((c) => c === GATEWAY).length, 1, 'one session check')
  assert.equal(calls.length, 2, 'then a fresh socket')
  assert.equal(await token(t), 'token')
  assert.deepEqual(t.events(), [
    ['lock', 1_000, 'locked'],
    ['lock', 10_000, 'unknown'],
    ['power', 1_000, 'sleep'],
    ['power', 10_000, 'unknown'],
  ])
  mock.restoreAll()
  at(10_000 + 12 * MINUTE)
  t.internals.ws = null
  await t.internals.alarm()
  assert.equal(calls.filter((c) => c === GATEWAY).length, 1, 'no second check within 15 min')
})

test('a silent feed with a rejected session clears it', async () => {
  const t = await setup()
  await knownState(t, 10_000)
  rivianAnswers(UNAUTHENTICATED)
  at(10_000 + 11 * MINUTE)
  await t.internals.alarm()
  assert.equal(await token(t), '')
  const status = await t.recorder.status()
  assert.equal(status.loggedIn, false)
  assert.equal(status.stale, false, 'signed out is reported as signed out, not stale')
  assert.match(
    status.lastError ?? '',
    /^No data from Rivian for 11 min: Rivian rejected the session/,
  )
})

test('a silent feed answered by an HTML page keeps the session and does not blame it', async () => {
  const t = await setup()
  await knownState(t, 10_000)
  rivianAnswers(() => new Response('<html>Not found</html>', { status: 404 }))
  at(10_000 + 11 * MINUTE)
  await t.internals.alarm()
  assert.equal(await token(t), 'token')
  const status = await t.recorder.status()
  assert.equal(status.stale, true)
  assert.equal(
    status.lastError,
    'No data from Rivian for 11 min, and the session check failed: Rivian sent an unexpected response (HTTP 404). It may have blocked the request or moved the endpoint. Try again later.',
  )
  assert.equal(status.lastErrorAt, 10_000 + 11 * MINUTE)
})

test('the last error survives an eviction', async () => {
  const t = await setup()
  await knownState(t, 10_000)
  rivianAnswers(UNAUTHENTICATED)
  at(10_000 + 11 * MINUTE)
  await t.internals.alarm()
  const restarted = new Recorder(t.ctx as never, t.env as never)
  const status = await restarted.status()
  assert.match(status.lastError ?? '', /Rivian rejected the session/)
  assert.equal(status.lastErrorAt, 10_000 + 11 * MINUTE)
  assert.equal(status.lastMessageAt, 10_000)
})

test('a sign-in stores when the session was accepted', async () => {
  const t = await setup()
  rivianAnswers(VEHICLES_OK)
  at(5_000)
  await t.internals.activate({ ...emptySession(), userSessionToken: 'fresh' }, 'owner@example.com')
  assert.equal((await t.recorder.status()).sessionAt, 5_000)
})

const RANGE = 'dynamics.vehicle.range'
const RANGE_ID = `px:${RANGE}:v`
const POWER_KW = 'charging.session.power'
/** One message on a per-topic subscription. */
const topic = (t: Awaited<ReturnType<typeof setup>>, rvm: string, payload: string, ts: number) =>
  t.send({
    id: `px:${rvm}:v`,
    type: 'next',
    payload: { data: { parallaxMessages: { payload, timestamp: String(ts), rvm } } },
  })
const topicRows = (sqlite: DatabaseSync) =>
  sqlite
    .prepare('SELECT vehicle_id, rvm, ts, payload, data FROM topic_samples ORDER BY rvm, ts')
    .all()
    .map((r) => ({ ...r }))

test('connection_ack keeps the main parallax subscribe and adds one subscribe per topic', async () => {
  const t = await setup()
  await t.send({ type: 'connection_ack' })
  const sent = t.sent as unknown as {
    id: string
    type: string
    payload: { operationName: string; query: string; variables: object }
  }[]
  assert.deepEqual(
    sent.find((m) => m.id === 'v'),
    {
      id: 'v',
      type: 'subscribe',
      payload: {
        operationName: 'ParallaxMessages',
        query: `subscription ParallaxMessages($vehicleId: String!, $rvms: [String!]) {
  parallaxMessages(vehicleId: $vehicleId, rvms: $rvms) { payload timestamp rvm }
}`,
        variables: { vehicleId: 'v', rvms: RVMS },
      },
    },
  )
  const main = sent.find((m) => m.id === 'v')?.payload.query
  const topics = sent.filter((m) => m.id.startsWith('px:'))
  assert.equal(topics.length, TOPIC_RVMS.length)
  assert.deepEqual(
    topics.map((m) => m.id),
    TOPIC_RVMS.map((rvm) => `px:${rvm}:v`),
  )
  for (const [i, m] of topics.entries()) {
    assert.equal(m.type, 'subscribe')
    assert.equal(m.payload.query, main)
    assert.deepEqual(m.payload.variables, { vehicleId: 'v', rvms: [TOPIC_RVMS[i]] })
  }
  assert.equal((await t.recorder.status()).extraTopics.subscribed, 68)
})

test('a topic message writes one row with the raw payload and decoded data', async () => {
  const t = await setup()
  at(50_000)
  await topic(t, RANGE, 'COMCEAEYAQ==', 1_000)
  await topic(t, 'security.alarm.state', 'CAE=', 1_000)
  await topic(t, 'comfort.cabin.pet_mode_status', '', 1_000)
  assert.deepEqual(topicRows(t.sqlite), [
    {
      vehicle_id: 'v',
      rvm: 'comfort.cabin.pet_mode_status',
      ts: 1_000,
      payload: '',
      data: null,
    },
    {
      vehicle_id: 'v',
      rvm: RANGE,
      ts: 1_000,
      payload: 'COMCEAEYAQ==',
      data: '{"rangeKm":355}',
    },
    { vehicle_id: 'v', rvm: 'security.alarm.state', ts: 1_000, payload: 'CAE=', data: null },
  ])
  assert.equal((await t.recorder.status()).lastMessageAt, 50_000)
})

test('a replayed topic message adds no row, also after an eviction', async () => {
  const t = await setup()
  await topic(t, RANGE, 'COMCEAEYAQ==', 1_000)
  await topic(t, RANGE, 'COMCEAEYAQ==', 1_000)
  const restarted = new Recorder(t.ctx as never, t.env as never) as unknown as Internals
  const socket = { send() {} }
  restarted.ws = socket
  await restarted.onMessage(
    socket,
    [VEHICLE],
    JSON.stringify({
      id: RANGE_ID,
      type: 'next',
      payload: {
        data: { parallaxMessages: { payload: 'COMCEAEYAQ==', timestamp: 1_000, rvm: RANGE } },
      },
    }),
  )
  assert.equal(topicRows(t.sqlite).length, 1)
})

test('an unchanged topic payload with a newer timestamp adds no row', async () => {
  const t = await setup()
  await topic(t, 'security.alarm.state', 'CAE=', 1_000)
  await topic(t, 'security.alarm.state', 'CAE=', 2_000)
  await topic(t, 'security.alarm.state', 'CAI=', 3_000)
  assert.deepEqual(
    topicRows(t.sqlite).map((r) => [r.ts, r.payload]),
    [
      [1_000, 'CAE='],
      [3_000, 'CAI='],
    ],
  )
})

test('a change inside the topic interval is held back and written by the alarm', async () => {
  const t = await setup()
  at(1_000_000)
  await topic(t, POWER_KW, 'DTMzsz8=', 1_000_000)
  // 1.5 kW ten seconds later: inside the 60 s interval.
  await topic(t, POWER_KW, 'DQAAwD8=', 1_010_000)
  assert.equal(topicRows(t.sqlite).length, 1)
  mock.restoreAll()
  at(1_030_000)
  await t.internals.alarm()
  assert.equal(topicRows(t.sqlite).length, 1, 'not before the interval passed')
  mock.restoreAll()
  at(1_061_000)
  await t.internals.alarm()
  assert.deepEqual(
    topicRows(t.sqlite).map((r) => [r.ts, r.data]),
    [
      [1_000_000, '{"powerKw":1.4}'],
      [1_010_000, '{"powerKw":1.5}'],
    ],
  )
  await t.internals.alarm()
  assert.equal(topicRows(t.sqlite).length, 2, 'written once')
})

test('a different payload with an older timestamp is stored', async () => {
  const t = await setup()
  const KEYS = 'device_table.vas_keyper.devices'
  // One message per key: the second key carries an older timestamp.
  await topic(t, KEYS, 'CgIYAw==', 2_000)
  await topic(t, KEYS, 'CgIYAg==', 1_000)
  // Replays of both on reconnect add no row and use no budget.
  await topic(t, KEYS, 'CgIYAw==', 2_000)
  await topic(t, KEYS, 'CgIYAg==', 1_000)
  assert.deepEqual(
    topicRows(t.sqlite).map((r) => [r.ts, r.payload]),
    [
      [1_000, 'CgIYAg=='],
      [2_000, 'CgIYAw=='],
    ],
  )
})

test('replays that hit the primary key use none of the hourly budget', async () => {
  const t = await setup()
  for (let i = 0; i < 200; i++)
    await topic(t, 'dynamics.vehicle.gear', i % 2 ? 'CAI=' : 'CAE=', 1_000 + (i % 2))
  assert.equal(topicRows(t.sqlite).length, 2)
  assert.deepEqual((await t.recorder.status()).extraTopics.throttled, [])
})

/** A dynamics.vehicle.gnss payload: fields 1 and 2 are doubles (lat, lon). */
function gnssPayload(lat: number, lon: number): string {
  const bytes = new Uint8Array(18)
  const view = new DataView(bytes.buffer)
  bytes[0] = 0x09
  view.setFloat64(1, lat, true)
  bytes[9] = 0x11
  view.setFloat64(10, lon, true)
  return btoa(String.fromCharCode(...bytes))
}

test('a GNSS message on the main subscription writes one topic row and still extends the drive', async () => {
  const t = await setup()
  await openDrive(t, 1_000, 6_000)
  const before = t.internals.states.get('v')?.drive as unknown as { distanceM: number }
  const distance = before.distanceM
  const payload = gnssPayload(0.002, 0)
  await t.send({
    id: 'v',
    type: 'next',
    payload: {
      data: { parallaxMessages: { payload, timestamp: '12000', rvm: 'dynamics.vehicle.gnss' } },
    },
  })
  const drive = t.internals.states.get('v')?.drive as unknown as {
    id: string
    distanceM: number
    lastStoredAt: number
  }
  assert.equal(drive.id, 'v-6000')
  assert.ok(drive.distanceM > distance, 'the drive grew')
  assert.equal(drive.lastStoredAt, 12_000)
  assert.deepEqual(topicRows(t.sqlite), [
    { vehicle_id: 'v', rvm: 'dynamics.vehicle.gnss', ts: 12_000, payload, data: null },
  ])
  // Power and odometer from the main subscription are copied too.
  await t.power('CAM=', 13_000)
  assert.deepEqual(
    topicRows(t.sqlite).map((r) => r.rvm),
    ['dynamics.vehicle.gnss', 'vehicle.power.state'],
  )
})

const TOPIC_MISSING = [
  {
    message: 'Unknown rvm "body.windows.states".',
    extensions: { code: 'GRAPHQL_VALIDATION_FAILED' },
  },
]

test('a rejected topic is not asked again and the main recording goes on', async () => {
  const t = await setup()
  await t.send({ type: 'connection_ack' })
  await t.send({ id: 'px:body.windows.states:v', type: 'error', payload: TOPIC_MISSING })
  const status = await t.recorder.status()
  assert.deepEqual(status.extraTopics.rejected, ['body.windows.states'])
  assert.equal(status.extraTopics.subscribed, 67)
  assert.equal(status.lastError, null, 'topic failures do not overwrite lastError')
  t.sent.length = 0
  await t.send({ type: 'connection_ack' })
  const ids = t.sent.map((m) => m.id)
  assert.ok(!ids.includes('px:body.windows.states:v'))
  assert.equal(ids.filter((id) => id?.startsWith('px:')).length, 67)
  assert.ok(ids.includes('v') && ids.includes('state:v'))

  await openDrive(t, 1_000, 6_000)
  assert.equal(t.internals.states.get('v')?.drive?.id, 'v-6000')
  await t.send({
    id: 'v',
    type: 'next',
    payload: {
      data: {
        parallaxMessages: { payload: 'CAIQAxgB', timestamp: 7_000, rvm: 'charging.session.status' },
      },
    },
  })
  assert.equal(t.sqlite.prepare('SELECT COUNT(*) AS n FROM charge_samples').get()?.n, 1)
})

test('a topic update with errors and no data ends that operation and retries next connection', async () => {
  const t = await setup()
  await t.send({ type: 'connection_ack' })
  await t.send({ id: RANGE_ID, type: 'next', payload: { errors: TRANSIENT, data: null } })
  assert.deepEqual(
    t.sent.filter((m) => m.id === RANGE_ID).map((m) => m.type),
    ['subscribe', 'complete'],
  )
  const status = await t.recorder.status()
  assert.deepEqual(status.extraTopics.failed, [RANGE])
  assert.deepEqual(status.extraTopics.rejected, [])
  assert.equal(status.lastError, null)
  await t.send({ type: 'connection_ack' })
  assert.equal(t.sent.filter((m) => m.id === RANGE_ID && m.type === 'subscribe').length, 2)
  assert.deepEqual((await t.recorder.status()).extraTopics.failed, [])
})

test('a failed topic write does not reject, sets lastError and is retried', async () => {
  const t = await setup()
  t.sqlite.exec('ALTER TABLE topic_samples RENAME TO broken')
  await topic(t, RANGE, 'COMCEAEYAQ==', 1_000)
  assert.match((await t.recorder.status()).lastError ?? '', /Topic sample write failed/)
  t.sqlite.exec('ALTER TABLE broken RENAME TO topic_samples')
  await topic(t, RANGE, 'COMCEAEYAQ==', 1_000)
  assert.equal(topicRows(t.sqlite).length, 1)
})

test('the hourly budget stops a topic at 120 rows', async () => {
  const t = await setup()
  for (let i = 0; i < 121; i++) {
    await topic(t, 'dynamics.vehicle.gear', i % 2 ? 'CAI=' : 'CAE=', 1_000 + i)
  }
  assert.equal(topicRows(t.sqlite).length, 120)
  assert.deepEqual((await t.recorder.status()).extraTopics.throttled, ['dynamics.vehicle.gear'])
  // Other topics keep their own budget.
  await topic(t, RANGE, 'COMCEAEYAQ==', 1_000)
  assert.equal(topicRows(t.sqlite).length, 121)
})

test('an UNAUTHENTICATED error on a topic subscription ends the session', async () => {
  const t = await setup()
  await knownState(t, 10_000)
  rivianAnswers(UNAUTHENTICATED)
  at(20_000)
  await t.send({
    id: RANGE_ID,
    type: 'error',
    payload: [{ message: 'Unauthenticated', extensions: { code: 'UNAUTHENTICATED' } }],
  })
  assert.equal(t.internals.ws, null)
  assert.equal(await token(t), '')
  const status = await t.recorder.status()
  assert.match(
    status.lastError ?? '',
    /^Rivian rejected the session \(subscription px:dynamics\.vehicle\.range:v: UNAUTHENTICATED\)/,
  )
  assert.deepEqual(status.extraTopics.rejected, [])
})

const PARKED = 'energy_edge_compute.graphs.parked_energy_distributions'
/** A parked_energy_distributions payload: total kWh of the 24-hour and the session window. */
const parkedPayload = (day: number, session: number) =>
  proto(message(1, float(1, day)), message(3, float(1, session)))
const metricRows = (sqlite: DatabaseSync, metric?: string) =>
  sqlite
    .prepare(
      `SELECT metric, ts, value, label FROM metrics${metric ? ' WHERE metric = ?' : ''} ORDER BY metric, ts`,
    )
    .all(...(metric ? [metric] : []))
    .map((r) => ({ ...r }))

test('a stored topic row writes its metric rows at the same ts; a replay adds none', async () => {
  const t = await setup()
  await topic(t, RANGE, 'COMCEAEYAQ==', 1_000)
  await topic(t, RANGE, 'COMCEAEYAQ==', 1_000)
  await topic(t, 'dynamics.vehicle.location', 'CAI=', 1_000)
  assert.deepEqual(metricRows(t.sqlite), [
    { metric: 'location', ts: 1_000, value: null, label: 'home' },
    { metric: 'range_km', ts: 1_000, value: 355, label: null },
  ])
})

test('parked energy metrics hold the newest row of their 10-minute bucket', async () => {
  const t = await setup()
  await topic(t, PARKED, parkedPayload(0.5, 0.1), 1_200_000)
  await topic(t, PARKED, parkedPayload(0.75, 0.25), 1_320_000)
  // An older row of the same bucket arrives late: stored raw, the bucket keeps the newest.
  await topic(t, PARKED, parkedPayload(9, 9), 1_260_000)
  await topic(t, PARKED, parkedPayload(1, 0.5), 1_800_000)
  assert.equal(topicRows(t.sqlite).length, 4, 'every raw row is stored')
  assert.deepEqual(metricRows(t.sqlite, 'parked_24h_kwh'), [
    { metric: 'parked_24h_kwh', ts: 1_200_000, value: 0.75, label: null },
    { metric: 'parked_24h_kwh', ts: 1_800_000, value: 1, label: null },
  ])
  // The backfill gives the same rows.
  t.sqlite.exec('DELETE FROM metrics')
  await backfill(t, Date.UTC(2026, 11, 13, 12))
  assert.deepEqual(metricRows(t.sqlite, 'parked_24h_kwh'), [
    { metric: 'parked_24h_kwh', ts: 1_200_000, value: 0.75, label: null },
    { metric: 'parked_24h_kwh', ts: 1_800_000, value: 1, label: null },
  ])
})

test('a failing metric write leaves raw topics, drives, charging and power intact', async () => {
  const t = await setup()
  t.sqlite.exec('ALTER TABLE metrics RENAME TO metrics_off')
  await openDrive(t, 1_000, 6_000)
  await topic(t, RANGE, 'COMCEAEYAQ==', 7_000)
  await t.power('CAM=', 8_000)
  await t.send({
    id: 'v',
    type: 'next',
    payload: {
      data: {
        parallaxMessages: { payload: 'CAIQAxgB', timestamp: 9_000, rvm: 'charging.session.status' },
      },
    },
  })
  await t.send({
    id: 'v',
    type: 'next',
    payload: {
      data: {
        parallaxMessages: {
          payload: 'CIH4Aw==',
          timestamp: 10_000,
          rvm: 'dynamics.vehicle.odometer',
        },
      },
    },
  })
  await t.gps(0.002, 11_000)
  await t.internals.flushAll()
  const count = (table: string) => t.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n
  assert.deepEqual(
    topicRows(t.sqlite).map((r) => r.rvm),
    ['dynamics.vehicle.odometer', RANGE, 'vehicle.power.state'],
  )
  assert.equal(count('charge_samples'), 1)
  assert.equal(count('drives'), 1)
  assert.ok(Number(count('points')) >= 2)
  assert.deepEqual(t.events(), [['power', 8_000, 'ready']])
  assert.equal(t.internals.states.get('v')?.drive?.id, 'v-6000')
  const status = await t.recorder.status()
  assert.match(status.lastError ?? '', /^Metric write failed \(dynamics\.vehicle\.odometer\)/)
  assert.equal(await t.storage.get('metricsRepairFrom'), 7_000)
  assert.equal(status.metrics?.repairFrom, 7_000)

  // Once the table is back, the alarm backfill repairs the missing rows.
  t.sqlite.exec('ALTER TABLE metrics_off RENAME TO metrics')
  await t.storage.put('metricsVersion', 1)
  await backfill(t, Date.UTC(2026, 11, 13, 12))
  assert.deepEqual(metricRows(t.sqlite), [
    { metric: 'odometer_km', ts: 10_000, value: 64513, label: null },
    { metric: 'range_km', ts: 7_000, value: 355, label: null },
  ])
  assert.equal(await t.storage.get('metricsRepairFrom'), undefined)
  assert.deepEqual((await t.recorder.status()).metrics, {
    version: 1,
    backfill: 'done',
    repairFrom: null,
  })
})

/** Runs alarms at `now` until the backfill is done or `max` ticks passed. Returns the ticks. */
async function backfill(t: Awaited<ReturnType<typeof setup>>, now: number, max = 20) {
  t.internals.ws = { send() {}, close() {} }
  rivianAnswers(VEHICLES_OK)
  let ticks = 0
  while (ticks < max) {
    at(now)
    await t.storage.put('lastMessageAt', now)
    await t.internals.alarm()
    ticks++
    const state = (await t.recorder.status()).metrics?.backfill
    mock.restoreAll()
    if (state !== 'running') break
  }
  return ticks
}

/** 250 range rows and one tire row, written straight to topic_samples. */
function storedTopics(sqlite: DatabaseSync) {
  const row = sqlite.prepare(
    'INSERT INTO topic_samples (vehicle_id, rvm, ts, payload) VALUES (?, ?, ?, ?)',
  )
  for (let i = 0; i < 250; i++) row.run('v', RANGE, 1_000 + i * 60_000, proto(varint(1, 100 + i)))
  row.run('v', 'dynamics.tires.state', 5_000, proto(message(2, varint(1, 1), double(3, 3.1))))
}

test('the backfill seeds the latest rows, then pages through topic_samples and is idempotent', async () => {
  const t = await setup()
  const now = Date.UTC(2026, 11, 13, 12)
  storedTopics(t.sqlite)
  const raw = topicRows(t.sqlite)
  t.internals.ws = { send() {}, close() {} }
  rivianAnswers(VEHICLES_OK)
  at(now)
  await t.storage.put('lastMessageAt', now)
  await t.internals.alarm()
  mock.restoreAll()
  // Tick 1: only the latest row of each metric topic.
  assert.deepEqual(metricRows(t.sqlite, 'range_km'), [
    { metric: 'range_km', ts: 1_000 + 249 * 60_000, value: 349, label: null },
  ])
  assert.equal((await t.recorder.status()).metrics?.backfill, 'running')
  const ticks = await backfill(t, now)
  assert.equal(ticks, 2, 'two pages of 200 rows')
  const built = metricRows(t.sqlite)
  assert.equal(built.filter((r) => r.metric === 'range_km').length, 250)
  assert.equal(await t.storage.get('metricsVersion'), 1)
  assert.equal(await t.storage.get('metricsBackfill'), undefined)
  // A new run writes the same rows and leaves topic_samples alone.
  await t.storage.delete('metricsVersion')
  await backfill(t, now)
  assert.deepEqual(metricRows(t.sqlite), built)
  assert.deepEqual(topicRows(t.sqlite), raw)
})

test('the daily cap pauses the backfill until the next UTC day', async () => {
  const t = await setup()
  const now = Date.UTC(2026, 11, 13, 12)
  storedTopics(t.sqlite)
  await t.storage.put('metricsVersion', 1)
  await t.storage.put('metricsRepairFrom', 0)
  await t.storage.put('metricsBackfillDay', { day: '2026-12-13', rows: METRICS_DAILY_CAP - 1 })
  await backfill(t, now)
  at(now)
  assert.equal((await t.recorder.status()).metrics?.backfill, 'paused (daily cap)')
  mock.restoreAll()
  const written = metricRows(t.sqlite).length
  assert.ok(written > 0 && written <= 200, 'one page before the cap')
  await backfill(t, now)
  assert.equal(metricRows(t.sqlite).length, written, 'no rows while paused')
  await backfill(t, now + 24 * 3_600_000)
  assert.equal((await t.recorder.status()).metrics?.backfill, 'done')
  assert.equal(metricRows(t.sqlite, 'range_km').length, 250)
})
