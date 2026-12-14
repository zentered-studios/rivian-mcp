import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type PowerPoint, SAMPLE_MS, sessionPowerSeries, shouldSample } from '../src/charging.ts'
import { RVM_BATTERY, RVM_CHARGING_STATUS } from '../src/parallax.ts'

test('shouldSample stores the first sample', () => {
  assert.equal(shouldSample(RVM_BATTERY, undefined, 0, '{}'), true)
})

test('shouldSample throttles to one sample per window', () => {
  const last = { ts: 1_000, data: '{"socPct":50}' }
  assert.equal(shouldSample(RVM_BATTERY, last, 1_000 + SAMPLE_MS - 1, '{"socPct":51}'), false)
  assert.equal(shouldSample(RVM_BATTERY, last, 1_000 + SAMPLE_MS, '{"socPct":51}'), true)
})

test('shouldSample stores every status change', () => {
  const last = { ts: 1_000, data: '{"plugConnectionStatus":1}' }
  assert.equal(shouldSample(RVM_CHARGING_STATUS, last, 2_000, '{"plugConnectionStatus":2}'), true)
  assert.equal(shouldSample(RVM_CHARGING_STATUS, last, 2_000, '{"plugConnectionStatus":1}'), false)
})

test('sessionPowerSeries takes charging.session.power rows inside the session', () => {
  const recorded: PowerPoint[] = [
    [500, 9.9],
    [1_000, 1.4],
    [2_000, 1.5],
    [9_000, 7.2],
  ]
  const breakdown: PowerPoint[] = [
    [1_500, 11],
    [2_500, 11],
  ]
  assert.deepEqual(sessionPowerSeries(recorded, breakdown, 1_000, 3_000), [
    [1_000, 1.4],
    [2_000, 1.5],
  ])
})

test('sessionPowerSeries falls back to the breakdown when no power row is inside', () => {
  const breakdown: PowerPoint[] = [
    [500, 3],
    [1_500, 11],
    [2_500, 10.5],
  ]
  assert.deepEqual(sessionPowerSeries([[9_000, 7.2]], breakdown, 1_000, 3_000), [
    [1_500, 11],
    [2_500, 10.5],
  ])
  assert.deepEqual(sessionPowerSeries([], [], 1_000, 3_000), [])
})
