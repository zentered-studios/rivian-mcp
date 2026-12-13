import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  classifyStateError,
  DOORS,
  pointFromVehicleState,
  VEHICLE_STATE_LOCK_SUBSCRIPTION,
  VEHICLE_STATE_SUBSCRIPTION,
} from '../src/vehicle-state.ts'

const T = '2026-10-11T22:54:56.719Z'

test('pointFromVehicleState reads the fix and its same-time values', () => {
  const point = pointFromVehicleState({
    gnssLocation: {
      latitude: 40.0247688,
      longitude: -105.0916672,
      timeStamp: T,
      isAuthorized: true,
    },
    gnssSpeed: { timeStamp: T, value: 24.5 },
    gnssBearing: { timeStamp: T, value: -90 },
    gnssAltitude: { timeStamp: T, value: 1559.6 },
  })
  assert.deepEqual(point, {
    ts: Date.parse(T),
    lat: 40.0247688,
    lon: -105.0916672,
    alt: 1559.6,
    speedMps: 24.5,
    bearing: 270,
  })
})

test('pointFromVehicleState drops values from another time', () => {
  const point = pointFromVehicleState({
    gnssLocation: { latitude: 40, longitude: -105, timeStamp: T },
    gnssSpeed: { timeStamp: '2026-10-11T22:54:51.000Z', value: 3 },
  })
  assert.equal(point?.speedMps, null)
  assert.equal(point?.alt, null)
})

test('pointFromVehicleState returns null without an authorized location', () => {
  // Most parked updates carry speed and bearing but no location.
  assert.equal(
    pointFromVehicleState({ gnssLocation: null, gnssSpeed: { timeStamp: T, value: 0 } }),
    null,
  )
  assert.equal(
    pointFromVehicleState({
      gnssLocation: { latitude: 40, longitude: -105, timeStamp: T, isAuthorized: false },
    }),
    null,
  )
  assert.equal(
    pointFromVehicleState({ gnssLocation: { latitude: null, longitude: -105, timeStamp: T } }),
    null,
  )
  assert.equal(pointFromVehicleState(undefined), null)
})

test('the GPS-only subscription asks for exactly the four GPS fields', () => {
  assert.equal(
    VEHICLE_STATE_SUBSCRIPTION,
    `subscription VehicleState($vehicleID: String!) {
  vehicleState(id: $vehicleID) {
    gnssLocation { latitude longitude timeStamp isAuthorized }
    gnssSpeed { timeStamp value }
    gnssBearing { timeStamp value }
    gnssAltitude { timeStamp value }
  }
}`,
  )
})

test('the lock subscription adds the four door lock fields to the GPS fields', () => {
  for (const line of VEHICLE_STATE_SUBSCRIPTION.split('\n').slice(2, 6)) {
    assert.ok(VEHICLE_STATE_LOCK_SUBSCRIPTION.includes(line))
  }
  for (const door of DOORS) {
    assert.ok(VEHICLE_STATE_LOCK_SUBSCRIPTION.includes(`    ${door} { timeStamp value }\n`))
  }
  assert.equal(DOORS.length, 4)
})

test('classifyStateError separates missing fields, the subscription limit and the rest', () => {
  const code = (c: string) => [{ message: 'x', extensions: { code: c } }]
  assert.equal(classifyStateError(code('GRAPHQL_VALIDATION_FAILED')), 'missing')
  assert.equal(classifyStateError(code('BAD_USER_INPUT')), 'missing')
  assert.equal(
    classifyStateError([{ message: 'SUBSCRIPTION_LIMIT_EXCEEDED', extensions: { code: 'X' } }]),
    'limit',
  )
  assert.equal(classifyStateError(code('INTERNAL_SERVER_ERROR')), 'transient')
  assert.equal(classifyStateError([{ message: 'no code' }]), 'transient')
  assert.equal(classifyStateError(undefined), 'transient')
})
