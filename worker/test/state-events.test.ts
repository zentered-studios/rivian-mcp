import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type DoorLocks,
  eventToStore,
  hasDoorValue,
  isNewEvent,
  mergeDoorLocks,
  vehicleLock,
} from '../src/state-events.ts'

const at = (ms: number) => new Date(ms).toISOString()
const field = (value: string | null, ms: number) => ({ timeStamp: at(ms), value })
const allLocked = (ms: number) => ({
  doorFrontLeftLocked: field('locked', ms),
  doorFrontRightLocked: field('locked', ms),
  doorRearLeftLocked: field('locked', ms),
  doorRearRightLocked: field('locked', ms),
})

test('mergeDoorLocks keeps the last value of doors missing from a partial update', () => {
  const doors = mergeDoorLocks({}, allLocked(1_000))
  const next = mergeDoorLocks(doors, {
    doorFrontLeftLocked: field('unlocked', 2_000),
    doorFrontRightLocked: null,
    gnssLocation: null,
  })
  assert.deepEqual(next.doorFrontLeftLocked, { value: 'unlocked', ts: 2_000 })
  assert.deepEqual(next.doorFrontRightLocked, { value: 'locked', ts: 1_000 })
  assert.deepEqual(next.doorRearRightLocked, { value: 'locked', ts: 1_000 })
})

test('mergeDoorLocks ignores null values, unknown values and older replays', () => {
  const doors = mergeDoorLocks({}, allLocked(5_000))
  const next = mergeDoorLocks(doors, {
    doorFrontLeftLocked: field('unlocked', 4_000),
    doorFrontRightLocked: field(null, 6_000),
    doorRearLeftLocked: field('signal_not_available', 6_000),
    doorRearRightLocked: { timeStamp: 'not a time', value: 'unlocked' },
  })
  assert.deepEqual(next, doors)
})

test('vehicleLock is locked only when all four doors are known and locked', () => {
  const three: DoorLocks = {
    doorFrontLeftLocked: { value: 'locked', ts: 1 },
    doorFrontRightLocked: { value: 'locked', ts: 2 },
    doorRearLeftLocked: { value: 'locked', ts: 3 },
  }
  assert.equal(vehicleLock({}), null)
  assert.equal(vehicleLock(three), null)
  assert.deepEqual(vehicleLock({ ...three, doorRearRightLocked: { value: 'locked', ts: 4 } }), {
    ts: 4,
    value: 'locked',
  })
})

test('vehicleLock is unlocked when any door is unlocked, even with unknown doors', () => {
  assert.deepEqual(vehicleLock({ doorRearLeftLocked: { value: 'unlocked', ts: 7 } }), {
    ts: 7,
    value: 'unlocked',
  })
})

test('isNewEvent accepts the first value and later changes only', () => {
  assert.equal(isNewEvent(null, { ts: 1, value: 'locked' }), true)
  const last = { ts: 10, value: 'locked' }
  assert.equal(isNewEvent(last, { ts: 20, value: 'locked' }), false, 'same value')
  assert.equal(isNewEvent(last, { ts: 5, value: 'unlocked' }), false, 'older replay')
  assert.equal(isNewEvent(last, { ts: 10, value: 'unlocked' }), false, 'same time')
  assert.equal(isNewEvent(last, { ts: 20, value: 'unlocked' }), true)
})

test('hasDoorValue is true only for a locked or unlocked door value', () => {
  assert.equal(hasDoorValue(undefined), false)
  assert.equal(hasDoorValue({ doorFrontLeftLocked: null, gnssLocation: null }), false)
  assert.equal(hasDoorValue({ doorRearLeftLocked: field('signal_not_available', 1) }), false)
  assert.equal(hasDoorValue({ doorRearLeftLocked: field('unlocked', 1) }), true)
})

test('eventToStore writes an unknown marker only after a known value', () => {
  assert.equal(eventToStore(null, { ts: 5, value: 'unknown' }, 9), null)
  assert.equal(eventToStore({ ts: 1, value: 'unknown' }, { ts: 5, value: 'unknown' }, 9), null)
  assert.deepEqual(eventToStore({ ts: 1, value: 'locked' }, { ts: 5, value: 'unknown' }, 9), {
    ts: 5,
    value: 'unknown',
  })
  // A marker always lands after the row it ends.
  assert.deepEqual(eventToStore({ ts: 8, value: 'locked' }, { ts: 5, value: 'unknown' }, 9), {
    ts: 9,
    value: 'unknown',
  })
})

test('eventToStore puts the first value after a marker at its receipt time', () => {
  const marker = { ts: 100, value: 'unknown' }
  assert.deepEqual(eventToStore(marker, { ts: 40, value: 'locked' }, 150), {
    ts: 150,
    value: 'locked',
  })
  assert.deepEqual(eventToStore(marker, { ts: 200, value: 'locked' }, 150), {
    ts: 200,
    value: 'locked',
  })
})

test('eventToStore keeps change-only writes for known values', () => {
  const last = { ts: 10, value: 'locked' }
  assert.equal(eventToStore(last, { ts: 20, value: 'locked' }, 30), null)
  assert.equal(eventToStore(last, { ts: 5, value: 'unlocked' }, 30), null)
  assert.deepEqual(eventToStore(last, { ts: 20, value: 'unlocked' }, 30), {
    ts: 20,
    value: 'unlocked',
  })
  assert.deepEqual(eventToStore(null, { ts: 20, value: 'locked' }, 30), { ts: 20, value: 'locked' })
})
