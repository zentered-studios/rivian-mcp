-- Curated metrics decoded from topic_samples (worker/src/metrics.ts), one row per metric per stored
-- topic row. Units are in the metric name. ts is the source row's ts, except for
-- parked_energy_distributions: its rows sit at the start of a 10-minute bucket and hold the
-- latest row of that bucket. A state (location, gear) has a label and no value.
CREATE TABLE metrics (
  vehicle_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  ts INTEGER NOT NULL, -- Unix epoch ms, the source row's ts
  value REAL,          -- numbers
  label TEXT,          -- states such as 'home'
  PRIMARY KEY (vehicle_id, metric, ts)
) WITHOUT ROWID;

-- Every metric, plus the charging values of charge_samples under metric names, with an ISO UTC
-- time. For D1 Studio and wrangler d1 execute. D1 allows at most 5 terms in a compound SELECT,
-- so the charging metrics come from one join with a VALUES list, not one term each.
CREATE VIEW metric_values AS
SELECT vehicle_id, metric, ts, strftime('%Y-%m-%dT%H:%M:%SZ', ts / 1000, 'unixepoch') AS at, value, label
FROM metrics
UNION ALL
SELECT vehicle_id, metric, ts, strftime('%Y-%m-%dT%H:%M:%SZ', ts / 1000, 'unixepoch'), value, label
FROM (
  SELECT c.vehicle_id, m.column1 AS metric, c.ts,
    CASE m.column1
      WHEN 'soc_pct' THEN json_extract(c.data, '$.socPct')
      WHEN 'pack_capacity_kwh' THEN json_extract(c.data, '$.packEnergyKwh')
      WHEN 'charge_session_kwh' THEN json_extract(c.data, '$.totalKwh')
      WHEN 'minutes_to_charge_limit' THEN
        COALESCE(json_extract(c.data, '$.timeToEndOfChargeMin'), json_extract(c.data, '$.timeToEndOfChargeS'))
    END AS value,
    CASE WHEN m.column1 = 'charging_state' THEN
      CASE json_extract(c.data, '$.displayStatus')
        WHEN 0 THEN 'charging state unspecified'
        WHEN 1 THEN 'charging ready'
        WHEN 2 THEN 'charging connecting'
        WHEN 3 THEN 'charging active'
        WHEN 4 THEN 'charging complete'
        WHEN 5 THEN 'charging scheduled'
        WHEN 6 THEN 'charging vehicle error'
        WHEN 7 THEN 'charging station error'
        WHEN 8 THEN 'charging user stopped'
        WHEN 9 THEN 'charging station stopped'
        WHEN 10 THEN 'charging payment error'
        WHEN 11 THEN 'charging cert error'
        WHEN 12 THEN 'charging tls error'
        WHEN 13 THEN 'charging error ac adapter used on dc'
        WHEN 14 THEN 'charging error dc adapter used on ac'
        WHEN 15 THEN 'charging error incompatible charger'
        WHEN 16 THEN 'charging sd compensation'
        WHEN 17 THEN 'waiting on charger'
        WHEN 18 THEN 'charger not ready or incompatible'
        WHEN 19 THEN 'charging vehicle stopped'
        WHEN 20 THEN 'charging payment error start rivian app'
        WHEN 21 THEN 'charging tls error unknown charger'
        WHEN 22 THEN 'charging tls error unexpected fail'
        WHEN 23 THEN 'charging tls error start rivian app'
        WHEN 24 THEN 'charging smart charging paused'
        WHEN 25 THEN 'charging smart charging active'
        ELSE 'unknown (' || json_extract(c.data, '$.displayStatus') || ')'
      END
    END AS label
  FROM (VALUES
    ('soc_pct', 'energy.high_voltage.battery_state'),
    ('pack_capacity_kwh', 'energy.high_voltage.battery_state'),
    ('charge_session_kwh', 'energy_edge_compute.graphs.charge_session_breakdown'),
    ('minutes_to_charge_limit', 'charging.session.time_estimation'),
    ('charging_state', 'charging.session.status')
  ) m
  JOIN charge_samples c ON c.rvm = m.column2
)
WHERE value IS NOT NULL OR label IS NOT NULL;

-- One row per vehicle, metric and UTC day. Rows mark stored changes, so avg is not time-weighted.
CREATE VIEW metric_daily AS
SELECT vehicle_id, metric, date(ts / 1000, 'unixepoch') AS day, COUNT(*) AS n,
  MIN(value) AS min, MAX(value) AS max, AVG(value) AS avg
FROM metric_values
WHERE value IS NOT NULL
GROUP BY vehicle_id, metric, day;
