import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  chargingStateLabel,
  METRIC_BUCKET_MS,
  METRIC_NAMES,
  METRIC_TOPICS,
  METRICS,
  type MetricRow,
  metricTs,
  topicMetrics,
} from '../src/metrics.ts'
import { TOPICS } from '../src/topics.ts'
import { float, message, payload } from './support/proto.ts'

// The first payload of each metric topic from a live session (2026-12-13), none personal.
const SPIKE: Record<string, string> = {
  'dynamics.vehicle.range': 'COMCEAEYAQ==',
  'charging.session.power': 'DTMzsz8=',
  'dynamics.vehicle.efficiency':
    'CO0BEIUCGgUIARDKBBoFCAIQygQaBQgDEIgEGgUIBBCTBBoFCAUQ4wEaBQgGEIACGgUIBxDjARoFCAgQgAIaBQgJEOMBGgUIChCAAg==',
  'dynamics.vehicle.mass_estimate': 'CNgY',
  'dynamics.tires.state':
    'CAESFggBEAEZMzMzMzMzCUAgASjHl8yMpzQSFggCEAEZmpmZmZmZCUAgASjHl8yMpzQSFggDEAEZXI/C9ShcCUAgASjHl8yMpzQSFggEEAEZmpmZmZmZCUAgASjHl8yMpzQ=',
  'comfort.cabin.cabin_temperatures': 'HQAAUEElAADAQQ==',
  'charging.session.soc_slider': 'CEY=',
  'energy.high_voltage.battery_characteristics': 'LWaGC0M1ZoYLQw==',
  'dynamics.vehicle.odometer': 'CID4Aw==',
  'dynamics.vehicle.location': 'CAI=',
  'dynamics.vehicle.gear': 'CAE=',
  'energy_edge_compute.graphs.parked_energy_distributions':
    'CiENmpkZPxXNzEw+Jc3MzD41fAYiQD2lCFg/TaUI2D9YoAsSFw3NzEw+Jc3MTD41pQhYP02lCFg/WOADGhYNzczMPSXNzMw9NaUI2D5NpQjYPlgT',
}

const n = (metric: string, value: number): MetricRow => ({ metric, value, label: null })
const s = (metric: string, label: string): MetricRow => ({ metric, value: null, label })

test('range, power, efficiency, mass, limit and odometer', () => {
  assert.deepEqual(topicMetrics('dynamics.vehicle.range', SPIKE['dynamics.vehicle.range']), [
    n('range_km', 355),
  ])
  assert.deepEqual(topicMetrics('charging.session.power', SPIKE['charging.session.power']), [
    n('charging_power_kw', 1.4),
  ])
  assert.deepEqual(
    topicMetrics('dynamics.vehicle.efficiency', SPIKE['dynamics.vehicle.efficiency']),
    [n('efficiency_wh_per_km', 237)],
  )
  assert.deepEqual(
    topicMetrics('dynamics.vehicle.mass_estimate', SPIKE['dynamics.vehicle.mass_estimate']),
    [n('vehicle_mass_kg', 3160)],
  )
  assert.deepEqual(
    topicMetrics('charging.session.soc_slider', SPIKE['charging.session.soc_slider']),
    [n('charge_limit_pct', 70)],
  )
  assert.deepEqual(topicMetrics('dynamics.vehicle.odometer', SPIKE['dynamics.vehicle.odometer']), [
    n('odometer_km', 64512),
  ])
})

test('four tire pressures in bar', () => {
  assert.deepEqual(topicMetrics('dynamics.tires.state', SPIKE['dynamics.tires.state']), [
    n('tire_fl_bar', 3.15),
    n('tire_fr_bar', 3.2),
    n('tire_rl_bar', 3.17),
    n('tire_rr_bar', 3.2),
  ])
})

test('cabin, set point and, when sent, outside temperature', () => {
  const cabin = 'comfort.cabin.cabin_temperatures'
  assert.deepEqual(topicMetrics(cabin, SPIKE[cabin]), [n('cabin_c', 13), n('cabin_setpoint_c', 24)])
  // Built: the live payload had no outside temperature.
  assert.deepEqual(topicMetrics(cabin, payload(float(2, -3.5))), [n('outside_c', -3.5)])
})

test('usable and maximum pack capacity', () => {
  const rvm = 'energy.high_voltage.battery_characteristics'
  assert.deepEqual(topicMetrics(rvm, SPIKE[rvm]), [
    n('usable_capacity_kwh', 139.525),
    n('max_capacity_kwh', 139.525),
  ])
})

test('location and gear are states with a label', () => {
  assert.deepEqual(topicMetrics('dynamics.vehicle.location', SPIKE['dynamics.vehicle.location']), [
    s('location', 'home'),
  ])
  assert.deepEqual(topicMetrics('dynamics.vehicle.gear', SPIKE['dynamics.vehicle.gear']), [
    s('gear', 'park'),
  ])
  assert.deepEqual(topicMetrics('dynamics.vehicle.location', 'CBE='), [
    s('location', 'unknown (17)'),
  ])
})

test('parked energy for the last 24 hours and the park session, missing uses as zero', () => {
  const rvm = 'energy_edge_compute.graphs.parked_energy_distributions'
  assert.deepEqual(topicMetrics(rvm, SPIKE[rvm]), [
    n('parked_24h_kwh', 0.6),
    n('parked_24h_thermal_kwh', 0.2),
    n('parked_24h_outlets_kwh', 0),
    n('parked_24h_system_kwh', 0.4),
    n('parked_24h_gear_guard_kwh', 0),
    n('parked_session_kwh', 0.1),
    n('parked_session_thermal_kwh', 0),
    n('parked_session_outlets_kwh', 0),
    n('parked_session_system_kwh', 0.1),
    n('parked_session_gear_guard_kwh', 0),
    n('parked_session_min', 19),
  ])
  // Built: Gear Guard energy in the session window only; no 24-hour window at all.
  const built = topicMetrics(rvm, payload(message(3, float(1, 0.5), float(5, 0.25))))
  assert.deepEqual(
    built.filter((r) => r.value !== 0),
    [n('parked_session_kwh', 0.5), n('parked_session_gear_guard_kwh', 0.25)],
  )
  assert.ok(built.every((r) => r.metric.startsWith('parked_session')))
})

test('topics without metrics, empty and broken payloads give no rows', () => {
  assert.deepEqual(topicMetrics('security.alarm.state', 'CAE='), [])
  assert.deepEqual(topicMetrics('dynamics.vehicle.range', ''), [])
  assert.deepEqual(topicMetrics('dynamics.vehicle.range', '!not base64!'), [])
  assert.deepEqual(topicMetrics('charging.session.power', payload(float(1, Number.NaN))), [])
})

test('parked energy rows sit at the start of their 10-minute bucket, others keep their ts', () => {
  const rvm = 'energy_edge_compute.graphs.parked_energy_distributions'
  assert.equal(METRIC_BUCKET_MS, 600_000)
  assert.equal(metricTs(rvm, 1_200_000), 1_200_000)
  assert.equal(metricTs(rvm, 1_799_999), 1_200_000)
  assert.equal(metricTs('dynamics.vehicle.range', 1_799_999), 1_799_999)
})

test('the catalog: unique names, every topic metric produced by its spike payload', () => {
  assert.equal(new Set(METRIC_NAMES).size, METRIC_NAMES.length)
  const produced = new Set(
    Object.entries(SPIKE).flatMap(([rvm, p]) => topicMetrics(rvm, p).map((r) => r.metric)),
  )
  for (const m of METRICS.filter((d) => d.from === 'metrics')) {
    if (m.metric === 'outside_c') continue // built above: the live payload had none
    assert.ok(produced.has(m.metric), m.metric)
    assert.ok(Object.hasOwn(TOPICS, m.topic), `${m.topic} is stored in topic_samples`)
  }
  assert.deepEqual([...METRIC_TOPICS].sort(), Object.keys(SPIKE).sort())
  for (const m of METRICS) assert.match(m.metric, /^[a-z0-9_]+$/)
})

test('charging state labels match the metric_values view', () => {
  assert.equal(chargingStateLabel(3), 'charging active')
  assert.equal(chargingStateLabel(17), 'waiting on charger')
  assert.equal(chargingStateLabel(99), 'unknown (99)')
})
