import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import {
  BREAKDOWN_SQL,
  DAILY_CAPACITY_SQL,
  DRIVE_WINDOW_SAMPLES_SQL,
  PARKED_DRIVES_SQL,
  RANGE_POINTS_SQL,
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
