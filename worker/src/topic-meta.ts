// Readable names for the recorded Parallax topics. Pure, curated by hand on top of the generated
// topic-schemas.ts. Titles come from the docstrings of bretterer/rivian-python-client
// (src/rivian/parallax, read 2026-12-13) and the comments in worker/proto. Upstream meaning,
// not verified here unless a note says so.

/** Units a field can carry. The key of a presented field ends with the suffix. */
export type Unit =
  | 'km'
  | 'm'
  | 'mps'
  | 'kmh'
  | 'deg'
  | 'kg'
  | 'bar'
  | 'c'
  | 'pct'
  | 'kwh'
  | 'kw'
  | 'wh_per_km'
  | 'min'
  | 's'
  | 'dbm'
  | 'fraction'

export const UNIT_SUFFIX: Record<Unit, string> = {
  km: '_km',
  m: '_m',
  mps: '_mps',
  kmh: '_kmh',
  deg: '_deg',
  kg: '_kg',
  bar: '_bar',
  c: '_c',
  pct: '_pct',
  kwh: '_kwh',
  kw: '_kw',
  wh_per_km: '_wh_per_km',
  min: '_min',
  s: '_s',
  dbm: '_dbm',
  fraction: '_fraction',
}

export interface FieldMeta {
  unit?: Unit
  /**
   * How a number is a time: epoch milliseconds or seconds, shown as ISO UTC. `raw` keeps the
   * number, for a field whose epoch differs by vehicle.
   */
  as?: 'epoch_ms' | 'epoch_s' | 'raw'
  /** Shown in `field_notes`. Wins over the generic unknown note. */
  note?: string
  /** Upstream has no meaning for this field. */
  unknown?: true
}

/** One plain sentence per recorded topic. */
export const TOPIC_TITLES: Record<string, string> = {
  'body.closures.states': 'Open, closed and lock state of every door, window and closure.',
  'body.locks.states': 'Lock state of every lock.',
  'body.trailer.state': 'Whether a trailer is attached, and the rear hitch status.',
  'body.windows.states': 'Window calibration state.',
  'body.wipers.fluid_level': 'Washer fluid level.',
  'charging.energy.state':
    'Charger connection, charging state and power. Partial updates; the states can lag.',
  'charging.schedule.time_window': 'The scheduled charging window and its current limit.',
  'charging.session.notification': 'Charging derate, fault and unexpected stop notices.',
  'charging.session.power': 'Live charging power in kW; sent on change, empty when not charging.',
  'charging.session.remote_command': 'Whether a remote charge start (charge now) is available.',
  'charging.session.soc_slider': 'The charge limit in percent.',
  'charging.session.status': 'Plug connection and charging state.',
  'charging.session.time_estimation': 'Minutes to the charge limit.',
  'charging.session.trip_target': "The trip's target state of charge.",
  'charging.smart_charging.settings': 'Smart charging ready-by times and clean energy setting.',
  'charging.smart_charging.smart_charging_info': 'Smart charging status and resume time.',
  'charging.smart_charging.weighted_charging_forecast':
    'A smart charging forecast; upstream has no field meanings.',
  'comfort.cabin.cabin_preconditioning_status': 'Cabin preconditioning state.',
  'comfort.cabin.cabin_temperatures': 'Cabin and outside temperatures and the driver set point.',
  'comfort.cabin.cabin_ventilation_setting': 'Whether automatic cabin ventilation is on.',
  'comfort.cabin.climate_hold_setting': 'The configured climate hold duration.',
  'comfort.cabin.climate_hold_status': 'Climate hold state and its end time.',
  'comfort.cabin.defrost_defog_status': 'Windshield defrost state.',
  'comfort.cabin.hvac_settings_status': 'The requested cabin temperature.',
  'comfort.cabin.pet_mode_status': 'Pet mode state and cabin temperature status.',
  'comfort.cabin.seat_conditioning_status': 'Seat and steering wheel heating and ventilation.',
  'comfort.user_modes.state': 'Service, car wash, pet, camp and transport modes.',
  'departure.schedule.schedule': 'Departure (preconditioning) schedules.',
  'device_table.vas_keyper.devices':
    'One phone key, key card or fob per message, for every driver on the vehicle.',
  'dynamics.brakes.fluid_level': 'Whether the brake fluid is low.',
  'dynamics.tires.state': 'Pressure, status and validity of each tire.',
  'dynamics.vehicle.drive_mode': 'The active drive mode and cold-weather limits.',
  'dynamics.vehicle.efficiency':
    'Energy use in Wh/km, as used for the parked-energy ranges, with a history of 10 values.',
  'dynamics.vehicle.gear': 'The current gear.',
  'dynamics.vehicle.gnss': 'GPS position, altitude, speed and bearing.',
  'dynamics.vehicle.location': 'Whether the vehicle is at home, at work or elsewhere.',
  'dynamics.vehicle.mass_estimate': "The vehicle's estimated mass in kg.",
  'dynamics.vehicle.odometer': 'Total distance driven in km.',
  'dynamics.vehicle.range': 'Remaining range in km, the low-range threshold and cold impact.',
  'energy.high_voltage.battery_characteristics':
    'Pack hardware: chemistry, cell and module type, and usable capacity.',
  'energy.high_voltage.battery_state': 'State of charge, pack capacity and pack temperatures.',
  'energy.low_voltage.battery_state': '12 V battery health.',
  'energy_edge_compute.graphs.charge_session_breakdown':
    'Live charge session totals: energy by use, power, time and range added.',
  'energy_edge_compute.graphs.charging_graph_global':
    'The charge session timeline in segments of SoC, power and time.',
  'energy_edge_compute.graphs.cold_weather_soc': "The app's cold-weather range graph.",
  'energy_edge_compute.graphs.parked_energy_distributions':
    'Energy used while parked, by thermal, outlets, system and Gear Guard, for the last 24 h, 8 h and park session.',
  'gearguard_streaming.privacy.gearguard_streaming_daily_limit':
    'Gear Guard streaming daily limit and reset time.',
  'gearguard_streaming.privacy.gearguard_streaming_in_vehicle_consent':
    'Gear Guard streaming consent in the vehicle.',
  'geofence.geofence_service.favoriteGeofences': 'Saved places.',
  'holiday_celebration.car_costume.holiday_celebration_enabled':
    'Whether the holiday celebration feature is offered and switched on.',
  'holiday_celebration.car_costume.settings': 'Car costume sound, music and light settings.',
  'holiday_celebration.car_costume.state': 'The current car costume and its start time.',
  'holiday_celebration.mobile_vehicle_settings.halloween_celebration_settings':
    'Halloween celebration settings from the app.',
  'navigation.navigation_service.trip_info': 'The planned navigation trip and its charging stops.',
  'navigation.navigation_service.trip_progress':
    'Live progress and arrival times on the active trip.',
  'ota.deployment.state': 'Installed software version and update progress.',
  'ota.ota_state.vehicle_ota_state': 'The pending scheduled software install.',
  'ota.user_schedule.ota_config': 'Software install schedules.',
  'parallax.wakeup.heartbeat': 'A heartbeat the vehicle sends when it wakes.',
  'secure_file_transfer.pet_snapshot.secure_file':
    'Probably a pet mode camera snapshot handle; upstream has no field meanings.',
  'security.access.btm': 'Hardware failure status of each Bluetooth module.',
  'security.access.immobilizer_state': 'Immobilizer authorization state.',
  'security.access.passive_entry': 'Passive entry state; upstream has no field meanings.',
  'security.access.passive_entry_debug': 'Why the last passive unlock failed.',
  'security.access.vas_fault': 'Vehicle access system fault status.',
  'security.alarm.state': 'Alarm sound status and disable notices.',
  'security.video_monitoring.state': 'Gear Guard video monitoring status.',
  'user_passcodes.passcode_types.drive_auth': 'Whether a passcode is needed to drive.',
  'vehicle.network.state': 'Wi-Fi and cellular link status and signal in dBm.',
  'vehicle.power.state': 'Vehicle power state: sleep, standby, ready or go.',
  'vehicle.profiles.active_user': 'The active driver profile.',
  'vehicle.setting.network':
    'An older network snapshot with the same fields as vehicle.network.state.',
  'vehicle.wheels.vehicle_wheels': 'Wheel sets, tire odometers and rotation reminders.',
  'vehicle_access.passive_entry.passive_entry': 'The passive entry setting.',
  'vehicle_access.state.passive_entry': 'Digital key passive entry state.',
}

const P = 'rivian.parallax.'

/**
 * Units, time encodings and notes, keyed `<message full name>.<field name>`. Covers every field
 * whose proto comment names a unit or an epoch.
 */
export const FIELD_META: Record<string, FieldMeta> = {
  [`${P}charging.EnergyState.power`]: { unit: 'kw' },
  [`${P}charging.ScheduleTimeWindow.Window.start_time`]: {
    unit: 'min',
    note: 'Minutes after local midnight',
  },
  [`${P}charging.ScheduleTimeWindow.Window.end_time`]: {
    unit: 'min',
    note: 'Minutes after local midnight',
  },
  [`${P}charging.ScheduleTimeWindow.Window.duration`]: { unit: 'min' },
  [`${P}charging.SessionPower.power`]: { unit: 'kw' },
  [`${P}charging.SocSlider.soc_limit`]: { unit: 'pct' },
  [`${P}charging.TimeEstimation.estimated_time_remaining`]: { unit: 'min' },
  [`${P}charging.TripTarget.soc_limit`]: { unit: 'pct', note: '65535 means not set' },
  [`${P}comfort.CabinTemperatures.exterior_temperature`]: { unit: 'c' },
  [`${P}comfort.CabinTemperatures.interior_temperature`]: { unit: 'c' },
  [`${P}comfort.CabinTemperatures.ZoneTemperature.temperature`]: { unit: 'c' },
  [`${P}comfort.ClimateHoldSetting.duration`]: { unit: 's' },
  [`${P}comfort.ClimateHoldStatus.EndTime.seconds`]: { as: 'epoch_s' },
  [`${P}comfort.HvacSettingsStatus.target_temperature`]: { unit: 'c' },
  [`${P}departure.DepartureSchedules.ComfortSettings.cabin_temperature`]: { unit: 'c' },
  [`${P}departure.DepartureSchedules.Occurrence.starts_at`]: {
    unit: 'min',
    note: 'Minutes after local midnight',
  },
  [`${P}departure.DepartureSchedules.SingleOccurrence.StartsAt.seconds`]: { as: 'epoch_s' },
  [`${P}departure.DepartureSchedules.UpdatedAt.seconds`]: { as: 'epoch_s' },
  [`${P}device_table.VasKeyperDevices.Credentials.Info.created_at`]: { as: 'epoch_ms' },
  [`${P}device_table.VasKeyperDevices.Credentials.Info.expires_at`]: { as: 'epoch_ms' },
  [`${P}dynamics.Efficiency.efficiency`]: { unit: 'wh_per_km' },
  [`${P}dynamics.Efficiency.History.value`]: { unit: 'wh_per_km' },
  [`${P}dynamics.Gnss.altitude`]: { unit: 'm' },
  [`${P}dynamics.Gnss.speed`]: { unit: 'mps' },
  [`${P}dynamics.Gnss.bearing`]: { unit: 'deg' },
  [`${P}dynamics.Gnss.position_vertical_error`]: { unit: 'm' },
  [`${P}dynamics.Gnss.speed_error`]: { unit: 'mps' },
  [`${P}dynamics.Gnss.bearing_error`]: { unit: 'deg' },
  [`${P}dynamics.MassEstimate.mass`]: { unit: 'kg' },
  [`${P}dynamics.Odometer.distance`]: { unit: 'km' },
  [`${P}dynamics.Range.distance_to_empty`]: { unit: 'km' },
  [`${P}dynamics.TiresState.Tire.pressure`]: { unit: 'bar' },
  [`${P}dynamics.TiresState.Tire.timestamp`]: { as: 'epoch_ms' },
  [`${P}energy.BatteryState.ChargeState.soc`]: { unit: 'pct' },
  [`${P}energy.BatteryState.ChargeState.pack_energy`]: { unit: 'kwh' },
  [`${P}energy.BatteryState.Temperatures.mid`]: { unit: 'c' },
  [`${P}energy.BatteryState.Temperatures.max`]: { unit: 'c' },
  [`${P}energy.BatteryState.Temperatures.min`]: { unit: 'c' },
  [`${P}energy_edge_compute.ChargeSessionBreakdown.total_energy`]: { unit: 'kwh' },
  [`${P}energy_edge_compute.ChargeSessionBreakdown.pack_energy`]: { unit: 'kwh' },
  [`${P}energy_edge_compute.ChargeSessionBreakdown.thermal_energy`]: { unit: 'kwh' },
  [`${P}energy_edge_compute.ChargeSessionBreakdown.outlets_energy`]: { unit: 'kwh' },
  [`${P}energy_edge_compute.ChargeSessionBreakdown.system_energy`]: { unit: 'kwh' },
  [`${P}energy_edge_compute.ChargeSessionBreakdown.active_charging_time`]: { unit: 'min' },
  [`${P}energy_edge_compute.ChargeSessionBreakdown.time_remaining`]: { unit: 'min' },
  [`${P}energy_edge_compute.ChargeSessionBreakdown.range_added`]: { unit: 'km' },
  [`${P}energy_edge_compute.ChargeSessionBreakdown.power`]: { unit: 'kw' },
  [`${P}energy_edge_compute.ChargeSessionBreakdown.range_rate`]: { unit: 'kmh' },
  [`${P}energy_edge_compute.ChargingGraphGlobal.Segment.power`]: { unit: 'kw' },
  [`${P}energy_edge_compute.ChargingGraphGlobal.Segment.start_time`]: { as: 'epoch_ms' },
  [`${P}energy_edge_compute.ChargingGraphGlobal.Segment.end_time`]: { as: 'epoch_ms' },
  [`${P}energy_edge_compute.ColdWeatherSoc.soc_perc_green`]: { unit: 'pct' },
  [`${P}energy_edge_compute.ColdWeatherSoc.soc_perc_blue`]: { unit: 'pct' },
  [`${P}energy_edge_compute.ColdWeatherSoc.cold_range_impact`]: { unit: 'km' },
  [`${P}energy_edge_compute.ParkedEnergyDistributions.EnergyDistribution.total_energy`]: {
    unit: 'kwh',
  },
  [`${P}energy_edge_compute.ParkedEnergyDistributions.EnergyDistribution.thermal_energy`]: {
    unit: 'kwh',
  },
  [`${P}energy_edge_compute.ParkedEnergyDistributions.EnergyDistribution.outlets_energy`]: {
    unit: 'kwh',
  },
  [`${P}energy_edge_compute.ParkedEnergyDistributions.EnergyDistribution.system_energy`]: {
    unit: 'kwh',
  },
  [`${P}energy_edge_compute.ParkedEnergyDistributions.EnergyDistribution.gear_guard_energy`]: {
    unit: 'kwh',
  },
  [`${P}energy_edge_compute.ParkedEnergyDistributions.EnergyDistribution.duration`]: {
    unit: 'min',
  },
  [`${P}gearguard_streaming.GearGuardStreamingDailyLimit.limit_reset_time`]: { as: 'epoch_s' },
  [`${P}navigation.GpsFix.speed`]: { unit: 'mps' },
  [`${P}navigation.GpsFix.bearing`]: { unit: 'deg' },
  [`${P}navigation.GpsFix.time`]: { as: 'epoch_ms' },
  [`${P}navigation.GpsFix.altitude`]: { unit: 'm' },
  [`${P}navigation.GpsFix.accuracy`]: { unit: 'm' },
  [`${P}navigation.TripInfo.origin_soc`]: { unit: 'pct' },
  [`${P}navigation.TripInfo.ChargingStop.charge_duration`]: { unit: 's' },
  [`${P}navigation.TripInfo.ChargingStop.arrival_soc`]: { unit: 'pct' },
  [`${P}navigation.TripInfo.ChargingStop.arrival_range`]: { unit: 'm' },
  [`${P}navigation.TripInfo.ChargingStop.departure_soc`]: { unit: 'pct' },
  [`${P}navigation.TripInfo.ChargingStop.departure_range`]: { unit: 'm' },
  [`${P}navigation.TripInfo.ChargingStop.stop_duration`]: { unit: 's' },
  [`${P}navigation.TripInfo.FasterRoute.time_saved`]: { unit: 's' },
  [`${P}navigation.TripInfo.Leg.distance`]: { unit: 'm' },
  [`${P}navigation.TripInfo.Leg.duration`]: { unit: 's' },
  [`${P}navigation.TripInfo.Place.stop_duration`]: { unit: 's' },
  [`${P}navigation.TripInfo.Place.soc`]: { unit: 'pct' },
  [`${P}navigation.TripInfo.Place.range`]: { unit: 'm' },
  [`${P}navigation.TripInfo.RoutePreferences.current_arrival_soc`]: { unit: 'fraction' },
  [`${P}navigation.TripInfo.RoutePreferences.default_arrival_soc`]: { unit: 'fraction' },
  [`${P}navigation.TripInfo.Trip.distance`]: { unit: 'm' },
  [`${P}navigation.TripInfo.Trip.duration`]: { unit: 's' },
  [`${P}navigation.TripInfo.Trip.final_soc`]: { unit: 'pct' },
  [`${P}navigation.TripInfo.Trip.final_range`]: { unit: 'm' },
  [`${P}navigation.TripInfo.Trip.battery_empty_to_destination_distance`]: { unit: 'm' },
  [`${P}navigation.TripProgress.distance_remaining`]: { unit: 'm' },
  [`${P}navigation.TripProgress.duration_remaining`]: { unit: 's' },
  [`${P}ota.DeploymentState.Progress.time_remaining`]: { unit: 's' },
  [`${P}ota.DeploymentState.Progress.install_duration`]: { unit: 'min' },
  [`${P}ota.DeploymentState.ProgressWrapper.install_time`]: { as: 'epoch_s' },
  [`${P}ota.DeploymentState.ProgressWrapper.install_tod`]: {
    unit: 'min',
    note: 'Minutes after local midnight',
  },
  [`${P}ota.OtaConfig.RepeatsDaily.starts_at`]: {
    unit: 'min',
    note: 'Minutes after local midnight',
  },
  [`${P}ota.OtaConfig.SingleOccurrence.StartsAt.seconds`]: { as: 'epoch_s' },
  [`${P}ota.OtaConfig.UpdatedAt.seconds`]: { as: 'epoch_s' },
  [`${P}ota.VehicleOtaState.ScheduledInstall.seconds`]: { as: 'epoch_s' },
  [`${P}parallax.Heartbeat.Timestamp.seconds`]: { as: 'epoch_s' },
  [`${P}vehicle.VehicleWheels.Wheel.tire_odometer`]: { unit: 'm' },
  [`${P}vehicle.VehicleWheels.Wheel.saved_tire_odometer_delta`]: { unit: 'm' },
  [`${P}vehicle.VehicleWheels.Wheel.odometer_at_last_rotation`]: { unit: 'm' },
  [`${P}vehicle.VehicleWheels.Wheel.saved_odometer_at_last_rotation_delta`]: { unit: 'm' },
  [`${P}vehicle.VehicleWheels.Wheel.rotation_reminder_interval`]: { unit: 'm' },
  [`${P}vehicle.VehicleWheels.Wheel.current_odometer`]: { unit: 'm' },
  [`${P}vehicle.VehicleWheels.Wheel.UpdatedAt.seconds`]: { as: 'epoch_s' },
  [`${P}holiday_celebration.CarCostumeState.Timestamp.seconds`]: { as: 'epoch_s' },
  [`${P}navigation.Timestamp.seconds`]: { as: 'epoch_s' },
  [`${P}energy_edge_compute.ParkedEnergyDistributions.EnergyDistribution.total_range`]: {
    unit: 'km',
  },
  [`${P}energy_edge_compute.ParkedEnergyDistributions.EnergyDistribution.thermal_range`]: {
    unit: 'km',
  },
  [`${P}energy_edge_compute.ParkedEnergyDistributions.EnergyDistribution.outlets_range`]: {
    unit: 'km',
  },
  [`${P}energy_edge_compute.ParkedEnergyDistributions.EnergyDistribution.system_range`]: {
    unit: 'km',
  },
  [`${P}energy_edge_compute.ParkedEnergyDistributions.EnergyDistribution.gear_guard_range`]: {
    unit: 'km',
  },
  [`${P}dynamics.Gnss.time`]: {
    as: 'raw',
    note: 'Unix ms, Unix seconds or GPS ms, depending on the vehicle',
  },
  [`${P}vehicle.NetworkState.Cellular.signal_strength`]: {
    unit: 'dbm',
    note: '-255 means no reading',
  },
  [`${P}vehicle.NetworkState.Wifi.signal`]: { unit: 'dbm', note: '-255 means no reading' },
  [`${P}dynamics.TiresState.Tire.validity`]: {
    note: 'Unconfirmed: reads 1 on fresh data; upstream calls 1 invalid',
  },
  [`${P}dynamics.Efficiency.field_2`]: {
    unit: 'wh_per_km',
    unknown: true,
    note: 'Unknown: upstream says only that it has the same scale as efficiency',
  },
  [`${P}charging.EnergyState.field_3`]: {
    unknown: true,
    note: 'Unknown: upstream has no meaning for this field',
  },
  [`${P}charging.EnergyState.field_10`]: {
    unknown: true,
    note: 'Unknown: upstream has no meaning for this field',
  },
  [`${P}device_table.VasKeyperDevices.Credentials.Info.a`]: {
    unknown: true,
    note: 'Unknown: upstream has no meaning or name for this field',
  },
  [`${P}device_table.VasKeyperDevices.Credentials.Info.b`]: {
    unknown: true,
    note: 'Unknown: upstream has no meaning or name for this field',
  },
  [`${P}device_table.VasKeyperDevices.Credentials.Info.c`]: {
    note: 'Name unknown. Upstream: 1 while active, INT32_MAX while inactive, else the pairing attempt',
  },
}
