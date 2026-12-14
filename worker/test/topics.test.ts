import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RVMS } from '../src/parallax.ts'
import {
  decodeTopic,
  PERSONAL_TOPICS,
  parseTopicId,
  pendingDue,
  shouldStore,
  TOPIC_RVMS,
  TOPICS,
  topicId,
} from '../src/topics.ts'

// Live payloads from a 2025 R1S, parked and charging at 1.4 kW (2026-12-13).
const LIVE = {
  power: 'DTMzsz8=',
  range: 'COMCEAEYAQ==',
  efficiency:
    'CO0BEIUCGgUIARDKBBoFCAIQygQaBQgDEIgEGgUIBBCTBBoFCAUQ4wEaBQgGEIACGgUIBxDjARoFCAgQgAIaBQgJEOMBGgUIChCAAg==',
  mass: 'CNgY',
  gear: 'CAE=',
  location: 'CAI=',
  cabin: 'HQAAUEElAADAQQ==',
  tires:
    'CAESFggBEAEZMzMzMzMzCUAgASjHl8yMpzQSFggCEAEZmpmZmZmZCUAgASjHl8yMpzQSFggDEAEZXI/C9ShcCUAgASjHl8yMpzQSFggEEAEZmpmZmZmZCUAgASjHl8yMpzQ=',
  socSlider: 'CEY=',
  alarm: 'CAE=',
  energyState: 'CAMQAxgBUgBYAg==',
}

test('decodeTopic reads the live-confirmed fields', () => {
  assert.deepEqual(decodeTopic('charging.session.power', LIVE.power), { powerKw: 1.4 })
  assert.deepEqual(decodeTopic('dynamics.vehicle.range', LIVE.range), { rangeKm: 355 })
  assert.deepEqual(decodeTopic('dynamics.vehicle.efficiency', LIVE.efficiency), { whPerKm: 237 })
  assert.deepEqual(decodeTopic('dynamics.vehicle.mass_estimate', LIVE.mass), { massKg: 3160 })
  assert.deepEqual(decodeTopic('dynamics.vehicle.gear', LIVE.gear), { gear: 1 })
  assert.deepEqual(decodeTopic('dynamics.vehicle.location', LIVE.location), { location: 2 })
  assert.deepEqual(decodeTopic('comfort.cabin.cabin_temperatures', LIVE.cabin), {
    interiorC: 13,
    setpointC: 24,
  })
  assert.deepEqual(decodeTopic('charging.session.soc_slider', LIVE.socSlider), {
    chargeLimitPct: 70,
  })
  assert.deepEqual(decodeTopic('dynamics.tires.state', LIVE.tires), {
    flBar: 3.15,
    frBar: 3.2,
    rlBar: 3.17,
    rrBar: 3.2,
  })
})

test('decodeTopic returns null for undecoded topics, empty and broken payloads', () => {
  assert.equal(decodeTopic('security.alarm.state', LIVE.alarm), null)
  assert.equal(decodeTopic('charging.energy.state', LIVE.energyState), null)
  assert.equal(decodeTopic('charging.session.power', ''), null)
  assert.equal(decodeTopic('comfort.cabin.pet_mode_status', ''), null)
  assert.equal(decodeTopic('dynamics.vehicle.range', '!not base64!'), null)
  // A payload without the confirmed field decodes to nothing.
  assert.equal(decodeTopic('dynamics.vehicle.range', 'EAE='), null)
})

test('shouldStore keeps changes and drops replays, repeats and changes inside minMs', () => {
  const last = { ts: 10_000, payload: 'CAE=' }
  assert.equal(shouldStore(undefined, 10_000, 'CAE=', 60_000), true, 'first message')
  assert.equal(shouldStore(last, 10_000, 'CAI=', 0), false, 'replayed ts')
  assert.equal(shouldStore(last, 9_000, 'CAI=', 0), false, 'older ts')
  assert.equal(shouldStore(last, 20_000, 'CAE=', 0), false, 'same payload')
  assert.equal(shouldStore(last, 20_000, 'CAI=', 60_000), false, 'inside the interval')
  assert.equal(shouldStore(last, 70_000, 'CAI=', 60_000), true, 'after the interval')
  assert.equal(shouldStore(last, 10_001, 'CAI=', 0), true, 'no interval')
})

test('pendingDue waits minMs after the last row', () => {
  const last = { ts: 10_000, payload: 'CAE=' }
  assert.equal(pendingDue(last, 69_999, 60_000), false)
  assert.equal(pendingDue(last, 70_000, 60_000), true)
  assert.equal(pendingDue(undefined, 0, 60_000), true)
})

test('topic ids round trip and reject other ids', () => {
  const id = topicId('dynamics.vehicle.range', '01-2345')
  assert.equal(id, 'px:dynamics.vehicle.range:01-2345')
  assert.deepEqual(parseTopicId(id), { rvm: 'dynamics.vehicle.range', vehicleId: '01-2345' })
  assert.deepEqual(parseTopicId('px:body.locks.states:a:b'), {
    rvm: 'body.locks.states',
    vehicleId: 'a:b',
  })
  assert.equal(parseTopicId('state:v'), null)
  assert.equal(parseTopicId('v'), null)
  assert.equal(parseTopicId('px:body.locks.states'), null)
  assert.equal(parseTopicId('px::v'), null)
  assert.equal(parseTopicId('px:body.locks.states:'), null)
})

// Command topics from bretterer/rivian-python-client (src/rivian/parallax, read 2026-12-13).
const UPSTREAM_COMMANDS = [
  'body.locks.lock',
  'body.locks.unlock',
  'body.closures.open',
  'body.closures.close',
  'charging.energy.start_charging',
  'charging.energy.stop_charging',
  'charging.energy.set_charge_limit',
  'comfort.cabin.set_climate_hold',
  'comfort.cabin.set_pet_mode',
  'comfort.cabin.enable_preconditioning',
  'comfort.cabin.disable_preconditioning',
  'comfort.cabin.set_preconditioning_temperature',
  'comfort.cabin.set_defrost_defog',
  'comfort.cabin.set_cabin_surface',
  'security.alarm.enable_panic',
  'security.alarm.disable_panic',
  'security.video_monitoring.start_live_streaming',
  'security.video_monitoring.enable_video_monitoring',
  'security.video_monitoring.disable_video_monitoring',
]

test('the recorded topics are read topics outside the excluded areas', () => {
  assert.equal(TOPIC_RVMS.length, 46)
  assert.deepEqual(Object.keys(TOPICS), TOPIC_RVMS)
  for (const rvm of TOPIC_RVMS) {
    assert.ok(!RVMS.includes(rvm), `${rvm} is already in the main subscription`)
    assert.ok(!rvm.includes(':'), `${rvm} holds a colon`)
    assert.doesNotMatch(rvm, /device_table|network|geofence|navigation|immobilizer/)
    // Command names are the last segment of the rvm.
    const name = rvm.split('.').at(-1) ?? ''
    assert.doesNotMatch(
      name,
      /^(lock|unlock|open|close)$|^(set|start|stop|enable|disable)_|panic/,
      `${rvm} looks like a command`,
    )
    assert.ok(!UPSTREAM_COMMANDS.includes(rvm), `${rvm} is a command`)
  }
  for (const rvm of PERSONAL_TOPICS) assert.ok(TOPIC_RVMS.includes(rvm))
})

test('the minimum intervals follow the plan', () => {
  assert.equal(TOPICS['energy_edge_compute.graphs.charging_graph_global'].minMs, 600_000)
  assert.equal(TOPICS['charging.session.power'].minMs, 60_000)
  assert.equal(TOPICS['dynamics.vehicle.gear'].minMs, 0)
  assert.equal(TOPIC_RVMS.filter((rvm) => TOPICS[rvm].minMs === 60_000).length, 12)
})
