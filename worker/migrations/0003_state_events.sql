-- Lock and power state changes, one row per change. Rivian replays old values on every
-- reconnect, so the recorder writes a row only when the value differs from the latest row.
-- kind 'lock': value 'locked' (all four doors locked) or 'unlocked' (any door unlocked).
-- kind 'power': value 'sleep', 'standby', 'ready' or 'go'.
-- Both kinds: value 'unknown' marks where the recorder stopped knowing the state: the lock
-- query fell back to GPS only (lock), Rivian ended the session, or the feed was silent for
-- over 10 minutes (ts = last message). The next known value is stored at the later of its
-- own timestamp and its receipt, so it lands after the marker.
CREATE TABLE state_events (
  vehicle_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ts INTEGER NOT NULL, -- Unix epoch ms, from the vehicle or the recorder (see above)
  value TEXT NOT NULL,
  PRIMARY KEY (vehicle_id, kind, ts)
) WITHOUT ROWID;
