import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { StateValue, VehicleState } from '../../src/rivian-api.ts'
import {
  bodyShape,
  buildStatus,
  celsius,
  describeStatus,
  NO_TIRE_PRESSURES,
  RANGE_MAX_AGE_MS,
  rangeMeters,
  recordedStatus,
  type StatusInput,
} from '../src/status.ts'

const AT = Date.UTC(2026, 9, 14, 18, 0, 0)
const ts = '2026-10-14T17:58:00Z'

function state(values: Record<string, StateValue>): VehicleState {
  const out: VehicleState = Object.fromEntries(
    Object.entries(values).map(([k, value]) => [k, { timeStamp: ts, value }]),
  )
  out.cloudConnection = { isOnline: true, lastSync: ts }
  out.gnssLocation = { latitude: 40.05, longitude: -105.28, timeStamp: ts }
  return out
}

/** A parked, locked R1S from the confirmed example values. */
const PARKED: Record<string, StateValue> = {
  powerState: 'sleep',
  gearStatus: 'park',
  batteryLevel: 48.600002,
  batteryLimit: 85,
  distanceToEmpty: 300,
  vehicleMileage: 47393698,
  rangeThreshold: 'vehicle_range_normal',
  chargerStatus: 'chrgr_sts_not_connected',
  chargerState: 'charging_ready',
  timeToEndOfCharge: 0,
  chargingTimeEstimationValidity: 'SNA',
  chargingDisabledAC: 0,
  chargingDisabledAll: 0,
  doorFrontLeftClosed: 'closed',
  doorFrontRightClosed: 'closed',
  doorRearLeftClosed: 'closed',
  doorRearRightClosed: 'closed',
  doorFrontLeftLocked: 'locked',
  doorFrontRightLocked: 'locked',
  doorRearLeftLocked: 'locked',
  doorRearRightLocked: 'locked',
  closureFrunkClosed: 'closed',
  closureFrunkLocked: 'locked',
  closureLiftgateClosed: 'closed',
  closureLiftgateLocked: 'locked',
  closureTailgateClosed: 'signal_not_available',
  closureTonneauClosed: 'signal_not_available',
  windowFrontLeftClosed: 'closed',
  windowFrontRightClosed: 'closed',
  windowRearLeftClosed: 'closed',
  windowRearRightClosed: 'closed',
  tirePressureStatusFrontLeft: 'OK',
  tirePressureStatusFrontRight: 'OK',
  tirePressureStatusRearLeft: 'OK',
  tirePressureStatusRearRight: 'OK',
  cabinClimateInteriorTemperature: 19,
  cabinClimateDriverTemperature: 24,
  cabinPreconditioningStatus: 'undefined',
  petModeStatus: 'Off',
  gearGuardLocked: 'locked',
  alarmSoundStatus: 'false',
  otaCurrentVersion: '2026.31.0',
  otaAvailableVersion: '0.0.0',
  otaStatus: 'Idle',
  otaDownloadProgress: 0,
  otaInstallProgress: 0,
  batteryHvThermalEvent: 'off',
  twelveVoltBatteryHealth: 'NORMAL_OPERATION',
  wiperFluidState: 'normal',
  brakeFluidLow: null,
  limitedAccelCold: 0,
  limitedRegenCold: 0,
  btmOcHardwareFailureStatus: 'dtc_not_set',
}

function input(
  over: Record<string, StateValue> = {},
  extra: Partial<StatusInput> = {},
): StatusInput {
  return {
    at: AT,
    vehicle: { id: 'v1', name: null, model: 'R1S', modelYear: 2025 },
    state: state({ ...PARKED, ...over }),
    ota: null,
    settings: null,
    recordedRange: null,
    powerKw: null,
    tirePressuresBar: NO_TIRE_PRESSURES,
    tirePressuresAt: null,
    energy: null,
    drive: null,
    place: 'Boulder, Colorado',
    ...extra,
  }
}

test('bodyShape picks the drawing per model', () => {
  assert.equal(bodyShape('R1T'), 'R1T')
  assert.equal(bodyShape('R1S'), 'R1S')
  assert.equal(bodyShape('R2'), 'R2')
  assert.equal(bodyShape('R3X'), 'R2')
  assert.equal(bodyShape('unknown'), 'R1S')
})

test('rangeMeters uses the account distance unit first', () => {
  const recorded = { km: 100, trusted: true }
  assert.equal(rangeMeters(300, 'km', recorded), 300_000)
  assert.equal(rangeMeters(300, 'miles', recorded), 482_803)
})

test('rangeMeters tells km from miles by a trusted recorded range, then uses it', () => {
  const recorded = { km: 302, trusted: true }
  assert.equal(rangeMeters(300, null, recorded), 300_000)
  assert.equal(rangeMeters(187, null, recorded), 300_947)
  // The ratio says neither unit, or the API sent no range: the recorded km is the range.
  assert.equal(rangeMeters(250, null, recorded), 302_000)
  assert.equal(rangeMeters(null, null, recorded), 302_000)
  // An untrusted range tells nothing.
  assert.equal(rangeMeters(300, null, { km: 302, trusted: false }), null)
  assert.equal(rangeMeters(300, null, null), null)
  assert.equal(rangeMeters(null, null, null), null)
})

test('recordedStatus trusts the range while the recorder is live or the row is recent', () => {
  const row = (metric: string, ts: number, value: number) => ({ metric, ts, value })
  const old = AT - RANGE_MAX_AGE_MS - 1
  assert.deepEqual(recordedStatus([row('range_km', old, 300)], AT, true).recordedRange, {
    km: 300,
    trusted: true,
  })
  assert.deepEqual(recordedStatus([row('range_km', old, 300)], AT, false).recordedRange, {
    km: 300,
    trusted: false,
  })
  assert.deepEqual(recordedStatus([row('range_km', AT - 60_000, 300)], AT, false).recordedRange, {
    km: 300,
    trusted: true,
  })
  const none = recordedStatus([], AT, true)
  assert.deepEqual(none, {
    recordedRange: null,
    tirePressuresBar: NO_TIRE_PRESSURES,
    tirePressuresAt: null,
    energy: null,
  })
})

test('recordedStatus reads tire pressures with the newest time and the parked energy', () => {
  const rows = [
    { metric: 'tire_fl_bar', ts: AT - 2_000, value: 3.15 },
    { metric: 'tire_fr_bar', ts: AT - 1_000, value: 3.2 },
    { metric: 'tire_rr_bar', ts: AT - 3_000, value: 3.2 },
    { metric: 'parked_24h_kwh', ts: AT, value: 0.6 },
    { metric: 'parked_24h_thermal_kwh', ts: AT, value: 0.2 },
    { metric: 'parked_24h_system_kwh', ts: AT, value: 0.4 },
    { metric: 'parked_24h_outlets_kwh', ts: AT, value: 0 },
    { metric: 'parked_session_kwh', ts: AT, value: 0.1 },
    { metric: 'efficiency_wh_per_km', ts: AT, value: 237 },
  ]
  const r = recordedStatus(rows, AT, true)
  assert.deepEqual(r.tirePressuresBar, { fl: 3.15, fr: 3.2, rl: null, rr: 3.2 })
  assert.equal(r.tirePressuresAt, AT - 1_000)
  assert.deepEqual(r.energy, {
    efficiencyWhPerKm: 237,
    parked24hKwh: 0.6,
    parkedSessionKwh: 0.1,
    thermalKwh: 0.2,
    systemKwh: 0.4,
    outletsKwh: 0,
  })
  const view = buildStatus(input({}, r))
  assert.deepEqual(view.tirePressuresBar, r.tirePressuresBar)
  const text = describeStatus(view)
  assert.match(
    text,
    /^Tire pressure: front left 3\.15 bar, front right 3\.2 bar, rear right 3\.2 bar \(recorded 2026-10-14T17:59:59Z\)\.$/m,
  )
  assert.match(
    text,
    /^Energy: 0\.6 kWh used parked in the last 24 h \(thermal 0\.2, system 0\.4, outlets 0\), 0\.1 kWh this park session, efficiency 237 Wh\/km\.$/m,
  )
})

test('celsius converts °F by setting or by a setpoint only °F allows', () => {
  assert.equal(celsius(19, null, 24), 19)
  assert.equal(celsius(68, null, 72), 20)
  assert.equal(celsius(68, 'fahrenheit', null), 20)
  assert.equal(celsius(20, 'celsius', 72), 20)
})

test('a parked, locked vehicle has nothing to report', () => {
  const view = buildStatus(input())
  assert.equal(view.activity, 'asleep')
  assert.equal(view.locked, true)
  assert.equal(view.battery.socPct, 48.6)
  assert.equal(view.charging.state, 'unplugged')
  assert.equal(view.charging.minutesToFull, null)
  assert.deepEqual(
    view.closures.map((c) => c.id),
    ['frunk', 'liftgate'],
  )
  assert.equal(view.software.status, 'Up to date')
  assert.equal(view.software.available, null)
  assert.equal(view.odometerM, 47393698)
  assert.equal(view.cabin.preconditioning, false)
  assert.deepEqual(view.location, { lat: 40.05, lon: -105.28, place: 'Boulder, Colorado' })
  assert.deepEqual(view.alerts, [])
})

test('open and unlocked doors, open windows and low tires become alerts', () => {
  const view = buildStatus(
    input({
      doorRearRightClosed: 'open',
      doorFrontLeftLocked: 'unlocked',
      closureFrunkLocked: 'unlocked',
      windowRearLeftClosed: 'open',
      tirePressureStatusFrontRight: 'Low',
    }),
  )
  assert.equal(view.locked, false)
  assert.equal(view.doors.rr.open, true)
  assert.equal(view.windows.rl, true)
  assert.equal(view.tires.fr, 'low')
  assert.deepEqual(
    view.alerts.map((a) => a.text),
    [
      'Door open: rear right',
      'Window open: rear left',
      'Unlocked: front left door, frunk',
      'Tire pressure low: front right',
    ],
  )
})

test('an open, unlocked closure is reported once', () => {
  const view = buildStatus(
    input({ closureLiftgateClosed: 'open', closureLiftgateLocked: 'unlocked' }),
  )
  assert.equal(view.locked, false)
  assert.deepEqual(
    view.alerts.map((a) => a.text),
    ['Open: Liftgate'],
  )
})

test('an active charge reports power and time to the limit', () => {
  const view = buildStatus(
    input(
      {
        powerState: 'ready',
        chargerStatus: 'chrgr_sts_connected_charging',
        chargerState: 'charging_active',
        timeToEndOfCharge: 95,
        chargingTimeEstimationValidity: 'valid',
      },
      { powerKw: 11.2 },
    ),
  )
  assert.equal(view.activity, 'charging')
  assert.equal(view.charging.state, 'charging')
  assert.equal(view.charging.minutesToFull, 95)
  assert.equal(view.charging.powerKw, 11.2)
})

test('plugged in at the limit is complete', () => {
  const view = buildStatus(
    input({ batteryLevel: 84.6, chargerStatus: 'chrgr_sts_connected_no_chrg' }, { powerKw: 7 }),
  )
  assert.equal(view.charging.state, 'complete')
  assert.equal(view.charging.powerKw, null)
})

test('an available update carries its release notes, https only', () => {
  const view = buildStatus(
    input(
      {
        otaAvailableVersion: '2026.35.1',
        otaStatus: 'Ready_To_Install',
        otaDownloadProgress: 100,
        otaInstallDuration: 25,
      },
      {
        ota: {
          currentOTAUpdateDetails: { version: '2026.31.0', url: 'http://example.com/notes' },
          availableOTAUpdateDetails: { version: '2026.35.1', url: 'https://rivian.com/notes' },
        },
      },
    ),
  )
  assert.equal(view.software.available, '2026.35.1')
  assert.equal(view.software.status, 'Ready to install')
  assert.equal(view.software.downloadPct, 100)
  assert.equal(view.software.installDurationMin, 25)
  assert.equal(view.software.availableNotesUrl, 'https://rivian.com/notes')
  assert.equal(view.software.currentNotesUrl, null)
})

test('an open recorder drive means driving and hides the unlocked alert', () => {
  const view = buildStatus(
    input(
      { powerState: 'go', gearStatus: 'drive', doorFrontLeftLocked: 'unlocked' },
      { drive: { startedAt: AT - 600_000, distanceM: 5400 } },
    ),
  )
  assert.equal(view.activity, 'driving')
  assert.equal(view.alerts.length, 0)
})

test('live parked and charging signals win over an open recorder drive', () => {
  const drive = { startedAt: AT - 600_000, distanceM: 5400 }
  const parked = buildStatus(
    input({ powerState: 'ready', gearStatus: 'park', doorFrontLeftLocked: 'unlocked' }, { drive }),
  )
  assert.equal(parked.activity, 'parked')
  assert.ok(parked.alerts.some((a) => a.text.startsWith('Unlocked')))
  const charging = buildStatus(
    input({ powerState: 'ready', gearStatus: 'park', chargerState: 'charging_active' }, { drive }),
  )
  assert.equal(charging.activity, 'charging')
  const noGear = buildStatus(input({ powerState: 'ready', gearStatus: null }, { drive }))
  assert.equal(noGear.activity, 'driving')
})

test('a boolean brakeFluidLow raises the alert', () => {
  assert.ok(
    buildStatus(input({ brakeFluidLow: true })).alerts.some((a) => a.text === 'Brake fluid low'),
  )
  assert.ok(
    !buildStatus(input({ brakeFluidLow: false })).alerts.some((a) => a.text === 'Brake fluid low'),
  )
})

test('a lock reading from only some doors is not reported as fully locked', () => {
  const partial = buildStatus(
    input({
      doorFrontRightLocked: null,
      doorRearLeftLocked: null,
      doorRearRightLocked: null,
      closureFrunkLocked: null,
      closureLiftgateLocked: null,
    }),
  )
  assert.equal(partial.locked, true)
  assert.equal(partial.lockComplete, false)
  const text = describeStatus(partial)
  assert.ok(!text.split('\n').includes('Locked.'))
  assert.match(text, /not every door or closure reported/)
  const full = buildStatus(input())
  assert.equal(full.lockComplete, true)
  assert.ok(describeStatus(full).split('\n').includes('Locked.'))
})

test('describeStatus gives the model the same facts', () => {
  const text = describeStatus(buildStatus(input({}, { recordedRange: { km: 301, trusted: true } })))
  assert.equal(
    text,
    [
      '2025 R1S (R1S): Parked, asleep near Boulder, Colorado.',
      'Locked.',
      'Battery 49%, limit 85%, 300 km range',
      'Not plugged in.',
      'Software 2026.31.0, up to date',
      'Cabin 19 °C.',
      'Nothing needs attention.',
    ].join('\n'),
  )
})
