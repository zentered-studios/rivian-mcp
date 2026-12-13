-- Lock and power state changes, one row per change. Rivian replays old values on every
-- reconnect, so the recorder writes a row only when the value differs from the latest row.
-- kind 'lock': value 'locked' (all four doors locked) or 'unlocked' (any door unlocked).
-- kind 'power': value 'sleep', 'standby', 'ready' or 'go'.
CREATE TABLE state_events (
  vehicle_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ts INTEGER NOT NULL, -- Unix epoch ms, from the vehicle
  value TEXT NOT NULL,
  PRIMARY KEY (vehicle_id, kind, ts)
) WITHOUT ROWID;
