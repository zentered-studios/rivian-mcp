-- Other Parallax topics, one row per change. ts is the vehicle's publish time, so a replay
-- on reconnect hits the primary key and adds no row. payload is the raw base64 protobuf
-- ('' is a valid empty message). data is decoded JSON for confirmed fields only, else NULL.
CREATE TABLE topic_samples (
  vehicle_id TEXT NOT NULL,
  rvm TEXT NOT NULL,
  ts INTEGER NOT NULL, -- Unix epoch ms, from the message
  payload TEXT NOT NULL,
  data TEXT,
  PRIMARY KEY (vehicle_id, rvm, ts)
) WITHOUT ROWID;
