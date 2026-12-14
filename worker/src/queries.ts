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
