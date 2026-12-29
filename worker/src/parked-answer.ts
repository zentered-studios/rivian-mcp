// The answer to "does the car use more energy parked locked or unlocked?" and the readable text
// for get_parked_energy. Pure functions, no I/O.
//
// A comparison needs a rate on both sides in the same charging state: overhead (delivered minus
// pack gain) while charging, drain (pack loss) while not. The two bounds are independent, so the
// difference carries the root of the sum of their squares, and is measurable only when it is larger
// than that. The text says what the bounds cover. With one side rated, it
// is compared against time with no lock record, which mixes locked and unlocked: a baseline,
// never a locked-against-unlocked result. Awake (ready or go) against asleep (sleep or standby)
// follows the same rules.

import {
  type AwakeBucket,
  type LatLon,
  type LockBucket,
  MIN_RATE_HOURS,
  type ParkedBucket,
  type ParkedEnergy,
  type PowerBucket,
  type RateFields,
} from './parked.ts'

/**
 * Buckets under this many hours fold into one line of the details, and power entries that round
 * to 0.0 h are not printed. Six minutes is under one battery sample interval while asleep, too
 * short for any pack figure. The structured data keeps every bucket.
 */
export const MIN_TEXT_HOURS = 0.1

const LOCK_NAMES: Record<LockBucket, string> = {
  locked: 'Locked',
  unlocked: 'Unlocked',
  unknown: 'Unknown lock state',
}
const POWER_ORDER: PowerBucket[] = ['sleep', 'standby', 'ready', 'go', 'unknown']

const h = (hours: number) => `${hours.toFixed(1)} h`
const kw = (value: number) => `${value.toFixed(3)} kW`

/** True when locked and unlocked both have a rate in the same charging state. */
export function canCompare(result: ParkedEnergy): boolean {
  return [false, true].some((charging) =>
    (['locked', 'unlocked'] as const).every((lock) =>
      result.buckets.some((b) => b.lock === lock && b.charging === charging && b.packKw !== null),
    ),
  )
}

export type Metric = 'overhead' | 'drain'

/** A rate with its error bound and the hours covered by battery samples behind it. */
export interface Rate {
  kw: number
  errorKw: number
  hours: number
}

export interface Difference {
  /** First minus second: unlocked minus locked, side minus baseline, awake minus asleep. */
  kw: number
  /** Root of the sum of the squares of the two bounds. */
  errorKw: number
  /** True when |kw| is larger than errorKw. */
  measurable: boolean
  kwhPer12h: number
  kwhPerDay: number
}

export interface LockComparison {
  charging: boolean
  metric: Metric
  /** `lock`: locked against unlocked. `baseline`: the one rated side against no lock record. */
  kind: 'lock' | 'baseline'
  locked: Rate | null
  unlocked: Rate | null
  /** Time with no lock record, a mix of locked and unlocked. Only for `baseline`. */
  baseline: Rate | null
  /** Null for a `baseline` comparison whose baseline has no rate. */
  difference: Difference | null
  /**
   * For a `lock` comparison inside its bound: covered hours to add on each side, in one unbroken
   * stretch each, to bring the bound to boundKw (the difference, or half the bound when the
   * difference is smaller than that).
   */
  moreHours: { hours: number; boundKw: number } | null
}

/** A lock state without a rate in a charging state that has no locked-against-unlocked answer. */
export interface MissingCoverage {
  lock: 'locked' | 'unlocked'
  charging: boolean
  /** Hours covered by battery samples. */
  hours: number
  neededHours: number
}

export interface PowerShare {
  lock: LockBucket
  hours: number
  /** Percent of the lock state's parked hours in each power state. */
  percent: Partial<Record<PowerBucket, number>>
}

export interface AwakeComparison {
  charging: boolean
  metric: Metric
  awake: Rate | null
  asleep: Rate | null
  /** Awake minus asleep, when both have a rate. */
  difference: Difference | null
}

export interface ParkedAnswer {
  /** `compared`: locked against unlocked in at least one charging state. */
  status: 'compared' | 'baseline' | 'none'
  comparisons: LockComparison[]
  missing: MissingCoverage[]
  shares: PowerShare[]
  awake: AwakeComparison[]
  /** The answer block of the text, starting with "Answer". */
  lines: string[]
}

const CHARGING_STATES = [true, false] as const
const SIDES = ['locked', 'unlocked'] as const
const METRIC_TEXT: Record<Metric, string> = {
  overhead: 'Overhead (charger energy that does not reach the pack)',
  drain: 'Drain (energy leaving the pack)',
}
const AWAKE_POWER: Record<'awake' | 'asleep', PowerBucket[]> = {
  awake: ['ready', 'go'],
  asleep: ['sleep', 'standby'],
}
const BOUND_NOTE =
  '"+/-" is a range of about 95 % for the vehicle\'s charge estimate and its rounding. It does not cover pack capacity, temperature or wall losses.'
const GROUP_TEXT = { awake: 'awake (ready or go)', asleep: 'asleep (sleep or standby)' }

const round = (n: number, digits: number) => Number(n.toFixed(digits))
const state = (charging: boolean) => (charging ? 'charging' : 'not charging')
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const rateText = (r: Rate) => `${kw(r.kw)} +/- ${kw(r.errorKw)} over ${h(r.hours)}`
const needed = (hours: number) =>
  `${h(hours)} covered by battery samples, ${MIN_RATE_HOURS} h needed`

function rate(b: RateFields | undefined, metric: Metric): Rate | null {
  const value = metric === 'overhead' ? b?.overheadKw : b?.drainKw
  if (!b || value == null || b.packErrorKw === null) return null
  return { kw: value, errorKw: b.packErrorKw, hours: b.packHours }
}

function difference(a: Rate, b: Rate): Difference {
  const kwValue = round(a.kw - b.kw, 3)
  const errorKw = round(Math.hypot(a.errorKw, b.errorKw), 3)
  return {
    kw: kwValue,
    errorKw,
    measurable: Math.abs(kwValue) > errorKw,
    kwhPer12h: round(kwValue * 12, 2),
    kwhPerDay: round(kwValue * 24, 2),
  }
}

/**
 * Hours to add on each side, each in one unbroken stretch that adds one stretch error, until the
 * combined bound reaches the difference, or half the bound when the difference is smaller.
 */
function moreHours(
  a: Rate,
  b: Rate,
  d: Difference,
  stretchErrorKwh: number | null,
): LockComparison['moreHours'] {
  if (d.measurable || stretchErrorKwh === null) return null
  const boundKw = round(Math.max(Math.abs(d.kw), d.errorKw / 2), 3)
  if (boundKw <= 0) return null
  const bound = (extra: number) =>
    Math.hypot(
      Math.hypot(a.errorKw * a.hours, stretchErrorKwh) / (a.hours + extra),
      Math.hypot(b.errorKw * b.hours, stretchErrorKwh) / (b.hours + extra),
    )
  let hi = 1
  while (bound(hi) > boundKw) hi *= 2
  let lo = 0
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (bound(mid) > boundKw) lo = mid
    else hi = mid
  }
  return { hours: hi, boundKw }
}

/** "unlocked uses 0.100 kW +/- 0.027 kW more than locked, 1.20 kWh per 12 h, 2.40 kWh per day" */
function moreText(first: string, second: string, d: Difference): string {
  const [more, less] = d.kw >= 0 ? [first, second] : [second, first]
  const per12 = Math.abs(d.kwhPer12h).toFixed(2)
  const perDay = Math.abs(d.kwhPerDay).toFixed(2)
  return `${more} uses ${kw(Math.abs(d.kw))} +/- ${kw(d.errorKw)} more than ${less}, ${per12} kWh per 12 h, ${perDay} kWh per day.`
}

function withinText(first: string, second: string, d: Difference): string {
  return `${capital(first)} minus ${second} is ${kw(d.kw)}, within +/- ${kw(d.errorKw)}.`
}

/** Whether the car uses more energy parked locked or unlocked, as far as the data shows. */
export function parkedAnswer(result: ParkedEnergy): ParkedAnswer {
  const find = (lock: LockBucket, charging: boolean): ParkedBucket | undefined =>
    result.buckets.find((b) => b.lock === lock && b.charging === charging)
  const comparisons: LockComparison[] = []
  const missing: MissingCoverage[] = []
  const sections: string[] = []
  const onlyOne: string[] = []

  for (const charging of CHARGING_STATES) {
    const metric: Metric = charging ? 'overhead' : 'drain'
    const locked = rate(find('locked', charging), metric)
    const unlocked = rate(find('unlocked', charging), metric)
    const label = capital(state(charging))
    if (locked && unlocked) {
      const d = difference(unlocked, locked)
      const more = moreHours(unlocked, locked, d, result.stretchErrorKwh)
      comparisons.push({
        charging,
        metric,
        kind: 'lock',
        locked,
        unlocked,
        baseline: null,
        difference: d,
        moreHours: more,
      })
      sections.push(
        d.measurable
          ? `${label}: ${moreText('unlocked', 'locked', d)}`
          : `${label}: no measurable difference yet. ${withinText('unlocked', 'locked', d)}`,
        `  ${METRIC_TEXT[metric]}: locked ${rateText(locked)}, unlocked ${rateText(unlocked)}.`,
      )
      if (more) {
        sections.push(
          `  About ${more.hours} h more on each side, each in one unbroken stretch, would bring the bound to ${kw(more.boundKw)}.`,
        )
      }
      continue
    }
    for (const lock of SIDES) {
      const side = lock === 'locked' ? locked : unlocked
      if (!side) {
        missing.push({
          lock,
          charging,
          hours: find(lock, charging)?.packHours ?? 0,
          neededHours: MIN_RATE_HOURS,
        })
      }
    }
    const side = locked ? 'locked' : unlocked ? 'unlocked' : null
    const sideRate = locked ?? unlocked
    if (side === null || sideRate === null) continue
    onlyOne.push(
      `only ${side} has ${MIN_RATE_HOURS} h covered by battery samples, while ${state(charging)}`,
    )
    const baseline = rate(find('unknown', charging), metric)
    const d = baseline && difference(sideRate, baseline)
    comparisons.push({
      charging,
      metric,
      kind: 'baseline',
      locked,
      unlocked,
      baseline,
      difference: d,
      moreHours: null,
    })
    if (!baseline || !d) {
      sections.push(
        `${label}: only ${side} has a rate, ${metric} ${rateText(sideRate)}. No baseline: time with no lock record has no rate while ${state(charging)} either.`,
      )
      continue
    }
    sections.push(
      `${label}: ${d.measurable ? moreText(side, 'the baseline', d) : `no measurable difference between ${side} and the baseline. ${withinText(side, 'baseline', d)}`} This is not a locked-against-unlocked result.`,
      `  ${METRIC_TEXT[metric]}: ${side} ${rateText(sideRate)}. Baseline ${rateText(baseline)}: no lock record, so this mixes locked and unlocked.`,
    )
  }
  missing.sort((a, b) => SIDES.indexOf(a.lock) - SIDES.indexOf(b.lock))

  const status = comparisons.some((c) => c.kind === 'lock')
    ? 'compared'
    : comparisons.length > 0
      ? 'baseline'
      : 'none'
  const shares = powerShares(result)
  const awake = awakeComparisons(result.awakeBuckets)
  const noLockData = result.lockEvents === 0 && result.buckets.every((b) => b.lock === 'unknown')

  const lines = ['Answer']
  if (noLockData) {
    lines.push(
      'No lock state recorded for this period yet. Lock changes are stored only since lock recording was added; earlier time counts as unknown.',
    )
  } else if (status === 'none') {
    lines.push(
      `No answer yet: locked and unlocked each need ${MIN_RATE_HOURS} h covered by battery samples in the same charging state.`,
    )
  } else if (status === 'baseline') {
    lines.push(`No locked-against-unlocked answer yet: ${onlyOne.join('; ')}.`)
  }
  lines.push(...sections)
  if (!noLockData && missing.length > 0) {
    lines.push(
      'Missing for a locked-against-unlocked answer:',
      ...missing.map((m) => `  ${capital(m.lock)} while ${state(m.charging)}: ${needed(m.hours)}.`),
    )
  }
  if (status === 'none') {
    lines.push(
      'Keep the recorder running. If lock changes stay absent, check Lock recording in recorder_status.',
    )
  }
  lines.push(...awakeLines(shares, awake, result.awakeBuckets))
  if ([...result.buckets, ...result.awakeBuckets].some((b) => b.packErrorKw !== null)) {
    lines.push(BOUND_NOTE)
  }
  return { status, comparisons, missing, shares, awake, lines }
}

/** Percent of parked hours per power state, for each lock state with parked time. */
function powerShares(result: ParkedEnergy): PowerShare[] {
  const shares: PowerShare[] = []
  for (const lock of ['locked', 'unlocked', 'unknown'] as const) {
    const buckets = result.buckets.filter((b) => b.lock === lock)
    const hours = buckets.reduce((sum, b) => sum + b.hours, 0)
    if (hours <= 0) continue
    const percent: PowerShare['percent'] = {}
    for (const power of POWER_ORDER) {
      const inState = buckets.reduce((sum, b) => sum + (b.powerHours[power] ?? 0), 0)
      if (inState > 0) percent[power] = round((100 * inState) / hours, 1)
    }
    shares.push({ lock, hours: round(hours, 2), percent })
  }
  return shares
}

function awakeComparisons(buckets: readonly AwakeBucket[]): AwakeComparison[] {
  const out: AwakeComparison[] = []
  for (const charging of CHARGING_STATES) {
    const metric: Metric = charging ? 'overhead' : 'drain'
    const find = (s: AwakeBucket['state']) =>
      rate(
        buckets.find((b) => b.state === s && b.charging === charging),
        metric,
      )
    const awake = find('awake')
    const asleep = find('asleep')
    if (!awake && !asleep) continue
    out.push({
      charging,
      metric,
      awake,
      asleep,
      difference: awake && asleep ? difference(awake, asleep) : null,
    })
  }
  return out
}

function awakeLines(
  shares: readonly PowerShare[],
  awake: readonly AwakeComparison[],
  buckets: readonly AwakeBucket[],
): string[] {
  const described = new Set<string>()
  const group = (name: 'awake' | 'asleep') => {
    if (described.has(name)) return name
    described.add(name)
    return GROUP_TEXT[name]
  }
  const stated: string[] = []
  const tooLittle: string[] = []
  for (const lock of SIDES) {
    const share = shares.find((s) => s.lock === lock)
    const hours = share?.hours ?? 0
    if (!share || hours < MIN_RATE_HOURS) {
      tooLittle.push(`${capital(lock)} time: ${h(hours)} parked, too little to say.`)
      continue
    }
    const sum = (powers: PowerBucket[]) => powers.reduce((t, p) => t + (share.percent[p] ?? 0), 0)
    const parts = [
      { name: 'awake' as const, pct: sum(AWAKE_POWER.awake) },
      { name: 'asleep' as const, pct: sum(AWAKE_POWER.asleep) },
      { name: 'unknown' as const, pct: share.percent.unknown ?? 0 },
    ]
      .filter((p) => Math.round(p.pct) > 0)
      .sort((a, b) => b.pct - a.pct)
      .map((p) =>
        p.name === 'unknown'
          ? `${Math.round(p.pct)} % unknown power state`
          : `${Math.round(p.pct)} % ${group(p.name)}`,
      )
    stated.push(`${capital(lock)} time was ${parts.join(', ')}.`)
  }
  if (stated.length === 0 && awake.length === 0) return []
  const sentence = [...stated, ...tooLittle].join(' ')
  const lines = [`Awake or asleep: ${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}`]
  for (const c of awake) {
    const label = capital(state(c.charging))
    if (c.awake && c.asleep && c.difference) {
      const d = c.difference
      lines.push(
        d.measurable
          ? `  ${label}: ${moreText('awake', 'asleep', d)}`
          : `  ${label}: no measurable difference between awake and asleep yet. ${withinText('awake', 'asleep', d)}`,
        `  ${METRIC_TEXT[c.metric]}: awake ${rateText(c.awake)}, asleep ${rateText(c.asleep)}.`,
      )
      continue
    }
    const [has, lacks] = c.awake ? (['awake', 'asleep'] as const) : (['asleep', 'awake'] as const)
    const r = (c.awake ?? c.asleep) as Rate
    const covered = buckets.find((b) => b.state === lacks && b.charging === c.charging)
    lines.push(
      `  ${label}: ${has} ${c.metric} ${rateText(r)}. ${capital(lacks)}: ${needed(covered?.packHours ?? 0)}.`,
    )
  }
  return lines
}

/**
 * Readable summary: the period and place, the answer, then the details. `label` names a
 * coordinate (geocoder label) or returns null for raw coordinates. Dates are UTC days.
 */
export function describeParked(
  result: ParkedEnergy,
  label: (place: LatLon) => string | null,
  answer: ParkedAnswer = parkedAnswer(result),
): string {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
  const where = (p: LatLon) => {
    const coords = `${p.lat.toFixed(3)}, ${p.lon.toFixed(3)}`
    const name = label(p)
    return name ? `${name} (${coords})` : coords
  }
  const lines = [`Parked energy ${day(result.from)} to ${day(result.to)} (UTC).`]
  const { place } = result
  if (place) {
    const why = place.auto
      ? 'the place with the most parked hours; pass lat and lon for another'
      : 'from the lat and lon inputs'
    lines.push(`Place: ${where(place)}, within ${place.radiusM} m, ${why}.`)
  } else {
    lines.push('Place: unknown, no recorded drive gives a parked position. All parked time counts.')
  }
  lines.push(
    `${h(result.parkedHours)} parked there; ${h(result.excludedHours)} parked elsewhere or at an unknown place left out.`,
    '',
    ...answer.lines,
    '',
  )
  for (const gap of result.unrecorded) {
    const at = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
    lines.push(
      `${h(gap.hours)} left out: ${gap.km} km driven without recording between ${at(gap.from)} and ${at(gap.to)} UTC.`,
    )
  }
  const others = result.places.filter((p) => !place || p.lat !== place.lat || p.lon !== place.lon)
  if (others.length > 0) {
    lines.push(`Other places: ${others.map((p) => `${where(p)} ${h(p.hours)}`).join('; ')}.`)
  }

  if (lines.at(-1) !== '') lines.push('')
  const listed = result.buckets.filter((b) => b.hours >= MIN_TEXT_HOURS)
  const folded = result.buckets.filter((b) => b.hours < MIN_TEXT_HOURS)
  if (result.buckets.length === 0) lines.push('No parked time in this period.')
  else lines.push('Details by lock state and charging:')
  for (const [i, b] of listed.entries()) {
    const power = POWER_ORDER.flatMap((p) => {
      const hours = b.powerHours[p]
      return hours !== undefined && h(hours) !== h(0) ? [`${p} ${h(hours)}`] : []
    }).join(', ')
    if (i > 0) lines.push('')
    lines.push(
      `${LOCK_NAMES[b.lock]}, ${state(b.charging)}: ${h(b.hours)}${power ? ` (power: ${power})` : ''}`,
    )
    if (b.lock === 'unknown') lines.push('  Lock state was not recorded for this time.')
    const error = b.packErrorKw === null ? '' : ` +/- ${kw(b.packErrorKw)}`
    const pack = `${b.packKwh.toFixed(2)} kWh over ${h(b.packHours)} covered by battery samples`
    if (b.charging) {
      const delivered = `Delivered ${(b.deliveredKwh ?? 0).toFixed(2)} kWh${b.deliveredKw === null ? '' : ` (${kw(b.deliveredKw)})`}.`
      const into = `Into pack ${pack}${b.packKw === null ? ', too little for a rate' : ` (${kw(b.packKw)}${error})`}.`
      const overhead = b.overheadKw === null ? '' : ` Overhead ${kw(b.overheadKw)}.`
      lines.push(`  ${delivered} ${into}${overhead}`)
    } else {
      const drain =
        b.drainKw === null ? ', too little for a rate' : `: drain ${kw(b.drainKw)}${error}`
      lines.push(`  Pack ${pack}${drain}.`)
      if (b.jumpKwh > 0) {
        lines.push(
          `  Left out: ${b.jumpKwh.toFixed(2)} kWh of SoC jumps. The car was not charging, so the vehicle corrected its SoC estimate.`,
        )
      }
    }
  }
  if (folded.length > 0) {
    const name = (b: ParkedBucket) =>
      `${LOCK_NAMES[b.lock].toLowerCase()}, ${state(b.charging)} ${b.hours.toFixed(2)} h`
    if (listed.length > 0) lines.push('')
    lines.push(`Under ${MIN_TEXT_HOURS} h each, not listed: ${folded.map(name).join('; ')}.`)
  }
  lines.push(
    '',
    `Rates need ${MIN_RATE_HOURS} h of battery sample coverage. Battery intervals that span a drive or a change of the bucket's state (lock or power, and charging) are left out of its pack figures.`,
  )
  return lines.join('\n')
}
