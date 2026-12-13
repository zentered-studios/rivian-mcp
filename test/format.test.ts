import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { stripVTControlCharacters } from 'node:util'
import {
  formatChargingHistory,
  formatChargingSchedule,
  formatChargingSession,
  formatDriversAndKeys,
  formatOTAStatus,
  formatUserInfo,
  formatVehicleState,
} from '../src/format.ts'
import type { VehicleState } from '../src/rivian-api.ts'
import {
  chargingSchedule,
  chargingSession,
  chargingSessions,
  driversAndKeys,
  otaDetails,
  otaDetailsWithUpdate,
  userInfo,
  vehicleState,
  vehicleStateCharging,
  vehicleStateOtaUpdate,
} from './fixtures.ts'

// Strip ANSI escape codes for text matching
const strip = stripVTControlCharacters

// ── formatVehicleState ──────────────────────────────────────────────

describe('formatVehicleState', () => {
  test('rounds battery percentage', () => {
    const out = strip(formatVehicleState(vehicleState))
    assert.match(out, /72%/)
    assert.doesNotMatch(out, /72\.3/)
  })

  test('converts odometer from meters to km', () => {
    const out = strip(formatVehicleState(vehicleState))
    // fixture vehicleMileage is 24510400 meters → 24,510 km
    assert.match(out, /Odometer\s+24,510 km/)
  })

  test('shows battery capacity', () => {
    const out = strip(formatVehicleState(vehicleState))
    assert.match(out, /Capacity/)
  })

  test('hides time to full when zero (not charging)', () => {
    const out = strip(formatVehicleState(vehicleState))
    assert.doesNotMatch(out, /Time to full/)
  })

  test('shows time to full when charging', () => {
    const out = strip(formatVehicleState(vehicleStateCharging))
    assert.match(out, /Time to full\s+3h 5m/)
  })

  test('hides time to full when the estimate is not valid', () => {
    const state = {
      ...vehicleStateCharging,
      chargingTimeEstimationValidity: { timeStamp: 't', value: 'SNA' },
    }
    const out = strip(formatVehicleState(state))
    assert.doesNotMatch(out, /Time to full/)
  })

  test('hides remoteChargingAvailable (numeric flag)', () => {
    const out = strip(formatVehicleState(vehicleState))
    assert.doesNotMatch(out, /remoteChargingAvailable/)
    assert.doesNotMatch(out, /Remote charging/)
  })

  test('hides 0.0.0 available version', () => {
    const out = strip(formatVehicleState(vehicleState))
    assert.doesNotMatch(out, /Available update/)
    assert.doesNotMatch(out, /0\.0\.0/)
  })

  test('hides zero progress bars when idle', () => {
    const out = strip(formatVehicleState(vehicleState))
    assert.doesNotMatch(out, /Install\s+.*░.*0%/)
    assert.doesNotMatch(out, /Download\s+.*░.*0%/)
  })

  test('shows download progress when non-zero', () => {
    const out = strip(formatVehicleState(vehicleStateOtaUpdate))
    assert.match(out, /67%/)
  })

  test('shows available version when present', () => {
    const out = strip(formatVehicleState(vehicleStateOtaUpdate))
    assert.match(out, /Available update\s+2025\.46\.0/)
  })

  test('hides zero install duration and install time', () => {
    const out = strip(formatVehicleState(vehicleState))
    assert.doesNotMatch(out, /Install duration/)
    assert.doesNotMatch(out, /Install time/)
  })

  test('shows install duration when non-zero', () => {
    const out = strip(formatVehicleState(vehicleStateOtaUpdate))
    assert.match(out, /Install duration\s+45 min/)
  })

  test('hides empty available hash', () => {
    const out = strip(formatVehicleState(vehicleState))
    assert.doesNotMatch(out, /Available hash/)
  })

  test('shows available hash when present', () => {
    const out = strip(formatVehicleState(vehicleStateOtaUpdate))
    assert.match(out, /f4e2a1c9/)
  })

  test('hides preconditioning when API returns "undefined"', () => {
    const out = strip(formatVehicleState(vehicleState))
    assert.doesNotMatch(out, /Preconditioning\s+undefined/)
  })

  test('shows altitude', () => {
    const out = strip(formatVehicleState(vehicleState))
    assert.match(out, /Altitude\s+52\.3 m$/m)
  })

  test('shows the saved place name in Location, not in Other', () => {
    const geoLocation = { timeStamp: '2025-11-15T18:32:10.123Z', value: 'Home' }
    const out = strip(formatVehicleState({ ...vehicleState, geoLocation }))
    assert.match(out, /Location[\s\S]*Place\s+Home$/m)
    assert.doesNotMatch(out, /geoLocation/)
  })

  test('shows the saved place name without GPS', () => {
    const out = strip(
      formatVehicleState({ geoLocation: { timeStamp: '2025-11-15T18:32:10.123Z', value: 'Work' } }),
    )
    assert.match(out, /Location[\s\S]*Place\s+Work$/m)
  })

  test('hides an empty saved place name', () => {
    const out = strip(
      formatVehicleState({ ...vehicleState, geoLocation: { timeStamp: '', value: '' } }),
    )
    assert.doesNotMatch(out, /Place/)
  })

  test('contains all major sections', () => {
    const out = strip(formatVehicleState(vehicleState))
    for (const heading of [
      'Battery & Range',
      'Charging',
      'Doors',
      'Closures',
      'Windows',
      'Climate',
      'Seat Heat & Vent',
      'Tire Pressure',
      'Software',
      'Security',
      'Drive',
      'Connection',
      'Location',
      'Towing',
    ]) {
      assert.match(out, new RegExp(heading), `missing section: ${heading}`)
    }
  })

  test('shows door diagram indicators', () => {
    const out = strip(formatVehicleState(vehicleState))
    assert.match(out, /┌───────────┐/)
    assert.match(out, /└───────────┘/)
  })

  test('shows tire diagram', () => {
    const out = strip(formatVehicleState(vehicleState))
    assert.match(out, /FL: OK/)
    assert.match(out, /RL: Low/)
  })

  test('humanizes connection lastSync for recent sync', () => {
    const recentState = {
      cloudConnection: {
        lastSync: new Date(Date.now() - 5 * 60000).toISOString(),
        isOnline: true,
      },
    }
    const out = strip(formatVehicleState(recentState))
    assert.match(out, /Online/)
    assert.match(out, /5m ago/)
  })

  test('falls back to raw timestamp for old sync', () => {
    const out = strip(formatVehicleState(vehicleState))
    assert.match(out, /Online/)
    // Fixture is from 2025, > 24h ago, so raw ISO is shown
    assert.match(out, /2025-11-15/)
  })

  test('shows charging info when actively charging', () => {
    const out = strip(formatVehicleState(vehicleStateCharging))
    assert.match(out, /chrgr_sts_connected_charging/)
    assert.match(out, /charging_active/)
  })
})

// ── formatOTAStatus ─────────────────────────────────────────────────

describe('formatOTAStatus', () => {
  test('shows up-to-date when no update available', () => {
    const out = strip(formatOTAStatus(otaDetails))
    assert.match(out, /v2025\.42\.0/)
    assert.match(out, /up to date/)
  })

  test('shows available version when update exists', () => {
    const out = strip(formatOTAStatus(otaDetailsWithUpdate))
    assert.match(out, /v2025\.42\.0/)
    assert.match(out, /v2025\.46\.0/)
    assert.match(out, /Available/)
  })

  const withStatus = (value: string) =>
    strip(formatOTAStatus({ ...otaDetails, vehicleState: { otaStatus: { value } } }))

  test('reports a pending update and points to vehicle state for progress', () => {
    for (const status of ['Available', 'Ready_To_Install', 'Installing', 'Awaiting_Install']) {
      const out = withStatus(status)
      assert.match(out, new RegExp(`Update pending \\(${status}\\)`), status)
      assert.match(out, /rivian_get_vehicle_state/, status)
      assert.doesNotMatch(out, /Flagged|up to date/, status)
    }
  })

  test('reports a failed update as failed', () => {
    const out = withStatus('Failed')
    assert.match(out, /Last update failed\./)
    assert.doesNotMatch(out, /Flagged|pending|up to date/i)
  })

  test('reports a successful update as up to date', () => {
    const out = withStatus('Success')
    assert.match(out, /Last update succeeded\. Software is up to date\./)
    assert.doesNotMatch(out, /Flagged|pending/i)
  })

  test('prints an unknown status as is', () => {
    const out = withStatus('Something_New')
    assert.match(out, /Update status: Something_New\. No update is listed as available\./)
    assert.doesNotMatch(out, /Flagged|pending|up to date/i)
  })
})

// ── formatChargingHistory ───────────────────────────────────────────

describe('formatChargingHistory', () => {
  test('renders table with all sessions', () => {
    const out = strip(formatChargingHistory(chargingSessions))
    assert.match(out, /3 sessions/)
    assert.match(out, /48\.7 kWh/)
    assert.match(out, /\$12\.35/)
    assert.match(out, /Free/)
    assert.match(out, /\$7\.80/)
  })

  test('shows location detail lines', () => {
    const out = strip(formatChargingHistory(chargingSessions))
    assert.match(out, /Boulder/)
    assert.match(out, /Rivian Adventure Network/)
    assert.match(out, /ChargePoint/)
  })

  test('limits to the newest sessions and says so', () => {
    const out = strip(formatChargingHistory(chargingSessions, 2))
    assert.match(out, /newest 2 of 3 sessions/)
    assert.match(out, /\$12\.35/)
    assert.doesNotMatch(out, /\$7\.80/)
  })

  test('handles null sessions', () => {
    const out = strip(formatChargingHistory(null))
    assert.match(out, /expired/)
  })

  test('handles empty sessions', () => {
    const out = strip(formatChargingHistory([]))
    assert.match(out, /No charging history/)
  })

  test('shows range added in km', () => {
    const out = strip(formatChargingHistory(chargingSessions))
    assert.match(out, /Range/)
    assert.match(out, /201 km/)
    assert.match(out, /310 km/)
  })

  test('says the list is partial when a vehicle failed to load', () => {
    const out = strip(
      formatChargingHistory(chargingSessions, 25, [
        { vehicleId: 'v2', name: 'Wagon', error: 'HTTP 502' },
      ]),
    )
    assert.match(out, /Partial list: the history for Wagon failed to load \(HTTP 502\)\./)
    assert.match(out, /48\.7 kWh/)
  })

  test('says the list is partial when the vehicles that loaded have no sessions', () => {
    const out = strip(
      formatChargingHistory([], 25, [{ vehicleId: 'v2', name: null, error: 'HTTP 502' }]),
    )
    assert.match(out, /No charging history found/)
    assert.match(out, /Partial list: the history for v2 failed to load \(HTTP 502\)\./)
  })

  test('leaves out the vehicle column for a single vehicle', () => {
    const one = chargingSessions.map((s) => ({ ...s, vehicleId: 'a', vehicleName: 'Truck' }))
    const out = strip(formatChargingHistory(one))
    assert.doesNotMatch(out, /Vehicle|Truck/)
  })

  test('names the vehicle when sessions come from more than one', () => {
    const [first, second, third] = chargingSessions
    const out = strip(
      formatChargingHistory([
        { ...first, vehicleId: 'a', vehicleName: 'Truck' },
        { ...second, vehicleId: 'b', vehicleName: 'Wagon' },
        { ...third, vehicleId: 'b', vehicleName: null },
      ]),
    )
    assert.match(out, /Vehicle/)
    assert.match(out, /Truck/)
    assert.match(out, /Wagon/)
    // A session without a name falls back to its vehicle id
    assert.match(out, /^\s+Nov 10, 2025\s.*\sb\s/m)
  })
})

// ── formatChargingSession ───────────────────────────────────────────

describe('formatVehicleState new fields', () => {
  const ts = '2026-10-09T22:00:00Z'
  const base = {
    chargerStatus: { timeStamp: ts, value: 'chrgr_sts_not_connected' },
    chargingDisabledAC: { timeStamp: ts, value: 0 },
    chargingDisabledAll: { timeStamp: ts, value: 0 },
    closureChargePortDoorNextAction: { timeStamp: ts, value: 'open_not_available' },
    windowsNextAction: { timeStamp: ts, value: 'Open_not_available' },
    btmOcHardwareFailureStatus: { timeStamp: ts, value: 'dtc_not_set' },
  }

  test('hides idle values and keeps them out of Other', () => {
    const out = strip(formatVehicleState(base))
    assert.doesNotMatch(out, /Charging disabled/)
    assert.doesNotMatch(out, /BTM hardware/)
    assert.doesNotMatch(out, /open_not_available|Open_not_available/i)
    assert.doesNotMatch(out, /Other/)
  })

  test('surfaces disabled charging and BTM faults', () => {
    const out = strip(
      formatVehicleState({
        ...base,
        chargingDisabledAC: { timeStamp: ts, value: 1 },
        btmOcHardwareFailureStatus: { timeStamp: ts, value: 'dtc_set' },
      }),
    )
    assert.match(out, /Charging disabled\s+AC/)
    assert.match(out, /BTM hardware\s+dtc_set/)
  })
})

describe('formatChargingSession', () => {
  test('renders active charging session', () => {
    const out = strip(formatChargingSession(chargingSession))
    assert.match(out, /52%/)
    assert.match(out, /11\.2 kW/)
    assert.match(out, /\$6\.48/)
    assert.match(out, /Location\s+Cheyenne, WY - Cheyenne - Rivian Adventure Network/)
  })

  test('handles null session', () => {
    const out = strip(formatChargingSession(null))
    assert.match(out, /No active charging session/)
  })

  test('falls back to vehicle state when the live session is empty but the car charges', () => {
    const out = strip(formatChargingSession(null, vehicleStateCharging))
    assert.match(out, /Charging Session/)
    assert.match(out, /43%/)
    assert.match(out, /Charge limit\s+90%/)
    assert.match(out, /Time to full\s+3h 5m/)
    assert.match(out, /no live session details/)
    assert.doesNotMatch(out, /No active charging session/)
  })

  test('hides time to full when the estimate is not valid', () => {
    const ts = '2026-10-10T01:32:42.317Z'
    const state = {
      ...vehicleStateCharging,
      chargingTimeEstimationValidity: { timeStamp: ts, value: 'SNA' },
    }
    const out = strip(formatChargingSession(null, state))
    assert.match(out, /Charger state\s+charging_active/)
    assert.doesNotMatch(out, /Time to full/)
  })

  test('reports no session when the vehicle is not charging', () => {
    const out = strip(formatChargingSession(null, vehicleState))
    assert.match(out, /No active charging session/)
  })
})

// ── formatChargingSchedule ──────────────────────────────────────────

describe('formatChargingSchedule', () => {
  test('renders schedule with time range', () => {
    const out = strip(formatChargingSchedule(chargingSchedule))
    assert.match(out, /11:00 PM/)
    assert.match(out, /48A/)
    assert.match(out, /MON/)
  })

  test('handles empty schedules', () => {
    const out = strip(formatChargingSchedule({ chargingSchedules: [] }))
    assert.match(out, /No charging schedules/)
  })
})

// ── formatDriversAndKeys ────────────────────────────────────────────

describe('formatDriversAndKeys', () => {
  test('renders drivers with devices', () => {
    const out = strip(formatDriversAndKeys(driversAndKeys))
    assert.match(out, /Alex Rivera/)
    assert.match(out, /primary_owner/)
    assert.match(out, /iPhone 16 Pro/)
    assert.match(out, /paired/)
  })

  test('renders invited user', () => {
    const out = strip(formatDriversAndKeys(driversAndKeys))
    assert.match(out, /guest@example\.com/)
    assert.match(out, /pending/)
  })

  test('shows VIN in header', () => {
    const out = strip(formatDriversAndKeys(driversAndKeys))
    assert.match(out, /7FCTGAAL5PN099887/)
  })
})

// ── formatUserInfo ──────────────────────────────────────────────────

describe('formatUserInfo', () => {
  test('renders user and vehicle info', () => {
    const out = strip(formatUserInfo(userInfo))
    assert.match(out, /Alex Rivera/)
    assert.match(out, /Blue Lightning/)
    assert.match(out, /R1S/)
    assert.match(out, /v2025\.42\.0/)
  })

  test('shows OTA early access', () => {
    const out = strip(formatUserInfo(userInfo))
    assert.match(out, /OTA early access\s+Yes/)
  })

  test('shows build configuration and assembly date', () => {
    const out = strip(formatUserInfo(userInfo))
    assert.match(out, /Trim\s+R1S Dual/)
    assert.match(out, /Drive\s+Dual-motor AWD/)
    assert.match(out, /Exterior\s+Glacier White paint/)
    assert.match(out, /Wheels\s+20" All Season/)
    assert.match(out, /Built\s+2024-07-30/)
  })

  test('hides OTA early access when false', () => {
    const car = { ...userInfo.vehicles[0].vehicle, otaEarlyAccessStatus: false }
    const out = strip(
      formatUserInfo({ ...userInfo, vehicles: [{ ...userInfo.vehicles[0], vehicle: car }] }),
    )
    assert.doesNotMatch(out, /OTA early access/)
  })

  test('handles no vehicles', () => {
    const out = strip(
      formatUserInfo({
        firstName: 'Test',
        lastName: 'User',
        email: 'test@example.com',
        vehicles: [],
      }),
    )
    assert.match(out, /No vehicles/)
  })
})

test('formatVehicleState preserves locations on the equator and prime meridian', () => {
  for (const [latitude, longitude] of [
    [0, 45],
    [45, 0],
    [0, 0],
  ]) {
    const output = formatVehicleState({ gnssLocation: { latitude, longitude } })
    assert.ok(output.includes(`${latitude}, ${longitude}`))
  }
})

// ── door lock state without color ───────────────────────────────────

const DOORS = ['FrontLeft', 'FrontRight', 'RearLeft', 'RearRight']
const doorState = (closed: string | null, locked: (string | null)[]) => {
  const state: Record<string, { timeStamp: string; value: string | null }> = {}
  DOORS.forEach((pos, i) => {
    state[`door${pos}Closed`] = { timeStamp: 't', value: closed }
    state[`door${pos}Locked`] = { timeStamp: 't', value: locked[i] }
  })
  return state
}
const doorsOut = (state: ReturnType<typeof doorState>) => strip(formatVehicleState(state))

describe('door lock state as text', () => {
  const locked = Array(4).fill('locked')
  const unlocked = Array(4).fill('unlocked')

  test('locked and unlocked output differ', () => {
    assert.notEqual(doorsOut(doorState('closed', locked)), doorsOut(doorState('closed', unlocked)))
  })

  test('says the vehicle is locked when all four doors are locked', () => {
    const out = doorsOut(doorState('closed', locked))
    assert.match(out, /Vehicle locked/)
    assert.doesNotMatch(out, /unlocked:/)
  })

  test('lists the unlocked doors', () => {
    const out = doorsOut(doorState('closed', ['locked', 'unlocked', 'locked', 'unlocked']))
    assert.match(out, /Vehicle unlocked: front right, rear right/)
    assert.doesNotMatch(out, /Vehicle locked/)
  })

  test('reports unknown lock state for missing values', () => {
    const out = doorsOut(doorState('closed', Array(4).fill(null)))
    assert.match(out, /Lock state unknown/)
    assert.doesNotMatch(out, /Vehicle locked|Vehicle unlocked/)
  })

  test('a closed door with unknown lock does not count as locked', () => {
    const out = doorsOut(doorState('closed', ['locked', 'locked', 'locked', null]))
    assert.match(out, /Lock state unknown: rear right/)
    assert.doesNotMatch(out, /Vehicle locked/)
  })

  test('uses a known lock value when closed is null', () => {
    const out = doorsOut(doorState(null, ['unlocked', 'locked', 'locked', 'locked']))
    assert.match(out, /Vehicle unlocked: front left/)
    assert.match(doorsOut(doorState(null, locked)), /Vehicle locked/)
  })

  test('diagram glyphs differ per state and the legend names them', () => {
    const glyphs = (state: ReturnType<typeof doorState>) =>
      doorsOut(state)
        .split('\n')
        .filter((l) => /─┤/.test(l))
        .join('\n')
    const lockedG = glyphs(doorState('closed', locked))
    const unlockedG = glyphs(doorState('closed', unlocked))
    const unknownG = glyphs(doorState('closed', Array(4).fill(null)))
    const openG = glyphs(doorState('open', locked))
    assert.equal(new Set([lockedG, unlockedG, unknownG, openG]).size, 4)
    assert.match(doorsOut(doorState('closed', locked)), /locked.*unlocked.*open.*unknown/)
  })
})

describe('null state values', () => {
  const nul = { timeStamp: 't', value: null }

  test('never prints [object Object] for null-valued entries', () => {
    const out = strip(formatVehicleState({ batteryLevel: nul, distanceToEmpty: nul }))
    assert.doesNotMatch(out, /\[object Object\]/)
    assert.doesNotMatch(out, /batteryLevel|distanceToEmpty/)
  })

  test('skips value-less object entries', () => {
    const out = strip(formatVehicleState({ mystery: { timeStamp: 't' } }))
    assert.doesNotMatch(out, /\[object Object\]|mystery/)
  })

  test('does not print a section header without rows', () => {
    const out = strip(formatVehicleState({ batteryLevel: nul, distanceToEmpty: nul }))
    assert.doesNotMatch(out, /Battery & Range|Other/)
  })

  test('says so when the vehicle returns no readings', () => {
    for (const state of [{}, { batteryLevel: nul, distanceToEmpty: nul }] as VehicleState[]) {
      const out = strip(formatVehicleState(state))
      assert.match(out, /no readings/)
      assert.match(out, /asleep or offline/)
      assert.doesNotMatch(out, /expired/)
    }
  })

  test('keeps the header when a row exists', () => {
    const out = strip(
      formatVehicleState({ batteryLevel: { timeStamp: 't', value: 48.6 }, distanceToEmpty: nul }),
    )
    assert.match(out, /Battery & Range/)
    assert.match(out, /49%/)
  })

  test('never prints null in the available build', () => {
    const state = {
      otaAvailableVersionYear: { timeStamp: 't', value: 2026 },
      otaAvailableVersionWeek: nul,
      otaAvailableVersionNumber: nul,
    }
    const out = strip(
      formatVehicleState({ otaStatus: { timeStamp: 't', value: 'Idle' }, ...state }),
    )
    assert.doesNotMatch(out, /null/)
  })
})

describe('empty results', () => {
  const formatters = {
    formatVehicleState,
    formatUserInfo,
    formatOTAStatus,
    formatDriversAndKeys,
  }
  for (const [name, fn] of Object.entries(formatters)) {
    for (const empty of [null, undefined]) {
      test(`${name}(${empty}) reports that no data came back`, () => {
        const out = strip((fn as (x: unknown) => string)(empty))
        assert.match(out, /No .* returned/)
        assert.match(out, /session may have expired/)
      })
    }
  }
})

describe('missing names and currency', () => {
  const session = (paidTotal: number, currencyCode: string | null) => ({
    ...chargingSessions[0],
    paidTotal,
    currencyCode,
  })

  test('charging history omits a null currency code', () => {
    const out = strip(formatChargingHistory([session(5, null)]))
    assert.doesNotMatch(out, /null/)
    assert.match(out, /5\.00/)
  })

  test('charging history keeps USD as $ and other codes as a prefix', () => {
    assert.match(strip(formatChargingHistory([session(5, 'USD')])), /\$5\.00/)
    assert.match(strip(formatChargingHistory([session(5, 'EUR')])), /EUR 5\.00/)
  })

  test('a provisioned user without a first name is not shown as invited', () => {
    const out = strip(
      formatDriversAndKeys({
        invitedUsers: [
          {
            __typename: 'ProvisionedUser',
            firstName: null,
            lastName: 'Rivera',
            email: 'x@example.com',
            roles: ['driver'],
            devices: [],
          },
        ],
      }),
    )
    assert.doesNotMatch(out, /undefined|null|invited/)
    assert.match(out, /Rivera/)
    assert.match(out, /x@example\.com/)
    assert.match(out, /driver/)
  })

  test('a null last name does not print null', () => {
    const out = strip(
      formatDriversAndKeys({
        invitedUsers: [{ firstName: 'Jo', lastName: null, email: 'jo@example.com', roles: [] }],
      }),
    )
    assert.match(out, /Jo \(jo@example\.com\)/)
    assert.doesNotMatch(out, /null/)
  })

  test('an unprovisioned user without a status prints no undefined', () => {
    const out = strip(
      formatDriversAndKeys({
        invitedUsers: [{ __typename: 'UnprovisionedUser', email: 'g@example.com' }],
      }),
    )
    assert.match(out, /g@example\.com \(invited\)/)
    assert.doesNotMatch(out, /undefined|null/)
  })

  test('an unprovisioned user shows its status', () => {
    const out = strip(
      formatDriversAndKeys({
        invitedUsers: [
          { __typename: 'UnprovisionedUser', email: 'g@example.com', status: 'pending' },
        ],
      }),
    )
    assert.match(out, /invited, pending/)
  })

  test('schedule duration is shown in hours and minutes', () => {
    const out = strip(
      formatChargingSchedule({
        chargingSchedules: [{ startTime: 60, duration: 100, amperage: 32, enabled: true }],
      }),
    )
    assert.match(out, /\(1h 40m\)/)
    assert.doesNotMatch(out, /1\.666/)
  })

  test('schedule duration drops zero minutes', () => {
    assert.match(strip(formatChargingSchedule(chargingSchedule)), /\(8h\)/)
  })
})

describe('live charging session rounding', () => {
  const live = {
    ...chargingSession,
    soc: { value: 48.600002 },
    power: { value: 11.200000762939453 },
    current: { value: 46.99999237060547 },
    rangeAddedThisSession: { value: 12.3456 },
    totalChargedEnergy: { value: 7.8912345 },
    timeRemaining: { value: 41.6 },
  } as never

  test('rounds soc, power, current, energy, range and time', () => {
    const out = strip(formatChargingSession(live))
    assert.match(out, /49%/)
    assert.match(out, /Power\s+11\.2 kW/)
    assert.match(out, /Current\s+47 A/)
    assert.match(out, /Energy charged\s+7\.9 kWh/)
    assert.match(out, /Range added\s+12\.3 \(unit unconfirmed\)$/m)
    assert.match(out, /Time remaining\s+42 \(unit unconfirmed\)$/m)
    assert.doesNotMatch(out, /miles|min\b/)
    assert.doesNotMatch(out, /\d\.\d{3}/)
  })

  const priced = (currentPrice: unknown, currentCurrency: string | null) =>
    strip(
      formatChargingSession({
        ...chargingSession,
        isFreeSession: false,
        currentPrice,
        currentCurrency,
      } as never),
    )

  test('prints cost with two decimals', () => {
    assert.match(priced(6.4, '$'), /Cost so far\s+\$6\.40/)
    assert.match(priced('6.4', 'USD'), /Cost so far\s+\$6\.40/)
  })

  test('puts a space between a currency code and the amount', () => {
    assert.match(priced(6.4, 'EUR'), /Cost so far\s+EUR 6\.40/)
  })

  test('prints the amount alone when the currency is null', () => {
    const out = priced(6.4, null)
    assert.match(out, /Cost so far\s+\$?6\.40/)
    assert.doesNotMatch(out, /null/)
  })
})

describe('0.0.0 update placeholder', () => {
  const placeholder = {
    ...otaDetails,
    availableOTAUpdateDetails: { url: null, version: '0.0.0', locale: null },
  }

  test('formatOTAStatus treats it as no update', () => {
    const out = strip(formatOTAStatus(placeholder))
    assert.doesNotMatch(out, /0\.0\.0|Update available/)
    assert.match(out, /up to date/)
  })

  test('formatUserInfo treats it as no update', () => {
    const car = {
      ...userInfo.vehicles[0].vehicle,
      availableOTAUpdateDetails: placeholder.availableOTAUpdateDetails,
    }
    const out = strip(
      formatUserInfo({ ...userInfo, vehicles: [{ ...userInfo.vehicles[0], vehicle: car }] }),
    )
    assert.doesNotMatch(out, /0\.0\.0|Update available/)
    assert.match(out, /up to date/i)
  })

  test('formatUserInfo prints the Software label once per vehicle', () => {
    const out = strip(formatUserInfo(userInfo))
    assert.equal(out.match(/Software/g)?.length, 1)
    assert.match(out, /Software\s+v2025\.42\.0/)
  })
})

describe('vehicle state units', () => {
  const moving = {
    ...vehicleState,
    gnssSpeed: { timeStamp: 't', value: 25 },
  }

  test('labels capacity, altitude and speed in units the API uses', () => {
    const out = strip(formatVehicleState(moving))
    assert.match(out, /Capacity\s+131\.8 kWh$/m)
    assert.match(out, /Altitude\s+52\.3 m$/m)
    // 25 m/s
    assert.match(out, /Speed\s+90 km\/h$/m)
  })

  test('does not claim a unit for range or cabin temperature without account settings', () => {
    const out = strip(formatVehicleState(moving))
    assert.match(out, /Range\s+218 \(km or mi, as set in the vehicle\)$/m)
    assert.match(out, /Cabin temp\s+22 \(°C or °F, as set in the vehicle\)$/m)
    assert.match(out, /Driver setpoint\s+21 \(°C or °F, as set in the vehicle\)$/m)
    assert.match(out, /Odometer\s+24,510 km$/m)
  })

  test('uses miles and Fahrenheit when the account sets them', () => {
    const out = strip(
      formatVehicleState(moving, { distanceUnit: 'MILES', temperatureUnit: 'FAHRENHEIT' }),
    )
    assert.match(out, /Range\s+218 mi$/m)
    assert.match(out, /Odometer\s+15,230 mi$/m)
    assert.match(out, /Speed\s+56 mph$/m)
    assert.match(out, /Cabin temp\s+22°F$/m)
  })

  test('uses km and Celsius when the account sets them', () => {
    const out = strip(
      formatVehicleState(moving, { distanceUnit: 'KILOMETERS', temperatureUnit: 'CELSIUS' }),
    )
    assert.match(out, /Range\s+218 km$/m)
    assert.match(out, /Odometer\s+24,510 km$/m)
    assert.match(out, /Cabin temp\s+22°C$/m)
  })
})
