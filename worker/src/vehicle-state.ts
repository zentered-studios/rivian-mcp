// Live GPS from the legacy vehicleState subscription. Pure functions, no I/O.
// Rivian sends an update every 3-7 s; gnssLocation is null in most updates while parked
// (read-only probe, 2026-10-11). Its gnssError values equal parallax GNSS fields 6 and 8,
// so the values are SI: speed in m/s, altitude in m.
// The door lock fields work over HTTP and in the subscription (first lock row stored live,
// 2026-12-13). The recorder still falls back to the GPS-only query when the server rejects them.

import type { Point } from './drive.ts'

/** Door lock fields, each `{ timeStamp value }` with value `locked` or `unlocked`. */
export const DOORS = [
  'doorFrontLeftLocked',
  'doorFrontRightLocked',
  'doorRearLeftLocked',
  'doorRearRightLocked',
] as const
export type Door = (typeof DOORS)[number]

const GPS_FIELDS = [
  'gnssLocation { latitude longitude timeStamp isAuthorized }',
  'gnssSpeed { timeStamp value }',
  'gnssBearing { timeStamp value }',
  'gnssAltitude { timeStamp value }',
]

const subscription = (fields: string[]) => `subscription VehicleState($vehicleID: String!) {
  vehicleState(id: $vehicleID) {
${fields.map((f) => `    ${f}`).join('\n')}
  }
}`

/** GPS only. The fallback when the server rejects the lock fields. */
export const VEHICLE_STATE_SUBSCRIPTION = subscription(GPS_FIELDS)
/** GPS plus the four door locks. Only one VehicleState subscription per vehicle is reliable. */
export const VEHICLE_STATE_LOCK_SUBSCRIPTION = subscription([
  ...GPS_FIELDS,
  ...DOORS.map((d) => `${d} { timeStamp value }`),
])

/** Subscription ids for vehicleState are this prefix plus the vehicle id. */
export const STATE_ID_PREFIX = 'state:'

interface Timed {
  timeStamp: string
  value: number | null
}

export interface TimedText {
  timeStamp: string
  value: string | null
}

export interface VehicleStateData extends Partial<Record<Door, TimedText | null>> {
  gnssLocation?: {
    latitude: number | null
    longitude: number | null
    timeStamp: string
    isAuthorized?: boolean | null
  } | null
  gnssSpeed?: Timed | null
  gnssBearing?: Timed | null
  gnssAltitude?: Timed | null
}

/**
 * The GPS fix of one update, or null without a location. Speed, bearing and altitude are
 * kept only when they carry the location's timestamp, so a stale value never joins a new fix.
 */
export function pointFromVehicleState(data: VehicleStateData | null | undefined): Point | null {
  const loc = data?.gnssLocation
  if (!loc || loc.isAuthorized === false) return null
  if (typeof loc.latitude !== 'number' || typeof loc.longitude !== 'number') return null
  const ts = Date.parse(loc.timeStamp)
  if (!Number.isFinite(ts)) return null
  const at = (t: Timed | null | undefined) =>
    t && t.timeStamp === loc.timeStamp && typeof t.value === 'number' ? t.value : null
  const bearing = at(data.gnssBearing)
  return {
    ts,
    lat: loc.latitude,
    lon: loc.longitude,
    alt: at(data.gnssAltitude),
    speedMps: at(data.gnssSpeed),
    bearing: bearing === null ? null : ((bearing % 360) + 360) % 360,
  }
}

/** Error codes meaning the queried fields do not exist (Apollo validation). */
const MISSING_FIELD_CODES = ['GRAPHQL_VALIDATION_FAILED', 'BAD_USER_INPUT']

/**
 * What a vehicleState subscription error says about the lock fields. `missing`: the fields do
 * not exist. `limit`: SUBSCRIPTION_LIMIT_EXCEEDED, about the subscription, not the fields; the
 * code or the reason may carry it, so the whole error is searched. `transient`: anything else.
 */
export function classifyStateError(errors: unknown): 'missing' | 'limit' | 'transient' {
  if (JSON.stringify(errors ?? null).includes('SUBSCRIPTION_LIMIT_EXCEEDED')) return 'limit'
  const list = Array.isArray(errors) ? errors : [errors]
  const codes = list.map((e) => (e as { extensions?: { code?: unknown } } | null)?.extensions?.code)
  return codes.some((c) => typeof c === 'string' && MISSING_FIELD_CODES.includes(c))
    ? 'missing'
    : 'transient'
}
