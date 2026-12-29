import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type BreakdownSample,
  CHARGE_GAP_MS,
  chargingPowerKw,
  chargingRuns,
  type ParkedDrive,
  type ParkedInput,
  parkedEnergy,
  parkedIntervals,
} from '../src/parked.ts'
import { canCompare, describeParked } from '../src/parked-answer.ts'
import type { BatterySample } from '../src/stats.ts'

const H = 3_600_000
const MIN = 60_000
const PACK = 140
const GARAGE = { lat: 40, lon: -105 }
const OFFICE = { lat: 40.1, lon: -105.1 }

function drive(
  startedAt: number,
  endedAt: number | null,
  from: { lat: number; lon: number },
  to: { lat: number; lon: number },
  distanceM = 10_000,
  odometerKm: [number | null, number | null] = [null, null],
): ParkedDrive {
  return {
    startedAt,
    endedAt,
    startLat: from.lat,
    startLon: from.lon,
    endLat: to.lat,
    endLon: to.lon,
    distanceM,
    startOdometerKm: odometerKm[0],
    endOdometerKm: odometerKm[1],
  }
}

const soc = (ts: number, socPct: number): BatterySample => ({ ts, socPct, packCapacityKwh: PACK })

/** One sample a minute from `start` to `end` at 1.4 kW, the counter rising 1.26 kWh per hour. */
function charge(start: number, end: number, offsetKwh = 0): BreakdownSample[] {
  const out: BreakdownSample[] = []
  for (let ts = start; ts <= end; ts += MIN) {
    out.push({ ts, totalKwh: offsetKwh + (1.26 * (ts - start)) / H, powerKw: 1.4 })
  }
  return out
}

/**
 * Two days. Parked at the garage 0-20 h, at the office 21-30 h, at the garage 31-48 h.
 * Locked from before the period, unlocked 10-12 h. Charging 2-8 h at the garage.
 */
function scenario(): ParkedInput {
  return {
    from: 0,
    to: 48 * H,
    drives: [
      drive(-2 * H, -1 * H, OFFICE, GARAGE),
      drive(20 * H, 21 * H, GARAGE, OFFICE),
      drive(30 * H, 31 * H, OFFICE, GARAGE),
    ],
    lock: [
      { ts: -5 * H, value: 'locked' },
      { ts: 10 * H, value: 'unlocked' },
      { ts: 12 * H, value: 'locked' },
    ],
    power: [],
    battery: [
      soc(0, 50),
      soc(1 * H, 50),
      soc(2 * H, 50),
      soc(4 * H, 51.5),
      soc(6 * H, 53),
      soc(8 * H, 54.5),
      soc(10 * H, 54.4),
      soc(12 * H, 54.2),
      soc(20 * H, 53.6),
      soc(22 * H, 53),
      soc(32 * H, 52),
      soc(47 * H, 51.7),
    ],
    breakdown: charge(2 * H, 8 * H),
  }
}

test('parked energy splits garage time by lock state and charging', () => {
  const result = parkedEnergy(scenario())
  assert.deepEqual(result.place, {
    lat: 40,
    lon: -105,
    radiusM: 150,
    hours: 37,
    auto: true,
  })
  assert.equal(result.parkedHours, 37)
  assert.equal(result.excludedHours, 9)
  assert.deepEqual(
    result.places.map((p) => [p.lat, p.lon, p.hours]),
    [
      [40, -105, 37],
      [40.1, -105.1, 9],
    ],
  )
  assert.equal(result.lockEvents, 2)
  assert.deepEqual(result.buckets, [
    {
      lock: 'locked',
      charging: false,
      hours: 29,
      powerHours: { unknown: 29 },
      deliveredKwh: null,
      packKwh: -1.4,
      packHours: 27,
      deliveredKw: null,
      packKw: -0.052,
      overheadKw: null,
      drainKw: 0.052,
      // Four unbroken runs of intervals, one 0.14 kWh step each, over 27 h.
      packErrorKw: 0.104,
      jumpKwh: 0,
    },
    {
      lock: 'locked',
      charging: true,
      hours: 6,
      powerHours: { unknown: 6 },
      deliveredKwh: 7.56,
      packKwh: 6.3,
      packHours: 6,
      deliveredKw: 1.26,
      packKw: 1.05,
      overheadKw: 0.21,
      drainKw: null,
      packErrorKw: 0.234,
      jumpKwh: 0,
    },
    {
      lock: 'unlocked',
      charging: false,
      hours: 2,
      powerHours: { unknown: 2 },
      deliveredKwh: null,
      packKwh: -0.28,
      packHours: 2,
      deliveredKw: null,
      packKw: -0.14,
      overheadKw: null,
      drainKw: 0.14,
      packErrorKw: 0.703,
      jumpKwh: 0,
    },
  ])
  assert.equal(canCompare(result), true)
  // 0.1 % of 140 kWh.
  assert.equal(result.stretchErrorKwh, 1.407)
})

test('a battery interval that spans a drive or a lock change is left out', () => {
  const input = scenario()
  // 9 h to 11 h spans the unlock at 10 h.
  input.battery = [soc(9 * H, 54.5), soc(11 * H, 54.3), soc(19 * H, 54.3), soc(22 * H, 50)]
  const result = parkedEnergy(input)
  const locked = result.buckets.find((b) => b.lock === 'locked' && !b.charging)
  const unlocked = result.buckets.find((b) => b.lock === 'unlocked')
  assert.equal(unlocked?.packHours, 0)
  assert.equal(unlocked?.drainKw, null)
  // 11-19 h crosses the lock at 12 h; 19-22 h crosses the drive at 20 h.
  assert.equal(locked?.packHours, 0)
})

test('an explicit place selects only time parked near it', () => {
  const result = parkedEnergy({ ...scenario(), place: { ...OFFICE, radiusM: 200 } })
  assert.equal(result.place?.auto, false)
  assert.equal(result.parkedHours, 9)
  assert.equal(result.excludedHours, 37)
  assert.equal(result.buckets.length, 1)
  assert.equal(result.buckets[0].lock, 'locked')
  assert.equal(result.buckets[0].packHours, 0)
  assert.equal(result.buckets[0].drainKw, null)
})

test('time before the first lock event goes to the unknown bucket', () => {
  const input = scenario()
  input.lock = [{ ts: 12 * H, value: 'locked' }]
  const result = parkedEnergy(input)
  const unknown = result.buckets.filter((b) => b.lock === 'unknown')
  assert.deepEqual(
    unknown.map((b) => [b.charging, b.hours]),
    [
      [false, 6],
      [true, 6],
    ],
  )
  assert.equal(canCompare(result), false)
})

test('hours per power state are reported inside each bucket', () => {
  const input = scenario()
  input.power = [
    { ts: -1 * H, value: 'sleep' },
    { ts: 2 * H, value: 'ready' },
    { ts: 8 * H, value: 'sleep' },
  ]
  const result = parkedEnergy(input)
  assert.deepEqual(result.buckets[0].powerHours, { sleep: 29 })
  assert.deepEqual(result.buckets[1].powerHours, { ready: 6 })
})

test('awake and asleep time get their own rates, across lock states', () => {
  const input = scenario()
  input.power = [
    { ts: -1 * H, value: 'sleep' },
    { ts: 2 * H, value: 'ready' },
    { ts: 8 * H, value: 'standby' },
  ]
  const result = parkedEnergy(input)
  assert.deepEqual(result.awakeBuckets, [
    {
      state: 'awake',
      charging: true,
      hours: 6,
      deliveredKwh: 7.56,
      packKwh: 6.3,
      packHours: 6,
      deliveredKw: 1.26,
      packKw: 1.05,
      overheadKw: 0.21,
      drainKw: null,
      packErrorKw: 0.234,
      jumpKwh: 0,
    },
    {
      state: 'asleep',
      charging: false,
      hours: 31,
      // 0-2 h, 8-20 h (the lock changes at 10 h and 12 h do not break it) and 32-47 h.
      deliveredKwh: null,
      packKwh: -1.68,
      packHours: 29,
      deliveredKw: null,
      packKw: -0.058,
      overheadKw: null,
      drainKw: 0.058,
      // Three unbroken runs, one 0.14 kWh step each, over 29 h.
      packErrorKw: 0.084,
      jumpKwh: 0,
    },
  ])
})

test('time with an unknown power state gets no awake or asleep rate', () => {
  assert.deepEqual(parkedEnergy(scenario()).awakeBuckets, [])
})

test('delivered energy survives a counter reset between sessions', () => {
  const breakdown: BreakdownSample[] = [5, 5.5, 0.2, 0.7].map((totalKwh, i) => ({
    ts: H + i * MIN,
    totalKwh,
    powerKw: 1.4,
  }))
  const result = parkedEnergy({ ...scenario(), battery: [], breakdown })
  const charging = result.buckets.find((b) => b.charging)
  assert.equal(charging?.deliveredKwh, 1.2)
  // Three minutes of charging: too short for a rate.
  assert.equal(charging?.deliveredKw, null)
})

/** Delivered kWh for one run of samples a minute apart, parked and locked. */
function delivered(totals: (number | null)[]): number | null | undefined {
  const breakdown = totals.map((totalKwh, i) => ({ ts: H + i * MIN, totalKwh, powerKw: 1.4 }))
  const result = parkedEnergy({ ...scenario(), battery: [], breakdown })
  return result.buckets.find((b) => b.charging)?.deliveredKwh
}

test('a small backward step of the counter is jitter: it adds nothing and keeps the baseline', () => {
  // The seven mid-session drops in the owner's data, 2026-11-16 to 2026-11-29, each followed by
  // a recovery to the old value and one more step.
  const drops = [18.4, 19.2, 19.7, 19.3, 12.7, 12.9, 1.5]
  for (const top of drops) {
    const step = (n: number) => Number((top + n).toFixed(1))
    assert.equal(delivered([step(-0.1), top, step(-0.1), top, step(0.1)]), 0.2, `drop at ${top}`)
  }
  assert.equal(delivered([18.2, 18.4, 18.3, 18.4]), 0.2)
  // 1.5 -> 1.4 is jitter although the new value is small.
  assert.equal(delivered([1.3, 1.5, 1.4, 1.5, 1.7]), 0.4)
})

test('a real counter reset adds the new session from zero', () => {
  assert.equal(delivered([19.8, 19.9, 0.2, 0.4]), 0.5)
})

test('a missing counter value neither resets nor adds', () => {
  assert.equal(delivered([5, null, 5.3]), 0.3)
  assert.equal(delivered([5, null, null, 5.2, 5.4]), 0.4)
})

test('a session that opens without a counter value starts from zero', () => {
  // The payload omits 0: 28 of 38 recorded sessions open this way, 0.1 three minutes later.
  assert.equal(delivered([null, null, null, 0.1, 0.1, 0.2]), 0.2)
})

test('a run that opens mid-session without a counter value takes the first value as baseline', () => {
  assert.equal(delivered([null, 8, 8.1, 8.3]), 0.3)
})

test('errors of separate stretches combine as the root of the sum of squares', () => {
  // Four locked stretches over 27 h: twice the error of one, 1.005 % of 140 kWh, not four times.
  const { buckets, stretchErrorKwh } = parkedEnergy(scenario())
  const locked = buckets.find((b) => b.lock === 'locked' && !b.charging)
  assert.equal(stretchErrorKwh, 1.407)
  assert.equal(locked?.packErrorKw, Number(((Math.sqrt(4) * 1.407) / 27).toFixed(3)))
})

test('a SoC jump while not charging is a corrected estimate, not energy', () => {
  // Plugged in near a 70 % limit: 68 % reads 70 % after 77 s, 2.8 kWh that no charger delivered.
  const battery = [
    soc(H, 68.1),
    soc(4 * H, 68),
    soc(4 * H + 77_000, 70),
    soc(8 * H, 70),
    soc(9 * H, 69.9),
  ]
  const result = parkedEnergy({ ...scenario(), breakdown: [], battery })
  const parked = result.buckets.find((b) => b.lock === 'locked')
  assert.equal(parked?.jumpKwh, 2.8)
  assert.equal(parked?.packKwh, -0.28)
  assert.equal(parked?.drainKw, 0.035)
  assert.match(
    describeParked(result, () => null),
    /Left out: 2\.80 kWh of SoC jumps\./,
  )

  // Steps of 0.2 % stay in: SoC wanders that much at rest.
  const wander = [soc(H, 70), soc(5 * H, 70.2), soc(9 * H, 70)]
  const rest = parkedEnergy({ ...scenario(), breakdown: [], battery: wander }).buckets[0]
  assert.deepEqual([rest.jumpKwh, rest.packKwh], [0, 0])
})

test('a SoC rise of any size counts while charging', () => {
  const result = parkedEnergy({ ...scenario(), battery: [soc(2 * H, 50), soc(8 * H, 54.5)] })
  const charging = result.buckets.find((b) => b.charging)
  assert.deepEqual([charging?.jumpKwh, charging?.packKwh], [0, 6.3])
})

test('a parked gap with a 2 km odometer jump is left out as unrecorded driving', () => {
  const input = scenario()
  input.drives = [
    drive(-2 * H, -1 * H, OFFICE, GARAGE, 10_000, [100, 110]),
    drive(20 * H, 21 * H, GARAGE, OFFICE, 10_000, [1015, 1025]),
    drive(30 * H, 31 * H, OFFICE, GARAGE, 10_000, [1026, 1036]),
  ]
  const result = parkedEnergy(input)
  // 0-20 h at the garage hides 905 km; 21-30 h (1 km) and 31-48 h stay parked.
  assert.deepEqual(result.unrecorded, [{ from: 0, to: 20 * H, km: 905, hours: 20 }])
  assert.equal(result.unrecordedHours, 20)
  assert.equal(result.parkedHours, 17)
  assert.equal(result.place?.lat, 40)
  assert.equal(result.excludedHours, 9)
  assert.deepEqual(
    result.buckets.map((b) => [b.lock, b.charging, b.hours]),
    [['locked', false, 17]],
  )
  assert.match(
    describeParked(result, () => null),
    /20\.0 h left out: 905 km driven without recording between 1970-01-01 00:00 and 1970-01-01 20:00 UTC\./,
  )
})

test('parkedIntervals mark odometer jumps of 2 km or more, not 1 km or unknown odometers', () => {
  const intervals = parkedIntervals(
    [
      drive(1 * H, 2 * H, GARAGE, OFFICE, 10_000, [10, 20]),
      drive(3 * H, 4 * H, OFFICE, GARAGE, 10_000, [21, 30]),
      drive(5 * H, 6 * H, GARAGE, OFFICE, 10_000, [32, null]),
      drive(7 * H, 8 * H, OFFICE, GARAGE, 10_000, [50, 60]),
    ],
    0,
    10 * H,
  )
  assert.deepEqual(
    intervals.map((i) => [i.start / H, i.end / H, i.missingKm]),
    [
      [0, 1, null],
      [2, 3, null],
      [4, 5, 2],
      [6, 7, null],
      [8, 10, null],
    ],
  )
})

test('a rate needs two hours of battery coverage', () => {
  const input = scenario()
  input.battery = [soc(13 * H, 54), soc(14.5 * H, 53.9)]
  const result = parkedEnergy(input)
  const locked = result.buckets.find((b) => b.lock === 'locked' && !b.charging)
  assert.equal(locked?.packHours, 1.5)
  assert.equal(locked?.packKwh, -0.14)
  assert.equal(locked?.drainKw, null)
  assert.equal(locked?.packErrorKw, null)
  assert.match(
    describeParked(result, () => null),
    /too little for a rate/,
  )
})

test('chargingRuns count power only while the charging state is active', () => {
  const sample = (ts: number, powerKw: number, chargingState?: number): BreakdownSample => ({
    ts,
    totalKwh: 1,
    powerKw,
    chargingState,
  })
  // Stopped (8) and ready (1) samples keep a stale power value; they are not charging.
  const runs = chargingRuns([
    sample(0, 2, 8),
    sample(MIN, 2, 8),
    sample(2 * MIN, 1.4, 3),
    sample(3 * MIN, 1.4, 3),
    sample(4 * MIN, 1.4, 1),
    sample(5 * MIN, 1.4, 1),
    sample(6 * MIN, 1.4),
    sample(7 * MIN, 1.4),
  ])
  assert.deepEqual(
    runs.map((r) => r.map((s) => s.ts)),
    [
      [2 * MIN, 3 * MIN],
      [6 * MIN, 7 * MIN],
    ],
  )
  assert.equal(chargingPowerKw(sample(0, 2, 8)), 0)
  assert.equal(chargingPowerKw(sample(0, 1.4, 3)), 1.4)
})

test('chargingRuns split on a gap and on zero power', () => {
  const sample = (ts: number, powerKw: number | null): BreakdownSample => ({
    ts,
    totalKwh: 1,
    powerKw,
  })
  const runs = chargingRuns([
    sample(0, 1.4),
    sample(MIN, 1.4),
    sample(MIN + CHARGE_GAP_MS + 1, 1.4),
    sample(2 * MIN + CHARGE_GAP_MS + 1, 1.4),
    sample(3 * MIN + CHARGE_GAP_MS + 1, 0),
    sample(4 * MIN + CHARGE_GAP_MS + 1, 1.4),
    sample(5 * MIN + CHARGE_GAP_MS + 1, null),
  ])
  assert.deepEqual(
    runs.map((r) => r.map((s) => s.ts)),
    [
      [0, MIN],
      [MIN + CHARGE_GAP_MS + 1, 2 * MIN + CHARGE_GAP_MS + 1],
    ],
  )
})

test('parkedIntervals count GPS drift as parked and end an open drive at the next one', () => {
  const intervals = parkedIntervals(
    [
      drive(2 * H, 3 * H, GARAGE, OFFICE),
      drive(4 * H, 4.1 * H, OFFICE, OFFICE, 50),
      drive(5 * H, null, OFFICE, GARAGE),
      drive(7 * H, 8 * H, GARAGE, OFFICE),
    ],
    0,
    10 * H,
  )
  assert.deepEqual(intervals, [
    // No drive before the period: the first stretch is where the next drive starts.
    { start: 0, end: 2 * H, place: GARAGE, missingKm: null },
    { start: 3 * H, end: 5 * H, place: OFFICE, missingKm: null },
    { start: 8 * H, end: 10 * H, place: OFFICE, missingKm: null },
  ])
})

test('describeParked says when no lock state is recorded', () => {
  const input = scenario()
  input.lock = []
  const text = describeParked(parkedEnergy(input), () => 'Somewhere, Colorado')
  assert.match(text, /No lock state recorded for this period yet/)
  assert.match(text, /Place: Somewhere, Colorado \(40\.000, -105\.000\), within 150 m/)
  assert.match(text, /Unknown lock state, charging: 6\.0 h/)
})

test('describeParked reports the rates per bucket', () => {
  const text = describeParked(parkedEnergy(scenario()), () => null)
  assert.doesNotMatch(text, /Not enough lock data|No lock state/)
  assert.match(text, /Locked, charging: 6\.0 h \(power: unknown 6\.0 h\)/)
  assert.match(
    text,
    /Delivered 7\.56 kWh \(1\.260 kW\)\. Into pack 6\.30 kWh over 6\.0 h covered by battery samples \(1\.050 kW \+\/- 0\.234 kW\)\. Overhead 0\.210 kW\./,
  )
  assert.match(text, /Unlocked, not charging: 2\.0 h/)
  assert.match(text, /drain 0\.140 kW \+\/- 0\.703 kW/)
  assert.match(text, /Other places: 40\.100, -105\.100 9\.0 h\./)
})

test('a lock that begins during a drive applies after the drive, not before it', () => {
  // The doors lock themselves while driving: unlocked at the garage, locked mid-drive.
  const result = parkedEnergy({
    from: 0,
    to: 24 * H,
    drives: [drive(10 * H, 11 * H, GARAGE, GARAGE)],
    lock: [
      { ts: -1 * H, value: 'unlocked' },
      { ts: 10.5 * H, value: 'locked' },
    ],
    power: [],
    battery: [soc(0, 60), soc(10 * H, 59.5), soc(11 * H, 58), soc(24 * H, 57.5)],
    breakdown: [],
  })
  assert.deepEqual(
    result.buckets.map((b) => [b.lock, b.charging, b.hours, b.packHours]),
    [
      ['locked', false, 13, 13],
      ['unlocked', false, 10, 10],
    ],
  )
})

test('a lock seconds before the recorded drive start counts as parked locked time', () => {
  // Seen on 2026-12-13: power go, the doors lock 44 s later, and the drive starts 44 s after
  // that. The recorder starts a drive when the car moves, so those seconds are parked time.
  const start = 10 * H
  const result = parkedEnergy({
    from: 0,
    to: 24 * H,
    drives: [drive(start, 11 * H, GARAGE, OFFICE)],
    lock: [
      { ts: -1 * H, value: 'unlocked' },
      { ts: start - 44_000, value: 'locked' },
    ],
    power: [
      { ts: -1 * H, value: 'ready' },
      { ts: start - 88_000, value: 'go' },
    ],
    battery: [],
    breakdown: [],
    place: { ...GARAGE, radiusM: 150 },
  })
  const locked = result.buckets.find((b) => b.lock === 'locked')
  assert.equal(locked?.hours, 0.01)
  assert.deepEqual(locked?.powerHours, { go: 0.01 })
})

test('describeParked opens with the answer, after the period and place lines', () => {
  const text = describeParked(parkedEnergy(scenario()), () => null)
  const lines = text.split('\n')
  assert.match(lines[0], /^Parked energy 1970-01-01 to 1970-01-03 \(UTC\)\.$/)
  assert.match(lines[1], /^Place: /)
  assert.match(lines[2], /^37\.0 h parked there;/)
  assert.equal(lines[3], '')
  assert.equal(lines[4], 'Answer')
  // Not charging: 0.140 kW unlocked against 0.052 kW locked, bounds 0.703 and 0.104.
  assert.equal(
    lines[5],
    'Charging: only locked has a rate, overhead 0.210 kW +/- 0.234 kW over 6.0 h. No baseline: time with no lock record has no rate while charging either.',
  )
  assert.equal(
    lines[6],
    'Not charging: no measurable difference yet. Unlocked minus locked is 0.088 kW, within +/- 0.711 kW.',
  )
  const at = (pattern: RegExp) => lines.findIndex((l) => pattern.test(l))
  assert.ok(at(/^Other places:/) > at(/^Answer$/))
  assert.ok(at(/^Details by lock state and charging:$/) > at(/^Other places:/))
  assert.doesNotMatch(text, /Not enough lock data/)
})

test('time after an unknown marker is unknown, not the last lock state', () => {
  const DAY = 24 * H
  const dec1 = Date.UTC(2026, 11, 1)
  const at = (days: number) => dec1 + days * DAY
  const result = parkedEnergy({
    from: at(0),
    to: at(10),
    drives: [],
    // Locked on Dec 1, lock recording stops on Dec 2, the car sits unlocked Dec 3-10.
    lock: [
      { ts: at(0), value: 'locked' },
      { ts: at(1), value: 'unknown' },
    ],
    power: [
      { ts: at(0), value: 'sleep' },
      { ts: at(1), value: 'unknown' },
    ],
    battery: [soc(at(0), 60), soc(at(0.5), 59.9), soc(at(2), 59), soc(at(9), 58)],
    breakdown: [],
  })
  assert.deepEqual(
    result.buckets.map((b) => [b.lock, b.charging, b.hours, b.powerHours, b.packHours]),
    [
      ['locked', false, 24, { sleep: 24 }, 12],
      // Day 0.5 to day 2 spans the marker and is left out; day 2 to day 9 is unknown.
      ['unknown', false, 216, { unknown: 216 }, 168],
    ],
  )
  assert.equal(result.lockEvents, 1)
  assert.match(
    describeParked(result, () => null),
    /Unknown lock state, not charging: 216\.0 h \(power: unknown 216\.0 h\)\n {2}Lock state was not recorded for this time\./,
  )
})
