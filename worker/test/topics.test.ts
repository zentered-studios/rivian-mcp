import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CHARGING_RVMS, RVMS } from '../src/parallax.ts'
import {
  ALL_TOPICS,
  decodeTopic,
  parseTopicId,
  pendingDue,
  shouldStore,
  TOPIC_RVMS,
  TOPICS,
  tableFor,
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

test('shouldStore keeps changes and drops repeats and changes inside minMs', () => {
  const last = { ts: 10_000, payload: 'CAE=' }
  assert.equal(shouldStore(undefined, 10_000, 'CAE=', 60_000), true, 'first message')
  assert.equal(shouldStore(last, 20_000, 'CAE=', 0), false, 'same payload')
  assert.equal(shouldStore(last, 5_000, 'CAE=', 0), false, 'same payload, older ts')
  assert.equal(shouldStore(last, 20_000, 'CAI=', 60_000), false, 'inside the interval')
  assert.equal(shouldStore(last, 70_000, 'CAI=', 60_000), true, 'after the interval')
  assert.equal(shouldStore(last, 10_001, 'CAI=', 0), true, 'no interval')
  // One message per item: an older item with its own timestamp is a row too.
  assert.equal(shouldStore(last, 9_000, 'CAI=', 0), true, 'older ts, other payload')
  assert.equal(shouldStore(last, 9_000, 'CAI=', 60_000), false, 'older ts inside the interval')
  // The same ts with another payload reaches the primary key, which ignores it.
  assert.equal(shouldStore(last, 10_000, 'CAI=', 0), true, 'replayed ts')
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

const COMMAND_NAME = /\.(lock|unlock|open|close|panic|(set|start|stop|enable|disable|c2v)_\w+)$/

test('every upstream read topic is recorded once and no command topic is', () => {
  assert.equal(ALL_TOPICS.length, 75)
  assert.equal(new Set(ALL_TOPICS).size, 75)
  assert.equal(TOPIC_RVMS.length, 68)
  for (const rvm of ALL_TOPICS) {
    assert.ok(!rvm.includes(':'), `${rvm} holds a colon`)
    assert.doesNotMatch(rvm, COMMAND_NAME, `${rvm} looks like a command`)
    assert.ok(!UPSTREAM_COMMANDS.includes(rvm), `${rvm} is a command`)
  }
  for (const rvm of UPSTREAM_COMMANDS) assert.match(rvm, COMMAND_NAME)
  // No topic is subscribed twice: the main subscription carries the `main` topics.
  for (const rvm of TOPIC_RVMS) assert.ok(!RVMS.includes(rvm), `${rvm} is in RVMS`)
  assert.deepEqual(
    Object.keys(TOPICS)
      .filter((rvm) => TOPICS[rvm].main)
      .sort(),
    RVMS.filter((rvm) => !CHARGING_RVMS.includes(rvm)).sort(),
  )
})

test('tableFor routes the charging topics to charge_samples', () => {
  for (const rvm of CHARGING_RVMS) assert.equal(tableFor(rvm), 'charge_samples')
  assert.equal(tableFor('dynamics.vehicle.gnss'), 'topic_samples')
  assert.equal(tableFor('device_table.vas_keyper.devices'), 'topic_samples')
})

test('the minimum intervals follow the plan', () => {
  assert.equal(TOPICS['energy_edge_compute.graphs.charging_graph_global'].minMs, 600_000)
  assert.equal(TOPICS['charging.session.power'].minMs, 60_000)
  assert.equal(TOPICS['dynamics.vehicle.gear'].minMs, 0)
  assert.equal(TOPICS['dynamics.vehicle.gnss'].minMs, 300_000)
  assert.equal(TOPICS['vehicle.network.state'].minMs, 300_000)
  assert.equal(TOPICS['dynamics.vehicle.odometer'].minMs, 60_000)
  assert.equal(TOPICS['vehicle.power.state'].minMs, 0)
  assert.equal(Object.values(TOPICS).filter((t) => t.minMs === 60_000).length, 17)
})
