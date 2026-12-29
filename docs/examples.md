# Tool-call examples

Call these MCP tools through your connected AI app. The JSON blocks contain tool arguments. Replace `YOUR_DRIVE_ID` with an ID from `list_drives`.

## Live vehicle data (local and Cloudflare)

`rivian_get_vehicle_state` queries the first vehicle on the account. It has no vehicle-selector argument:

```json
{}
```

`rivian_get_vehicle_state` for selected properties:

```json
{ "properties": ["batteryLevel", "vehicleMileage"] }
```

Local sign-in uses `rivian_login` followed by `rivian_submit_otp`. The Cloudflare version signs in through the connector's browser flow instead; it does not expose login tools.

## Recorder views (Cloudflare only)

`show_status` takes no arguments. It reads live vehicle state and shows a dashboard: a drawing of the R1S, R1T or R2 with doors, closures, windows and tires, lock state, battery, range, charging, cabin, location, software update status and anything that needs attention:

```json
{}
```

`show_drive` with no arguments shows the latest recorded drive, including an in-progress drive:

```json
{}
```

`show_stats` accepts 1–365 days; `show_charging` accepts 1–90 days:

```json
{ "days": 30 }
```

Charging views infer sessions from rising state of charge. Energy is estimated from state of charge and pack capacity, not charger billing data. Live charging history is a separate Rivian query.

`list_drives` for a UTC date range:

```json
{ "since": "2026-10-01", "until": "2026-10-14", "limit": 20 }
```

Both dates are inclusive and filter the drive's start. The default minimum distance is 0.2 km; use `min_distance_km: 0` to inspect shorter recordings. Results are newest first, with at most 100 per call. Narrow the date range to find older drives.

`recorder_status` takes no arguments. Its first line reads `ok`, `STALE` or `signed out`:

```json
{}
```

## Parked energy (Cloudflare only)

`get_parked_energy` compares energy used parked locked against parked unlocked, at the place with the most parked hours over the last 30 days:

```json
{}
```

Another place and period:

```json
{ "since": "2026-11-01", "until": "2026-11-30", "lat": 40.054, "lon": -105.285 }
```

`lat` and `lon` go together. A rate needs 2 h covered by battery samples on each side. `+/-` is a range of about 95 % for the vehicle's charge estimate and its rounding. It does not cover pack capacity, temperature or wall losses. SoC jumps of 0.5 % or more while not charging are left out and listed.

## Lock and power changes (Cloudflare only)

`list_state_events` returns lock and power changes, newest first, 100 per page by default:

```json
{ "kind": "lock", "since": "2026-12-01" }
```

Omit `kind` for both. Pass `next_cursor` from the answer as `cursor` for the next page. `unknown` rows mark where the recorder lost track.

## Recorded topics (Cloudflare only)

`list_topics` lists the 75 topics with rows counted over the last 7 days. `prefix` narrows it:

```json
{ "prefix": "comfort" }
```

`get_topic_snapshot` returns the latest value of each topic at a moment, decoded. Omit `at` for now and `topics` for all 75:

```json
{
  "at": "2026-12-01T08:00:00Z",
  "topics": ["dynamics.tires.state", "dynamics.vehicle.range"]
}
```

`get_topic_history` returns one topic over time, newest first, 50 rows per page by default and at most 500:

```json
{
  "topic": "ota.deployment.state",
  "since": "2026-11-01",
  "order": "oldest",
  "limit": 100
}
```

Both topic readers accept `include_payload: true` for the raw upstream decode and the base64 protobuf. It also shows key credentials in full. See [what the recorder stores](data.md#sensitive-topics).

## Metrics (Cloudflare only)

`list_metrics` lists the 33 metrics with their latest value:

```json
{}
```

`get_metric_series` returns one metric over the last 7 days by default. `bucket` groups rows into UTC hours or days with count, min, max, avg and last:

```json
{ "metric": "range_km", "since": "2026-11-01", "bucket": "day" }
```

Every row of one tire:

```json
{ "metric": "tire_fl_bar", "since": "2026-12-10" }
```

Rows mark changes, not a fixed interval, so `avg` is not time-weighted. Pages hold up to 500 rows or buckets. Metric names are in [docs/data.md](data.md#metrics).

The topic, metric and state event tools take an optional `vehicle_id`, as `recorder_status` lists it. Omit it when the recorder knows one vehicle.

## Export a completed drive

`export_drive` defaults to the latest completed drive that is not GPS noise:

```json
{}
```

Request a particular drive as GPX:

```json
{ "id": "YOUR_DRIVE_ID", "format": "gpx", "max_points": 500 }
```

Export a date range as GeoJSON:

```json
{ "since": "2026-10-01", "until": "2026-10-14", "format": "geojson", "max_points": 200 }
```

Choose `id` or dates. If you supply both, `id` takes precedence. `max_points` accepts 2–2000 points per drive and defaults to 100.

Date ranges exclude unfinished drives and GPS noise by default. Use `include_noise: true` to include noise. Each range stops at 50 completed drives. A separate text block reports that limit, leaving the first content block as valid JSON or GPX. Narrow the dates to retrieve the rest.

For a compatible Roadbook connector, leave `format` at `roadbook`. Pass a single object as its `drive` argument, or the batch's `drives` array as its `drives` argument. The import is a separate call to Roadbook. See [the payload contract](roadbook.md).
