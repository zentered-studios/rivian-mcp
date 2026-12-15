# What the recorder stores

Everything the hosted recorder writes to your D1 database, and which tool reads it back. The local version stores nothing but its session.

The recorder holds two subscriptions per vehicle on Rivian's websocket: `vehicleState` for GPS and the four door locks, and `ParallaxMessages` for 75 vehicle topics. Rows are kept until you delete them. Timestamps are Unix epoch milliseconds, taken from the vehicle's message.

## Tables

| Table            | One row per                                              | Read by                                                                     |
| ---------------- | -------------------------------------------------------- | --------------------------------------------------------------------------- |
| `drives`         | Drive: start and end, odometer, distance, top speed      | `list_drives`, `get_drive`, `show_drive`, `show_stats`, `export_drive`      |
| `points`         | GPS point of a drive: position, altitude, speed, bearing | `get_drive`, `show_drive`, `export_drive`                                   |
| `charge_samples` | Change of one of the 4 charging topics, raw and decoded  | `show_charging`, `show_status`, `get_parked_energy`, metric and topic tools |
| `state_events`   | Lock or power change, or an `unknown` marker             | `list_state_events`, `get_parked_energy`, `recorder_status`, gap notes      |
| `topic_samples`  | Change of one of the other 71 topics, raw payload        | `list_topics`, `get_topic_snapshot`, `get_topic_history`                    |
| `metrics`        | Named number decoded from a `topic_samples` row          | `list_metrics`, `get_metric_series`, `show_status`, `show_charging`         |
| `geocodes`       | Place label for a coordinate rounded to about 100 m      | Drive tools, through `enrich.ts`                                            |

The views `metric_values` and `metric_daily` join the metrics with the charging values in `charge_samples`. See [Query the metrics](cloudflare.md#query-the-metrics).

### Lock and power

`state_events` holds two kinds of change:

- `lock`: `locked` when all four doors are locked, `unlocked` when any door is.
- `power`: `sleep`, `standby`, `ready` or `go`.

Both kinds use `unknown` where the recorder lost track: the lock query fell back to GPS only, Rivian ended the session, or no data arrived for over 10 minutes. The state stays unknown until the next row. Drive, stats and charging tools list these stretches as "Missing data" when they last an hour or longer.

### How often a topic is stored

A topic row is written only when its payload changes. Rivian replays values on every reconnect; those hit the primary key and add nothing. GPS and `vehicle.network.state` keep at most one row per 5 minutes, 17 busy topics one per minute, and `charging_graph_global` one per 10 minutes. Each topic stores at most 120 rows an hour per vehicle.

## Metrics

33 metrics decode the topics into plain numbers and states. The unit is in the name. `confirmed` means the value was checked against live payloads; `upstream` means the field name and unit come from the upstream protobuf definitions only.

| Metric                          | Unit  | Topic                                                    | Source    |
| ------------------------------- | ----- | -------------------------------------------------------- | --------- |
| `range_km`                      | km    | `dynamics.vehicle.range`                                 | confirmed |
| `efficiency_wh_per_km`          | Wh/km | `dynamics.vehicle.efficiency`                            | confirmed |
| `vehicle_mass_kg`               | kg    | `dynamics.vehicle.mass_estimate`                         | confirmed |
| `odometer_km`                   | km    | `dynamics.vehicle.odometer`                              | confirmed |
| `location`                      | label | `dynamics.vehicle.location` (home, work or elsewhere)    | confirmed |
| `gear`                          | label | `dynamics.vehicle.gear`                                  | confirmed |
| `tire_fl_bar`, `tire_fr_bar`    | bar   | `dynamics.tires.state`                                   | confirmed |
| `tire_rl_bar`, `tire_rr_bar`    | bar   | `dynamics.tires.state`                                   | confirmed |
| `cabin_c`                       | °C    | `comfort.cabin.cabin_temperatures`                       | confirmed |
| `cabin_setpoint_c`              | °C    | `comfort.cabin.cabin_temperatures`                       | confirmed |
| `outside_c`                     | °C    | `comfort.cabin.cabin_temperatures`                       | upstream  |
| `soc_pct`                       | %     | `energy.high_voltage.battery_state`                      | confirmed |
| `pack_capacity_kwh`             | kWh   | `energy.high_voltage.battery_state`                      | confirmed |
| `usable_capacity_kwh`           | kWh   | `energy.high_voltage.battery_characteristics`            | confirmed |
| `max_capacity_kwh`              | kWh   | `energy.high_voltage.battery_characteristics`            | upstream  |
| `charge_limit_pct`              | %     | `charging.session.soc_slider`                            | confirmed |
| `charging_power_kw`             | kW    | `charging.session.power`                                 | confirmed |
| `charging_state`                | label | `charging.session.status`                                | confirmed |
| `minutes_to_charge_limit`       | min   | `charging.session.time_estimation`                       | confirmed |
| `charge_session_kwh`            | kWh   | `energy_edge_compute.graphs.charge_session_breakdown`    | confirmed |
| `parked_24h_kwh`                | kWh   | `energy_edge_compute.graphs.parked_energy_distributions` | confirmed |
| `parked_24h_thermal_kwh`        | kWh   | same                                                     | confirmed |
| `parked_24h_outlets_kwh`        | kWh   | same                                                     | confirmed |
| `parked_24h_system_kwh`         | kWh   | same                                                     | confirmed |
| `parked_24h_gear_guard_kwh`     | kWh   | same                                                     | upstream  |
| `parked_session_kwh`            | kWh   | same                                                     | confirmed |
| `parked_session_thermal_kwh`    | kWh   | same                                                     | confirmed |
| `parked_session_outlets_kwh`    | kWh   | same                                                     | confirmed |
| `parked_session_system_kwh`     | kWh   | same                                                     | confirmed |
| `parked_session_gear_guard_kwh` | kWh   | same                                                     | upstream  |
| `parked_session_min`            | min   | same                                                     | upstream  |

The parked energy metrics are the vehicle's own count of energy used while parked, for the last 24 hours and the current park session, split by thermal, outlets, system and Gear Guard. They keep one row per 10 minutes. `soc_pct`, `pack_capacity_kwh`, `charging_state`, `minutes_to_charge_limit` and `charge_session_kwh` are read from `charge_samples` and have no rows in `metrics`.

## Topics

`list_topics` returns this list with row counts. `get_topic_snapshot` and `get_topic_history` decode the rows at read time: `confirmed` holds live-checked values, `fields` the upstream field names with units in the key. Treat `fields` as upstream meaning, not verified here. Ask for `include_payload` to get the raw protobuf as well.

### Driving

| Topic                            | What it carries                                      |
| -------------------------------- | ---------------------------------------------------- |
| `dynamics.vehicle.gnss`          | GPS position, altitude, speed and bearing            |
| `dynamics.vehicle.odometer`      | Total distance driven in km                          |
| `dynamics.vehicle.range`         | Remaining range, low-range threshold and cold impact |
| `dynamics.vehicle.efficiency`    | Energy use in Wh/km, with the last 10 values         |
| `dynamics.vehicle.mass_estimate` | Estimated mass in kg                                 |
| `dynamics.vehicle.gear`          | Current gear                                         |
| `dynamics.vehicle.drive_mode`    | Active drive mode and cold-weather limits            |
| `dynamics.vehicle.location`      | At home, at work or elsewhere                        |
| `dynamics.brakes.fluid_level`    | Whether the brake fluid is low                       |
| `dynamics.tires.state`           | Pressure, status and validity of each tire           |
| `vehicle.wheels.vehicle_wheels`  | Wheel sets, tire odometers and rotation reminders    |
| `vehicle.power.state`            | Power state: sleep, standby, ready or go             |

### Battery and charging

| Topic                                                    | What it carries                                                 |
| -------------------------------------------------------- | --------------------------------------------------------------- |
| `energy.high_voltage.battery_state`                      | State of charge, pack capacity and pack temperatures            |
| `energy.high_voltage.battery_characteristics`            | Chemistry, cell and module type, usable capacity                |
| `energy.low_voltage.battery_state`                       | 12 V battery health                                             |
| `charging.session.status`                                | Plug connection and charging state                              |
| `charging.session.time_estimation`                       | Minutes to the charge limit                                     |
| `charging.session.power`                                 | Live charging power in kW                                       |
| `charging.session.soc_slider`                            | Charge limit in percent                                         |
| `charging.session.trip_target`                           | The trip's target state of charge                               |
| `charging.session.notification`                          | Derate, fault and unexpected stop notices                       |
| `charging.session.remote_command`                        | Whether a remote charge start is available                      |
| `charging.energy.state`                                  | Charger connection, charging state and power                    |
| `charging.schedule.time_window`                          | Scheduled charging window and its limit                         |
| `charging.smart_charging.settings`                       | Ready-by times and clean energy setting                         |
| `charging.smart_charging.smart_charging_info`            | Smart charging status and resume time                           |
| `charging.smart_charging.weighted_charging_forecast`     | A smart charging forecast; upstream has no field meanings       |
| `energy_edge_compute.graphs.charge_session_breakdown`    | Live session totals: energy by use, power, time and range added |
| `energy_edge_compute.graphs.charging_graph_global`       | Session timeline in segments of SoC, power and time             |
| `energy_edge_compute.graphs.parked_energy_distributions` | Energy used parked by thermal, outlets, system and Gear Guard   |
| `energy_edge_compute.graphs.cold_weather_soc`            | The app's cold-weather range graph                              |

The first four are stored in `charge_samples`, the rest in `topic_samples`.

### Climate

| Topic                                        | What it carries                                  |
| -------------------------------------------- | ------------------------------------------------ |
| `comfort.cabin.cabin_temperatures`           | Cabin and outside temperature, driver set point  |
| `comfort.cabin.hvac_settings_status`         | Requested cabin temperature                      |
| `comfort.cabin.climate_hold_status`          | Climate hold state and end time                  |
| `comfort.cabin.climate_hold_setting`         | Configured climate hold duration                 |
| `comfort.cabin.cabin_preconditioning_status` | Preconditioning state                            |
| `comfort.cabin.defrost_defog_status`         | Windshield defrost state                         |
| `comfort.cabin.seat_conditioning_status`     | Seat and steering wheel heating and ventilation  |
| `comfort.cabin.cabin_ventilation_setting`    | Whether automatic ventilation is on              |
| `comfort.cabin.pet_mode_status`              | Pet mode state and cabin temperature status      |
| `comfort.user_modes.state`                   | Service, car wash, pet, camp and transport modes |
| `departure.schedule.schedule`                | Departure (preconditioning) schedules            |

### Body and security

| Topic                                                                | What it carries                                       |
| -------------------------------------------------------------------- | ----------------------------------------------------- |
| `body.closures.states`                                               | Open, closed and lock state of every door and closure |
| `body.locks.states`                                                  | Lock state of every lock                              |
| `body.windows.states`                                                | Window calibration state                              |
| `body.trailer.state`                                                 | Trailer attached and rear hitch status                |
| `body.wipers.fluid_level`                                            | Washer fluid level                                    |
| `security.alarm.state`                                               | Alarm sound status and disable notices                |
| `security.video_monitoring.state`                                    | Gear Guard video monitoring status                    |
| `security.access.immobilizer_state`                                  | Immobilizer authorization state                       |
| `security.access.passive_entry`                                      | Passive entry state; upstream has no field meanings   |
| `security.access.passive_entry_debug`                                | Why the last passive unlock failed                    |
| `security.access.vas_fault`                                          | Vehicle access system fault status                    |
| `security.access.btm`                                                | Hardware failure status of each Bluetooth module      |
| `vehicle_access.passive_entry.passive_entry`                         | Passive entry setting                                 |
| `vehicle_access.state.passive_entry`                                 | Digital key passive entry state                       |
| `user_passcodes.passcode_types.drive_auth`                           | Whether a passcode is needed to drive                 |
| `device_table.vas_keyper.devices`                                    | One phone key, key card or fob per message            |
| `gearguard_streaming.privacy.gearguard_streaming_in_vehicle_consent` | Gear Guard streaming consent                          |
| `gearguard_streaming.privacy.gearguard_streaming_daily_limit`        | Gear Guard streaming limit and reset time             |

### Software, navigation and the rest

| Topic                                                                        | What it carries                                    |
| ---------------------------------------------------------------------------- | -------------------------------------------------- |
| `ota.deployment.state`                                                       | Installed software version and update progress     |
| `ota.user_schedule.ota_config`                                               | Software install schedules                         |
| `ota.ota_state.vehicle_ota_state`                                            | The pending scheduled install                      |
| `navigation.navigation_service.trip_info`                                    | Planned navigation trip and its charging stops     |
| `navigation.navigation_service.trip_progress`                                | Live progress and arrival times on the active trip |
| `geofence.geofence_service.favoriteGeofences`                                | Saved places                                       |
| `vehicle.profiles.active_user`                                               | Active driver profile                              |
| `vehicle.network.state`                                                      | Wi-Fi and cellular link status, signal in dBm      |
| `vehicle.setting.network`                                                    | Older network snapshot with the same fields        |
| `parallax.wakeup.heartbeat`                                                  | Heartbeat sent when the vehicle wakes              |
| `secure_file_transfer.pet_snapshot.secure_file`                              | Probably a pet mode camera snapshot handle         |
| `holiday_celebration.car_costume.holiday_celebration_enabled`                | Whether the holiday feature is offered and on      |
| `holiday_celebration.car_costume.settings`                                   | Car costume sound, music and light settings        |
| `holiday_celebration.car_costume.state`                                      | Current car costume and start time                 |
| `holiday_celebration.mobile_vehicle_settings.halloween_celebration_settings` | Halloween settings from the app                    |

## Sensitive topics

Some topics hold data you may not want an AI app to see. The topic tools return them in full when asked:

- `geofence.geofence_service.favoriteGeofences`: saved place names and street addresses.
- `navigation.navigation_service.trip_info` and `trip_progress`: destinations and routes.
- `device_table.vas_keyper.devices`: every driver's keys, including credential material. Key bytes show as `<N bytes>` unless a call sets `include_payload`.
- `vehicle.network.state` and `vehicle.setting.network`: the Wi-Fi name and MAC addresses.
- `vehicle.profiles.active_user`: the driver profile.

The recorder never subscribes to command topics and sends nothing to the vehicle.
