import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { chargingStateLabel } from '../src/metrics.ts'
import {
  BREAKDOWN_SQL,
  DAILY_CAPACITY_SQL,
  DRIVE_WINDOW_SAMPLES_SQL,
  LATEST_METRICS_SQL,
  PARKED_DRIVES_SQL,
  RANGE_POINTS_SQL,
  SESSION_POWER_SQL,
  STATE_EVENTS_SQL,
  STATS_POINTS_SQL,
} from '../src/queries.ts'

const DAY = 86_400_000

function db(): DatabaseSync {
  const d = new DatabaseSync(':memory:')
  const dir = join(import.meta.dirname, '../migrations')
  for (const f of readdirSync(dir).sort()) d.exec(readFileSync(join(dir, f), 'utf8'))
  return d
}

function drive(d: DatabaseSync, id: string, startedAt: number, endedAt: number | null) {
  d.prepare(
    `INSERT INTO drives (id, vehicle_id, started_at, ended_at, start_lat, start_lon, end_lat, end_lon, distance_m)
VALUES (?, 'v1', ?, ?, 0, 0, 0, 0, 5000)`,
  ).run(id, startedAt, endedAt)
}

function sample(d: DatabaseSync, ts: number, data: object, vehicle = 'v1') {
  d.prepare('INSERT INTO charge_samples VALUES (?, ?, ?, ?, ?)').run(
    vehicle,
    ts,
    'battery',
    JSON.stringify(data),
    '',
  )
}

test('daily capacity keeps the last reading per day', () => {
  const d = db()
  sample(d, 1000, { packEnergyKwh: 100 })
  sample(d, 2000, { packEnergyKwh: 101 })
  sample(d, DAY + 5, { packEnergyKwh: 102 })
  sample(d, DAY + 9, { socPct: 50 })
  // node:sqlite binds whole numbers as REAL, the case the CAST guards against.
  const rows = d.prepare(DAILY_CAPACITY_SQL).all('battery', 0, DAY)
  assert.deepEqual(
    rows.map((r) => r.kwh),
    [101, 102],
  )
})

test('daily capacity keeps each vehicle separate within the same day', () => {
  const d = db()
  sample(d, 1000, { packEnergyKwh: 100 }, 'v1')
  sample(d, 3000, { packEnergyKwh: 101 }, 'v1')
  sample(d, 2000, { packEnergyKwh: 140 }, 'v2')
  sample(d, 4000, { packEnergyKwh: 141 }, 'v2')
  sample(d, DAY + 5, { packEnergyKwh: 102 }, 'v1')
  sample(d, DAY + 6, { packEnergyKwh: 142 }, 'v2')
  const rows = d.prepare(DAILY_CAPACITY_SQL).all('battery', 0, DAY)
  assert.deepEqual(
    rows.map((r) => [r.vehicle_id, r.ts, r.kwh]),
    [
      ['v1', 3000, 101],
      ['v1', DAY + 5, 102],
      ['v2', 4000, 141],
      ['v2', DAY + 6, 142],
    ],
  )
})

test('stats points keep one point per bucket and drive', () => {
  const d = db()
  drive(d, 'd1', 0, null)
  const ins = d.prepare('INSERT INTO points (drive_id, ts, lat, lon) VALUES (?, ?, ?, ?)')
  for (const ts of [0, 5000, 14_000, 15_000, 20_000, 31_000]) ins.run('d1', ts, 1, 2)
  const rows = d.prepare(STATS_POINTS_SQL).all(0, 200, 15_000)
  assert.deepEqual(
    rows.map((r) => r.ts),
    [0, 15_000, 31_000],
  )
})

test('drive window samples dedupe overlapping windows and skip far samples', () => {
  const d = db()
  const hour = 3_600_000
  drive(d, 'a', 10 * hour, 11 * hour)
  drive(d, 'b', 11 * hour + 60_000, 12 * hour)
  for (const ts of [0, 10 * hour - 60_000, 11 * hour + 30_000, 30 * hour])
    sample(d, ts, { socPct: 50 })
  const rows = d
    .prepare(DRIVE_WINDOW_SAMPLES_SQL)
    .all('battery', 0, 30 * 60_000, DAY, 60_000, Number.MAX_SAFE_INTEGER)
  assert.deepEqual(
    rows.map((r) => r.ts),
    [10 * hour - 60_000, 11 * hour + 30_000],
  )
})

test('drive window samples stop at the upper bound', () => {
  const d = db()
  const hour = 3_600_000
  drive(d, 'a', 10 * hour, 11 * hour)
  drive(d, 'b', 20 * hour, 21 * hour)
  sample(d, 10 * hour, { socPct: 50 })
  sample(d, 20 * hour, { socPct: 40 })
  const rows = d
    .prepare(DRIVE_WINDOW_SAMPLES_SQL)
    .all('battery', 0, 30 * 60_000, DAY, 60_000, 15 * hour)
  assert.deepEqual(
    rows.map((r) => r.ts),
    [10 * hour],
  )
})

test('range points keep one point per bucket for drives in the range, short ones too', () => {
  const d = db()
  drive(d, 'd1', 0, null)
  drive(d, 'd2', 50_000, null)
  d.prepare('UPDATE drives SET distance_m = 50 WHERE id = ?').run('d2')
  drive(d, 'd3', 100_000, null)
  const ins = d.prepare('INSERT INTO points (drive_id, ts, lat, lon, alt) VALUES (?, ?, ?, ?, ?)')
  for (const ts of [0, 5000, 15_000]) ins.run('d1', ts, 1, 2, ts)
  ins.run('d2', 50_000, 1, 2, 7)
  ins.run('d3', 100_000, 1, 2, 9)
  const rows = d.prepare(RANGE_POINTS_SQL).all(0, 60_000, 15_000)
  assert.deepEqual(
    rows.map((r) => [r.drive_id, r.ts, r.alt]),
    [
      ['d1', 0, 0],
      ['d1', 15_000, 15_000],
      ['d2', 50_000, 7],
    ],
  )
})

test('state events add the latest event of each kind before the range', () => {
  const d = db()
  const ins = d.prepare(
    'INSERT INTO state_events (vehicle_id, kind, ts, value) VALUES (?, ?, ?, ?)',
  )
  ins.run('v1', 'lock', 100, 'unlocked')
  ins.run('v1', 'lock', 200, 'locked')
  ins.run('v1', 'power', 150, 'sleep')
  ins.run('v1', 'lock', 1000, 'unlocked')
  ins.run('v1', 'power', 5000, 'ready')
  ins.run('v2', 'lock', 300, 'unlocked')
  const rows = d.prepare(STATE_EVENTS_SQL).all('v1', 500, 2000)
  assert.deepEqual(
    rows.map((r) => [r.kind, r.ts, r.value]),
    [
      ['power', 150, 'sleep'],
      ['lock', 200, 'locked'],
      ['lock', 1000, 'unlocked'],
    ],
  )
})

test('parked drives cover the range plus the nearest real drive on each side', () => {
  const d = db()
  const hour = 3_600_000
  drive(d, 'old', 1 * hour, 2 * hour)
  drive(d, 'before', 3 * hour, 4 * hour)
  drive(d, 'drift', 4.5 * hour, 4.6 * hour)
  d.prepare('UPDATE drives SET distance_m = 20 WHERE id = ?').run('drift')
  drive(d, 'across', 9 * hour, 11 * hour)
  drive(d, 'inside', 12 * hour, 13 * hour)
  drive(d, 'open', 14 * hour, null)
  drive(d, 'after', 30 * hour, 31 * hour)
  const rows = d.prepare(PARKED_DRIVES_SQL).all('v1', 10 * hour, 20 * hour, 200)
  assert.deepEqual(
    rows.map((r) => r.started_at),
    [3 * hour, 9 * hour, 12 * hour, 14 * hour, 30 * hour],
  )
  assert.deepEqual(Object.keys(rows[0]).slice(-2), ['start_odometer_km', 'end_odometer_km'])
})

test('breakdown rows carry the counter and power from the JSON', () => {
  const d = db()
  d.prepare('INSERT INTO charge_samples VALUES (?, ?, ?, ?, ?)').run(
    'v1',
    1000,
    'breakdown',
    JSON.stringify({ totalKwh: 19.9, powerKw: 1.4, chargingState: 3 }),
    '',
  )
  sample(d, 1500, { socPct: 50 })
  const rows = d.prepare(BREAKDOWN_SQL).all('v1', 'breakdown', 0, 2000)
  assert.deepEqual(
    rows.map((r) => [r.ts, r.total_kwh, r.power_kw]),
    [[1000, 19.9, 1.4]],
  )
})

function chargeRow(d: DatabaseSync, ts: number, rvm: string, data: object) {
  d.prepare('INSERT INTO charge_samples VALUES (?, ?, ?, ?, ?)').run(
    'v1',
    ts,
    rvm,
    JSON.stringify(data),
    '',
  )
}

test('metric_values adds the charging values under metric names, with an ISO time', () => {
  const d = db()
  const T = Date.UTC(2026, 11, 13, 8)
  d.prepare('INSERT INTO metrics VALUES (?, ?, ?, ?, ?)').run('v1', 'range_km', T, 300, null)
  d.prepare('INSERT INTO metrics VALUES (?, ?, ?, ?, ?)').run('v1', 'location', T, null, 'home')
  chargeRow(d, T + 1, 'energy.high_voltage.battery_state', { socPct: 48.6, packEnergyKwh: 139 })
  chargeRow(d, T + 2, 'energy_edge_compute.graphs.charge_session_breakdown', { totalKwh: 4.2 })
  chargeRow(d, T + 3, 'charging.session.time_estimation', { timeToEndOfChargeS: 90 })
  chargeRow(d, T + 4, 'charging.session.time_estimation', { timeToEndOfChargeMin: 80 })
  chargeRow(d, T + 5, 'charging.session.status', { displayStatus: 3 })
  chargeRow(d, T + 6, 'charging.session.status', { plugConnectionStatus: 1 })
  const rows = d
    .prepare('SELECT metric, ts, at, value, label FROM metric_values ORDER BY ts, metric')
    .all()
    .map((r) => ({ ...r }))
  assert.deepEqual(rows, [
    { metric: 'location', ts: T, at: '2026-12-13T08:00:00Z', value: null, label: 'home' },
    { metric: 'range_km', ts: T, at: '2026-12-13T08:00:00Z', value: 300, label: null },
    { metric: 'pack_capacity_kwh', ts: T + 1, at: '2026-12-13T08:00:00Z', value: 139, label: null },
    { metric: 'soc_pct', ts: T + 1, at: '2026-12-13T08:00:00Z', value: 48.6, label: null },
    {
      metric: 'charge_session_kwh',
      ts: T + 2,
      at: '2026-12-13T08:00:00Z',
      value: 4.2,
      label: null,
    },
    {
      metric: 'minutes_to_charge_limit',
      ts: T + 3,
      at: '2026-12-13T08:00:00Z',
      value: 90,
      label: null,
    },
    {
      metric: 'minutes_to_charge_limit',
      ts: T + 4,
      at: '2026-12-13T08:00:00Z',
      value: 80,
      label: null,
    },
    {
      metric: 'charging_state',
      ts: T + 5,
      at: '2026-12-13T08:00:00Z',
      value: null,
      label: 'charging active',
    },
  ])
})

test('metric_values labels every charging state as chargingStateLabel does', () => {
  const d = db()
  for (let code = 0; code <= 26; code++) {
    chargeRow(d, code, 'charging.session.status', { displayStatus: code })
  }
  const labels = d
    .prepare("SELECT ts, label FROM metric_values WHERE metric = 'charging_state' ORDER BY ts")
    .all()
  assert.equal(labels.length, 27)
  for (const r of labels) assert.equal(r.label, chargingStateLabel(Number(r.ts)), String(r.ts))
  assert.equal(labels[26].label, 'unknown (26)')
})

test('metric_daily gives count, min, max and avg per vehicle, metric and UTC day', () => {
  const d = db()
  const day = Date.UTC(2026, 11, 13)
  const row = d.prepare('INSERT INTO metrics VALUES (?, ?, ?, ?, ?)')
  row.run('v1', 'range_km', day + 1_000, 300, null)
  row.run('v1', 'range_km', day + 2_000, 310, null)
  row.run('v1', 'range_km', day + DAY + 1_000, 320, null)
  row.run('v1', 'gear', day + 1_000, null, 'park')
  chargeRow(d, day + 3_000, 'energy.high_voltage.battery_state', { socPct: 50 })
  const rows = d
    .prepare('SELECT metric, day, n, min, max, avg FROM metric_daily ORDER BY metric, day')
    .all()
    .map((r) => ({ ...r }))
  assert.deepEqual(rows, [
    { metric: 'range_km', day: '2026-12-13', n: 2, min: 300, max: 310, avg: 305 },
    { metric: 'range_km', day: '2026-12-14', n: 1, min: 320, max: 320, avg: 320 },
    { metric: 'soc_pct', day: '2026-12-13', n: 1, min: 50, max: 50, avg: 50 },
  ])
})

test('latest metrics give the newest row of each metric asked for', () => {
  const d = db()
  const row = d.prepare('INSERT INTO metrics VALUES (?, ?, ?, ?, ?)')
  row.run('v1', 'range_km', 1_000, 300, null)
  row.run('v1', 'range_km', 2_000, 290, null)
  row.run('v2', 'range_km', 3_000, 100, null)
  row.run('v1', 'tire_fl_bar', 1_500, 3.1, null)
  row.run('v1', 'gear', 2_500, null, 'park')
  const rows = d
    .prepare(`${LATEST_METRICS_SQL} ORDER BY m.metric`)
    .all('v1', JSON.stringify(['range_km', 'tire_fl_bar', 'tire_fr_bar']))
    .map((r) => ({ ...r }))
  assert.deepEqual(rows, [
    { metric: 'range_km', ts: 2_000, value: 290, label: null },
    { metric: 'tire_fl_bar', ts: 1_500, value: 3.1, label: null },
  ])
})

test('session power counts only rows since the last status that is not charging', () => {
  const d = db()
  const power = d.prepare("INSERT INTO metrics VALUES ('v1', 'charging_power_kw', ?, ?, NULL)")
  const power1 = () => d.prepare(SESSION_POWER_SQL).get('v1')
  power.run(1_000, 7.2)
  assert.deepEqual({ ...power1() }, { ts: 1_000, value: 7.2 }, 'no status row yet')
  chargeRow(d, 2_000, 'charging.session.status', { displayStatus: 4 })
  assert.equal(power1(), undefined, 'the charge ended after the last power row')
  chargeRow(d, 3_000, 'charging.session.status', { displayStatus: 3 })
  power.run(3_500, 1.4)
  power.run(4_000, 1.5)
  assert.deepEqual({ ...power1() }, { ts: 4_000, value: 1.5 })
  // A status row without a charging state does not end the session.
  chargeRow(d, 5_000, 'charging.session.status', { plugConnectionStatus: 2 })
  assert.deepEqual({ ...power1() }, { ts: 4_000, value: 1.5 })
})
