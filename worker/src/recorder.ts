// Recorder: one Durable Object that holds the Rivian websocket and records drives, charging
// samples, lock and power changes and other Parallax topics to D1.
// The open websocket keeps the object in memory; a 60 s alarm reconnects it after
// evictions, deploys and errors.

import { DurableObject } from 'cloudflare:workers'
import {
  APOLLO_CLIENT_NAME,
  createCsrfToken,
  emptySession,
  getVehicles,
  login,
  type Session,
  SessionExpiredError,
  type Vehicle,
  validateOtp,
} from '../../src/rivian-api.ts'
import { type LastSample, shouldSample } from './charging.ts'
import {
  close,
  type Drive,
  isOlderPoint,
  onPoint,
  type Point,
  parkedAfterGap,
  shouldClose,
} from './drive.ts'
import {
  type CodeCheck,
  type FinishResult,
  finishPending,
  type LoginDeps,
  ownerEmail,
  recoverConnection,
  type StartResult,
  sameEmail,
  startPending,
} from './logins.ts'
import {
  isBucketed,
  METRIC_BUCKET_MS,
  METRIC_TOPICS,
  METRICS_DAILY_CAP,
  METRICS_VERSION,
  type MetricRow,
  metricTs,
  topicMetrics,
} from './metrics.ts'
import {
  CHARGING_RVMS,
  decodeCharging,
  decodeGnss,
  decodeOdometerKm,
  decodePowerState,
  type PowerState,
  RVM_GNSS,
  RVM_ODOMETER,
  RVM_POWER,
  RVMS,
} from './parallax.ts'
import type { PendingAuthorization, PendingLogin } from './pending.ts'
import { completeSignIn } from './provider.ts'
import { topicCatalogSql } from './queries.ts'
import {
  type DoorLocks,
  eventToStore,
  hasDoorValue,
  type LockState,
  mergeDoorLocks,
  SILENCE_MS,
  type StateEvent,
  type StateKind,
  UNKNOWN,
  vehicleLock,
} from './state-events.ts'
import {
  decodeTopic,
  MAX_ROWS_PER_HOUR,
  parseTopicId,
  pendingDue,
  shouldStore,
  TOPIC_ID_PREFIX,
  TOPIC_RVMS,
  TOPICS,
  type TopicSample,
  topicId,
} from './topics.ts'
import {
  classifyStateError,
  pointFromVehicleState,
  STATE_ID_PREFIX,
  VEHICLE_STATE_LOCK_SUBSCRIPTION,
  VEHICLE_STATE_SUBSCRIPTION,
  type VehicleStateData,
} from './vehicle-state.ts'

const WS_URL = 'https://api.rivian.com/gql-consumer-subscriptions/graphql'
const WATCHDOG_MS = 60_000
/** Rivian closes every connection after ~3 minutes with this code. */
const CLOSE_TTL_EXPIRED = 4420
const CLOSE_AUTH = [4401, 4403]
const RECONNECT_MS = 2_000
const BACKOFF_MIN_MS = 10_000
const BACKOFF_MAX_MS = 15 * 60_000
/**
 * Consecutive failed lock queries before the recorder stops asking for the lock fields until
 * it restarts. A received lock value resets the count.
 */
const MAX_LOCK_FAILURES = 3
/** While the feed stays silent, the session is checked over HTTP at most this often. */
const STALE_CHECK_MS = 15 * 60_000
const RECONNECT_TEXT = 'Reconnect the Rivian connector to sign in again.'
/** Flush buffered points to D1 after this many (one minute at the 5 s interval). */
const FLUSH_POINTS = 12
/** Window of the per-topic row budget, MAX_ROWS_PER_HOUR. */
const HOUR_MS = 60 * 60_000
/** Topic rows the metric backfill reads per alarm. */
const METRICS_PAGE = 200

/**
 * Where the metric backfill stands, in storage under `metricsBackfill`: the next topic rows to
 * read are those of `vehicleId` and `rvm` after `ts`, from `fromTs` on. `version` is the
 * METRICS_VERSION the run builds; a run of an older version starts over.
 */
interface MetricsCursor {
  version: number
  vehicleId: string
  rvm: string
  ts: number
  fromTs: number
}

const INSERT_METRIC = (mode: 'IGNORE' | 'REPLACE') =>
  `INSERT OR ${mode} INTO metrics (vehicle_id, metric, ts, value, label) VALUES (?, ?, ?, ?, ?)`

const PARALLAX_SUBSCRIPTION = `subscription ParallaxMessages($vehicleId: String!, $rvms: [String!]) {
  parallaxMessages(vehicleId: $vehicleId, rvms: $rvms) { payload timestamp rvm }
}`

interface VehicleState {
  drive: Drive | null
  /** The closed form of `drive` while its write is pending, so a retry closes instead of flushing it open. */
  closing: Drive | null
  /** Where the vehicle parked: first point while parked, or the end of the last drive. Not persisted: after an eviction the next point replaces it. */
  parkedAt: Point | null
  /** Latest GPS point. Not persisted. */
  lastPoint: Point | null
  power: PowerState | null
  /** Timestamp of the latest power sample, so a replayed older one cannot replace it. */
  powerAt: number
  odometerKm: number | null
  /** Last known lock per door. Not persisted: after an eviction the subscribe replay refills it. */
  doors: DoorLocks
  /** Latest stored state event per kind. Undefined until read from D1, so an eviction adds no row. */
  events: Partial<Record<StateKind, StateEvent | null>>
}

export interface RecorderStatus {
  loggedIn: boolean
  connected: boolean
  vehicles: Vehicle[]
  openDrives: { vehicleId: string; startedAt: number; distanceM: number }[]
  /** Receive time of the last message that carried data; persisted, so it survives evictions. */
  lastMessageAt: number | null
  /** True when signed in and no data arrived for `staleAfterMs`. */
  stale: boolean
  staleAfterMs: number
  lastError: string | null
  lastErrorAt: number | null
  /** When the current Rivian session was accepted; null for sessions from before this was kept. */
  sessionAt: number | null
  /**
   * `waiting` until the first lock value since the object started, then `on`. `off` once lock
   * fields are dropped for the life of the object; `detail` says why, or names a retry.
   */
  lockRecording: { state: 'waiting' | 'on' | 'off'; detail: string | null }
  /** Live lock and power state per vehicle; null when unknown since the last restart. */
  vehicleStates: { vehicleId: string; lock: LockState | null; power: PowerState | null }[]
  /**
   * Other Parallax topics (topics.ts). `subscribed` counts topics asked for on each connection.
   * `rejected`: Rivian says the topic does not exist; not asked again until the recorder restarts.
   * `failed`: the subscription failed on this connection and is retried on the next.
   * `throttled`: hit MAX_ROWS_PER_HOUR since the recorder started.
   */
  extraTopics: { subscribed: number; rejected: string[]; failed: string[]; throttled: string[] }
  /**
   * Decoded metrics (metrics.ts). Optional: a Recorder from before metrics has none, and
   * describeRecorder must still work against it while a deploy rolls out.
   * `repairFrom`: a metric write failed; the backfill rewrites metrics from this ts on.
   */
  metrics?: {
    version: number
    backfill: 'done' | 'running' | 'paused (daily cap)'
    repairFrom: number | null
  }
}

export class Recorder extends DurableObject<Env> {
  private ws: WebSocket | null = null
  private states = new Map<string, VehicleState>()
  private buffer = new Map<string, Point[]>()
  /** Last stored charging sample per `${vehicleId} ${rvm}`. Lost on eviction, which only adds a row. */
  private lastSamples = new Map<string, LastSample>()
  private backoffMs = 0
  /** No reconnect before this time. The 60 s watchdog alarm still runs, to flush points. */
  private retryAt = 0
  private lastMessageAt: number | null = null
  /** `lastMessageAt` as last written to storage by the watchdog, to skip repeat writes. */
  private storedMessageAt: number | null = null
  /** Start of this object, the silence baseline before any message arrives. */
  private readonly bootAt = Date.now()
  /** Last stale check, so a silent feed costs one HTTP query per STALE_CHECK_MS. */
  private staleCheckedAt: number | null = null
  /** In memory, copied to storage by the watchdog so `recorder_status` keeps it after evictions. */
  private failure: { message: string; at: number } | null = null
  private failureLoaded = false
  private storedFailure: { message: string; at: number } | null = null

  private get lastError(): string | null {
    return this.failure?.message ?? null
  }

  private set lastError(message: string | null) {
    this.failureLoaded = true
    this.failure = message === null ? null : { message, at: Date.now() }
  }
  /** Set when the server rejects the lock fields. In memory: a restart tries them again. */
  private lockFieldsRejected = false
  /** Why the lock fields were dropped, for `recorder_status`. */
  private lockOffReason: string | null = null
  /** True once a door lock value arrived since the object started. */
  private lockValueSeen = false
  /** Failed lock queries since the last lock value, counted once per connection. */
  private lockFailures = 0
  private lockFailedThisConnection = false
  /** Vehicles whose current vehicleState subscription asks for the lock fields. */
  private lockSubscriptions = new Set<string>()
  /** Last stored topic row per `${vehicleId} ${rvm}`. Lost on eviction: the primary key then drops replays. */
  private topicLast = new Map<string, TopicSample>()
  /** The newest change held back by a topic's minMs, per `${vehicleId} ${rvm}`. The alarm stores it. */
  private topicPending = new Map<
    string,
    { vehicleId: string; rvm: string; ts: number; payload: string }
  >()
  /** Rows stored per `${vehicleId} ${rvm}` in the current hour window. */
  private topicBudget = new Map<string, { since: number; rows: number }>()
  /** Topics Rivian says do not exist. In memory: a restart asks again. */
  private rejectedTopics = new Set<string>()
  /** Topics whose subscription failed on this connection. */
  private failedTopics = new Set<string>()
  /** Topics that hit MAX_ROWS_PER_HOUR since the object started. */
  private throttledTopics = new Set<string>()

  /**
   * OAuth sign-in. The typed password logs in to a separate session; the recording session is
   * replaced only once Rivian accepts it, so abandoned or overlapping sign-ins change nothing.
   * Returns a `pendingId` for `finishPendingLogin` when Rivian wants a code. `oauth` is kept with
   * the pending login, so the code step can complete the authorization here.
   */
  async startPendingLogin(
    email: string,
    password: string,
    oauth: PendingAuthorization,
  ): Promise<StartResult> {
    return startPending(this.loginDeps(), email, password, oauth)
  }

  /**
   * Verifies the code against the pending session, makes it the recording session and issues the
   * authorization code. Repeated submissions share one check and get the same redirect.
   * A wrong code throws and keeps the pending session for another try. A startup failure after a
   * valid code does not throw: the login is done, the alarm retries, and `status().lastError`
   * shows the failure. The check runs here, not in the Worker request, so it finishes even when
   * the browser drops the request that started it.
   */
  async finishPendingLogin(
    pendingId: string,
    binding: string,
    code: string,
  ): Promise<FinishResult> {
    return finishPending(this.loginDeps(), pendingId, binding, code)
  }

  /** See `ownerEmail` in logins.ts. */
  async ownerEmail(): Promise<string | null> {
    return ownerEmail(this.env.RIVIAN_EMAIL, await this.ctx.storage.get<string>('owner'))
  }

  private readonly pendingInFlight = new Map<string, CodeCheck>()
  /** Replaced in tests, which have no OAuth KV. */
  private completeSignIn = (oauth: PendingAuthorization) =>
    completeSignIn(this.env, oauth.origin, oauth.request)

  private loginDeps(): LoginDeps {
    const storage = this.ctx.storage
    return {
      store: {
        get: (key) => storage.get<PendingLogin>(key),
        put: (key, value) => storage.put(key, value),
        delete: (keys) => storage.delete(keys as string[]),
        list: (prefix) => storage.list<PendingLogin>({ prefix }),
      },
      login: async (session, email, password) => {
        await createCsrfToken(session)
        return (await login(session, email, password)).mfa
      },
      validateOtp,
      activate: (session, email) => this.activate(session, email),
      complete: (oauth) => this.completeSignIn(oauth),
      newSession: emptySession,
      now: Date.now,
      newId: () => crypto.randomUUID(),
      inFlight: this.pendingInFlight,
    }
  }

  /**
   * Stores a verified session and starts recording. Startup errors go to `lastError`.
   * With no owner yet, this sign-in claims the Worker. The owner is stored on every sign-in, so
   * removing `RIVIAN_EMAIL` later keeps the account. Activation shares the socket/alarm queue,
   * so reconnects and another accepted login cannot overlap discovery or socket replacement.
   */
  private activate(session: Session, email: string): Promise<void> {
    return this.serialize(() => this.activateSession(session, email))
  }

  private async activateSession(session: Session, email: string): Promise<void> {
    const owner = await this.ownerEmail()
    if (owner && !sameEmail(owner, email)) {
      throw new Error('This server records a different Rivian account.')
    }
    // Retire the previous socket before storing fresh credentials. Its late auth rejection
    // must not clear this session, even if vehicle discovery fails and no new socket opens.
    const previous = this.ws
    this.ws = null
    previous?.close(1000, 'Re-login')
    await this.ctx.storage.put('owner', email.trim().toLowerCase())
    await this.ctx.storage.put('session', session)
    await this.ctx.storage.put('sessionAt', Date.now())
    try {
      await this.afterLogin(session)
    } catch (error) {
      await this.fail(error)
    }
  }

  /** The recording session and vehicles, for the live query tools. Throws when signed out. */
  async rivianSession(): Promise<{ session: Session; vehicles: Vehicle[] }> {
    const session = await this.session()
    if (!session.userSessionToken) {
      throw new Error('Not signed in to Rivian. Reconnect the Rivian connector to sign in again.')
    }
    return { session, vehicles: await this.vehicles() }
  }

  async status(): Promise<RecorderStatus> {
    const session = await this.session()
    await this.loadStates()
    await this.loadFailure()
    const vehicles = await this.vehicles()
    const loggedIn = Boolean(session.userSessionToken)
    const lastSeen = await this.lastSeen()
    return {
      loggedIn,
      connected: this.ws?.readyState === WebSocket.OPEN,
      vehicles,
      openDrives: [...this.states.entries()].flatMap(([vehicleId, s]) =>
        s.drive ? [{ vehicleId, startedAt: s.drive.startedAt, distanceM: s.drive.distanceM }] : [],
      ),
      lastMessageAt: lastSeen,
      stale: loggedIn && this.silentFor(lastSeen) > SILENCE_MS,
      staleAfterMs: SILENCE_MS,
      lastError: this.failure?.message ?? null,
      lastErrorAt: this.failure?.at ?? null,
      sessionAt: (await this.ctx.storage.get<number>('sessionAt')) ?? null,
      lockRecording: this.lockFieldsRejected
        ? { state: 'off', detail: this.lockOffReason }
        : {
            state: this.lockValueSeen ? 'on' : 'waiting',
            detail:
              this.lockFailures > 0
                ? `last lock query failed (${this.lockFailures} of ${MAX_LOCK_FAILURES} in a row), retrying on the next connection`
                : null,
          },
      vehicleStates: vehicles.map((v) => {
        const s = this.states.get(v.id)
        return {
          vehicleId: v.id,
          lock: (s && vehicleLock(s.doors)?.value) ?? null,
          power: s?.power ?? null,
        }
      }),
      extraTopics: {
        subscribed: TOPIC_RVMS.filter((rvm) => !this.rejectedTopics.has(rvm)).length,
        rejected: [...this.rejectedTopics],
        failed: [...this.failedTopics].filter((rvm) => !this.rejectedTopics.has(rvm)),
        throttled: [...this.throttledTopics],
      },
      metrics: await this.metricsStatus(),
    }
  }

  private async metricsStatus(): Promise<NonNullable<RecorderStatus['metrics']>> {
    const storage = this.ctx.storage
    const version = await storage.get<number>('metricsVersion')
    const cursor = await storage.get<MetricsCursor>('metricsBackfill')
    const repairFrom = (await storage.get<number>('metricsRepairFrom')) ?? null
    const budget = await storage.get<{ day: string; rows: number }>('metricsBackfillDay')
    const pending = cursor !== undefined || version !== METRICS_VERSION || repairFrom !== null
    const capped = budget?.day === utcDay(Date.now()) && budget.rows >= METRICS_DAILY_CAP
    return {
      version: METRICS_VERSION,
      backfill: !pending ? 'done' : capped ? 'paused (daily cap)' : 'running',
      repairFrom,
    }
  }

  /** Watchdog: closes stale drives, flushes points and reconnects when needed. */
  alarm(): Promise<void> {
    return this.serialize(() => this.watchdog())
  }

  private async watchdog(): Promise<void> {
    await this.loadStates()
    await this.loadFailure()
    const now = Date.now()
    // At most once a minute, so a gap is still found after an eviction or crash.
    if (this.lastMessageAt !== null && this.lastMessageAt !== this.storedMessageAt) {
      await this.ctx.storage.put('lastMessageAt', this.lastMessageAt)
      this.storedMessageAt = this.lastMessageAt
    }
    await this.checkStale(now)
    if (this.failure !== this.storedFailure) {
      await this.ctx.storage.put('lastError', this.failure)
      this.storedFailure = this.failure
    }
    try {
      for (const [vehicleId, state] of this.states) {
        if (state.closing || (state.drive && shouldClose(state.drive, now, null))) {
          await this.finishDrive(vehicleId)
        }
      }
      await this.flushAll()
    } catch (error) {
      // The points stay buffered; the next watchdog alarm writes them again.
      await this.fail(error)
    }
    await this.flushTopics(now)
    try {
      await this.backfillMetrics(now)
    } catch (error) {
      this.lastError = `Metric backfill failed: ${error instanceof Error ? error.message : String(error)}`
    }
    // During a backoff only the flush above runs.
    if (Date.now() >= this.retryAt) await this.reconnect()
    await this.scheduleAlarm()
  }

  /** Receive time of the last data message, from memory or, after an eviction, from storage. */
  private async lastSeen(): Promise<number | null> {
    return this.lastMessageAt ?? (await this.ctx.storage.get<number>('lastMessageAt')) ?? null
  }

  private silentFor(lastSeen: number | null): number {
    return Date.now() - (lastSeen ?? this.bootAt)
  }

  private async loadFailure(): Promise<void> {
    if (this.failureLoaded) return
    this.failureLoaded = true
    this.failure =
      (await this.ctx.storage.get<{ message: string; at: number }>('lastError')) ?? null
    this.storedFailure = this.failure
  }

  /**
   * A signed-in recorder with no data for SILENCE_MS. Marks lock and power unknown from the last
   * message, so the gap is in D1 while it lasts, then checks the session with one HTTP query:
   * a rejected session is cleared, a working one gets a fresh socket. Issue #86: the feed stayed
   * "connected" for 8 days after the session stopped delivering data.
   */
  private async checkStale(now: number): Promise<void> {
    const session = await this.session()
    if (!session.userSessionToken) return
    const lastSeen = await this.lastSeen()
    const silentMs = this.silentFor(lastSeen)
    if (silentMs <= SILENCE_MS) return
    if (this.staleCheckedAt !== null && now - this.staleCheckedAt < STALE_CHECK_MS) return
    this.staleCheckedAt = now
    const since = lastSeen ?? this.bootAt
    const vehicles = await this.vehicles()
    for (const vehicle of vehicles) await this.markUnknown(vehicle.id, ['lock', 'power'], since)
    const silence = `No data from Rivian for ${Math.round(silentMs / 60_000)} min`
    try {
      await getVehicles(session)
    } catch (error) {
      if (error instanceof SessionExpiredError && error.definite) {
        await this.endSession(`${silence}: Rivian rejected the session. ${RECONNECT_TEXT}`, since)
      } else if (error instanceof SessionExpiredError) {
        this.lastError = `${silence}. ${error.message} ${RECONNECT_TEXT}`
      } else {
        this.lastError = `${silence}, and the session check failed: ${error instanceof Error ? error.message : String(error)}`
      }
      return
    }
    this.lastError = `${silence}; the session still works over HTTP, so the feed reconnects.`
    // A fresh connection_init re-subscribes; the reconnect below opens it.
    const ws = this.ws
    this.ws = null
    ws?.close(1000, 'Stale')
    this.retryAt = 0
  }

  /**
   * Rivian refused the session on the feed. The python client treats a 4403 after the ack as
   * possibly transient (bretterer/rivian-python-client src/rivian/ws_monitor.py:349), so one
   * HTTP query checks the session first. Only a working session is kept: it backs off and
   * reconnects. Any failure clears it. There is no refresh to try first: neither
   * bretterer/rivian-python-client nor kaedenbrinkman/rivian-api documents one.
   */
  private async sessionRejected(detail: string): Promise<void> {
    const session = await this.session()
    try {
      await getVehicles(session)
    } catch {
      await this.endSession(
        `Rivian rejected the session (${detail}). ${RECONNECT_TEXT}`,
        this.lastMessageAt ?? Date.now(),
      )
      return
    }
    await this.fail(
      new Error(`Rivian closed the feed (${detail}), but the session still works over HTTP.`),
    )
  }

  /** Clears the recording session and marks lock and power unknown from `since`. */
  private async endSession(message: string, since: number): Promise<void> {
    this.lastError = message
    const session = await this.session()
    await this.ctx.storage.put('session', { ...session, userSessionToken: '' })
    for (const vehicle of await this.vehicles()) {
      await this.markUnknown(vehicle.id, ['lock', 'power'], since)
    }
  }

  private reconnect(): Promise<void> {
    return recoverConnection({
      session: () => this.session(),
      storedVehicleCount: async () => (await this.vehicles()).length,
      discoverVehicles: async (session) => {
        await this.ctx.storage.put('vehicles', await getVehicles(session))
      },
      hasSocket: () => this.ws !== null,
      openSocket: () => this.openSocket(),
      clearError: () => {
        this.lastError = null
      },
      fail: (error) => this.fail(error),
    })
  }

  private async afterLogin(session: Session): Promise<Vehicle[]> {
    const vehicles = await getVehicles(session)
    await this.ctx.storage.put('vehicles', vehicles)
    this.lastError = null
    this.backoffMs = 0
    this.retryAt = 0
    await this.openSocket()
    await this.scheduleAlarm()
    return vehicles
  }

  private async session(): Promise<Session> {
    return (await this.ctx.storage.get<Session>('session')) ?? emptySession()
  }

  private async vehicles(): Promise<Vehicle[]> {
    return (await this.ctx.storage.get<Vehicle[]>('vehicles')) ?? []
  }

  private async scheduleAlarm(ms = WATCHDOG_MS): Promise<void> {
    const at = Date.now() + ms
    const current = await this.ctx.storage.getAlarm()
    if (current === null || current > at) await this.ctx.storage.setAlarm(at)
  }

  private async openSocket(): Promise<void> {
    const session = await this.session()
    const vehicles = await this.vehicles()
    if (!session.userSessionToken || vehicles.length === 0) return

    let ws: WebSocket
    try {
      const res = await fetch(WS_URL, {
        headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'graphql-transport-ws' },
      })
      if (!res.webSocket) throw new Error(`Websocket upgrade failed: HTTP ${res.status}`)
      ws = res.webSocket
    } catch (error) {
      await this.fail(error)
      return
    }
    ws.accept()
    this.ws = ws

    ws.addEventListener('message', (event) => {
      this.ctx.waitUntil(this.onMessage(ws, vehicles, String(event.data)))
    })
    ws.addEventListener('close', (event) => {
      this.ctx.waitUntil(this.onClose(ws, event.code, event.reason))
    })
    ws.addEventListener('error', () => {
      this.ctx.waitUntil(this.onClose(ws, 1006, 'Websocket error'))
    })
    ws.send(
      JSON.stringify({
        type: 'connection_init',
        payload: {
          'client-name': APOLLO_CLIENT_NAME,
          'client-version': '1.13.0-1494',
          'dc-cid': `m-ios-${crypto.randomUUID()}`,
          'u-sess': session.userSessionToken,
        },
      }),
    )
  }

  private queue: Promise<unknown> = Promise.resolve()

  /**
   * Runs tasks one at a time. A task that awaits D1, such as closing a drive, must not
   * interleave with the next GPS point or the alarm, which would change the drive under it.
   */
  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task)
    this.queue = run.catch(() => {})
    return run
  }

  private onMessage(ws: WebSocket, vehicles: Vehicle[], data: string): Promise<void> {
    return this.serialize(() => this.handleMessage(ws, vehicles, data))
  }

  private async handleMessage(ws: WebSocket, vehicles: Vehicle[], data: string): Promise<void> {
    if (this.ws !== ws) return
    const message = JSON.parse(data) as {
      id?: string
      type: string
      payload?: {
        data?: {
          parallaxMessages?: { payload: string; timestamp: string | number; rvm: string }
          vehicleState?: VehicleStateData
        } | null
        errors?: unknown[]
      }
    }
    // An `error` payload is the error list itself; a `next` carries it in `errors`.
    const failed = message.type === 'error' ? message.payload : message.payload?.errors
    if ((message.type === 'next' || message.type === 'error') && isAuthError(failed)) {
      this.ws = null
      ws.close(1000, 'Unauthenticated')
      await this.sessionRejected(`subscription ${message.id}: UNAUTHENTICATED`)
      return
    }
    if (message.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong' }))
    } else if (message.type === 'connection_ack') {
      this.backoffMs = 0
      this.retryAt = 0
      this.lockSubscriptions.clear()
      this.lockFailedThisConnection = false
      this.failedTopics.clear()
      for (const vehicle of vehicles) {
        ws.send(
          JSON.stringify({
            id: vehicle.id,
            type: 'subscribe',
            payload: {
              operationName: 'ParallaxMessages',
              query: PARALLAX_SUBSCRIPTION,
              variables: { vehicleId: vehicle.id, rvms: RVMS },
            },
          }),
        )
        this.subscribeState(ws, vehicle.id, !this.lockFieldsRejected)
        this.subscribeTopics(ws, vehicle.id)
      }
      const lastSeen = await this.lastSeen()
      if (lastSeen !== null && Date.now() - lastSeen > SILENCE_MS) {
        for (const vehicle of vehicles)
          await this.markUnknown(vehicle.id, ['lock', 'power'], lastSeen)
      }
    } else if (
      (message.type === 'next' || message.type === 'error') &&
      message.id?.startsWith(TOPIC_ID_PREFIX)
    ) {
      const topic = parseTopicId(message.id)
      if (!topic) return
      const parallax = message.type === 'next' ? message.payload?.data?.parallaxMessages : null
      if (parallax) {
        await this.onTopic(topic.vehicleId, parallax)
      } else if (message.type === 'error') {
        this.topicFailed(topic.rvm, message.payload)
      } else if (message.payload?.errors?.length) {
        // Execution errors leave the operation open.
        ws.send(JSON.stringify({ id: message.id, type: 'complete' }))
        this.topicFailed(topic.rvm, message.payload.errors)
      }
    } else if (message.type === 'next' && message.id?.startsWith(STATE_ID_PREFIX)) {
      const vehicleId = message.id.slice(STATE_ID_PREFIX.length)
      const errors = message.payload?.errors
      // GPS in the same message still counts, whatever happened to the lock fields.
      await this.onVehicleState(vehicleId, message.payload?.data?.vehicleState)
      if (errors?.length && this.lockSubscriptions.has(vehicleId)) {
        // Execution errors leave the operation open: end it before the GPS-only retry.
        await this.lockQueryFailed(ws, vehicleId, errors, true)
      }
    } else if (message.type === 'next' && message.id) {
      const parallax = message.payload?.data?.parallaxMessages
      if (parallax) await this.onParallax(message.id, parallax)
    } else if (message.type === 'error') {
      const detail = JSON.stringify(message.payload).slice(0, 300)
      const vehicleId = message.id?.startsWith(STATE_ID_PREFIX)
        ? message.id.slice(STATE_ID_PREFIX.length)
        : null
      if (vehicleId !== null && this.lockSubscriptions.has(vehicleId)) {
        await this.lockQueryFailed(ws, vehicleId, message.payload, false)
      } else {
        this.lastError = `Subscription error (${message.id}): ${detail}`
      }
    }
  }

  /**
   * The lock query failed, in an `error` or in a `next` with errors (`open`: the operation is
   * still running). GPS must not depend on the unverified lock fields, so every branch but the
   * subscription limit resubscribes GPS only. Missing fields drop them until a restart; other
   * failures retry on the next connection, up to MAX_LOCK_FAILURES in a row.
   */
  private async lockQueryFailed(
    ws: WebSocket,
    vehicleId: string,
    errors: unknown,
    open: boolean,
  ): Promise<void> {
    const id = `${STATE_ID_PREFIX}${vehicleId}`
    const detail = JSON.stringify(errors).slice(0, 300)
    const kind = classifyStateError(errors)
    if (kind === 'limit') {
      // Not about the lock fields: reported as before lock recording existed.
      this.lastError = `Subscription error (${id}): ${detail}`
      return
    }
    if (open) ws.send(JSON.stringify({ id, type: 'complete' }))
    this.subscribeState(ws, vehicleId, false)
    if (kind === 'transient' && !this.lockFailedThisConnection) {
      this.lockFailedThisConnection = true
      this.lockFailures++
    }
    if (kind === 'missing') {
      this.lockFieldsRejected = true
      this.lockOffReason = `Rivian rejected the lock fields: ${detail}`
      this.lastError = `Lock fields rejected, recording GPS only until the recorder restarts (${id}): ${detail}`
    } else if (this.lockFailures >= MAX_LOCK_FAILURES) {
      this.lockFieldsRejected = true
      this.lockOffReason = `${MAX_LOCK_FAILURES} lock queries in a row failed: ${detail}`
      this.lastError = `Lock query failed ${MAX_LOCK_FAILURES} times in a row, recording GPS only until the recorder restarts (${id}): ${detail}`
    } else {
      this.lastError = `Lock query failed (attempt ${this.lockFailures} of ${MAX_LOCK_FAILURES}), recording GPS only until the next connection (${id}): ${detail}`
    }
    await this.markUnknown(vehicleId, ['lock'], Date.now())
  }

  /**
   * Records that the lock or power state is unknown from `ts` on, and forgets the live
   * values. No row when the latest one is already unknown.
   */
  private async markUnknown(vehicleId: string, kinds: StateKind[], ts: number): Promise<void> {
    // Before state(): loadStates restores open drives only into an empty map.
    await this.loadStates()
    const state = this.state(vehicleId)
    for (const kind of kinds) {
      if (kind === 'lock') state.doors = {}
      else state.power = null
      await this.recordEvent(vehicleId, kind, { ts, value: UNKNOWN })
    }
  }

  /**
   * GPS every 3-7 s, against about once a minute from parallax GNSS, plus the door locks
   * unless the server rejected them. An `error` message ends the operation, so its id is free
   * for the GPS-only retry.
   */
  private subscribeState(ws: WebSocket, vehicleId: string, withLocks: boolean): void {
    if (withLocks) this.lockSubscriptions.add(vehicleId)
    else this.lockSubscriptions.delete(vehicleId)
    ws.send(
      JSON.stringify({
        id: `${STATE_ID_PREFIX}${vehicleId}`,
        type: 'subscribe',
        payload: {
          operationName: 'VehicleState',
          query: withLocks ? VEHICLE_STATE_LOCK_SUBSCRIPTION : VEHICLE_STATE_SUBSCRIPTION,
          variables: { vehicleID: vehicleId },
        },
      }),
    )
  }

  /**
   * One ParallaxMessages subscription per topic and vehicle, so a topic Rivian rejects cannot
   * take the others down. Rejected topics are left out until the recorder restarts.
   */
  private subscribeTopics(ws: WebSocket, vehicleId: string): void {
    for (const rvm of TOPIC_RVMS) {
      if (this.rejectedTopics.has(rvm)) continue
      ws.send(
        JSON.stringify({
          id: topicId(rvm, vehicleId),
          type: 'subscribe',
          payload: {
            operationName: 'ParallaxMessages',
            query: PARALLAX_SUBSCRIPTION,
            variables: { vehicleId, rvms: [rvm] },
          },
        }),
      )
    }
  }

  /**
   * A topic subscription failed. Missing topics are not asked again until a restart; anything
   * else retries on the next connection. Shown in `status().extraTopics`, not in `lastError`.
   */
  private topicFailed(rvm: string, errors: unknown): void {
    if (classifyStateError(errors) === 'missing') this.rejectedTopics.add(rvm)
    else this.failedTopics.add(rvm)
  }

  /** One topic message: stored when it changed, held back when inside the topic's minMs. */
  private async onTopic(
    vehicleId: string,
    msg: { payload: string; timestamp: string | number; rvm: string },
  ): Promise<void> {
    this.lastMessageAt = Date.now()
    const topic = TOPICS[msg.rvm]
    const ts = Number(msg.timestamp)
    if (!topic || !Number.isFinite(ts)) return
    const payload = msg.payload ?? ''
    const key = `${vehicleId} ${msg.rvm}`
    const last = this.topicLast.get(key)
    if (shouldStore(last, ts, payload, topic.minMs)) {
      if (await this.storeTopic(vehicleId, msg.rvm, ts, payload)) this.topicPending.delete(key)
    } else if (last) {
      // Back to the stored value: nothing is left to store.
      if (payload === last.payload) this.topicPending.delete(key)
      else this.topicPending.set(key, { vehicleId, rvm: msg.rvm, ts, payload })
    }
  }

  /** Stores held-back topic changes whose minMs has passed. Called by the watchdog alarm. */
  private async flushTopics(now: number): Promise<void> {
    for (const [key, pending] of this.topicPending) {
      const minMs = TOPICS[pending.rvm]?.minMs ?? 0
      if (!pendingDue(this.topicLast.get(key), now, minMs)) continue
      if (await this.storeTopic(pending.vehicleId, pending.rvm, pending.ts, pending.payload)) {
        this.topicPending.delete(key)
      }
    }
  }

  /**
   * Writes one topic row. Returns false only when the write failed, so the caller keeps the
   * change for a retry. Over the hourly budget the row is dropped. A D1 error goes to
   * `lastError` and never reaches drive, charging or power recording. `topicLast` moves only
   * after a successful write.
   */
  private async storeTopic(
    vehicleId: string,
    rvm: string,
    ts: number,
    payload: string,
  ): Promise<boolean> {
    const key = `${vehicleId} ${rvm}`
    const now = Date.now()
    let budget = this.topicBudget.get(key)
    if (!budget || now - budget.since >= HOUR_MS) {
      budget = { since: now, rows: 0 }
      this.topicBudget.set(key, budget)
    }
    if (budget.rows >= MAX_ROWS_PER_HOUR) {
      this.throttledTopics.add(rvm)
      return true
    }
    const data = decodeTopic(rvm, payload)
    let changes: number
    try {
      const result = await this.env.DB.prepare(
        'INSERT OR IGNORE INTO topic_samples (vehicle_id, rvm, ts, payload, data) VALUES (?, ?, ?, ?, ?)',
      )
        .bind(vehicleId, rvm, ts, payload, data ? JSON.stringify(data) : null)
        .run()
      changes = result.meta.changes
    } catch (error) {
      this.lastError = `Topic sample write failed (${rvm}): ${error instanceof Error ? error.message : String(error)}`
      return false
    }
    // A replay hits the primary key and uses none of the budget.
    if (changes > 0) budget.rows++
    this.topicLast.set(key, { ts, payload })
    if (changes > 0) await this.writeMetrics(vehicleId, rvm, ts, payload)
    return true
  }

  /**
   * Writes the metric rows of a stored topic row. Runs after the raw row and never fails the
   * caller: an error goes to `lastError` and records where the alarm backfill repairs from.
   * A bucketed topic writes only from the newest row of its bucket, so a late older row
   * changes nothing (metrics.ts).
   */
  private async writeMetrics(
    vehicleId: string,
    rvm: string,
    ts: number,
    payload: string,
  ): Promise<void> {
    if (!METRIC_TOPICS.includes(rvm)) return
    const db = this.env.DB
    try {
      const rows = topicMetrics(rvm, payload)
      if (rows.length === 0) return
      const at = metricTs(rvm, ts)
      const bucketed = isBucketed(rvm)
      if (bucketed) {
        const newest = await db
          .prepare(
            'SELECT MAX(ts) AS ts FROM topic_samples WHERE vehicle_id = ? AND rvm = ? AND ts >= ? AND ts < ?',
          )
          .bind(vehicleId, rvm, at, at + METRIC_BUCKET_MS)
          .first<{ ts: number | null }>()
        if (newest?.ts !== ts) return
      }
      await db.batch(this.metricStatements(vehicleId, at, rows, bucketed ? 'REPLACE' : 'IGNORE'))
    } catch (error) {
      this.lastError = `Metric write failed (${rvm}): ${error instanceof Error ? error.message : String(error)}`
      try {
        const from = await this.ctx.storage.get<number>('metricsRepairFrom')
        await this.ctx.storage.put(
          'metricsRepairFrom',
          from === undefined ? ts : Math.min(from, ts),
        )
      } catch {
        // The error above is already reported.
      }
    }
  }

  private metricStatements(
    vehicleId: string,
    ts: number,
    rows: MetricRow[],
    mode: 'IGNORE' | 'REPLACE',
  ): D1PreparedStatement[] {
    const db = this.env.DB
    return rows.map((r) =>
      db.prepare(INSERT_METRIC(mode)).bind(vehicleId, r.metric, ts, r.value, r.label),
    )
  }

  /**
   * Builds metric rows from topic_samples when METRICS_VERSION changed or a metric write failed.
   * Called by the alarm. The first tick of a new version writes the latest row of every metric
   * topic, so readers work at once; later ticks walk the stored rows per vehicle and topic,
   * METRICS_PAGE rows per tick, with INSERT OR REPLACE, so a page written twice gives the same
   * rows. Writes at most METRICS_DAILY_CAP rows per UTC day. Never touches topic_samples.
   */
  private async backfillMetrics(now: number): Promise<void> {
    const storage = this.ctx.storage
    const version = await storage.get<number>('metricsVersion')
    let cursor = await storage.get<MetricsCursor>('metricsBackfill')
    if (cursor && cursor.version !== METRICS_VERSION) cursor = undefined
    const repairFrom = await storage.get<number>('metricsRepairFrom')
    if (!cursor && version === METRICS_VERSION && repairFrom === undefined) return
    const day = utcDay(now)
    const budget = await storage.get<{ day: string; rows: number }>('metricsBackfillDay')
    let rows = budget?.day === day ? budget.rows : 0
    if (rows >= METRICS_DAILY_CAP) return
    const vehicles = (await this.vehicles()).map((v) => v.id)
    const db = this.env.DB

    if (!cursor) {
      const fromTs = version === METRICS_VERSION ? (repairFrom ?? 0) : 0
      // The repair moves into the run. A write that fails from now on sets a new repair point.
      await storage.delete('metricsRepairFrom')
      if (version !== METRICS_VERSION) {
        for (const vehicleId of vehicles) {
          const { results } = await db
            .prepare(topicCatalogSql('topic_samples'))
            .bind(
              vehicleId,
              JSON.stringify(METRIC_TOPICS),
              Number.MAX_SAFE_INTEGER,
              Number.MAX_SAFE_INTEGER - 1,
            )
            .all<{ rvm: string; last_ts: number | null; payload: string | null }>()
          const statements = results.flatMap((r) =>
            r.last_ts === null || r.payload === null
              ? []
              : this.metricStatements(
                  vehicleId,
                  metricTs(r.rvm, r.last_ts),
                  topicMetrics(r.rvm, r.payload),
                  'REPLACE',
                ),
          )
          if (statements.length) await db.batch(statements)
          rows += statements.length
        }
      }
      cursor = vehicles.length
        ? {
            version: METRICS_VERSION,
            vehicleId: vehicles[0],
            rvm: METRIC_TOPICS[0],
            ts: fromTs - 1,
            fromTs,
          }
        : undefined
    } else {
      let read = 0
      while (cursor && read < METRICS_PAGE && rows < METRICS_DAILY_CAP) {
        const limit = METRICS_PAGE - read
        const { results }: { results: { ts: number; payload: string }[] } = await db
          .prepare(
            'SELECT ts, payload FROM topic_samples WHERE vehicle_id = ?1 AND rvm = ?2 AND ts > ?3 AND ts >= ?4 ORDER BY ts LIMIT ?5',
          )
          .bind(cursor.vehicleId, cursor.rvm, cursor.ts, cursor.fromTs, limit)
          .all<{ ts: number; payload: string }>()
        const { vehicleId, rvm } = cursor
        const statements = results.flatMap((r) =>
          this.metricStatements(
            vehicleId,
            metricTs(rvm, r.ts),
            topicMetrics(rvm, r.payload),
            'REPLACE',
          ),
        )
        if (statements.length) await db.batch(statements)
        rows += statements.length
        read += results.length
        const last = results.at(-1)
        cursor =
          results.length === limit && last
            ? { ...cursor, ts: last.ts }
            : nextMetricsCursor(cursor, vehicles)
      }
    }
    await storage.put('metricsBackfillDay', { day, rows })
    if (cursor) {
      await storage.put('metricsBackfill', cursor)
    } else {
      await storage.delete('metricsBackfill')
      await storage.put('metricsVersion', METRICS_VERSION)
    }
  }

  private async onParallax(
    vehicleId: string,
    msg: { payload: string; timestamp: string | number; rvm: string },
  ): Promise<void> {
    // GNSS, odometer and power also go to topic_samples. Write errors stay in storeTopic.
    if (Object.hasOwn(TOPICS, msg.rvm)) await this.onTopic(vehicleId, msg)
    await this.loadStates()
    const ts = Number(msg.timestamp)
    // Receive time, not the vehicle's timestamp: Rivian replays old values on subscribe.
    this.lastMessageAt = Date.now()
    const state = this.state(vehicleId)

    if (CHARGING_RVMS.includes(msg.rvm)) {
      await this.onCharging(vehicleId, ts, msg.rvm, msg.payload)
    } else if (msg.rvm === RVM_POWER) {
      // Rivian replays old samples on subscribe: one from before the drive's last move says
      // nothing about the drive now.
      if (ts < state.powerAt) return
      state.powerAt = ts
      state.power = decodePowerState(msg.payload)
      if (state.power) await this.recordEvent(vehicleId, 'power', { ts, value: state.power })
      if (
        state.drive &&
        ts >= state.drive.lastMovingAt &&
        shouldClose(state.drive, ts, state.power)
      )
        await this.finishDrive(vehicleId)
    } else if (msg.rvm === RVM_ODOMETER) {
      state.odometerKm = decodeOdometerKm(msg.payload) ?? state.odometerKm
    } else if (msg.rvm === RVM_GNSS) {
      const gnss = decodeGnss(msg.payload)
      if (gnss) await this.onPoint(vehicleId, { ...gnss, ts })
    }
  }

  private async onVehicleState(
    vehicleId: string,
    data: VehicleStateData | undefined,
  ): Promise<void> {
    await this.loadStates()
    // Only data counts: an update with errors and no data is not a working feed.
    if (data) this.lastMessageAt = Date.now()
    const state = this.state(vehicleId)
    if (hasDoorValue(data)) {
      this.lockValueSeen = true
      this.lockFailures = 0
    }
    state.doors = mergeDoorLocks(state.doors, data)
    const point = pointFromVehicleState(data)
    if (point) await this.onPoint(vehicleId, point)
    // Checked on every update, so a failed write is retried by the next one.
    const lock = vehicleLock(state.doors)
    if (lock) await this.recordEvent(vehicleId, 'lock', lock)
  }

  /**
   * Stores a lock or power change, or an `unknown` marker; see `eventToStore`. After an
   * eviction the latest row is read first, so a replayed value adds no row. Write errors go to `lastError` and never reach GPS recording;
   * the watermark moves only after a successful write, so the next update retries.
   */
  private async recordEvent(vehicleId: string, kind: StateKind, next: StateEvent): Promise<void> {
    const state = this.state(vehicleId)
    try {
      if (state.events[kind] === undefined) {
        state.events[kind] = await this.env.DB.prepare(
          'SELECT ts, value FROM state_events WHERE vehicle_id = ? AND kind = ? ORDER BY ts DESC LIMIT 1',
        )
          .bind(vehicleId, kind)
          .first<StateEvent>()
      }
      const row = eventToStore(state.events[kind] ?? null, next, Date.now())
      if (!row) return
      await this.env.DB.prepare(
        'INSERT OR IGNORE INTO state_events (vehicle_id, kind, ts, value) VALUES (?, ?, ?, ?)',
      )
        .bind(vehicleId, kind, row.ts, row.value)
        .run()
      state.events[kind] = row
    } catch (error) {
      this.lastError = `State event write failed: ${error instanceof Error ? error.message : String(error)}`
    }
  }

  /** One GPS point from either source. Older points, such as replays on subscribe, are dropped. */
  private async onPoint(vehicleId: string, point: Point): Promise<void> {
    const state = this.state(vehicleId)
    if (isOlderPoint(state.lastPoint, point)) return
    // The in-memory point is lost on eviction, but the persisted drive still provides a
    // watermark. Replays must not move its last-moving position or distance backwards.
    if (state.drive && point.ts < Math.max(state.drive.lastStoredAt, state.drive.lastMovingAt))
      return
    if (state.closing || (state.drive && shouldClose(state.drive, point.ts, null))) {
      await this.finishDrive(vehicleId)
    }
    const { drive, parkedAt, stored } = onPoint(
      state.drive,
      parkedAfterGap(state.parkedAt, state.lastPoint, point),
      vehicleId,
      point,
      state.odometerKm,
    )
    state.drive = drive
    state.parkedAt = parkedAt
    state.lastPoint = point
    if (stored) {
      const points = this.buffer.get(vehicleId) ?? []
      points.push(stored)
      this.buffer.set(vehicleId, points)
      if (points.length >= FLUSH_POINTS) await this.flush(vehicleId)
    }
  }

  private async onCharging(
    vehicleId: string,
    ts: number,
    rvm: string,
    payload: string,
  ): Promise<void> {
    const decoded = decodeCharging(rvm, payload)
    if (!decoded) return
    const data = JSON.stringify(decoded)
    const key = `${vehicleId} ${rvm}`
    if (!shouldSample(rvm, this.lastSamples.get(key), ts, data)) return
    await this.env.DB.prepare(
      'INSERT OR IGNORE INTO charge_samples (vehicle_id, ts, rvm, data, payload) VALUES (?, ?, ?, ?, ?)',
    )
      .bind(vehicleId, ts, rvm, data, payload)
      .run()
    // Failed writes must remain eligible if Rivian sends the sample again.
    this.lastSamples.set(key, { ts, data })
  }

  private onClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    return this.serialize(() => this.handleClose(ws, code, reason))
  }

  private async handleClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    if (this.ws !== ws) return
    this.ws = null
    if (code === CLOSE_TTL_EXPIRED) {
      await this.scheduleAlarm(RECONNECT_MS)
    } else if (CLOSE_AUTH.includes(code) || reason === 'Unauthenticated') {
      await this.sessionRejected(`${code} ${reason}`)
    } else {
      await this.fail(new Error(`Websocket closed: ${code} ${reason}`))
    }
  }

  private async fail(error: unknown): Promise<void> {
    this.lastError = error instanceof Error ? error.message : String(error)
    this.backoffMs = Math.min(Math.max(this.backoffMs * 2, BACKOFF_MIN_MS), BACKOFF_MAX_MS)
    this.retryAt = Date.now() + this.backoffMs
    await this.ctx.storage.setAlarm(Date.now() + this.backoffMs)
  }

  private state(vehicleId: string): VehicleState {
    let state = this.states.get(vehicleId)
    if (!state) {
      state = {
        drive: null,
        closing: null,
        parkedAt: null,
        lastPoint: null,
        power: null,
        powerAt: 0,
        odometerKm: null,
        doors: {},
        events: {},
      }
      this.states.set(vehicleId, state)
    }
    return state
  }

  /** Restores open drives after an eviction. Points still in the buffer are lost then. */
  private async loadStates(): Promise<void> {
    if (this.states.size > 0) return
    const drives = await this.ctx.storage.list<Drive>({ prefix: 'drive:' })
    for (const drive of drives.values()) this.state(drive.vehicleId).drive = drive
  }

  private async finishDrive(vehicleId: string): Promise<void> {
    const state = this.state(vehicleId)
    // The decision to close is kept until the write succeeds, so a failure is retried as a close.
    state.closing ??= state.drive && close(state.drive, state.odometerKm)
    if (!state.closing) return
    await this.writeDrive(vehicleId, state.closing)
    state.closing = null
    state.drive = null
    // The vehicle is parked where the drive ended, so the next trip starts from there.
    state.parkedAt = state.lastPoint
    await this.ctx.storage.delete(`drive:${vehicleId}`)
  }

  private async flushAll(): Promise<void> {
    for (const [vehicleId, state] of this.states) if (state.drive) await this.flush(vehicleId)
  }

  /** Writes buffered points and the drive summary in one D1 batch. */
  private async flush(vehicleId: string): Promise<void> {
    const state = this.states.get(vehicleId)
    await this.writeDrive(vehicleId, state?.closing ?? state?.drive)
  }

  private async writeDrive(vehicleId: string, drive: Drive | null | undefined): Promise<void> {
    if (!drive) return
    const points = this.buffer.get(vehicleId) ?? []
    const db = this.env.DB
    await db.batch([
      db
        .prepare(
          `INSERT INTO drives (id, vehicle_id, started_at, ended_at, start_lat, start_lon, end_lat, end_lon,
  start_odometer_km, end_odometer_km, distance_m, max_speed_mps, point_count)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (id) DO UPDATE SET ended_at = excluded.ended_at, end_lat = excluded.end_lat,
  end_lon = excluded.end_lon, end_odometer_km = excluded.end_odometer_km,
  distance_m = excluded.distance_m, max_speed_mps = excluded.max_speed_mps,
  point_count = excluded.point_count`,
        )
        .bind(
          drive.id,
          drive.vehicleId,
          drive.startedAt,
          drive.endedAt,
          drive.startLat,
          drive.startLon,
          drive.endLat,
          drive.endLon,
          drive.startOdometerKm,
          drive.endOdometerKm,
          drive.distanceM,
          drive.maxSpeedMps,
          drive.pointCount,
        ),
      ...points.map((p) =>
        db
          .prepare(
            'INSERT OR IGNORE INTO points (drive_id, ts, lat, lon, alt, speed_mps, bearing) VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .bind(drive.id, p.ts, p.lat, p.lon, p.alt, p.speedMps, p.bearing),
      ),
      // A closed drive ends at its last move: drop the parked points after it.
      ...(drive.endedAt === null
        ? []
        : [
            db
              .prepare('DELETE FROM points WHERE drive_id = ? AND ts > ?')
              .bind(drive.id, drive.endedAt),
            db
              .prepare(
                'UPDATE drives SET point_count = (SELECT COUNT(*) FROM points WHERE drive_id = ?1) WHERE id = ?1',
              )
              .bind(drive.id),
          ]),
    ])
    // Cleared only after the write: a rejected batch keeps the points for the next flush.
    this.buffer.set(vehicleId, [])
    await this.ctx.storage.put(`drive:${vehicleId}`, drive)
  }
}

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** The next topic of the vehicle, then the first topic of the next vehicle; undefined when done. */
function nextMetricsCursor(cursor: MetricsCursor, vehicles: string[]): MetricsCursor | undefined {
  const topic = METRIC_TOPICS.indexOf(cursor.rvm)
  const start = { ts: cursor.fromTs - 1 }
  if (topic >= 0 && topic < METRIC_TOPICS.length - 1) {
    return { ...cursor, ...start, rvm: METRIC_TOPICS[topic + 1] }
  }
  const vehicle = vehicles.indexOf(cursor.vehicleId)
  if (vehicle < 0 || vehicle >= vehicles.length - 1) return undefined
  return { ...cursor, ...start, vehicleId: vehicles[vehicle + 1], rvm: METRIC_TOPICS[0] }
}

/**
 * True when a subscription error says the session is not authenticated: the UNAUTHENTICATED
 * code, or the "Unauthenticated" text the python client checks on close
 * (bretterer/rivian-python-client src/rivian/ws_monitor.py:26).
 */
export function isAuthError(errors: unknown): boolean {
  const list = Array.isArray(errors) ? errors : [errors]
  return list.some((e) => {
    const error = e as { message?: unknown; extensions?: { code?: unknown } } | null
    return (
      error?.extensions?.code === 'UNAUTHENTICATED' ||
      (typeof error?.message === 'string' && /^unauthenticated$/i.test(error.message.trim()))
    )
  })
}
