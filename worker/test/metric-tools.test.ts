import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'
import type { z } from 'zod'
import { fakeD1 } from './support/d1.ts'
import './support/cloudflare-stub.ts'

// Dynamic: the stub must resolve `cloudflare:workers` and the `.html` view first.
const { registerTools, RECORDED_READ_ONLY } = await import('../src/mcp.ts')

type Result = {
  content: { type: 'text'; text: string }[]
  structuredContent?: Record<string, unknown>
}
type Handler = (args: Record<string, unknown>) => Promise<Result>
type Definition = {
  description: string
  inputSchema: z.ZodType
  annotations: { readOnlyHint: boolean }
}

afterEach(() => mock.restoreAll())

const data = (r: Result) => r.structuredContent ?? {}
const H = 3_600_000
const NOW = Date.UTC(2026, 11, 13, 12)

function setup() {
  mock.method(Date, 'now', () => NOW)
  const { db, sqlite } = fakeD1()
  const tools = new Map<string, { def: Definition; fn: Handler }>()
  const server = {
    registerTool: (name: string, def: Definition, fn: Handler) => tools.set(name, { def, fn }),
    registerResource: () => {},
  }
  registerTools(server as never, { DB: db } as never)
  sqlite
    .prepare('INSERT INTO state_events (vehicle_id, kind, ts, value) VALUES (?, ?, ?, ?)')
    .run('v1', 'power', NOW - 30 * 24 * H, 'sleep')
  const metric = sqlite.prepare('INSERT INTO metrics VALUES (?, ?, ?, ?, ?)')
  const charge = sqlite.prepare("INSERT INTO charge_samples VALUES ('v1', ?, ?, ?, '')")
  const call = (name: string, args: Record<string, unknown> = {}) => {
    const tool = tools.get(name)
    assert.ok(tool, name)
    return tool.fn(tool.def.inputSchema.parse(args) as Record<string, unknown>)
  }
  return { call, tools, metric, charge, sqlite }
}

/** range_km 300 to 340 in 10 km steps, one per hour, the last one hour ago. */
function ranges(t: ReturnType<typeof setup>) {
  for (let i = 0; i < 5; i++) t.metric.run('v1', 'range_km', NOW - (5 - i) * H, 300 + i * 10, null)
}

test('the metric tools are read only and say what avg means', () => {
  const t = setup()
  for (const name of ['list_metrics', 'get_metric_series']) {
    const tool = t.tools.get(name)
    assert.equal(tool?.def.annotations.readOnlyHint, true, name)
    assert.ok(tool?.def.description.endsWith(RECORDED_READ_ONLY), name)
  }
  assert.match(
    t.tools.get('get_metric_series')?.def.description ?? '',
    /avg is not\s+time-weighted/,
  )
})

test('list_metrics gives the latest value and first time of each metric, charging ones too', async () => {
  const t = setup()
  ranges(t)
  t.metric.run('v1', 'location', NOW - 2 * H, null, 'home')
  t.charge.run(NOW - 3 * H, 'energy.high_voltage.battery_state', '{"socPct":48.5}')
  t.charge.run(NOW - 2 * H, 'energy.high_voltage.battery_state', '{"socPct":49}')
  t.charge.run(NOW - H, 'energy.high_voltage.battery_state', '{}')
  t.charge.run(NOW - H, 'charging.session.status', '{"displayStatus":4}')
  const out = await t.call('list_metrics')
  const metrics = data(out).metrics as Record<string, unknown>[]
  const by = (name: string) => metrics.find((m) => m.metric === name)
  assert.deepEqual(by('range_km'), {
    metric: 'range_km',
    unit: 'km',
    kind: 'number',
    description: 'Remaining range (distance to empty).',
    source: 'confirmed',
    topic: 'dynamics.vehicle.range',
    first_at: '2026-12-13T07:00:00Z',
    last_at: '2026-12-13T11:00:00Z',
    latest: 340,
  })
  assert.equal(by('location')?.latest, 'home')
  assert.deepEqual(
    [by('soc_pct')?.latest, by('soc_pct')?.first_at, by('soc_pct')?.last_at],
    [49, '2026-12-13T09:00:00Z', '2026-12-13T10:00:00Z'],
  )
  assert.equal(by('charging_state')?.latest, 'charging complete')
  assert.equal(by('tire_fl_bar')?.last_at, null)
  assert.match(out.content[0].text, /^33 metrics, 4 recorded \(vehicle v1\)/)
  assert.match(out.content[0].text, /^range_km: latest 340 km at 2026-12-13T11:00:00Z, first /m)
  assert.match(out.content[0].text, /^tire_fl_bar: never recorded\. /m)
})

test('get_metric_series pages every row oldest first without a repeat', async () => {
  const t = setup()
  ranges(t)
  const seen: unknown[] = []
  let cursor: number | null | undefined
  do {
    const out = await t.call('get_metric_series', {
      metric: 'range_km',
      limit: 2,
      ...(cursor === undefined ? {} : { cursor }),
    })
    seen.push(...(data(out).rows as { value: number }[]).map((r) => r.value))
    cursor = data(out).next_cursor as number | null
  } while (cursor !== null)
  assert.deepEqual(seen, [300, 310, 320, 330, 340])
  const one = await t.call('get_metric_series', { metric: 'range_km', limit: 1 })
  assert.deepEqual(data(one).rows, [{ at: '2026-12-13T07:00:00Z', value: 300 }])
  assert.match(
    one.content[0].text,
    /^range_km \(km\), vehicle v1, 1 rows\n\n2026-12-13T07:00:00Z 300 km/,
  )
  const empty = await t.call('get_metric_series', { metric: 'tire_fl_bar' })
  assert.match(empty.content[0].text, /No rows recorded for that metric and range\.$/)
})

test('get_metric_series buckets by UTC hour and day, with the last value of each', async () => {
  const t = setup()
  // Two rows in the 08:00 hour, one at 10:00, one the day before.
  t.metric.run('v1', 'range_km', NOW - 4 * H + 60_000, 300, null)
  t.metric.run('v1', 'range_km', NOW - 4 * H + 120_000, 310, null)
  t.metric.run('v1', 'range_km', NOW - 2 * H, 320, null)
  t.metric.run('v1', 'range_km', NOW - 24 * H, 280, null)
  const hours = await t.call('get_metric_series', { metric: 'range_km', bucket: 'hour' })
  assert.deepEqual(data(hours).buckets, [
    { from: '2026-12-12T12:00:00Z', n: 1, min: 280, max: 280, avg: 280, last: 280 },
    { from: '2026-12-13T08:00:00Z', n: 2, min: 300, max: 310, avg: 305, last: 310 },
    { from: '2026-12-13T10:00:00Z', n: 1, min: 320, max: 320, avg: 320, last: 320 },
  ])
  const days = await t.call('get_metric_series', { metric: 'range_km', bucket: 'day', limit: 1 })
  assert.deepEqual(data(days).buckets, [
    { from: '2026-12-12T00:00:00Z', n: 1, min: 280, max: 280, avg: 280, last: 280 },
  ])
  const next = await t.call('get_metric_series', {
    metric: 'range_km',
    bucket: 'day',
    cursor: data(days).next_cursor,
  })
  assert.deepEqual(
    (data(next).buckets as { from: string }[]).map((b) => b.from),
    ['2026-12-13T00:00:00Z'],
  )
  assert.equal(data(next).next_cursor, null)
})

test('states give count and last label; charging metrics read charge_samples', async () => {
  const t = setup()
  t.metric.run('v1', 'gear', NOW - 3 * H, null, 'drive')
  t.metric.run('v1', 'gear', NOW - 2 * H, null, 'park')
  t.charge.run(NOW - 3 * H, 'charging.session.status', '{"displayStatus":3}')
  t.charge.run(NOW - 2 * H, 'charging.session.status', '{"displayStatus":4}')
  t.charge.run(NOW - 2 * H, 'charging.session.time_estimation', '{"timeToEndOfChargeS":40}')
  t.charge.run(NOW - H, 'charging.session.time_estimation', '{"timeToEndOfChargeMin":20}')
  const gear = await t.call('get_metric_series', { metric: 'gear', bucket: 'day' })
  assert.deepEqual(data(gear).buckets, [{ from: '2026-12-13T00:00:00Z', n: 2, last: 'park' }])
  const states = await t.call('get_metric_series', { metric: 'charging_state' })
  assert.deepEqual(data(states).rows, [
    { at: '2026-12-13T09:00:00Z', label: 'charging active' },
    { at: '2026-12-13T10:00:00Z', label: 'charging complete' },
  ])
  const minutes = await t.call('get_metric_series', { metric: 'minutes_to_charge_limit' })
  assert.deepEqual(
    (data(minutes).rows as { value: number }[]).map((r) => r.value),
    [40, 20],
  )
})

test('unknown metrics and buckets are rejected by the input schema', () => {
  const t = setup()
  assert.throws(() => t.call('get_metric_series', { metric: 'payload' }))
  assert.throws(() => t.call('get_metric_series', { metric: 'range_km', bucket: 'week' }))
  assert.throws(() => t.call('get_metric_series', { metric: 'range_km', limit: 501 }))
})
