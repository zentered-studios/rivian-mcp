import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { generate, OUTPUT } from '../../scripts/gen-topic-schemas.ts'
import { confirmedValues, decodeFields, hasConfirmed, topicNote } from '../src/topic-decode.ts'
import { ENUMS, MESSAGES, TOPIC_MESSAGES } from '../src/topic-schemas.ts'
import { ALL_TOPICS } from '../src/topics.ts'
import {
  bytes,
  double,
  float,
  message,
  packed,
  payload,
  sint,
  string,
  varint,
} from './support/proto.ts'

test('every recorded topic resolves to a message, and every type it uses exists', () => {
  assert.deepEqual(Object.keys(TOPIC_MESSAGES).sort(), [...ALL_TOPICS].sort())
  for (const rvm of ALL_TOPICS) assert.ok(MESSAGES[TOPIC_MESSAGES[rvm]], rvm)
  for (const [name, m] of Object.entries(MESSAGES)) {
    for (const f of Object.values(m.fields)) {
      if (f.kind === 'message') assert.ok(MESSAGES[f.type], `${name}.${f.name}: ${f.type}`)
      if (f.kind === 'enum') assert.ok(ENUMS[f.type], `${name}.${f.name}: ${f.type}`)
    }
  }
})

test('the committed schema table is what the generator writes', () => {
  const committed = readFileSync(join(import.meta.dirname, '../..', OUTPUT), 'utf8')
  assert.equal(generate(), committed)
})

// Live payloads from a 2025 R1S (2026-12-13), from topics without personal data.
const LIVE = {
  range: 'COMCEAEYAQ==',
  gear: 'CAE=',
  cabin: 'HQAAUEElAADAQQ==',
  socSlider: 'CEY=',
  tires:
    'CAESFggBEAEZMzMzMzMzCUAgASjHl8yMpzQSFggCEAEZmpmZmZmZCUAgASjHl8yMpzQSFggDEAEZXI/C9ShcCUAgASjHl8yMpzQSFggEEAEZmpmZmZmZCUAgASjHl8yMpzQ=',
}

test('live payloads decode under their upstream names', () => {
  assert.deepEqual(decodeFields('dynamics.vehicle.range', LIVE.range), {
    distance_to_empty: 355,
    threshold: 'RANGE_THRESHOLD_NORMAL',
    temperature_impact: 'TEMPERATURE_NORMAL_RANGE',
  })
  assert.deepEqual(decodeFields('dynamics.vehicle.gear', LIVE.gear), { gear: 'GEAR_PARK' })
  assert.deepEqual(decodeFields('comfort.cabin.cabin_temperatures', LIVE.cabin), {
    interior_temperature: 13,
    driver_set_point: 24,
  })
  assert.deepEqual(decodeFields('charging.session.soc_slider', LIVE.socSlider), { soc_limit: 70 })
  const tires = decodeFields('dynamics.tires.state', LIVE.tires) as {
    tpms_monitor_status: number
    tire: Record<string, unknown>[]
  }
  assert.equal(tires.tire.length, 4)
  assert.deepEqual(tires.tire[0], {
    pos: 'TIRE_FRONT_LEFT',
    status: 'TIRE_PRESSURE_STATUS_NORMAL',
    pressure: 3.15,
    validity: 1,
    timestamp: 1797201791943,
  })
})

test('confirmed values carry units in the key', () => {
  assert.deepEqual(confirmedValues('dynamics.vehicle.range', LIVE.range), { rangeKm: 355 })
  assert.deepEqual(confirmedValues('dynamics.tires.state', LIVE.tires), {
    flBar: 3.15,
    frBar: 3.2,
    rlBar: 3.17,
    rrBar: 3.2,
  })
  assert.deepEqual(confirmedValues('charging.session.status', 'CAIQAxgB'), {
    plugConnectionStatus: 2,
    displayStatus: 3,
    evseType: 1,
  })
  assert.deepEqual(confirmedValues('vehicle.power.state', 'CAM='), { powerState: 'ready' })
  assert.deepEqual(confirmedValues('dynamics.vehicle.odometer', 'CID4Aw=='), {
    odometerKm: 64512,
  })
  assert.equal(confirmedValues('security.alarm.state', 'CAE='), null)
  assert.equal(confirmedValues('dynamics.vehicle.range', '!not base64!'), null)
  assert.equal(hasConfirmed('dynamics.vehicle.range'), true)
  assert.equal(hasConfirmed('dynamics.vehicle.gnss'), true)
  assert.equal(hasConfirmed('security.alarm.state'), false)
})

// The fixtures below are built, not recorded: the coordinates, names, SSID and key bytes are
// made up.
const GNSS = payload(
  double(1, 45.5),
  double(2, -122.25),
  double(3, 30.5),
  float(4, 12.5),
  float(5, 90),
  varint(10, 1_700_000_000_000),
)

test('gnss decodes upstream fields and confirmed values', () => {
  assert.deepEqual(decodeFields('dynamics.vehicle.gnss', GNSS), {
    latitude: 45.5,
    longitude: -122.25,
    altitude: 30.5,
    speed: 12.5,
    bearing: 90,
    time: 1_700_000_000_000,
  })
  assert.deepEqual(confirmedValues('dynamics.vehicle.gnss', GNSS), {
    lat: 45.5,
    lon: -122.25,
    altM: 30.5,
    speedMps: 12.5,
    bearingDeg: 90,
  })
})

test('saved places, trip progress, network and the active driver decode in full', () => {
  const places = payload(
    message(1, varint(1, 1), string(2, 'Home')),
    message(1, string(2, '1 Example Street')),
  )
  assert.deepEqual(decodeFields('geofence.geofence_service.favoriteGeofences', places), {
    geofence: [{ type: 'GEOFENCE_TYPE_HOME', name: 'Home' }, { name: '1 Example Street' }],
  })

  const progress = payload(
    message(1, varint(1, 1_700_000_600)),
    varint(3, 1),
    double(4, 1500.5),
    message(6, message(1, double(1, 45.5), double(2, -122.25)), float(2, 10.5)),
  )
  assert.deepEqual(decodeFields('navigation.navigation_service.trip_progress', progress), {
    next_waypoint: { seconds: 1_700_000_600 },
    next_stop_index: 1,
    distance_remaining: 1500.5,
    location_fix: { location: { latitude: 45.5, longitude: -122.25 }, speed: 10.5 },
  })

  const network = payload(
    varint(1, 1),
    message(2, varint(1, 1), varint(2, 2)),
    message(4, string(3, 'example-wifi'), string(5, '02:00:00:00:00:01'), varint(8, -60)),
  )
  assert.deepEqual(decodeFields('vehicle.network.state', network), {
    active_interface: 'ACTIVE_INTERFACE_WIFI',
    interfaces: [{ id: 'ROUTE_WIFI', status: 'ROUTE_STATE_UP' }],
    wifi: { ssid: 'example-wifi', mac_address: '02:00:00:00:00:01', signal: -60 },
  })

  const user = payload(string(1, '001-00000000-0000-0000-0000-000000000000-a'))
  assert.deepEqual(decodeFields('vehicle.profiles.active_user', user), {
    active_user_profile_id: '001-00000000-0000-0000-0000-000000000000-a',
  })
})

const KEY = {
  w0: Uint8Array.from({ length: 32 }, (_, i) => i),
  salt: Uint8Array.from([0xaa, 0xbb, 0xcc, 0xdd]),
  id: Uint8Array.from([1, 2, 3]),
}
const DEVICES = payload(
  message(1, string(1, 'Example Phone'), varint(3, 2)),
  message(2, string(3, 'profile-1'), varint(5, 7)),
  message(
    3,
    message(1, varint(2, 1_700_000_000_000), varint(5, 1)),
    message(2, string(1, 'signed-blob')),
    message(3, bytes(1, KEY.w0), bytes(3, KEY.salt), bytes(4, KEY.id)),
  ),
)

test('key credentials are masked unless secrets is set', () => {
  const masked = decodeFields('device_table.vas_keyper.devices', DEVICES) as {
    credentials: Record<string, Record<string, unknown>>
  }
  assert.deepEqual(masked, {
    label: { name: 'Example Phone', key_type: 'KEY_TYPE_PHONE' },
    device: { profile_id: 'profile-1', revision: 7 },
    credentials: {
      info: { created_at: 1_700_000_000_000, status: 'KEY_STATUS_ACTIVE' },
      signed_cloud: { payload: '<11 bytes>' },
      owner: { spake_w0: '<32 bytes>', salt: '<4 bytes>', id: '010203' },
    },
  })
  const full = decodeFields('device_table.vas_keyper.devices', DEVICES, { secrets: true }) as {
    credentials: Record<string, Record<string, unknown>>
  }
  assert.deepEqual(full.credentials.signed_cloud, { payload: 'signed-blob' })
  assert.deepEqual(full.credentials.owner, {
    spake_w0: '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
    salt: 'aabbccdd',
    id: '010203',
  })
})

test('unknown fields, wire mismatches, packed values and signed numbers', () => {
  // Field 9 is not in the range schema; field 1 (int32) arrives as a string.
  const odd = payload(string(1, 'text'), varint(9, 5), string(9, 'a'), message(10, varint(1, 3)))
  assert.deepEqual(decodeFields('dynamics.vehicle.range', odd), {
    unknown_1: 'text',
    unknown_9: [5, 'a'],
    unknown_10: { unknown_1: 3 },
  })
  // Bytes that are neither text nor a message show as hex.
  assert.deepEqual(
    decodeFields('dynamics.vehicle.range', payload(bytes(11, Uint8Array.of(0xff, 0x00)))),
    {
      unknown_11: 'ff00',
    },
  )
  // A negative int32 is a ten-byte varint.
  assert.deepEqual(decodeFields('dynamics.vehicle.range', payload(varint(1, -5))), {
    distance_to_empty: -5,
  })
  // An int64 beyond 2^53 keeps its digits.
  assert.deepEqual(decodeFields('dynamics.vehicle.gnss', payload(varint(10, 2n ** 60n + 1n))), {
    time: '1152921504606846977',
  })
  // Packed repeated int32 inside a nested message.
  const trip = payload(message(3, message(4, packed(5, [1, 2, 300]))))
  assert.deepEqual(decodeFields('navigation.navigation_service.trip_info', trip), {
    trip: { leg: [{ traffic_slow: [1, 2, 300] }] },
  })
  // An enum number upstream does not name stays a number.
  assert.deepEqual(decodeFields('dynamics.vehicle.gear', payload(varint(1, 99))), { gear: 99 })
  // sint zigzag on an unknown field reads as the raw varint.
  assert.deepEqual(decodeFields('dynamics.vehicle.gear', payload(sint(7, -2))), { unknown_7: 3 })
})

test('empty, unknown and broken input', () => {
  assert.deepEqual(decodeFields('comfort.cabin.pet_mode_status', ''), {})
  assert.equal(decodeFields('no.such.topic', 'CAE='), null)
  assert.equal(decodeFields('dynamics.vehicle.range', '!not base64!'), null)
})

test('notes drop the topic name upstream puts first', () => {
  assert.equal(topicNote('geofence.geofence_service.favoriteGeofences'), 'Saved places.')
  assert.equal(topicNote('vehicle.setting.network'), 'Signals are dBm; -255 means no reading.')
  assert.equal(topicNote('dynamics.vehicle.gear'), null)
})
