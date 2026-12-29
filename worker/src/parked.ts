// Energy used while parked, split by lock state and by charging. Pure functions, no I/O.
//
// Parked time is the period minus drives. It is cut into segments wherever the lock state,
// the power state or charging changes. Charging is a run of charge breakdown samples with
// power above 0 and no gap over CHARGE_GAP_MS. Each segment takes the place where the
// previous drive ended. A stretch where the odometer moved by UNRECORDED_KM or more between
// two drives hides driving the recorder missed, so it is left out of every bucket.
// The recorder writes an `unknown` lock or power event when it stops knowing the state
// (outage, sign-out, GPS-only fallback). Time after one counts as unknown, like time before
// the first event, until the next known value.
//
// Delivered energy sums the increases of the session counter `totalKwh` above its highest value so
// far in the run. The counter jitters 0.1 kWh backward mid-session; only a drop of more than
// RESET_DROP_KWH is a new session, which adds its value from zero. The payload omits a counter of 0,
// so a run that opens without a value starts from zero. Pack energy is SoC times pack
// capacity. SoC has a resolution of 0.1 % (about 0.14 kWh on a 139 kWh pack) and arrives every 2-10
// minutes while charging, hours apart while asleep, so a pack figure uses whole intervals between
// two battery samples. An interval counts only when one bucket and one parked stretch cover it
// completely; one that spans a drive or a change of lock or charging state is left out.
// While not charging, an interval where SoC rises by SOC_JUMP_PCT or more is the vehicle correcting
// its SoC estimate, not energy. It is left out of the pack figures and its kWh are in `jumpKwh`.
// Awake buckets apply the same rules by power state instead of lock state: awake is ready or go,
// asleep is sleep or standby, and time with an unknown power state gets no awake bucket.

import { distanceM } from './drive.ts'
import { missingKm } from './gaps.ts'
import { CHARGING_ACTIVE, type PowerState } from './parallax.ts'
import { type StateEvent, UNKNOWN } from './state-events.ts'
import { type BatterySample, MIN_DRIVE_M, round } from './stats.ts'

/** Charge breakdown samples arrive about once a minute; a longer gap ends the charging run. */
export const CHARGE_GAP_MS = 10 * 60_000
/**
 * A rate needs at least this much time covered by battery samples. One SoC step over 2 h is
 * 0.07 kW, about 7 % of a 1 kW charge rate. Each rate also carries its error bound.
 */
export const MIN_RATE_HOURS = 2
/** SoC resolution in percent. */
export const SOC_STEP_PCT = 0.1
/**
 * 95 % range of the vehicle's SoC estimate over one unbroken stretch, in percent of the pack. Source:
 * pack energy from SoC against the vehicle's own pack_energy counter, standard deviation 0.76 kWh per
 * charge session (29 sessions, one vehicle, 2026-11-29 to 2026-12-28). Twice that is 1.1 % of its
 * 139 kWh pack, rounded to 1.
 */
export const SOC_ERROR_PCT = 1
/**
 * A parked vehicle that is not charging gains no energy, so a SoC rise this large is a correction of
 * the estimate. Recorded 2026-11-29 to 2026-12-28: four corrections of 0.7 to 2.0 % (up to 2.8 kWh)
 * within six minutes of plugging in or waking up near the charge limit. Every other rise while
 * parked and not charging was 0.2 % or less.
 */
export const SOC_JUMP_PCT = 0.5
/**
 * A counter drop larger than this is a new session; a smaller one is jitter. Observed jitter
 * is 0.1 kWh (seven drops, 2026-11-16 to 2026-11-29), so a test on the new value being small
 * would misread 1.5 -> 1.4. A new session that follows one under 1 kWh within CHARGE_GAP_MS is
 * misread as jitter and loses at most that 1 kWh.
 */
export const RESET_DROP_KWH = 1
export { UNRECORDED_KM } from './gaps.ts'
/** Parked spots closer than this count as one place. */
export const DEFAULT_RADIUS_M = 150
/** Places listed besides the chosen one. */
const MAX_PLACES = 5
const HOUR_MS = 3_600_000

export type LockBucket = 'locked' | 'unlocked' | 'unknown'
export type PowerBucket = PowerState | 'unknown'
export type AwakeState = 'awake' | 'asleep'

export interface ParkedDrive {
  startedAt: number
  endedAt: number | null
  startLat: number
  startLon: number
  endLat: number
  endLon: number
  distanceM: number
  startOdometerKm: number | null
  endOdometerKm: number | null
}

/** A parked stretch left out because the odometer moved: driving the recorder missed. */
export interface UnrecordedGap {
  from: number
  to: number
  km: number
  hours: number
}

export interface BreakdownSample {
  ts: number
  totalKwh: number | null
  powerKw: number | null
  /** Breakdown field 13. Power counts only while it is CHARGING_ACTIVE or missing. */
  chargingState?: number | null
}

/**
 * Power reported while charging. The breakdown keeps its last power after a charge stops, and
 * rows stored before 2026-12-13 can hold the range rate as power, so other states read as 0.
 */
export function chargingPowerKw(s: BreakdownSample): number | null {
  if (s.chargingState != null && s.chargingState !== CHARGING_ACTIVE) return 0
  return s.powerKw
}

export interface LatLon {
  lat: number
  lon: number
}

export interface ParkedInput {
  from: number
  to: number
  /** Drives that overlap the period plus the last one before it, for the first place. */
  drives: readonly ParkedDrive[]
  /** Lock events in the period plus the latest one before it, sorted by ts. */
  lock: readonly StateEvent[]
  /** Power events in the period plus the latest one before it, sorted by ts. */
  power: readonly StateEvent[]
  battery: readonly BatterySample[]
  breakdown: readonly BreakdownSample[]
  /** Only time parked within radiusM of this point. Omitted: the place with the most hours. */
  place?: (LatLon & { radiusM: number }) | null
}

export interface RateFields {
  hours: number
  /** Energy from the charger, from the session counter. Null while not charging. */
  deliveredKwh: number | null
  /** Change of energy in the pack over the covered intervals. */
  packKwh: number
  /** Time covered by battery sample intervals. */
  packHours: number
  deliveredKw: number | null
  /** Average pack change while covered; positive while charging. */
  packKw: number | null
  /** Delivered minus pack gain, while charging. */
  overheadKw: number | null
  /** Average pack loss while not charging. */
  drainKw: number | null
  /**
   * About a 95 % range on packKw: SOC_ERROR_PCT and one rounding step per unbroken stretch of covered
   * intervals. All are independent, so they combine as the root of the sum of squares.
   */
  packErrorKw: number | null
  /** SoC corrections while not charging, in kWh; not in packKwh. See SOC_JUMP_PCT. */
  jumpKwh: number
}

export interface ParkedBucket extends RateFields {
  lock: LockBucket
  charging: boolean
  powerHours: Partial<Record<PowerBucket, number>>
}

/** Parked time by power state across lock states: awake is ready or go, asleep sleep or standby. */
export interface AwakeBucket extends RateFields {
  state: AwakeState
  charging: boolean
}

export interface ParkedPlace extends LatLon {
  hours: number
}

export interface ParkedEnergy {
  from: number
  to: number
  /** The place the buckets cover; null when no drive gives a place. */
  place: (ParkedPlace & { radiusM: number; auto: boolean }) | null
  /** Places with the most parked hours, the chosen one included. */
  places: ParkedPlace[]
  parkedHours: number
  /** Parked time left out: elsewhere or with no known place. */
  excludedHours: number
  /** Stretches left out of every bucket because the odometer moved; see UNRECORDED_KM. */
  unrecorded: UnrecordedGap[]
  unrecordedHours: number
  /** Known lock values (locked or unlocked) recorded inside the period. */
  lockEvents: number
  buckets: ParkedBucket[]
  /** The same parked time by awake or asleep; unknown power states are left out. */
  awakeBuckets: AwakeBucket[]
  /** Error of one unbroken stretch in kWh at the latest pack capacity; null without samples. */
  stretchErrorKwh: number | null
}

interface Interval {
  start: number
  end: number
  place: LatLon | null
  /** Km the odometer moved across this stretch when it is UNRECORDED_KM or more, else null. */
  missingKm: number | null
}

interface Segment extends Omit<Interval, 'missingKm'> {
  lock: LockBucket
  power: PowerBucket
  charging: boolean
}

interface Totals {
  hours: number
  powerHours: Partial<Record<PowerBucket, number>>
  deliveredKwh: number
  packKwh: number
  packMs: number
  /** Sum of the squared stretch errors, in kWh squared. */
  errorKwh2: number
  jumpKwh: number
}

export function parkedEnergy(input: ParkedInput): ParkedEnergy {
  const { from, to } = input
  const runs = chargingRuns(input.breakdown)
  const intervals = parkedIntervals(input.drives, from, to)
  const parked = intervals.filter((i) => i.missingKm === null)
  const unrecorded = intervals.flatMap((i) =>
    i.missingKm === null
      ? []
      : [
          {
            from: i.start,
            to: i.end,
            km: i.missingKm,
            hours: round((i.end - i.start) / HOUR_MS, 2),
          },
        ],
  )
  const all = segments(parked, input.lock, input.power, runs)
  const clusters = placeClusters(all, input.place?.radiusM ?? DEFAULT_RADIUS_M)
  const center = input.place ?? (clusters[0] && { ...clusters[0], radiusM: DEFAULT_RADIUS_M })
  const chosen = center ? all.filter((s) => near(s.place, center, center.radiusM)) : all
  const place: ParkedEnergy['place'] = center
    ? {
        lat: center.lat,
        lon: center.lon,
        radiusM: center.radiusM,
        hours: sumHours(chosen),
        auto: !input.place,
      }
    : null

  const totals = accumulate(chosen, runs, input.battery, bucketKey)
  const buckets: ParkedBucket[] = []
  for (const lock of ['locked', 'unlocked', 'unknown'] as const) {
    for (const charging of [false, true]) {
      const t = totals.get(bucketKey({ lock, charging }))
      if (t && t.hours > 0) {
        buckets.push({ lock, charging, ...rateFields(charging, t), powerHours: powerHours(t) })
      }
    }
  }
  const awakeTotals = accumulate(chosen, runs, input.battery, awakeKey)
  const awakeBuckets: AwakeBucket[] = []
  for (const state of ['awake', 'asleep'] as const) {
    for (const charging of [false, true]) {
      const t = awakeTotals.get(`${state} ${charging}`)
      if (t && t.hours > 0) awakeBuckets.push({ state, charging, ...rateFields(charging, t) })
    }
  }
  const parkedHours = sumHours(chosen)
  return {
    from,
    to,
    place: place && { ...place, ...rounded(place) },
    places: clusters.slice(0, MAX_PLACES).map(rounded),
    parkedHours: round(parkedHours, 2),
    excludedHours: round(sumHours(all) - parkedHours, 2),
    unrecorded,
    unrecordedHours: round(
      unrecorded.reduce((sum, g) => sum + (g.to - g.from) / HOUR_MS, 0),
      2,
    ),
    lockEvents: input.lock.filter((e) => e.ts >= from && e.ts <= to && e.value !== UNKNOWN).length,
    buckets,
    awakeBuckets,
    stretchErrorKwh: latestStretchError(input.battery),
  }
}

/** Error of the energy one unbroken stretch adds to the pack: SoC estimate and rounding. */
const stretchErrorKwh = (pack: number) => (Math.hypot(SOC_ERROR_PCT, SOC_STEP_PCT) / 100) * pack

function latestStretchError(battery: readonly BatterySample[]): number | null {
  const pack = battery.findLast((b) => b.packCapacityKwh !== null)?.packCapacityKwh
  return pack == null ? null : round(stretchErrorKwh(pack), 3)
}

/**
 * Hours, delivered energy and pack change per key. A key of null leaves the segment out.
 * Delivered energy is spread over the segments by time; a battery interval counts only when
 * segments of one key cover it completely.
 */
function accumulate(
  chosen: readonly Segment[],
  runs: readonly BreakdownSample[][],
  battery: readonly BatterySample[],
  keyOf: (s: Segment) => string | null,
): Map<string, Totals> {
  const totals = new Map<string, Totals>()
  const totalsFor = (key: string) => {
    let t = totals.get(key)
    if (!t) {
      t = {
        hours: 0,
        powerHours: {},
        deliveredKwh: 0,
        packKwh: 0,
        packMs: 0,
        errorKwh2: 0,
        jumpKwh: 0,
      }
      totals.set(key, t)
    }
    return t
  }
  for (const s of chosen) {
    const key = keyOf(s)
    if (key === null) continue
    const t = totalsFor(key)
    const hours = (s.end - s.start) / HOUR_MS
    t.hours += hours
    t.powerHours[s.power] = (t.powerHours[s.power] ?? 0) + hours
  }

  // Counter increases inside one run, spread over the segments by time.
  for (const run of runs) {
    let top: number | null = null
    let lastTs = 0
    for (const sample of run) {
      // A run that opens without a value is a new session at 0. A first value over RESET_DROP_KWH
      // means the run opened mid-session: that value is the baseline, not energy. In 38 recorded
      // runs, 28 open without a value, all then read 0.1, and no value is missing later in a run.
      const total: number | null = sample.totalKwh ?? (top === null ? 0 : null)
      if (total === null) continue
      const added = top === 0 && total > RESET_DROP_KWH ? 0 : counterStep(top, total)
      if (top !== null && added > 0) {
        const span = sample.ts - lastTs
        for (const { segment, ms } of overlaps(chosen, lastTs, sample.ts)) {
          const key = keyOf(segment)
          if (key !== null) totalsFor(key).deliveredKwh += (added * ms) / span
        }
      }
      top = top === null || top - total > RESET_DROP_KWH ? total : Math.max(top, total)
      lastTs = sample.ts
    }
  }

  // Whole battery intervals inside one key and one parked stretch.
  let chainEnd: BatterySample | null = null
  let chainKey: string | null = null
  for (let i = 1; i < battery.length; i++) {
    const a = battery[i - 1]
    const b = battery[i]
    const pack = b.packCapacityKwh ?? a.packCapacityKwh
    if (pack === null || b.ts <= a.ts) continue
    const covered = overlaps(chosen, a.ts, b.ts)
    const key = covered.length > 0 ? keyOf(covered[0].segment) : null
    const coveredMs = covered.reduce((sum, c) => sum + c.ms, 0)
    if (
      key === null ||
      coveredMs !== b.ts - a.ts ||
      covered.some((c) => keyOf(c.segment) !== key)
    ) {
      continue
    }
    const t = totalsFor(key)
    const changeKwh = ((b.socPct - a.socPct) / 100) * pack
    if (!covered[0].segment.charging && b.socPct - a.socPct >= SOC_JUMP_PCT) {
      t.jumpKwh += changeKwh
      continue
    }
    t.packKwh += changeKwh
    t.packMs += b.ts - a.ts
    // Within one unbroken stretch the intervals telescope: only its two ends carry an error.
    if (chainEnd !== a || chainKey !== key) t.errorKwh2 += stretchErrorKwh(pack) ** 2
    chainEnd = b
    chainKey = key
  }
  return totals
}

/**
 * Energy a counter reading adds over `top`, the highest reading so far in the run. Jitter
 * below `top` adds nothing; a drop over RESET_DROP_KWH is a new session counted from zero.
 */
export function counterStep(top: number | null, value: number): number {
  if (top === null) return 0
  if (top - value > RESET_DROP_KWH) return value
  return Math.max(0, value - top)
}

function powerHours(t: Totals): ParkedBucket['powerHours'] {
  const out: ParkedBucket['powerHours'] = {}
  for (const [power, hours] of Object.entries(t.powerHours)) {
    out[power as PowerBucket] = round(hours, 2)
  }
  return out
}

function rateFields(charging: boolean, t: Totals): RateFields {
  const packHours = t.packMs / HOUR_MS
  const rated = packHours >= MIN_RATE_HOURS
  const packKw = rated ? t.packKwh / packHours : null
  const deliveredKw = charging && t.hours >= MIN_RATE_HOURS ? t.deliveredKwh / t.hours : null
  return {
    hours: round(t.hours, 2),
    deliveredKwh: charging ? round(t.deliveredKwh, 2) : null,
    packKwh: round(t.packKwh, 2),
    packHours: round(packHours, 2),
    deliveredKw: deliveredKw === null ? null : round(deliveredKw, 3),
    packKw: packKw === null ? null : round(packKw, 3),
    overheadKw:
      charging && deliveredKw !== null && packKw !== null ? round(deliveredKw - packKw, 3) : null,
    drainKw: !charging && packKw !== null ? round(-packKw, 3) : null,
    packErrorKw: rated ? round(Math.sqrt(t.errorKwh2) / packHours, 3) : null,
    jumpKwh: round(t.jumpKwh, 2),
  }
}

/**
 * Time outside drives within [from, to], each stretch tagged with where the previous drive
 * ended, or where the next one started when none came before. Drives shorter than MIN_DRIVE_M
 * are parked GPS drift and count as parked. An open drive lasts until the next drive or `to`.
 * A stretch between two drives whose odometers differ by UNRECORDED_KM or more carries
 * `missingKm`; unknown odometers count as parked.
 */
export function parkedIntervals(
  drives: readonly ParkedDrive[],
  from: number,
  to: number,
): Interval[] {
  const real = drives
    .filter((d) => d.distanceM >= MIN_DRIVE_M)
    .toSorted((a, b) => a.startedAt - b.startedAt)
  const intervals: Interval[] = []
  let cursor = from
  let place: LatLon | null = null
  let prev: ParkedDrive | null = null
  for (const [i, d] of real.entries()) {
    const end = d.endedAt ?? real[i + 1]?.startedAt ?? to
    if (end <= cursor) {
      if (end <= from) {
        place = { lat: d.endLat, lon: d.endLon }
        prev = d
      }
      continue
    }
    const stop = Math.min(d.startedAt, to)
    if (stop > cursor) {
      intervals.push({
        start: cursor,
        end: stop,
        place: place ?? { lat: d.startLat, lon: d.startLon },
        missingKm: missingKm(prev, d),
      })
    }
    if (d.startedAt >= to) return intervals
    cursor = end
    place = { lat: d.endLat, lon: d.endLon }
    prev = d
  }
  if (cursor < to) intervals.push({ start: cursor, end: to, place, missingKm: null })
  return intervals
}

/** Runs of breakdown samples with charging power above 0 and no gap over CHARGE_GAP_MS. */
export function chargingRuns(samples: readonly BreakdownSample[]): BreakdownSample[][] {
  const runs: BreakdownSample[][] = []
  let run: BreakdownSample[] = []
  for (const s of samples) {
    const prev = run.at(-1)
    const kw = chargingPowerKw(s)
    const charging = kw !== null && kw > 0
    if (!charging || (prev && s.ts - prev.ts > CHARGE_GAP_MS)) {
      if (run.length > 1) runs.push(run)
      run = []
    }
    if (charging) run.push(s)
  }
  if (run.length > 1) runs.push(run)
  return runs
}

function segments(
  intervals: readonly Interval[],
  lock: readonly StateEvent[],
  power: readonly StateEvent[],
  runs: readonly BreakdownSample[][],
): Segment[] {
  const spans = runs.map((r) => ({ start: r[0].ts, end: (r.at(-1) as BreakdownSample).ts }))
  const cuts = [
    ...lock.map((e) => e.ts),
    ...power.map((e) => e.ts),
    ...spans.flatMap((s) => [s.start, s.end]),
  ]
  const out: Segment[] = []
  for (const interval of intervals) {
    const inside = cuts.filter((c) => c > interval.start && c < interval.end)
    const points = [...new Set([interval.start, ...inside, interval.end])].sort((a, b) => a - b)
    for (let i = 1; i < points.length; i++) {
      const start = points[i - 1]
      out.push({
        start,
        end: points[i],
        place: interval.place,
        lock: (valueAt(lock, start) as LockBucket | null) ?? 'unknown',
        power: (valueAt(power, start) as PowerBucket | null) ?? 'unknown',
        charging: spans.some((s) => s.start <= start && start < s.end),
      })
    }
  }
  return out
}

/** The value of the last event at or before `ts`. */
function valueAt(events: readonly StateEvent[], ts: number): string | null {
  let found: string | null = null
  for (const e of events) {
    if (e.ts > ts) break
    found = e.value
  }
  return found
}

/** Places by parked hours, most first. A segment joins the first place within `radiusM`. */
function placeClusters(all: readonly Segment[], radiusM: number): ParkedPlace[] {
  const clusters: ParkedPlace[] = []
  for (const s of all) {
    if (!s.place) continue
    const hours = (s.end - s.start) / HOUR_MS
    const cluster = clusters.find((c) => near(s.place, c, radiusM))
    if (cluster) cluster.hours += hours
    else clusters.push({ lat: s.place.lat, lon: s.place.lon, hours })
  }
  return clusters.sort((a, b) => b.hours - a.hours)
}

/** Coordinates to 3 decimals (about 100 m), like the geocoder cache key. */
const rounded = (p: ParkedPlace): ParkedPlace => ({
  lat: round(p.lat, 3),
  lon: round(p.lon, 3),
  hours: round(p.hours, 2),
})

function near(place: LatLon | null, center: LatLon | null, radiusM: number): boolean {
  return (
    place !== null &&
    center !== null &&
    distanceM(place.lat, place.lon, center.lat, center.lon) <= radiusM
  )
}

/** Segments overlapping [a, b] with the overlap in ms. `all` is sorted and disjoint. */
function overlaps(
  all: readonly Segment[],
  a: number,
  b: number,
): { segment: Segment; ms: number }[] {
  let lo = 0
  let hi = all.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (all[mid].end <= a) lo = mid + 1
    else hi = mid
  }
  const out: { segment: Segment; ms: number }[] = []
  for (let i = lo; i < all.length && all[i].start < b; i++) {
    const ms = Math.min(b, all[i].end) - Math.max(a, all[i].start)
    if (ms > 0) out.push({ segment: all[i], ms })
  }
  return out
}

const bucketKey = (s: { lock: LockBucket; charging: boolean }) => `${s.lock} ${s.charging}`
const AWAKE: Record<PowerBucket, AwakeState | null> = {
  sleep: 'asleep',
  standby: 'asleep',
  ready: 'awake',
  go: 'awake',
  unknown: null,
}
const awakeKey = (s: Segment) => {
  const state = AWAKE[s.power]
  return state === null ? null : `${state} ${s.charging}`
}
const sumHours = (all: readonly Segment[]) =>
  all.reduce((sum, s) => sum + (s.end - s.start) / HOUR_MS, 0)
