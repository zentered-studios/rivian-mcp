// Other Parallax topics: the recorder stores each change raw in topic_samples. Pure, no I/O.
// Topic names come from bretterer/rivian-python-client (src/rivian/parallax, read 2026-12-13).
// Every topic here is a read topic; command topics are never subscribed. decodeTopic reads only
// fields checked against live payloads (2025 R1S, 2026-12-13).
//
// Left out on purpose: geofence.geofence_service.favoriteGeofences (place names and
// coordinates), security.access.immobilizer_state, navigation.* (routes and positions),
// device_table.vas_keyper.devices (key credentials), vehicle.network.state and
// vehicle.setting.network.

import { type Field, fromBase64, numberField, readFields } from './parallax.ts'

const MINUTE = 60_000

/** Recorded topics and the least time between two stored rows of one topic, by vehicle time. */
export const TOPICS: Record<string, { minMs: number }> = {
  'charging.session.power': { minMs: MINUTE },
  'charging.session.notification': { minMs: 0 },
  'charging.session.remote_command': { minMs: 0 },
  'charging.session.soc_slider': { minMs: 0 },
  'charging.session.trip_target': { minMs: 0 },
  'charging.energy.state': { minMs: MINUTE },
  'charging.schedule.time_window': { minMs: 0 },
  'charging.smart_charging.settings': { minMs: 0 },
  'charging.smart_charging.smart_charging_info': { minMs: 0 },
  'dynamics.vehicle.range': { minMs: MINUTE },
  'dynamics.vehicle.efficiency': { minMs: MINUTE },
  'dynamics.vehicle.mass_estimate': { minMs: MINUTE },
  'dynamics.vehicle.gear': { minMs: 0 },
  'dynamics.vehicle.drive_mode': { minMs: 0 },
  'dynamics.vehicle.location': { minMs: 0 },
  'dynamics.brakes.fluid_level': { minMs: 0 },
  'dynamics.tires.state': { minMs: MINUTE },
  'energy.low_voltage.battery_state': { minMs: 0 },
  'energy.high_voltage.battery_characteristics': { minMs: MINUTE },
  'energy_edge_compute.graphs.charging_graph_global': { minMs: 10 * MINUTE },
  'energy_edge_compute.graphs.parked_energy_distributions': { minMs: MINUTE },
  'energy_edge_compute.graphs.cold_weather_soc': { minMs: MINUTE },
  'comfort.cabin.cabin_temperatures': { minMs: MINUTE },
  'comfort.cabin.hvac_settings_status': { minMs: 0 },
  'comfort.cabin.climate_hold_status': { minMs: 0 },
  'comfort.cabin.climate_hold_setting': { minMs: 0 },
  'comfort.cabin.pet_mode_status': { minMs: 0 },
  'comfort.cabin.seat_conditioning_status': { minMs: 0 },
  'comfort.cabin.cabin_ventilation_setting': { minMs: 0 },
  'comfort.cabin.cabin_preconditioning_status': { minMs: 0 },
  'comfort.cabin.defrost_defog_status': { minMs: 0 },
  'comfort.user_modes.state': { minMs: 0 },
  'body.trailer.state': { minMs: 0 },
  'body.wipers.fluid_level': { minMs: 0 },
  'body.closures.states': { minMs: 0 },
  'body.locks.states': { minMs: 0 },
  'body.windows.states': { minMs: 0 },
  'vehicle.profiles.active_user': { minMs: 0 },
  'vehicle.wheels.vehicle_wheels': { minMs: MINUTE },
  'ota.deployment.state': { minMs: 0 },
  'ota.user_schedule.ota_config': { minMs: 0 },
  'ota.ota_state.vehicle_ota_state': { minMs: 0 },
  'departure.schedule.schedule': { minMs: 0 },
  'security.alarm.state': { minMs: 0 },
  'security.video_monitoring.state': { minMs: 0 },
  'parallax.wakeup.heartbeat': { minMs: MINUTE },
}

export const TOPIC_RVMS = Object.keys(TOPICS)

/**
 * Topics that hold personal data: the driver profile, departure times and the OTA schedule.
 * Tools must not return their raw payloads.
 */
export const PERSONAL_TOPICS = [
  'vehicle.profiles.active_user',
  'departure.schedule.schedule',
  'ota.user_schedule.ota_config',
]

/** Most rows stored per vehicle and topic in one hour. Further messages are dropped. */
export const MAX_ROWS_PER_HOUR = 120

/** Subscription ids for topics are this prefix, the rvm, a colon and the vehicle id. */
export const TOPIC_ID_PREFIX = 'px:'

export function topicId(rvm: string, vehicleId: string): string {
  return `${TOPIC_ID_PREFIX}${rvm}:${vehicleId}`
}

/** Splits at the first colon after the prefix: rvms hold no colon. */
export function parseTopicId(id: string): { rvm: string; vehicleId: string } | null {
  if (!id.startsWith(TOPIC_ID_PREFIX)) return null
  const rest = id.slice(TOPIC_ID_PREFIX.length)
  const colon = rest.indexOf(':')
  if (colon <= 0 || colon === rest.length - 1) return null
  return { rvm: rest.slice(0, colon), vehicleId: rest.slice(colon + 1) }
}

/** The last stored row of one vehicle and topic. */
export interface TopicSample {
  ts: number
  payload: string
}

/**
 * True when a message is a change worth a row. False for a replay (`ts` not newer), an
 * unchanged payload, or a change within `minMs` of the last row. Compares the raw base64.
 */
export function shouldStore(
  last: TopicSample | null | undefined,
  ts: number,
  payload: string,
  minMs: number,
): boolean {
  if (!last) return true
  if (ts <= last.ts || payload === last.payload) return false
  return ts - last.ts >= minMs
}

/** True once a held change may be stored: `minMs` passed since the last row, by `now`. */
export function pendingDue(
  last: TopicSample | null | undefined,
  now: number,
  minMs: number,
): boolean {
  return !last || now - last.ts >= minMs
}

const round = (n: number, digits: number) => Number(n.toFixed(digits))
const rounded = (n: number | undefined, digits: number) =>
  n === undefined ? undefined : round(n, digits)

const TIRES: Record<number, string> = { 1: 'flBar', 2: 'frBar', 3: 'rlBar', 4: 'rrBar' }

type Decoder = (fields: Field[]) => Record<string, number | undefined>

const DECODERS: Record<string, Decoder> = {
  'charging.session.power': (f) => ({ powerKw: rounded(numberField(f, 1, 5), 2) }),
  'dynamics.vehicle.range': (f) => ({ rangeKm: numberField(f, 1, 0) }),
  'dynamics.vehicle.efficiency': (f) => ({ whPerKm: numberField(f, 1, 0) }),
  'dynamics.vehicle.mass_estimate': (f) => ({ massKg: numberField(f, 1, 0) }),
  // Raw enum: 1 park.
  'dynamics.vehicle.gear': (f) => ({ gear: numberField(f, 1, 0) }),
  // Raw enum: 1 unknown, 2 home, 3 work.
  'dynamics.vehicle.location': (f) => ({ location: numberField(f, 1, 0) }),
  'comfort.cabin.cabin_temperatures': (f) => ({
    interiorC: rounded(numberField(f, 3, 5), 2),
    setpointC: rounded(numberField(f, 4, 5), 2),
  }),
  'charging.session.soc_slider': (f) => ({ chargeLimitPct: numberField(f, 1, 0) }),
  // Repeated nested field 2: 1 position, 3 pressure bar. Field 4 (validity) read 1 on fresh
  // data, which upstream calls invalid, so it is not decoded.
  'dynamics.tires.state': (f) =>
    Object.fromEntries(
      f.flatMap((tire) => {
        if (tire.field !== 2 || !(tire.value instanceof Uint8Array)) return []
        const inner = readFields(tire.value)
        const key = TIRES[numberField(inner, 1, 0) ?? 0]
        const bar = numberField(inner, 3, 1)
        return key && bar !== undefined ? [[key, round(bar, 2)]] : []
      }),
    ),
}

/**
 * The live-confirmed fields of a topic payload, or null for an undecoded topic, an empty
 * payload, a payload that does not parse, or one without any confirmed field.
 */
export function decodeTopic(rvm: string, payload: string): Record<string, number> | null {
  const decoder = DECODERS[rvm]
  if (!payload || !decoder) return null
  let decoded: Record<string, number | undefined>
  try {
    decoded = decoder(readFields(fromBase64(payload)))
  } catch {
    return null
  }
  const entries = Object.entries(decoded).filter(
    (entry): entry is [string, number] => entry[1] !== undefined,
  )
  return entries.length ? Object.fromEntries(entries) : null
}
