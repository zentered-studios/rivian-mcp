// Lock and power changes for the state_events table. Pure functions, no I/O.
// vehicleState updates are partial: a door that did not change arrives as null, so the last
// known value per door is kept. Rivian replays old values on subscribe and on every reconnect,
// so a value only becomes a row when it differs from the last row and is newer than it.

import { DOORS, type Door, type VehicleStateData } from './vehicle-state.ts'

export type LockState = 'locked' | 'unlocked'
export type StateKind = 'lock' | 'power'
/** Event value for time the recorder does not know the state: outages, sign-outs, GPS only. */
export const UNKNOWN = 'unknown'
/**
 * Silence longer than this marks lock and power unknown from the last message, and makes
 * `recorder_status` report the feed as stale. Rivian closes every ~3 minutes and replays
 * current values on each subscribe, so a healthy recorder hears data at least every few minutes.
 */
export const SILENCE_MS = 10 * 60_000

export interface StateEvent {
  /** Unix epoch ms, from the vehicle. */
  ts: number
  value: string
}

export type DoorLocks = Partial<Record<Door, { value: LockState; ts: number }>>

/**
 * The doors after one update. Null and unknown values keep the door's last value, and a door
 * value older than the one already held is a replay and is dropped.
 */
export function mergeDoorLocks(
  doors: DoorLocks,
  data: VehicleStateData | null | undefined,
): DoorLocks {
  const next = { ...doors }
  for (const door of DOORS) {
    const field = data?.[door]
    if (field?.value !== 'locked' && field?.value !== 'unlocked') continue
    const ts = Date.parse(field.timeStamp)
    if (!Number.isFinite(ts)) continue
    const held = next[door]
    if (held && ts < held.ts) continue
    next[door] = { value: field.value, ts }
  }
  return next
}

/** True when an update carries a lock value for at least one door. */
export function hasDoorValue(data: VehicleStateData | null | undefined): boolean {
  return DOORS.some((d) => data?.[d]?.value === 'locked' || data?.[d]?.value === 'unlocked')
}

/**
 * The vehicle's lock state: `unlocked` when any door is unlocked, `locked` only when all four
 * doors are known and locked, else null. `ts` is the newest door timestamp, the time of the
 * door change that set this state.
 */
export function vehicleLock(doors: DoorLocks): { ts: number; value: LockState } | null {
  const known = DOORS.flatMap((d) => (doors[d] ? [doors[d]] : []))
  if (known.length === 0) return null
  const ts = Math.max(...known.map((d) => d.ts))
  if (known.some((d) => d.value === 'unlocked')) return { ts, value: 'unlocked' }
  return known.length === DOORS.length ? { ts, value: 'locked' } : null
}

/**
 * The row to write for `next`, or null. `unknown` marks time the recorder stopped knowing the
 * state: it needs a known value before it, and it always lands after that row. The first value
 * after a marker was true when it arrived, so it is stored at the later of its own timestamp
 * and `receivedAt`; its own timestamp is the last change and can be older than the marker.
 * Other values follow `isNewEvent`.
 */
export function eventToStore(
  last: StateEvent | null,
  next: StateEvent,
  receivedAt: number,
): StateEvent | null {
  if (next.value === UNKNOWN) {
    if (last === null || last.value === UNKNOWN) return null
    return { ts: Math.max(next.ts, last.ts + 1), value: UNKNOWN }
  }
  const ts = last?.value === UNKNOWN ? Math.max(next.ts, receivedAt, last.ts + 1) : next.ts
  const event = { ts, value: next.value }
  return isNewEvent(last, event) ? event : null
}

/** True when `next` is a change to store: a new value, newer than the last stored row. */
export function isNewEvent(last: StateEvent | null, next: StateEvent): boolean {
  return last === null || (next.value !== last.value && next.ts > last.ts)
}
