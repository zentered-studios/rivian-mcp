import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'
import { fakeD1 } from './support/d1.ts'
import './support/cloudflare-stub.ts'

// Dynamic: the stub must resolve `cloudflare:workers` and the `.html` view first.
const { registerTools } = await import('../src/mcp.ts')
const { registerApps } = await import('../src/apps.ts')

type Result = {
  content: { type: 'text'; text: string }[]
  structuredContent?: {
    gaps: { kind: string; from: string; to: string | null; ongoing: boolean; km: number | null }[]
    drives?: unknown[]
    sessions?: unknown[]
  }
}
type Handler = (args: Record<string, unknown>) => Promise<Result>

// Photon is unreachable in tests: the geocoder treats a failed request as unknown.
globalThis.fetch = (async () => new Response('down', { status: 500 })) as typeof fetch
afterEach(() => mock.restoreAll())

const H = 3_600_000
const NOW = Date.UTC(2026, 11, 13, 12)
const DAY = 24 * H

function setup() {
  mock.method(Date, 'now', () => NOW)
  const { db, sqlite } = fakeD1()
  const tools = new Map<string, Handler>()
  const server = {
    registerTool: (name: string, _def: unknown, fn: Handler) => tools.set(name, fn),
    registerResource: () => {},
  }
  registerTools(server as never, { DB: db } as never)
  registerApps(server as never, { DB: db } as never)
  const insertDrive = sqlite.prepare(
    `INSERT INTO drives (id, vehicle_id, started_at, ended_at, start_lat, start_lon, end_lat, end_lon,
  start_odometer_km, end_odometer_km, distance_m) VALUES (?, 'v1', ?, ?, 40, -105, 40, -105, ?, ?, ?)`,
  )
  const event = sqlite.prepare(
    'INSERT INTO state_events (vehicle_id, kind, ts, value) VALUES (?, ?, ?, ?)',
  )
  const call = (name: string, args: Record<string, unknown> = {}) =>
    (tools.get(name) as Handler)(args)
  const charge = sqlite.prepare("INSERT INTO charge_samples VALUES ('v1', ?, ?, ?, '')")
  const metric = sqlite.prepare('INSERT INTO metrics VALUES (?, ?, ?, ?, ?)')
  return { call, insertDrive, event, charge, metric }
}

test('list_drives names an odometer jump between drives as missing data', async () => {
  const t = setup()
  t.insertDrive.run('a', NOW - 5 * DAY, NOW - 5 * DAY + H, 100, 110, 10_000)
  t.insertDrive.run('b', NOW - DAY, NOW - DAY + H, 152, 160, 8_000)
  const out = await t.call('list_drives', { limit: 20, min_distance_km: 0 })
  assert.match(
    out.content[0].text,
    /\n\nMissing data: 42 km driven without recording between 2026-12-08 13:00 UTC and 2026-12-12 12:00 UTC\.$/,
  )
  assert.deepEqual(
    out.structuredContent?.gaps.map((g) => [g.kind, g.km]),
    [['odometer', 42]],
  )
  assert.equal(out.structuredContent?.drives?.length, 2)
})

test('list_drives without gaps returns an empty gaps list and no note', async () => {
  const t = setup()
  t.insertDrive.run('a', NOW - 5 * DAY, NOW - 5 * DAY + H, 100, 110, 10_000)
  t.insertDrive.run('b', NOW - DAY, NOW - DAY + H, 110, 118, 8_000)
  const out = await t.call('list_drives', { limit: 20, min_distance_km: 0 })
  assert.doesNotMatch(out.content[0].text, /Missing data/)
  assert.deepEqual(out.structuredContent?.gaps, [])
})

test('an empty drive list during an outage says data is missing', async () => {
  const t = setup()
  t.event.run('v1', 'power', NOW - 10 * DAY, 'sleep')
  t.event.run('v1', 'power', NOW - 3 * DAY, 'unknown')
  const out = await t.call('list_drives', { limit: 20, min_distance_km: 2 })
  assert.match(out.content[0].text, /^No drives recorded for that range\.\n\nMissing data: no data/)
  assert.equal(out.structuredContent?.gaps[0].ongoing, true)
})

test('show_charging with no sessions during a silence is told apart from no charging', async () => {
  const t = setup()
  t.event.run('v1', 'power', NOW - 10 * DAY, 'sleep')
  t.event.run('v1', 'power', NOW - 6 * DAY, 'unknown')
  t.event.run('v1', 'power', NOW - DAY, 'sleep')
  const out = await t.call('show_charging', { days: 7 })
  assert.equal(
    out.content[0].text,
    'Last 7 days: 0 charging sessions, 0.0 kWh added.\n\nMissing data: the recorder received nothing from 2026-12-07 12:00 UTC to 2026-12-12 12:00 UTC (120 h). Drives and charging in that time are not recorded.',
  )
  assert.deepEqual(out.structuredContent?.gaps, [
    {
      kind: 'silence',
      from: '2026-12-07T12:00:00Z',
      to: '2026-12-12T12:00:00Z',
      ongoing: false,
      hours: 120,
      km: null,
    },
  ])
  assert.deepEqual(out.structuredContent?.sessions, [])
})

test('show_stats lists gaps in its text and structured output', async () => {
  const t = setup()
  t.insertDrive.run('a', NOW - 5 * DAY, NOW - 5 * DAY + H, 100, 110, 10_000)
  t.insertDrive.run('b', NOW - DAY, NOW - DAY + H, 152, 160, 8_000)
  const out = await t.call('show_stats', { days: 30 })
  assert.match(out.content[0].text, /Missing data: 42 km driven without recording/)
  assert.equal(out.structuredContent?.gaps.length, 1)
})

test('show_charging over a complete period has no note', async () => {
  const t = setup()
  const out = await t.call('show_charging', { days: 7 })
  assert.equal(out.content[0].text, 'Last 7 days: 0 charging sessions, 0.0 kWh added.')
  assert.deepEqual(out.structuredContent?.gaps, [])
})

test('show_charging takes the session power from charging.session.power, else the breakdown', async () => {
  const t = setup()
  // Two sessions: 50 to 60% two days ago, 60 to 70% today. Only the second has power rows.
  for (const [start, soc] of [
    [NOW - 2 * DAY, 50],
    [NOW - 4 * H, 60],
  ]) {
    for (let i = 0; i <= 10; i++) {
      const data = JSON.stringify({ socPct: soc + i, packEnergyKwh: 130 })
      t.charge.run(start + i * 10 * 60_000, 'energy.high_voltage.battery_state', data)
    }
    const breakdown = JSON.stringify({ powerKw: 11, chargingState: 3 })
    t.charge.run(
      start + 30 * 60_000,
      'energy_edge_compute.graphs.charge_session_breakdown',
      breakdown,
    )
  }
  t.metric.run('v1', 'charging_power_kw', NOW - 4 * H + 60_000, 1.4, null)
  t.metric.run('v1', 'charging_power_kw', NOW - 4 * H + 50 * 60_000, 1.5, null)
  const out = await t.call('show_charging', { days: 7 })
  const sessions = out.structuredContent?.sessions as { peakKw: number; power: unknown }[]
  assert.deepEqual(
    sessions.map((s) => [s.peakKw, s.power]),
    [
      [
        1.5,
        [
          [NOW - 4 * H + 60_000, 1.4],
          [NOW - 4 * H + 50 * 60_000, 1.5],
        ],
      ],
      [11, [[NOW - 2 * DAY + 30 * 60_000, 11]]],
    ],
  )
})
