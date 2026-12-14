import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'
import type { z } from 'zod'
import { fakeD1 } from './support/d1.ts'
import { bytes, double, message, payload, string, varint } from './support/proto.ts'
import './support/cloudflare-stub.ts'

// Dynamic: the stub must resolve `cloudflare:workers` and the `.html` view first.
const { registerTools } = await import('../src/mcp.ts')

type Sample = { at: string; confirmed: unknown; fields: unknown; payload?: string }
type Result = {
  content: { type: 'text'; text: string }[]
  structuredContent?: Record<string, unknown>
}
type Handler = (args: Record<string, unknown>) => Promise<Result>
type Definition = { inputSchema: z.ZodType; annotations: { readOnlyHint: boolean } }

afterEach(() => mock.restoreAll())

const data = (r: Result) => r.structuredContent ?? {}

const MIN = 60_000
const H = 60 * MIN
const NOW = Date.UTC(2026, 11, 13, 12)

const RANGE = 'dynamics.vehicle.range'
const KEYS = 'device_table.vas_keyper.devices'
const STATUS = 'charging.session.status'

// Built, not recorded: the key bytes and names are made up.
const KEY_A = payload(
  message(1, string(1, 'Example Phone')),
  message(3, message(5, bytes(2, Uint8Array.from([9, 8, 7, 6])))),
)
const KEY_B = payload(message(1, string(1, 'Example Card')))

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
  const topicRow = sqlite.prepare(
    'INSERT INTO topic_samples (vehicle_id, rvm, ts, payload, data) VALUES (?, ?, ?, ?, NULL)',
  )
  const chargeRow = sqlite.prepare(
    "INSERT INTO charge_samples (vehicle_id, ts, rvm, data, payload) VALUES (?, ?, ?, '{}', ?)",
  )
  /** Calls a tool the way the SDK does: arguments go through its input schema first. */
  const call = (name: string, args: Record<string, unknown> = {}) => {
    const tool = tools.get(name)
    assert.ok(tool, name)
    return tool.fn(tool.def.inputSchema.parse(args) as Record<string, unknown>)
  }
  return { call, tools, topicRow, chargeRow, sqlite }
}

/** Range rows: 300, 310, 320, 330, 340 km, one per hour, the last one hour ago. */
function ranges(t: ReturnType<typeof setup>) {
  for (let i = 0; i < 5; i++) {
    t.topicRow.run('v1', RANGE, NOW - (5 - i) * H, payload(varint(1, 300 + i * 10)))
  }
}

test('the topic tools are read only and say so', () => {
  const t = setup()
  for (const name of ['list_topics', 'get_topic_snapshot', 'get_topic_history']) {
    const tool = t.tools.get(name)
    assert.equal(tool?.def.annotations.readOnlyHint, true, name)
  }
})

test('list_topics counts rows in both tables and lists topics never received', async () => {
  const t = setup()
  ranges(t)
  // Ten days ago: outside the default seven-day period, but the first row.
  t.topicRow.run('v1', RANGE, NOW - 10 * 24 * H, payload(varint(1, 250)))
  t.chargeRow.run('v1', NOW - 2 * H, STATUS, 'CAIQAxgB')
  t.chargeRow.run('v1', NOW - H, STATUS, 'CAEQAQ==')
  const out = await t.call('list_topics')
  const topics = data(out).topics as {
    topic: string
    table: string
    rows_in_period: number
    first_at: string | null
    last_at: string | null
    decoded: string
  }[]
  assert.equal(topics.length, 75)
  const range = topics.find((x) => x.topic === RANGE)
  assert.deepEqual(range, {
    topic: RANGE,
    meaning: 'Remaining range in km, the low-range threshold and cold impact.',
    table: 'topic_samples',
    rows_in_period: 5,
    first_at: '2026-12-03T12:00:00Z',
    last_at: '2026-12-13T11:00:00Z',
    decoded: 'confirmed',
  })
  const status = topics.find((x) => x.topic === STATUS)
  assert.equal(status?.table, 'charge_samples')
  assert.equal(status?.rows_in_period, 2)
  const keys = topics.find((x) => x.topic === KEYS)
  assert.equal(keys?.first_at, null)
  assert.equal(keys?.decoded, 'upstream')
  assert.match(out.content[0].text, /^75 topics, 2 received/)
  assert.match(out.content[0].text, /\ndevice_table\.vas_keyper\.devices: never received\n/)

  const comfort = await t.call('list_topics', { prefix: 'comfort' })
  const names = (data(comfort).topics as { topic: string }[]).map((x) => x.topic)
  assert.ok(names.length > 0 && names.every((n) => n.startsWith('comfort')))
  const none = await t.call('list_topics', { prefix: 'nothing' })
  assert.equal(none.content[0].text, 'No topic starts with "nothing".')
})

test('get_topic_snapshot reads the latest row at or before a past moment', async () => {
  const t = setup()
  ranges(t)
  const out = await t.call('get_topic_snapshot', {
    at: '2026-12-13T09:30:00Z',
    topics: [RANGE, KEYS],
  })
  assert.deepEqual(data(out).samples, [
    {
      topic: RANGE,
      at: '2026-12-13T09:00:00Z',
      age_min: 30,
      confirmed: { rangeKm: 320 },
      fields: { distance_to_empty_km: 320 },
    },
  ])
  assert.deepEqual(data(out).never, [KEYS])
  assert.match(
    out.content[0].text,
    /dynamics\.vehicle\.range 2026-12-13T09:00:00Z \(30 min old\): rangeKm 320$/m,
  )
  const now = await t.call('get_topic_snapshot', { prefix: 'dynamics.vehicle.range' })
  assert.equal((data(now).samples as Sample[])[0].at, '2026-12-13T11:00:00Z')
})

test('get_topic_history pages without repeating the row at the cursor', async () => {
  const t = setup()
  ranges(t)
  const seen: number[] = []
  let cursor: number | null | undefined
  do {
    const out = await t.call('get_topic_history', {
      topic: RANGE,
      limit: 2,
      ...(cursor === undefined ? {} : { cursor }),
    })
    const samples = data(out).samples as { confirmed: { rangeKm: number } }[]
    seen.push(...samples.map((s) => s.confirmed.rangeKm))
    cursor = data(out).next_cursor as number | null
  } while (cursor !== null)
  assert.deepEqual(seen, [340, 330, 320, 310, 300])

  const oldest: number[] = []
  cursor = undefined
  do {
    const out = await t.call('get_topic_history', {
      topic: RANGE,
      order: 'oldest',
      limit: 3,
      ...(cursor === undefined ? {} : { cursor }),
    })
    const samples = data(out).samples as { confirmed: { rangeKm: number } }[]
    oldest.push(...samples.map((s) => s.confirmed.rangeKm))
    cursor = data(out).next_cursor as number | null
  } while (cursor !== null)
  assert.deepEqual(oldest, [300, 310, 320, 330, 340])

  const empty = await t.call('get_topic_history', { topic: KEYS })
  assert.match(empty.content[0].text, /No rows recorded for that topic and range\.$/)
  assert.equal(data(empty).next_cursor, null)
})

test('a charging topic reads charge_samples', async () => {
  const t = setup()
  t.chargeRow.run('v1', NOW - H, STATUS, 'CAIQAxgB')
  const out = await t.call('get_topic_history', { topic: STATUS })
  assert.equal(data(out).table, 'charge_samples')
  assert.deepEqual(data(out).samples, [
    {
      at: '2026-12-13T11:00:00Z',
      confirmed: { plugConnectionStatus: 2, displayStatus: 3, evseType: 1 },
      fields: {
        connection_state: 'connected',
        charging_state: 'charging active',
        evse_type: 1,
      },
    },
  ])
  assert.match(
    out.content[0].text,
    /2026-12-13T11:00:00Z plugConnectionStatus 2; displayStatus 3; evseType 1$/m,
  )
})

test('key credentials are masked by default and returned with include_payload', async () => {
  const t = setup()
  t.topicRow.run('v1', KEYS, NOW - 2 * H, KEY_A)
  t.topicRow.run('v1', KEYS, NOW - H, KEY_B)
  const masked = await t.call('get_topic_history', { topic: KEYS })
  const [b, a] = data(masked).samples as Sample[]
  assert.deepEqual(b.fields, { label: { name: 'Example Card' } })
  assert.deepEqual(a.fields, {
    label: { name: 'Example Phone' },
    credentials: { card: { credential: '<4 bytes>' } },
  })
  assert.equal(a.payload, undefined)
  assert.doesNotMatch(masked.content[0].text, /09080706/)

  const full = await t.call('get_topic_history', { topic: KEYS, include_payload: true })
  const [, fullA] = data(full).samples as Sample[]
  assert.deepEqual(fullA.fields, {
    label: { name: 'Example Phone' },
    credentials: { card: { credential: '09080706' } },
  })
  assert.equal(fullA.payload, KEY_A)
  assert.deepEqual((fullA as Sample & { upstream_fields: unknown }).upstream_fields, {
    label: { name: 'Example Phone' },
    credentials: { card: { credential: '09080706' } },
  })
  assert.equal((a as Sample & { upstream_fields?: unknown }).upstream_fields, undefined)

  // The snapshot shows only the newest key.
  const snap = await t.call('get_topic_snapshot', { topics: [KEYS] })
  assert.equal((data(snap).samples as Sample[]).length, 1)
})

test('snapshot fields are readable and carry notes for unconfirmed fields', async () => {
  const t = setup()
  const TIRES = 'dynamics.tires.state'
  t.topicRow.run(
    'v1',
    TIRES,
    NOW - H,
    payload(message(2, varint(1, 1), double(3, 3.1), varint(4, 1), varint(5, NOW - H))),
  )
  const out = await t.call('get_topic_snapshot', { topics: [TIRES] })
  const [s] = data(out).samples as (Sample & { field_notes?: Record<string, string> })[]
  assert.deepEqual(s.fields, {
    tire: [
      { pos: 'front left', pressure_bar: 3.1, validity: 1, timestamp: '2026-12-13T11:00:00Z' },
    ],
  })
  assert.deepEqual(s.field_notes, {
    'tire[].validity': 'Unconfirmed: reads 1 on fresh data; upstream calls 1 invalid',
  })
  assert.match(out.content[0].text, /\(60 min old\): flBar 3\.1$/m)
})

test('long values are cut in the text and kept whole in structured data', async () => {
  const t = setup()
  const long = payload(message(1, string(1, 'x'.repeat(400))))
  t.topicRow.run('v1', KEYS, NOW - H, long)
  const out = await t.call('get_topic_history', { topic: KEYS })
  assert.match(out.content[0].text, /\.\.\. \(full value in structured data\)$/)
  const [s] = data(out).samples as Sample[]
  assert.deepEqual(s.fields, { label: { name: 'x'.repeat(400) } })
})

test('unknown topics and malformed moments are rejected by the input schema', () => {
  const t = setup()
  assert.throws(() => t.call('get_topic_history', { topic: 'body.locks.lock' }))
  assert.throws(() => t.call('get_topic_snapshot', { topics: ['no.such.topic'] }))
  assert.throws(() => t.call('get_topic_snapshot', { at: 'yesterday' }))
  assert.throws(() => t.call('get_topic_history', { topic: RANGE, limit: 501 }))
})

test('the vehicle comes from the recorded data or vehicle_id', async () => {
  const t = setup()
  ranges(t)
  const other = await t.call('list_topics', { vehicle_id: 'v2' })
  assert.equal(other.content[0].text, 'No recorded data for vehicle v2. Recorded vehicles: v1.')
  t.sqlite
    .prepare('INSERT INTO state_events (vehicle_id, kind, ts, value) VALUES (?, ?, ?, ?)')
    .run('v2', 'power', NOW - H, 'sleep')
  const several = await t.call('get_topic_history', { topic: RANGE })
  assert.equal(several.content[0].text, 'Several vehicles are recorded; pass vehicle_id: v1, v2.')
  const picked = await t.call('get_topic_history', { topic: RANGE, vehicle_id: 'v1' })
  assert.equal((data(picked).samples as Sample[]).length, 5)
})

test('list_state_events pages lock and power changes without splitting a timestamp', async () => {
  const t = setup()
  const event = t.sqlite.prepare(
    'INSERT INTO state_events (vehicle_id, kind, ts, value) VALUES (?, ?, ?, ?)',
  )
  event.run('v1', 'lock', NOW - 3 * H, 'locked')
  event.run('v1', 'power', NOW - 2 * H, 'unknown')
  // A lock and a power row at the same ts.
  event.run('v1', 'lock', NOW - H, 'unlocked')
  event.run('v1', 'power', NOW - H, 'go')
  const first = await t.call('list_state_events', { limit: 1 })
  assert.deepEqual(data(first).events, [
    { at: '2026-12-13T11:00:00Z', kind: 'lock', value: 'unlocked' },
    { at: '2026-12-13T11:00:00Z', kind: 'power', value: 'go' },
  ])
  const second = await t.call('list_state_events', {
    limit: 1,
    cursor: data(first).next_cursor,
  })
  assert.deepEqual(data(second).events, [
    { at: '2026-12-13T10:00:00Z', kind: 'power', value: 'unknown' },
  ])
  const third = await t.call('list_state_events', { limit: 1, cursor: data(second).next_cursor })
  assert.deepEqual(data(third).events, [
    { at: '2026-12-13T09:00:00Z', kind: 'lock', value: 'locked' },
  ])
  // The 30-day-old power row from setup ends the list.
  const fourth = await t.call('list_state_events', { limit: 1, cursor: data(third).next_cursor })
  assert.equal((data(fourth).events as unknown[]).length, 1)
  assert.equal(data(fourth).next_cursor, null)

  const locks = await t.call('list_state_events', { kind: 'lock' })
  assert.deepEqual(
    (data(locks).events as { value: string }[]).map((e) => e.value),
    ['unlocked', 'locked'],
  )
  assert.match(
    locks.content[0].text,
    /^2 changes \(vehicle v1\)\n\n2026-12-13T11:00:00Z lock unlocked\n/,
  )
  const none = await t.call('list_state_events', { since: '2026-12-14' })
  assert.match(none.content[0].text, /No lock or power changes recorded in that range\.$/)
  assert.throws(() => t.call('list_state_events', { kind: 'doors' }))
})
