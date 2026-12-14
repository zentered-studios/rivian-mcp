-- get_topic_snapshot and get_topic_history read one charging topic of one vehicle by time.
-- The primary key (vehicle_id, ts, rvm) cannot serve that; this index can.
CREATE INDEX idx_charge_samples_rvm ON charge_samples (vehicle_id, rvm, ts);
