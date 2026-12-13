// Lock and power changes for the state_events table. Pure functions, no I/O.
// vehicleState updates are partial: a door that did not change arrives as null, so the last
// known value per door is kept. Rivian replays old values on subscribe and on every reconnect,
// so a value only becomes a row when it differs from the last row and is newer than it.

import { DOORS, type Door, type VehicleStateData } from './vehicle-state.ts'

export type LockState = 'locked' | 'unlocked'
export type StateKind = 'lock' | 'power'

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

/** True when `next` is a change to store: a new value, newer than the last stored row. */
export function isNewEvent(last: StateEvent | null, next: StateEvent): boolean {
  return last === null || (next.value !== last.value && next.ts > last.ts)
}
