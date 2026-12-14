// SQL for the MCP tools and Apps views. Kept apart so tests can run it on node:sqlite.
// Bucket sizes are cast to INTEGER: a bound JS number can arrive as REAL, and `ts / REAL`
// would put every row in its own group.

import type { TopicTable } from './topics.ts'

/** Binds: from, min drive meters, bucket ms. One point per bucket and drive. */
export const STATS_POINTS_SQL = `SELECT drive_id, MIN(ts) AS ts, lat, lon, alt FROM points
WHERE drive_id IN (SELECT id FROM drives WHERE started_at >= ?1 AND distance_m >= ?2)
GROUP BY drive_id, ts / CAST(?3 AS INTEGER) ORDER BY drive_id, ts`

/**
 * Binds: from, to, bucket ms. One point per bucket for every drive that started in the range,
 * whatever its distance. The drive list reads altitude through this.
 */
export const RANGE_POINTS_SQL = `SELECT drive_id, MIN(ts) AS ts, alt FROM points
WHERE drive_id IN (SELECT id FROM drives WHERE started_at BETWEEN ?1 AND ?2)
GROUP BY drive_id, ts / CAST(?3 AS INTEGER) ORDER BY drive_id, ts`

/**
 * Binds: rvm, from, lookback ms, open-drive span ms, lookahead ms, to. Battery samples near
 * drives that started between `from` and `to`. Drive-led, so each drive is one range lookup
 * on (vehicle_id, ts).
 */
export const DRIVE_WINDOW_SAMPLES_SQL = `SELECT DISTINCT c.vehicle_id, c.ts, c.data
FROM drives d CROSS JOIN charge_samples c ON c.vehicle_id = d.vehicle_id AND c.rvm = ?1
  AND c.ts BETWEEN d.started_at - ?3 AND COALESCE(d.ended_at, d.started_at + ?4) + ?5
WHERE d.started_at BETWEEN ?2 AND ?6
ORDER BY c.ts`

/**
 * Binds: rvm, from, bucket ms. The last pack capacity reading of each bucket, per vehicle.
 * The stored JSON key packEnergyKwh holds capacity, not stored energy.
 */
export const DAILY_CAPACITY_SQL = `SELECT vehicle_id, MAX(ts) AS ts, json_extract(data, '$.packEnergyKwh') AS kwh
FROM charge_samples
WHERE rvm = ?1 AND ts >= ?2 AND json_extract(data, '$.packEnergyKwh') IS NOT NULL
GROUP BY vehicle_id, ts / CAST(?3 AS INTEGER) ORDER BY vehicle_id, ts`

/** Binds: vehicle, from, to. State events in the range plus the latest of each kind before it. */
export const STATE_EVENTS_SQL = `SELECT kind, ts, value FROM state_events
WHERE vehicle_id = ?1 AND ts BETWEEN ?2 AND ?3
UNION ALL
SELECT kind, MAX(ts) AS ts, value FROM state_events
WHERE vehicle_id = ?1 AND ts < ?2 GROUP BY kind
ORDER BY ts`

/**
 * Binds: vehicle, from, to, min drive meters. Drives that overlap the range, plus the last one
 * that ended before it and the first one that starts after it. Those two give the first
 * parked place and the odometer on both sides of the edge stretches.
 */
export const PARKED_DRIVES_SQL = `SELECT started_at, ended_at, start_lat, start_lon, end_lat, end_lon, distance_m,
  start_odometer_km, end_odometer_km
FROM drives
WHERE vehicle_id = ?1 AND distance_m >= ?4 AND started_at < ?3 AND (ended_at IS NULL OR ended_at > ?2)
UNION ALL
SELECT * FROM (SELECT started_at, ended_at, start_lat, start_lon, end_lat, end_lon, distance_m,
    start_odometer_km, end_odometer_km
  FROM drives WHERE vehicle_id = ?1 AND distance_m >= ?4 AND ended_at <= ?2
  ORDER BY ended_at DESC LIMIT 1)
UNION ALL
SELECT * FROM (SELECT started_at, ended_at, start_lat, start_lon, end_lat, end_lon, distance_m,
    start_odometer_km, end_odometer_km
  FROM drives WHERE vehicle_id = ?1 AND distance_m >= ?4 AND started_at >= ?3
  ORDER BY started_at LIMIT 1)
ORDER BY started_at`

/** Binds: vehicle, rvm, from, to. Charge breakdown counter, power and state, oldest first. */
export const BREAKDOWN_SQL = `SELECT ts, json_extract(data, '$.totalKwh') AS total_kwh,
  json_extract(data, '$.powerKw') AS power_kw, json_extract(data, '$.chargingState') AS charging_state
FROM charge_samples WHERE vehicle_id = ?1 AND rvm = ?2 AND ts BETWEEN ?3 AND ?4
ORDER BY ts`

/**
 * Binds: vehicle, JSON array of rvms, from, to. One row per rvm: rows in [from, to], the first
 * row ever, and the latest row at or before `to` with its payload (null when there is none).
 * `table` comes from tableFor, never from input.
 */
export const topicCatalogSql = (table: TopicTable) => `SELECT j.value AS rvm,
  (SELECT COUNT(*) FROM ${table} t WHERE t.vehicle_id = ?1 AND t.rvm = j.value AND t.ts BETWEEN ?3 AND ?4) AS n,
  (SELECT MIN(ts) FROM ${table} t WHERE t.vehicle_id = ?1 AND t.rvm = j.value) AS first_ts,
  l.ts AS last_ts, l.payload
FROM json_each(?2) j LEFT JOIN ${table} l ON l.vehicle_id = ?1 AND l.rvm = j.value
  AND l.ts = (SELECT MAX(ts) FROM ${table} t WHERE t.vehicle_id = ?1 AND t.rvm = j.value AND t.ts <= ?4)`

/** Binds: vehicle, rvm, from, to, limit. Rows of one topic in [from, to]. */
export const topicHistorySql = (table: TopicTable, order: 'newest' | 'oldest') =>
  `SELECT ts, payload FROM ${table} WHERE vehicle_id = ?1 AND rvm = ?2 AND ts BETWEEN ?3 AND ?4
ORDER BY ts ${order === 'newest' ? 'DESC' : 'ASC'} LIMIT ?5`

/**
 * Binds: vehicle, from, to, limit, kind (only when `withKind`). Lock and power rows, newest
 * first. A lock and a power row can share a ts; kind orders them.
 */
export const stateEventsPageSql = (withKind: boolean) =>
  `SELECT kind, ts, value FROM state_events WHERE vehicle_id = ?1 AND ts BETWEEN ?2 AND ?3${withKind ? ' AND kind = ?5' : ''}
ORDER BY ts DESC, kind LIMIT ?4`

/** A metric's rows: the metrics table, or a JSON value in charge_samples. From the catalog. */
export type MetricSourceSpec = 'metrics' | { jsonPaths: string[] }

/** The SQL value of a charging metric: the first non-null JSON path. Paths come from code. */
function jsonValue(paths: string[]): string {
  for (const p of paths) {
    if (!/^\$\.[A-Za-z]+$/.test(p)) throw new Error(`Bad metric JSON path: ${p}`)
  }
  const parts = paths.map((p) => `json_extract(data, '${p}')`)
  return parts.length === 1 ? parts[0] : `COALESCE(${parts.join(', ')})`
}

/**
 * Binds: vehicle, metric name (metrics table) or rvm (charge_samples), from, to. The rows of one
 * metric in [from, to] as (ts, value, label).
 */
export function metricSourceSql(spec: MetricSourceSpec): string {
  if (spec === 'metrics') {
    return 'SELECT ts, value, label FROM metrics WHERE vehicle_id = ?1 AND metric = ?2 AND ts BETWEEN ?3 AND ?4'
  }
  const value = jsonValue(spec.jsonPaths)
  return `SELECT ts, ${value} AS value, NULL AS label FROM charge_samples
WHERE vehicle_id = ?1 AND rvm = ?2 AND ts BETWEEN ?3 AND ?4 AND ${value} IS NOT NULL`
}

/** Binds: as metricSourceSql, then limit. Rows oldest first. */
export const metricRowsSql = (spec: MetricSourceSpec) =>
  `${metricSourceSql(spec)} ORDER BY ts LIMIT ?5`

/**
 * Binds: as metricSourceSql, then bucket ms, limit. One row per bucket, oldest first: the bucket
 * start, count, min, max and avg of the values, and the value and label of its last row.
 */
export const metricBucketsSql = (spec: MetricSourceSpec) => `WITH src AS (${metricSourceSql(spec)}),
g AS (SELECT ts / CAST(?5 AS INTEGER) AS b, COUNT(*) AS n, MIN(value) AS min, MAX(value) AS max,
  AVG(value) AS avg, MAX(ts) AS last_ts FROM src GROUP BY b ORDER BY b LIMIT ?6)
SELECT g.b * CAST(?5 AS INTEGER) AS from_ts, g.n, g.min, g.max, g.avg, s.value AS last, s.label AS last_label
FROM g JOIN src s ON s.ts = g.last_ts ORDER BY g.b`

/**
 * Binds: vehicle, JSON array of metric names. Per metric in the metrics table: its first ts and
 * its latest row. Primary key lookups only.
 */
export const METRIC_BOUNDS_SQL = `SELECT j.value AS metric,
  (SELECT MIN(ts) FROM metrics WHERE vehicle_id = ?1 AND metric = j.value) AS first_ts,
  l.ts AS last_ts, l.value, l.label
FROM json_each(?2) j LEFT JOIN metrics l ON l.vehicle_id = ?1 AND l.metric = j.value
  AND l.ts = (SELECT MAX(ts) FROM metrics WHERE vehicle_id = ?1 AND metric = j.value)`

/** Binds: vehicle, rvm. A charging metric's first ts and its latest row, by the rvm index. */
export function chargeMetricBoundsSql(jsonPaths: string[]): string {
  const value = jsonValue(jsonPaths)
  const rows = `FROM charge_samples WHERE vehicle_id = ?1 AND rvm = ?2 AND ${value} IS NOT NULL`
  return `SELECT (SELECT ts ${rows} ORDER BY ts LIMIT 1) AS first_ts,
  (SELECT ts ${rows} ORDER BY ts DESC LIMIT 1) AS last_ts,
  (SELECT ${value} ${rows} ORDER BY ts DESC LIMIT 1) AS value, NULL AS label`
}

/** Binds: vehicle, JSON array of metric names. The latest row of each metric that has one. */
export const LATEST_METRICS_SQL = `SELECT m.metric, m.ts, m.value, m.label FROM json_each(?2) j
JOIN metrics m ON m.vehicle_id = ?1 AND m.metric = j.value
  AND m.ts = (SELECT MAX(ts) FROM metrics WHERE vehicle_id = ?1 AND metric = j.value)`

/**
 * Binds: vehicle. The latest charging_power_kw row at or after the last charging.session.status
 * row that is not CHARGING_ACTIVE (3), so only power from the charge in progress counts.
 * charging.session.power sends on change only: a charge that resumes at the same kW sends none.
 */
export const SESSION_POWER_SQL = `SELECT ts, value FROM metrics
WHERE vehicle_id = ?1 AND metric = 'charging_power_kw'
  AND ts >= COALESCE((SELECT MAX(ts) FROM charge_samples WHERE vehicle_id = ?1
    AND rvm = 'charging.session.status' AND json_extract(data, '$.displayStatus') <> 3), 0)
ORDER BY ts DESC LIMIT 1`

/** Binds: vehicle, from. charging_power_kw rows from that time on, oldest first. */
export const CHARGING_POWER_SQL = `SELECT ts, value FROM metrics
WHERE vehicle_id = ?1 AND metric = 'charging_power_kw' AND ts >= ?2 AND value IS NOT NULL
ORDER BY ts`
