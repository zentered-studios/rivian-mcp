// The answer and the readable text for get_parked_energy. Pure functions, no I/O.

import {
  type LatLon,
  type LockBucket,
  MIN_RATE_HOURS,
  type ParkedEnergy,
  type PowerBucket,
  SOC_STEP_PCT,
} from './parked.ts'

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

/**
 * Readable summary. `label` names a coordinate (geocoder label) or returns null for raw
 * coordinates. Dates are UTC days.
 */
export function describeParked(
  result: ParkedEnergy,
  label: (place: LatLon) => string | null,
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

  const known = result.buckets.filter((b) => b.lock !== 'unknown')
  if (result.lockEvents === 0 && known.length === 0) {
    lines.push(
      '',
      'No lock state recorded for this period yet. The recorder stores lock changes only since lock recording was added, so earlier time counts as unknown. If this stays empty, check lock tracking in recorder_status.',
    )
  } else if (!canCompare(result)) {
    lines.push(
      '',
      `Not enough lock data to compare locked and unlocked yet: each needs at least ${MIN_RATE_HOURS} h covered by battery samples in the same charging state.`,
    )
  }

  if (result.buckets.length === 0) lines.push('', 'No parked time in this period.')
  for (const b of result.buckets) {
    const power = POWER_ORDER.flatMap((p) => {
      const hours = b.powerHours[p]
      return hours ? [`${p} ${h(hours)}`] : []
    }).join(', ')
    lines.push(
      '',
      `${LOCK_NAMES[b.lock]}, ${b.charging ? 'charging' : 'not charging'}: ${h(b.hours)} (power: ${power})`,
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
    }
  }
  lines.push(
    '',
    `Rates need ${MIN_RATE_HOURS} h of battery sample coverage. "+/-" is the bound from the ${SOC_STEP_PCT} % SoC resolution. Battery intervals that span a drive or a change of lock or charging state are left out of the pack figures.`,
  )
  return lines.join('\n')
}
