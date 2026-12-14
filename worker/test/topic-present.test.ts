import assert from 'node:assert/strict'
import { test } from 'node:test'
import { enumLabel, fieldPairs, presentFields, UNKNOWN_NOTE } from '../src/topic-present.ts'
import { bytes, double, message, payload, string, varint } from './support/proto.ts'

// Payloads from a live session (2026-12-13), none personal: range, charger state, the known
// location enum, tire pressures and efficiency.
const RANGE = 'COMCEAEYAQ=='
const ENERGY_STATE = 'CAMQAxgBUgBYAg=='
const LOCATION = 'CAI='
const TIRES =
  'CAESFggBEAEZMzMzMzMzCUAgASjHl8yMpzQSFggCEAEZmpmZmZmZCUAgASjHl8yMpzQSFggDEAEZXI/C9ShcCUAgASjHl8yMpzQSFggEEAEZmpmZmZmZCUAgASjHl8yMpzQ='
const EFFICIENCY =
  'CO0BEIUCGgUIARDKBBoFCAIQygQaBQgDEIgEGgUIBBCTBBoFCAUQ4wEaBQgGEIACGgUIBxDjARoFCAgQgAIaBQgJEOMBGgUIChCAAg=='

test('range shows the unit in the key and short enum labels', () => {
  assert.deepEqual(presentFields('dynamics.vehicle.range', RANGE), {
    fields: { distance_to_empty_km: 355, threshold: 'normal', temperature_impact: 'normal range' },
    notes: {},
  })
})

test('enum labels drop the common prefix but never a whole name', () => {
  assert.equal(
    enumLabel('rivian.parallax.dynamics.RangeThreshold', 'RANGE_THRESHOLD_NORMAL'),
    'normal',
  )
  assert.equal(enumLabel('rivian.parallax.dynamics.TirePosition', 'TIRE_FRONT_LEFT'), 'front left')
  assert.equal(enumLabel('rivian.parallax.dynamics.TirePosition', 1), 'front left')
  // WAITING_ON_CHARGER shares no prefix with CHARGING_*, so nothing is dropped.
  assert.equal(enumLabel('rivian.parallax.charging.ChargingState', 3), 'charging active')
  assert.equal(enumLabel('rivian.parallax.dynamics.RangeThreshold', 17), 'unknown (17)')
})

test('an unmapped enum number reads unknown with the number', () => {
  const shown = presentFields('dynamics.vehicle.location', payload(varint(1, 17)))
  assert.deepEqual(shown?.fields, { location: 'unknown (17)' })
  assert.deepEqual(presentFields('dynamics.vehicle.location', LOCATION)?.fields, {
    location: 'home',
  })
})

test('charging.energy.state flags the fields upstream has no meaning for', () => {
  assert.deepEqual(presentFields('charging.energy.state', ENERGY_STATE), {
    fields: {
      charging_state: 'charging active',
      charger_status: 'connected charging',
      field_3: 1,
      field_10: '',
      connection_state: 'connected',
    },
    notes: { field_3: UNKNOWN_NOTE, field_10: UNKNOWN_NOTE },
  })
})

test('tires show bar, ISO times and the unconfirmed validity once for the list', () => {
  const shown = presentFields('dynamics.tires.state', TIRES)
  const tires = shown?.fields.tire as Record<string, unknown>[]
  assert.equal(tires.length, 4)
  assert.deepEqual(tires[0], {
    pos: 'front left',
    status: 'normal',
    pressure_bar: 3.15,
    validity: 1,
    timestamp: '2026-12-13T22:43:11.943Z',
  })
  assert.deepEqual(shown?.notes, {
    'tire[].validity': 'Unconfirmed: reads 1 on fresh data; upstream calls 1 invalid',
  })
})

test('efficiency shows Wh/km and a note on field 2', () => {
  const shown = presentFields('dynamics.vehicle.efficiency', EFFICIENCY)
  assert.equal(shown?.fields.efficiency_wh_per_km, 237)
  assert.equal(shown?.fields.field_2_wh_per_km, 261)
  const history = (shown?.fields.history ?? []) as unknown[]
  assert.deepEqual(history[0], { index: 1, value_wh_per_km: 586 })
  assert.match(shown?.notes.field_2_wh_per_km ?? '', /^Unknown: /)
})

// Built, not recorded: the names, key bytes and times are made up.
const KEY = payload(
  message(1, string(1, 'Example Phone')),
  message(
    3,
    message(
      1,
      varint(1, 4),
      varint(2, 1_700_000_000_000),
      varint(4, 1),
      varint(5, 1),
      varint(6, 2),
    ),
    message(7, bytes(2, Uint8Array.from([1, 2, 3]))),
  ),
)

test('key credentials stay masked and the unnamed info fields carry notes', () => {
  const shown = presentFields('device_table.vas_keyper.devices', KEY)
  assert.deepEqual(shown?.fields, {
    label: { name: 'Example Phone' },
    credentials: {
      info: { a: 4, created_at: '2023-11-14T22:13:20Z', c: 1, status: 'active', b: 2 },
      phone: { credential: '<3 bytes>' },
    },
  })
  assert.equal(
    shown?.notes['credentials.info.a'],
    'Unknown: upstream has no meaning or name for this field',
  )
  assert.equal(
    shown?.notes['credentials.info.b'],
    'Unknown: upstream has no meaning or name for this field',
  )
  assert.match(shown?.notes['credentials.info.c'] ?? '', /^Name unknown\. Upstream: 1 while active/)
  const full = presentFields('device_table.vas_keyper.devices', KEY, { secrets: true })
  const credentials = (full?.fields.credentials ?? {}) as { phone?: unknown }
  assert.deepEqual(credentials.phone, { credential: '010203' })
})

test('saved places and network state read as labels and dBm', () => {
  const places = presentFields(
    'geofence.geofence_service.favoriteGeofences',
    payload(
      message(1, varint(1, 1), string(2, 'Example Place')),
      message(1, string(2, 'Elsewhere')),
    ),
  )
  assert.deepEqual(places?.fields, {
    geofence: [{ type: 'home', name: 'Example Place' }, { name: 'Elsewhere' }],
  })
  const network = presentFields(
    'vehicle.network.state',
    payload(message(4, string(3, 'Example Wifi'), varint(8, -61)), message(5, varint(4, -255))),
  )
  assert.deepEqual(network?.fields, {
    wifi: { ssid: 'Example Wifi', signal_dbm: -61 },
    cellular: { signal_strength_dbm: -255 },
  })
  assert.equal(network?.notes['cellular.signal_strength_dbm'], '-255 means no reading')
})

test('fields without a schema entry keep their key and get the unknown note', () => {
  const shown = presentFields('dynamics.vehicle.gear', payload(varint(1, 1), varint(7, 3)))
  assert.deepEqual(shown, {
    fields: { gear: 'park', unknown_7: 3 },
    notes: { unknown_7: UNKNOWN_NOTE },
  })
})

test('epoch seconds read as ISO; the GNSS time stays raw because its epoch varies', () => {
  const beat = presentFields(
    'parallax.wakeup.heartbeat',
    payload(message(2, varint(1, 1_700_000_000))),
  )
  assert.deepEqual(beat?.fields, { time: { seconds: '2023-11-14T22:13:20Z' } })
  const gnss = presentFields(
    'dynamics.vehicle.gnss',
    payload(double(1, 1.5), varint(10, 1_700_000_000_000)),
  )
  assert.deepEqual(gnss?.fields, { latitude: 1.5, time: 1_700_000_000_000 })
  assert.match(gnss?.notes.time ?? '', /depending on the vehicle/)
})

test('unknown topics and broken payloads give null', () => {
  assert.equal(presentFields('no.such.topic', 'CAE='), null)
  assert.equal(presentFields('dynamics.vehicle.range', '!not base64!'), null)
  assert.deepEqual(presentFields('comfort.cabin.pet_mode_status', ''), { fields: {}, notes: {} })
})

test('fieldPairs writes key value pairs with dotted paths and 1-based list items', () => {
  assert.deepEqual(fieldPairs({ distance_to_empty_km: 355, threshold: 'normal' }), [
    'distance_to_empty_km 355',
    'threshold normal',
  ])
  assert.deepEqual(
    fieldPairs({ tire: [{ pos: 'front left' }, { pos: 'rear right' }], list: [1, 2] }),
    ['tire[1].pos front left', 'tire[2].pos rear right', 'list 1, 2'],
  )
  assert.deepEqual(fieldPairs({ empty: {} }), ['empty {}'])
  assert.deepEqual(fieldPairs({}), [])
})
