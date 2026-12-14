// Curated metrics: named numbers and states decoded from recorded Parallax topics, so D1 SQL and
// the tools read values without protobuf. Pure, no I/O.
//
// The raw payload in topic_samples stays the source of truth. The recorder writes one metrics row
// per metric for every stored topic row, at the row's ts, and the alarm backfills and repairs from
// topic_samples (recorder.ts). The units are in the metric name.
//
// parked_energy_distributions is bucketed: its `duration` counts up every minute, so each stored
// row would add 11 metric rows. Its metric rows sit at floor(row ts / 10 min) * 10 min and hold
// the latest row of that bucket, written with INSERT OR REPLACE both live and in the backfill, so
// the result does not depend on which path wrote it. Every other metric keeps the row's ts.
//
// Rule: a change to how a value is computed bumps METRICS_VERSION, which rebuilds every row from
// topic_samples. A renamed or removed metric also ships a migration with
// DELETE FROM metrics WHERE metric = '<old name>'.
//
// The four charging topics already store decoded JSON in charge_samples. They get no metric rows;
// the metric_values view and the metric tools read them from there (`from` below).

import {
  RVM_BATTERY,
  RVM_CHARGE_BREAKDOWN,
  RVM_CHARGING_STATUS,
  RVM_CHARGING_TIME,
  RVM_ODOMETER,
} from './parallax.ts'
import { decodeFields } from './topic-decode.ts'
import { enumLabel } from './topic-present.ts'

export const METRICS_VERSION = 1

/** Most metric rows the backfill writes per UTC day; it pauses until the next day after that. */
export const METRICS_DAILY_CAP = 30_000

/** Bucket of the bucketed topics: one metric row per 10 minutes. */
export const METRIC_BUCKET_MS = 10 * 60_000

const PARKED = 'energy_edge_compute.graphs.parked_energy_distributions'
const BUCKETED = new Set([PARKED])

/** Where the tools read a metric: the metrics table, or JSON in charge_samples. */
export type MetricFrom =
  | 'metrics'
  | {
      rvm: string
      /** JSON paths in charge_samples.data, the first non-null wins. */
      jsonPaths: string[]
      /** For a state: the enum whose labels name the stored number. */
      enumType?: string
    }

export interface MetricDef {
  metric: string
  /** Null for states. */
  unit: string | null
  topic: string
  description: string
  /** confirmed: checked against live payloads. upstream: the field name and unit from upstream only. */
  source: 'confirmed' | 'upstream'
  kind: 'number' | 'state'
  from: MetricFrom
}

export interface MetricRow {
  metric: string
  value: number | null
  label: string | null
}

const RANGE = 'dynamics.vehicle.range'
const POWER = 'charging.session.power'
const EFFICIENCY = 'dynamics.vehicle.efficiency'
const MASS = 'dynamics.vehicle.mass_estimate'
const TIRES = 'dynamics.tires.state'
const CABIN = 'comfort.cabin.cabin_temperatures'
const SLIDER = 'charging.session.soc_slider'
const CHARACTERISTICS = 'energy.high_voltage.battery_characteristics'
const LOCATION = 'dynamics.vehicle.location'
const GEAR = 'dynamics.vehicle.gear'
const CHARGING_STATE = 'rivian.parallax.charging.ChargingState'

const number = (
  metric: string,
  unit: string,
  topic: string,
  description: string,
  source: MetricDef['source'] = 'confirmed',
): MetricDef => ({ metric, unit, topic, description, source, kind: 'number', from: 'metrics' })

const parked = (
  window: '24h' | 'session',
  use: string,
  what: string,
  source: MetricDef['source'],
) =>
  number(
    `parked_${window}${use}_kwh`,
    'kWh',
    PARKED,
    `${what} used while parked, ${window === '24h' ? 'over the last 24 hours' : 'in the current or last park session'}, as the vehicle reports it.`,
    source,
  )

/** The metric catalog. Order is the order list_metrics shows. */
export const METRICS: MetricDef[] = [
  number('range_km', 'km', RANGE, 'Remaining range (distance to empty).'),
  number('charging_power_kw', 'kW', POWER, 'Live charging power, sent on change while charging.'),
  number(
    'efficiency_wh_per_km',
    'Wh/km',
    EFFICIENCY,
    'Rolling energy use the vehicle applies to the parked-energy ranges; not a per-drive figure.',
  ),
  number('vehicle_mass_kg', 'kg', MASS, 'Estimated vehicle mass.'),
  number('tire_fl_bar', 'bar', TIRES, 'Front left tire pressure.'),
  number('tire_fr_bar', 'bar', TIRES, 'Front right tire pressure.'),
  number('tire_rl_bar', 'bar', TIRES, 'Rear left tire pressure.'),
  number('tire_rr_bar', 'bar', TIRES, 'Rear right tire pressure.'),
  number('cabin_c', '°C', CABIN, 'Cabin temperature.'),
  number('cabin_setpoint_c', '°C', CABIN, 'Driver set point for the cabin.'),
  number('outside_c', '°C', CABIN, 'Outside temperature.', 'upstream'),
  number('charge_limit_pct', '%', SLIDER, 'Charge limit.'),
  number('usable_capacity_kwh', 'kWh', CHARACTERISTICS, 'Usable pack capacity.'),
  number('max_capacity_kwh', 'kWh', CHARACTERISTICS, 'Maximum pack capacity.', 'upstream'),
  number('odometer_km', 'km', RVM_ODOMETER, 'Odometer.'),
  {
    metric: 'location',
    unit: null,
    topic: LOCATION,
    description: 'Known place: home, work or unknown.',
    source: 'confirmed',
    kind: 'state',
    from: 'metrics',
  },
  {
    metric: 'gear',
    unit: null,
    topic: GEAR,
    description: 'Gear: park, reverse, neutral or drive.',
    source: 'confirmed',
    kind: 'state',
    from: 'metrics',
  },
  parked('24h', '', 'Energy', 'confirmed'),
  parked('24h', '_thermal', 'Energy for heating and cooling', 'confirmed'),
  parked('24h', '_outlets', 'Energy for the power outlets', 'confirmed'),
  parked('24h', '_system', 'Energy for the vehicle systems', 'confirmed'),
  parked('24h', '_gear_guard', 'Energy for Gear Guard', 'upstream'),
  parked('session', '', 'Energy', 'confirmed'),
  parked('session', '_thermal', 'Energy for heating and cooling', 'confirmed'),
  parked('session', '_outlets', 'Energy for the power outlets', 'confirmed'),
  parked('session', '_system', 'Energy for the vehicle systems', 'confirmed'),
  parked('session', '_gear_guard', 'Energy for Gear Guard', 'upstream'),
  number(
    'parked_session_min',
    'min',
    PARKED,
    'Length of the current or last park session.',
    'upstream',
  ),
  {
    metric: 'soc_pct',
    unit: '%',
    topic: RVM_BATTERY,
    description: 'State of charge.',
    source: 'confirmed',
    kind: 'number',
    from: { rvm: RVM_BATTERY, jsonPaths: ['$.socPct'] },
  },
  {
    metric: 'pack_capacity_kwh',
    unit: 'kWh',
    topic: RVM_BATTERY,
    description: 'Pack capacity from the battery state; about the same at any state of charge.',
    source: 'confirmed',
    kind: 'number',
    from: { rvm: RVM_BATTERY, jsonPaths: ['$.packEnergyKwh'] },
  },
  {
    metric: 'charge_session_kwh',
    unit: 'kWh',
    topic: RVM_CHARGE_BREAKDOWN,
    description: 'Energy added in the current or last charge session; kept after it ends.',
    source: 'confirmed',
    kind: 'number',
    from: { rvm: RVM_CHARGE_BREAKDOWN, jsonPaths: ['$.totalKwh'] },
  },
  {
    metric: 'minutes_to_charge_limit',
    unit: 'min',
    topic: RVM_CHARGING_TIME,
    description: 'Minutes to the charge limit while charging.',
    source: 'confirmed',
    kind: 'number',
    from: { rvm: RVM_CHARGING_TIME, jsonPaths: ['$.timeToEndOfChargeMin', '$.timeToEndOfChargeS'] },
  },
  {
    metric: 'charging_state',
    unit: null,
    topic: RVM_CHARGING_STATUS,
    description: 'Charging state, such as charging active or charging complete.',
    source: 'confirmed',
    kind: 'state',
    from: { rvm: RVM_CHARGING_STATUS, jsonPaths: ['$.displayStatus'], enumType: CHARGING_STATE },
  },
]

export const METRIC_NAMES = METRICS.map((m) => m.metric)

/** Topics whose rows produce metric rows. */
export const METRIC_TOPICS = [
  ...new Set(METRICS.filter((m) => m.from === 'metrics').map((m) => m.topic)),
]

export const metricDef = (metric: string) => METRICS.find((m) => m.metric === metric)

/** The ts of the metric rows for a topic row: the row ts, or the start of its bucket. */
export function metricTs(rvm: string, ts: number): number {
  return BUCKETED.has(rvm) ? Math.floor(ts / METRIC_BUCKET_MS) * METRIC_BUCKET_MS : ts
}

/** True for topics whose metric rows hold the latest row of a bucket. */
export const isBucketed = (rvm: string) => BUCKETED.has(rvm)

/** The label of a charging state number, as the metric_values view writes it. */
export const chargingStateLabel = (n: number) => enumLabel(CHARGING_STATE, n)

type Fields = Record<string, unknown>
type Extract = (f: Fields) => [string, number | string | undefined][]

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined
}
const corner: Record<string, string> = {
  TIRE_FRONT_LEFT: 'fl',
  TIRE_FRONT_RIGHT: 'fr',
  TIRE_REAR_LEFT: 'rl',
  TIRE_REAR_RIGHT: 'rr',
}

/**
 * One parked window. The topic sends full snapshots, so a field missing from a window that is
 * there is zero (protobuf leaves zeros out).
 */
const window = (name: '24h' | 'session', w: unknown): [string, number][] => {
  if (typeof w !== 'object' || w === null) return []
  const d = w as Fields
  const zero = (v: unknown) => num(v) ?? 0
  const rows: [string, number][] = [
    [`parked_${name}_kwh`, zero(d.total_energy)],
    [`parked_${name}_thermal_kwh`, zero(d.thermal_energy)],
    [`parked_${name}_outlets_kwh`, zero(d.outlets_energy)],
    [`parked_${name}_system_kwh`, zero(d.system_energy)],
    [`parked_${name}_gear_guard_kwh`, zero(d.gear_guard_energy)],
  ]
  if (name === 'session') rows.push(['parked_session_min', zero(d.duration)])
  return rows
}

const EXTRACTS: Record<string, Extract> = {
  [RANGE]: (f) => [['range_km', num(f.distance_to_empty)]],
  [POWER]: (f) => [['charging_power_kw', num(f.power)]],
  [EFFICIENCY]: (f) => [['efficiency_wh_per_km', num(f.efficiency)]],
  [MASS]: (f) => [['vehicle_mass_kg', num(f.mass)]],
  [TIRES]: (f) =>
    (Array.isArray(f.tire) ? (f.tire as Fields[]) : []).flatMap(
      (t): [string, number | undefined][] => {
        const c = corner[String(t.pos)]
        return c ? [[`tire_${c}_bar`, num(t.pressure)]] : []
      },
    ),
  [CABIN]: (f) => [
    ['cabin_c', num(f.interior_temperature)],
    ['cabin_setpoint_c', num(f.driver_set_point)],
    ['outside_c', num(f.exterior_temperature)],
  ],
  [SLIDER]: (f) => [['charge_limit_pct', num(f.soc_limit)]],
  [CHARACTERISTICS]: (f) => [
    ['usable_capacity_kwh', num(f.user_total_kwh)],
    ['max_capacity_kwh', num(f.user_max_kwh)],
  ],
  [RVM_ODOMETER]: (f) => [['odometer_km', num(f.distance)]],
  [LOCATION]: (f) => [
    ['location', state('rivian.parallax.dynamics.KnownLocationValue', f.location)],
  ],
  [GEAR]: (f) => [['gear', state('rivian.parallax.dynamics.GearValue', f.gear)]],
  [PARKED]: (f) => [...window('24h', f.last_24_hours), ...window('session', f.last_park_session)],
}

function state(type: string, v: unknown): string | undefined {
  return typeof v === 'string' || typeof v === 'number' ? enumLabel(type, v) : undefined
}

const round = (n: number) => Number(n.toFixed(3))

/**
 * The metric rows of one stored topic row, or [] for a topic without metrics, an empty payload
 * or one that does not decode. Non-finite numbers are dropped. Never throws.
 */
export function topicMetrics(rvm: string, payload: string): MetricRow[] {
  const extract = EXTRACTS[rvm]
  if (!extract) return []
  try {
    const fields = decodeFields(rvm, payload)
    if (!fields) return []
    return extract(fields).flatMap(([metric, v]): MetricRow[] => {
      if (typeof v === 'string') return [{ metric, value: null, label: v }]
      return v === undefined || !Number.isFinite(v)
        ? []
        : [{ metric, value: round(v), label: null }]
    })
  } catch {
    return []
  }
}
