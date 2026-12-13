// Recording gaps: time the recorder may have missed. Pure functions, no I/O.
// Two signals, both already in D1:
// - silence: a power `unknown` marker (recorder.ts writes one at the last message after 10
//   minutes without data, or when Rivian ends the session) until the next known power value.
// - odometer: two consecutive drives whose odometers differ, so the car moved unrecorded.
// A tool that covers a gap says so, so "0 sessions" is not read as "did not charge".

import type { GapView } from './app-data.ts'
import type { StateEvent } from './state-events.ts'
import { UNKNOWN } from './state-events.ts'
import { MIN_DRIVE_M } from './stats.ts'
import { utcIso } from './timezone.ts'

/**
 * Whole km. An odometer change of this much between two drives means the car moved without
 * being recorded; 1 km is rounding of the whole-km values.
 */
export const UNRECORDED_KM = 2
/**
 * Silences shorter than this are not reported. The recorder marks every silence over 10
 * minutes; short reconnect backoffs would bury the outages that matter. Missed driving still
 * shows as an odometer gap whatever its length.
 */
export const GAP_MIN_MS = 60 * 60_000
const HOUR_MS = 3_600_000

export interface OdometerSpan {
  startedAt: number
  endedAt: number | null
  distanceM: number
  startOdometerKm: number | null
  endOdometerKm: number | null
}

export interface RecordingGap {
  kind: 'silence' | 'odometer'
  from: number
  /** Null while a silence lasts. */
  to: number | null
  /** Odometer change for `odometer` gaps; null for silences. */
  km: number | null
}

/** Km driven between two drives without a recording, or null below UNRECORDED_KM or unknown. */
export function missingKm(prev: OdometerSpan | null, next: OdometerSpan): number | null {
  if (prev?.endOdometerKm == null || next.startOdometerKm == null) return null
  const km = Math.abs(next.startOdometerKm - prev.endOdometerKm)
  return km >= UNRECORDED_KM ? km : null
}

/**
 * Silences from power events, oldest first: from an `unknown` row to the next known value, or
 * open (`to` null) when none follows. Kept when they overlap [from, to] and last at least
 * `minMs`, an open one measured up to `now`. Pass the latest event before `from` too, so a
 * silence that started earlier is found.
 */
export function silenceGaps(
  power: readonly StateEvent[],
  from: number,
  to: number,
  now: number,
  minMs = GAP_MIN_MS,
): RecordingGap[] {
  const gaps: RecordingGap[] = []
  let start: number | null = null
  for (const e of power.toSorted((a, b) => a.ts - b.ts)) {
    if (e.value === UNKNOWN) start ??= e.ts
    else if (start !== null) {
      gaps.push({ kind: 'silence', from: start, to: e.ts, km: null })
      start = null
    }
  }
  if (start !== null) gaps.push({ kind: 'silence', from: start, to: null, km: null })
  return gaps.filter((g) => {
    const end = g.to ?? now
    return end - g.from >= minMs && g.from <= to && end >= from
  })
}

/**
 * Stretches between consecutive drives where the odometer moved UNRECORDED_KM or more,
 * overlapping [from, to]. Drives under MIN_DRIVE_M are GPS drift and are skipped, as in
 * parkedIntervals. Pass the last drive before `from` and the first after `to` too.
 */
export function odometerGaps(
  drives: readonly OdometerSpan[],
  from: number,
  to: number,
): RecordingGap[] {
  const real = drives
    .filter((d) => d.distanceM >= MIN_DRIVE_M)
    .toSorted((a, b) => a.startedAt - b.startedAt)
  const gaps: RecordingGap[] = []
  for (let i = 1; i < real.length; i++) {
    const prev = real[i - 1]
    const next = real[i]
    const km = missingKm(prev, next)
    if (km === null || prev.endedAt === null) continue
    if (prev.endedAt <= to && next.startedAt >= from) {
      gaps.push({ kind: 'odometer', from: prev.endedAt, to: next.startedAt, km })
    }
  }
  return gaps
}

/** Both kinds, oldest first. */
export function recordingGaps(input: {
  drives: readonly OdometerSpan[]
  power: readonly StateEvent[]
  from: number
  to: number
  now: number
}): RecordingGap[] {
  return [
    ...silenceGaps(input.power, input.from, input.to, input.now),
    ...odometerGaps(input.drives, input.from, input.to),
  ].sort((a, b) => a.from - b.from)
}

const hours = (ms: number) => Math.round((ms / HOUR_MS) * 10) / 10
const minute = (ms: number) => `${utcIso(ms).slice(0, 16).replace('T', ' ')} UTC`

/** One line per gap for tool text, or '' when there is none. */
export function describeGaps(gaps: readonly RecordingGap[], now: number): string {
  return gaps
    .map((g) => {
      if (g.kind === 'odometer') {
        return `Missing data: ${g.km} km driven without recording between ${minute(g.from)} and ${minute(g.to ?? now)}.`
      }
      if (g.to === null) {
        return `Missing data: no data from Rivian since ${minute(g.from)} (${hours(now - g.from)} h, ongoing). Drives and charging since then are not recorded; check recorder_status.`
      }
      return `Missing data: the recorder received nothing from ${minute(g.from)} to ${minute(g.to)} (${hours(g.to - g.from)} h). Drives and charging in that time are not recorded.`
    })
    .join('\n')
}

/** Gaps for structured output: UTC times, hours, km. */
export function gapsView(gaps: readonly RecordingGap[], now: number): GapView[] {
  return gaps.map((g) => ({
    kind: g.kind,
    from: utcIso(g.from),
    to: g.to === null ? null : utcIso(g.to),
    ongoing: g.to === null,
    hours: hours((g.to ?? now) - g.from),
    km: g.km,
  }))
}
