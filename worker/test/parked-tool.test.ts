import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerTools } from '../src/mcp.ts'
import { RVM_BATTERY, RVM_CHARGE_BREAKDOWN } from '../src/parallax.ts'
import { fakeD1 } from './support/d1.ts'
import './support/cloudflare-stub.ts'

type Result = {
  content: { type: 'text'; text: string }[]
  structuredContent?: {
    place: { lat: number; lon: number; hours: number; auto: boolean } | null
    lock_events: number
    unrecorded_hours: number
    unrecorded: { from: string; to: string; km: number; hours: number }[]
    comparable: boolean
    answer: {
      status: string
      text: string
      comparisons: {
        charging: boolean
        metric: string
        kind: string
        locked: { kw: number; error_kw: number; hours: number } | null
        unlocked: { kw: number; error_kw: number; hours: number } | null
        baseline: { kw: number; error_kw: number; hours: number } | null
        difference: {
          kw: number
          error_kw: number
          measurable: boolean
          kwh_per_12h: number
          kwh_per_day: number
        } | null
        more_hours: { hours: number; bound_kw: number } | null
      }[]
      missing: { lock: string; charging: boolean; hours: number; needed_hours: number }[]
      power_shares: { lock: string; hours: number; percent: Record<string, number> }[]
      awake: unknown[]
    }
    buckets: { lock: string; charging: boolean; hours: number; drain_kw: number | null }[]
    awake_buckets: {
      state: string
      charging: boolean
      hours: number
      pack_hours: number
      drain_kw: number | null
      pack_error_kw: number | null
    }[]
  }
}
type Handler = (args: Record<string, unknown>) => Promise<Result>

// Photon is unreachable in tests: the geocoder treats a failed request as unknown.
globalThis.fetch = (async () => new Response('down', { status: 500 })) as typeof fetch

const H = 3_600_000
const DAY0 = Date.UTC(2026, 10, 1)

function setup() {
  const { db, sqlite } = fakeD1()
  const tools = new Map<string, Handler>()
  const server = { registerTool: (name: string, _def: unknown, fn: Handler) => tools.set(name, fn) }
  registerTools(server as never, { DB: db } as never)
  const call = (args: Record<string, unknown>) =>
    (tools.get('get_parked_energy') as Handler)({ radius_m: 150, ...args })
  sqlite
    .prepare(
      `INSERT INTO drives (id, vehicle_id, started_at, ended_at, start_lat, start_lon, end_lat, end_lon, distance_m)
VALUES ('d1', 'v1', ?, ?, 40.1, -105.1, 40, -105, 9000)`,
    )
    .run(DAY0 - 2 * H, DAY0 - H)
  const battery = sqlite.prepare('INSERT INTO charge_samples VALUES (?, ?, ?, ?, ?)')
  for (const [h, soc] of [
    [0, 60],
    [6, 59.8],
    [12, 59.6],
    [18, 59.5],
  ]) {
    battery.run(
      'v1',
      DAY0 + h * H,
      RVM_BATTERY,
      JSON.stringify({ socPct: soc, packEnergyKwh: 139 }),
      '',
    )
  }
  battery.run(
    'v1',
    DAY0 + 20 * H,
    RVM_CHARGE_BREAKDOWN,
    JSON.stringify({ totalKwh: 1, powerKw: 0 }),
    '',
  )
  const event = sqlite.prepare(
    'INSERT INTO state_events (vehicle_id, kind, ts, value) VALUES (?, ?, ?, ?)',
  )
  return { call, event, sqlite }
}

test('get_parked_energy states plainly that no lock data is recorded yet', async () => {
  const { call } = setup()
  const out = await call({ since: '2026-11-01', until: '2026-11-01' })
  assert.match(out.content[0].text, /No lock state recorded for this period yet/)
  assert.match(out.content[0].text, /Place: 40\.000, -105\.000, within 150 m, the place with/)
  assert.equal(out.structuredContent?.lock_events, 0)
  assert.equal(out.structuredContent?.comparable, false)
  assert.equal(out.structuredContent?.answer.status, 'none')
  assert.deepEqual(
    out.structuredContent?.buckets.map((b) => [b.lock, b.charging, b.hours]),
    [['unknown', false, 24]],
  )
})

test('get_parked_energy compares locked and unlocked drain', async () => {
  const { call, event } = setup()
  event.run('v1', 'lock', DAY0 - H, 'locked')
  event.run('v1', 'lock', DAY0 + 12 * H, 'unlocked')
  const out = await call({ since: '2026-11-01', until: '2026-11-01' })
  const buckets = out.structuredContent?.buckets ?? []
  assert.deepEqual(
    buckets.map((b) => [b.lock, b.hours, b.drain_kw]),
    [
      // 0.4 % of 139 kWh over 12 h, and 0.1 % over 6 h.
      ['locked', 12, 0.046],
      ['unlocked', 12, 0.023],
    ],
  )
  assert.equal(out.structuredContent?.comparable, true)
  assert.doesNotMatch(out.content[0].text, /Not enough lock data|No lock state/)
  const answer = out.structuredContent?.answer
  assert.equal(answer?.status, 'compared')
  assert.deepEqual(answer?.comparisons, [
    {
      charging: false,
      metric: 'drain',
      kind: 'lock',
      locked: { kw: 0.046, error_kw: 0.116, hours: 12 },
      unlocked: { kw: 0.023, error_kw: 0.233, hours: 6 },
      baseline: null,
      difference: {
        kw: -0.023,
        error_kw: 0.26,
        measurable: false,
        kwh_per_12h: -0.28,
        kwh_per_day: -0.55,
      },
      // One more 1.4 kWh stretch per side, root sum of squares: 0.1305 kW at 13 h, 0.1246 at 14 h.
      more_hours: { hours: 14, bound_kw: 0.13 },
    },
  ])
  assert.deepEqual(answer?.missing, [
    { lock: 'locked', charging: true, hours: 0, needed_hours: 2 },
    { lock: 'unlocked', charging: true, hours: 0, needed_hours: 2 },
  ])
  assert.deepEqual(answer?.power_shares, [
    { lock: 'locked', hours: 12, percent: { unknown: 100 } },
    { lock: 'unlocked', hours: 12, percent: { unknown: 100 } },
  ])
  assert.ok(answer?.text.startsWith('Answer\nNot charging: no measurable difference yet.'))
  assert.ok(out.content[0].text.includes(answer?.text ?? '-'))
})

test('get_parked_energy rates awake and asleep time', async () => {
  const { call, event } = setup()
  event.run('v1', 'power', DAY0 - H, 'sleep')
  const out = await call({ since: '2026-11-01', until: '2026-11-01' })
  assert.deepEqual(
    out.structuredContent?.awake_buckets.map((b) => [
      b.state,
      b.charging,
      b.hours,
      b.pack_hours,
      b.drain_kw,
      b.pack_error_kw,
    ]),
    // 0.5 % of 139 kWh over 18 h, one stretch: 1.005 % of the pack.
    [['asleep', false, 24, 18, 0.039, 0.078]],
  )
})

test('get_parked_energy wants both lat and lon', async () => {
  const { call } = setup()
  const out = await call({ lat: 40 })
  assert.match(out.content[0].text, /Pass both lat and lon/)
})

test('get_parked_energy leaves out a stretch with unrecorded driving', async () => {
  const { call, sqlite } = setup()
  sqlite.prepare("UPDATE drives SET end_odometer_km = 63261 WHERE id = 'd1'").run()
  sqlite
    .prepare(
      `INSERT INTO drives (id, vehicle_id, started_at, ended_at, start_lat, start_lon, end_lat, end_lon, distance_m, start_odometer_km, end_odometer_km)
VALUES ('d2', 'v1', ?, ?, 40, -105, 40, -105, 9000, 64166, 64170)`,
    )
    .run(DAY0 + 12 * H, DAY0 + 13 * H)
  const out = await call({ since: '2026-11-01', until: '2026-11-01' })
  assert.deepEqual(out.structuredContent?.unrecorded, [
    { from: '2026-11-01T00:00:00Z', to: '2026-11-01T12:00:00Z', km: 905, hours: 12 },
  ])
  assert.equal(out.structuredContent?.unrecorded_hours, 12)
  assert.match(
    out.content[0].text,
    /12\.0 h left out: 905 km driven without recording between 2026-11-01 00:00 and 2026-11-01 12:00 UTC\./,
  )
  assert.deepEqual(
    out.structuredContent?.buckets.map((b) => [b.lock, b.hours]),
    [['unknown', 11]],
  )
})
