// Decoders for Rivian Parallax messages: base64-encoded protobuf payloads.
// Field numbers follow bretterer/rivian-python-client (src/rivian/parallax/proto, read
// 2026-12-13). GNSS, power and odometer were confirmed live on a 2025 R1S (2026-10-09). The
// charging fields were checked against payloads the recorder stored in D1 (2026-12-13); the
// recorder keeps storing the raw payloads.

export const RVM_GNSS = 'dynamics.vehicle.gnss'
export const RVM_POWER = 'vehicle.power.state'
export const RVM_ODOMETER = 'dynamics.vehicle.odometer'
export const RVM_CHARGING_STATUS = 'charging.session.status'
export const RVM_CHARGING_TIME = 'charging.session.time_estimation'
export const RVM_BATTERY = 'energy.high_voltage.battery_state'
export const RVM_CHARGE_BREAKDOWN = 'energy_edge_compute.graphs.charge_session_breakdown'
export const CHARGING_RVMS = [
  RVM_CHARGING_STATUS,
  RVM_CHARGING_TIME,
  RVM_BATTERY,
  RVM_CHARGE_BREAKDOWN,
]
export const RVMS = [RVM_GNSS, RVM_POWER, RVM_ODOMETER, ...CHARGING_RVMS]

/**
 * One protobuf field. A varint above 2^53 loses precision as a number, so `big` carries its
 * exact value; negative int32 and int64 values are such varints (ten bytes, two's complement).
 */
export type Field = { field: number; wire: number; value: number | Uint8Array; big?: bigint }

/**
 * Reads the fields of one message. `complete` is false when the bytes end inside a field or
 * hold a wire type this reader does not know (3 and 4, the deprecated groups).
 */
export function readMessage(bytes: Uint8Array): { fields: Field[]; complete: boolean } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const fields: Field[] = []
  let i = 0
  let complete = true
  const varint = (): number => {
    let result = 0
    let scale = 1
    let byte: number
    do {
      if (i >= bytes.length) {
        complete = false
        return Number.NaN
      }
      byte = bytes[i++]
      result += (byte & 0x7f) * scale
      scale *= 128
    } while (byte & 0x80)
    return result
  }
  const exact = (start: number): bigint => {
    let result = 0n
    for (let j = i - 1; j >= start; j--) result = (result << 7n) | BigInt(bytes[j] & 0x7f)
    return result
  }
  while (i < bytes.length) {
    const tag = varint()
    if (!complete) break
    const field = Math.floor(tag / 8)
    const wire = tag & 7
    if (wire === 0) {
      const start = i
      const value = varint()
      if (!complete) break
      fields.push(
        value > Number.MAX_SAFE_INTEGER
          ? { field, wire, value, big: exact(start) }
          : { field, wire, value },
      )
    } else if (wire === 1 && i + 8 <= bytes.length) {
      fields.push({ field, wire, value: view.getFloat64(i, true) })
      i += 8
    } else if (wire === 5 && i + 4 <= bytes.length) {
      fields.push({ field, wire, value: view.getFloat32(i, true) })
      i += 4
    } else if (wire === 2) {
      const length = varint()
      if (!complete || i + length > bytes.length) {
        complete = false
        break
      }
      fields.push({ field, wire, value: bytes.subarray(i, i + length) })
      i += length
    } else {
      complete = false
      break
    }
  }
  return { fields, complete }
}

export function readFields(bytes: Uint8Array): Field[] {
  return readMessage(bytes).fields
}

export const fromBase64 = (payload: string): Uint8Array =>
  Uint8Array.from(atob(payload), (c) => c.charCodeAt(0))

export const numberField = (fields: Field[], field: number, wire: number): number | undefined => {
  const found = fields.find((f) => f.field === field && f.wire === wire)
  return typeof found?.value === 'number' ? found.value : undefined
}

export interface Gnss {
  lat: number
  lon: number
  alt: number | null
  speedMps: number | null
  bearing: number | null
}

/**
 * Fields 1-3 are doubles (lat, lon, altitude m); 4 is speed in m/s and 5 bearing, both floats.
 * Field 6 is the horizontal position error in m, not speed: it grows while parked without a fix.
 */
export function decodeGnss(payload: string): Gnss | null {
  if (!payload) return null
  const fields = readFields(fromBase64(payload))
  const lat = numberField(fields, 1, 1)
  const lon = numberField(fields, 2, 1)
  if (lat === undefined || lon === undefined) return null
  const bearing = numberField(fields, 5, 5)
  return {
    lat,
    lon,
    alt: numberField(fields, 3, 1) ?? null,
    speedMps: numberField(fields, 4, 5) ?? null,
    bearing: bearing === undefined ? null : ((bearing % 360) + 360) % 360,
  }
}

export type PowerState = 'sleep' | 'standby' | 'ready' | 'go'
// Upstream also names 5 vehicle_reset, 6 ota_update and 7 shutdown; those read as standby.
const POWER_STATES: Record<number, PowerState> = { 1: 'sleep', 2: 'standby', 3: 'ready', 4: 'go' }

export function decodePowerState(payload: string): PowerState | null {
  if (!payload) return null
  const value = numberField(readFields(fromBase64(payload)), 1, 0)
  return value === undefined ? null : (POWER_STATES[value] ?? 'standby')
}

/** Field 1 is the odometer in whole km. */
export function decodeOdometerKm(payload: string): number | null {
  if (!payload) return null
  return numberField(readFields(fromBase64(payload)), 1, 0) ?? null
}

export type ChargingData = Record<string, number>

/** Charging state (status field 2, breakdown field 13) while energy flows into the pack. */
export const CHARGING_ACTIVE = 3

const round = (n: number, digits: number) => Number(n.toFixed(digits))

/** Drops undefined values, so a missing field never appears as a key. */
function defined(data: Record<string, number | undefined>): ChargingData {
  return Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)) as ChargingData
}

/**
 * Decodes a charging RVM payload. Returns null for an unknown RVM or an empty payload.
 * - status: 1 connection state (1 disconnected, 2 connected), 2 charging state (the
 *   CHARGING_STATE enum: 3 active, 4 complete, 8 user stopped, 17 waiting on charger), 3 EVSE
 *   type (meaning unknown). The stored keys keep their old names, plugConnectionStatus and
 *   displayStatus.
 * - time estimation: 2 minutes to the charge limit. Field 1 is a validity enum, not a time.
 *   Rows stored before 2026-12-13 name it timeToEndOfChargeS but hold minutes too: field 7 of
 *   the session breakdown, minutes upstream, matched it in the same minute.
 * - battery state: nested message 1 with 1 SoC % and 2 pack capacity kWh (doubles). Field 2 is
 *   capacity, not stored energy: it reads about 139 kWh at any SoC in recorded data. The output
 *   key stays packEnergyKwh because stored D1 rows use it. Upstream defines no nested field 3,
 *   and none of 10,337 stored payloads had one; rangeKm is read in case a vehicle sends it.
 * - charge session breakdown: 1 total kWh and 9 power kW (floats), 13 charging state enum. Field
 *   10 is the range rate in km/h, not power. Power and totals persist after a charge stops, so
 *   readers count power only while chargingState is CHARGING_ACTIVE.
 */
export function decodeCharging(rvm: string, payload: string): ChargingData | null {
  if (!payload || !CHARGING_RVMS.includes(rvm)) return null
  const fields = readFields(fromBase64(payload))
  if (rvm === RVM_CHARGING_STATUS) {
    return defined({
      plugConnectionStatus: numberField(fields, 1, 0),
      displayStatus: numberField(fields, 2, 0),
      evseType: numberField(fields, 3, 0),
    })
  }
  if (rvm === RVM_CHARGING_TIME) {
    return defined({ timeToEndOfChargeMin: numberField(fields, 2, 0) })
  }
  if (rvm === RVM_BATTERY) {
    const nested = fields.find((f) => f.field === 1 && f.wire === 2)?.value
    if (!(nested instanceof Uint8Array)) return {}
    const inner = readFields(nested)
    const soc = numberField(inner, 1, 1)
    const capacity = numberField(inner, 2, 1)
    const range = numberField(inner, 3, 5)
    return defined({
      socPct: soc === undefined ? undefined : round(soc, 2),
      // Capacity under its stored key; see the doc comment above
      packEnergyKwh: capacity === undefined ? undefined : round(capacity, 2),
      rangeKm: range === undefined ? undefined : round(range, 1),
    })
  }
  const total = numberField(fields, 1, 5)
  const power = numberField(fields, 9, 5)
  return defined({
    totalKwh: total === undefined ? undefined : round(total, 3),
    powerKw: power === undefined ? undefined : round(power, 2),
    chargingState: numberField(fields, 13, 0),
  })
}
