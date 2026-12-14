// Generates worker/src/topic-schemas.ts from the vendored protos in worker/proto: the field
// table topic-decode.ts reads, one message per Parallax read topic.
// Usage: npm run gen:topic-schemas
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Enum, type Namespace, parse, Root, Type } from 'protobufjs'

const repo = join(import.meta.dirname, '..')
const PROTO_DIR = join(repo, 'worker/proto')
export const OUTPUT = 'worker/src/topic-schemas.ts'

/**
 * Topic to message, from the `@RVMDecoder.register` decorators in bretterer/rivian-python-client
 * (src/rivian/parallax/*.py, read 2026-12-13): every read topic, no command topic.
 */
const TOPIC_MESSAGES: Record<string, string> = {
  'body.closures.states': 'body.ClosuresState',
  'body.locks.states': 'body.LocksState',
  'body.windows.states': 'body.WindowsState',
  'body.trailer.state': 'body.TrailerState',
  'body.wipers.fluid_level': 'body.WiperFluidLevel',
  'charging.schedule.time_window': 'charging.ScheduleTimeWindow',
  'charging.session.notification': 'charging.SessionNotification',
  'charging.session.remote_command': 'charging.SessionRemoteCommand',
  'charging.session.soc_slider': 'charging.SocSlider',
  'charging.session.trip_target': 'charging.TripTarget',
  'charging.smart_charging.settings': 'charging.SmartChargingSettings',
  'charging.smart_charging.smart_charging_info': 'charging.SmartChargingInfo',
  'charging.smart_charging.weighted_charging_forecast': 'charging.WeightedChargingForecast',
  'charging.session.status': 'charging.SessionStatus',
  'charging.session.time_estimation': 'charging.TimeEstimation',
  'charging.energy.state': 'charging.EnergyState',
  'charging.session.power': 'charging.SessionPower',
  'comfort.cabin.hvac_settings_status': 'comfort.HvacSettingsStatus',
  'comfort.user_modes.state': 'comfort.UserModesState',
  'comfort.cabin.cabin_preconditioning_status': 'comfort.CabinPreconditioningStatus',
  'comfort.cabin.cabin_temperatures': 'comfort.CabinTemperatures',
  'comfort.cabin.cabin_ventilation_setting': 'comfort.CabinVentilationSetting',
  // CLIMATE_HOLD_SETTING_RVM and CLIMATE_HOLD_STATUS_RVM in comfort.py.
  'comfort.cabin.climate_hold_setting': 'comfort.ClimateHoldSetting',
  'comfort.cabin.climate_hold_status': 'comfort.ClimateHoldStatus',
  'comfort.cabin.defrost_defog_status': 'comfort.DefrostDefogStatus',
  'comfort.cabin.pet_mode_status': 'comfort.PetModeStatus',
  'comfort.cabin.seat_conditioning_status': 'comfort.SeatConditioningStatus',
  'departure.schedule.schedule': 'departure.DepartureSchedules',
  'device_table.vas_keyper.devices': 'device_table.VasKeyperDevices',
  'dynamics.vehicle.drive_mode': 'dynamics.DriveMode',
  'dynamics.vehicle.gear': 'dynamics.Gear',
  'dynamics.vehicle.gnss': 'dynamics.Gnss',
  'dynamics.vehicle.location': 'dynamics.KnownLocation',
  'dynamics.vehicle.odometer': 'dynamics.Odometer',
  'dynamics.vehicle.range': 'dynamics.Range',
  'dynamics.tires.state': 'dynamics.TiresState',
  'dynamics.vehicle.efficiency': 'dynamics.Efficiency',
  'dynamics.vehicle.mass_estimate': 'dynamics.MassEstimate',
  'dynamics.brakes.fluid_level': 'dynamics.BrakeFluidLevel',
  'energy.high_voltage.battery_characteristics': 'energy.BatteryCharacteristics',
  'energy.high_voltage.battery_state': 'energy.BatteryState',
  'energy.low_voltage.battery_state': 'energy.LowVoltageBatteryState',
  'energy_edge_compute.graphs.cold_weather_soc': 'energy_edge_compute.ColdWeatherSoc',
  'energy_edge_compute.graphs.parked_energy_distributions':
    'energy_edge_compute.ParkedEnergyDistributions',
  'energy_edge_compute.graphs.charge_session_breakdown':
    'energy_edge_compute.ChargeSessionBreakdown',
  'energy_edge_compute.graphs.charging_graph_global': 'energy_edge_compute.ChargingGraphGlobal',
  'gearguard_streaming.privacy.gearguard_streaming_in_vehicle_consent':
    'gearguard_streaming.GearGuardStreamingConsent',
  'gearguard_streaming.privacy.gearguard_streaming_daily_limit':
    'gearguard_streaming.GearGuardStreamingDailyLimit',
  'geofence.geofence_service.favoriteGeofences': 'geofence.FavoriteGeofences',
  'holiday_celebration.car_costume.holiday_celebration_enabled':
    'holiday_celebration.HolidayCelebrationEnabled',
  'holiday_celebration.car_costume.settings': 'holiday_celebration.CarCostumeSettings',
  'holiday_celebration.car_costume.state': 'holiday_celebration.CarCostumeState',
  'holiday_celebration.mobile_vehicle_settings.halloween_celebration_settings':
    'holiday_celebration.HalloweenCelebrationSettings',
  'navigation.navigation_service.trip_info': 'navigation.TripInfo',
  'navigation.navigation_service.trip_progress': 'navigation.TripProgress',
  'ota.deployment.state': 'ota.DeploymentState',
  'ota.user_schedule.ota_config': 'ota.OtaConfig',
  'ota.ota_state.vehicle_ota_state': 'ota.VehicleOtaState',
  'parallax.wakeup.heartbeat': 'parallax.Heartbeat',
  'secure_file_transfer.pet_snapshot.secure_file': 'secure_file_transfer.PetSnapshotSecureFile',
  'security.access.passive_entry': 'security.PassiveEntry',
  'security.access.btm': 'security.Btm',
  'security.access.immobilizer_state': 'security.ImmobilizerState',
  'security.access.passive_entry_debug': 'security.PassiveEntryDebug',
  'security.access.vas_fault': 'security.VasFault',
  'security.alarm.state': 'security.AlarmState',
  'security.video_monitoring.state': 'security.VideoMonitoringState',
  'user_passcodes.passcode_types.drive_auth': 'user_passcodes.DriveAuthPasscode',
  'vehicle.profiles.active_user': 'vehicle.ActiveUserProfile',
  'vehicle.power.state': 'vehicle.VehiclePowerState',
  'vehicle.wheels.vehicle_wheels': 'vehicle.VehicleWheels',
  'vehicle.network.state': 'vehicle.NetworkState',
  'vehicle.setting.network': 'vehicle.NetworkState',
  'vehicle_access.passive_entry.passive_entry': 'vehicle_access.PassiveEntrySetting',
  'vehicle_access.state.passive_entry': 'vehicle_access.PassiveEntryState',
}

const PACKAGE = 'rivian.parallax.'
const name = (fullName: string) => fullName.replace(/^\./, '')
const oneLine = (comment: string | null) => comment?.replace(/\s*\n\s*/g, ' ').trim() || undefined

function loadRoot(): Root {
  const root = new Root()
  for (const file of readdirSync(PROTO_DIR).sort()) {
    if (!file.endsWith('.proto')) continue
    const source = readFileSync(join(PROTO_DIR, file), 'utf8')
    // keepCase: upstream field names; alternateCommentMode: `//` comments become notes.
    parse(source, root, { keepCase: true, alternateCommentMode: true })
  }
  root.resolveAll()
  return root
}

type Field = { name: string; type: string; kind: string; repeated?: true; note?: string }

/** The generated module source, formatted by Biome like the rest of the repo. */
export function generate(): string {
  const root = loadRoot()
  const messages = new Map<string, { note?: string; fields: Map<number, Field> }>()
  const enums = new Map<string, Record<number, string>>()

  const addEnum = (e: Enum) => {
    const values: Record<number, string> = {}
    // The first name wins when an enum aliases a number.
    for (const [key, value] of Object.entries(e.values)) values[value] ??= key
    enums.set(name(e.fullName), values)
  }
  const addMessage = (type: Type) => {
    const full = name(type.fullName)
    if (messages.has(full)) return
    const fields = new Map<number, Field>()
    messages.set(full, { note: oneLine(type.comment), fields })
    for (const f of [...type.fieldsArray].sort((a, b) => a.id - b.id)) {
      if (f.map) throw new Error(`${full}.${f.name}: map fields are not supported`)
      const resolved = f.resolvedType
      const field: Field = resolved
        ? {
            name: f.name,
            type: name(resolved.fullName),
            kind: resolved instanceof Enum ? 'enum' : 'message',
          }
        : { name: f.name, type: f.type, kind: 'scalar' }
      if (f.repeated) field.repeated = true
      const note = oneLine(f.comment)
      if (note) field.note = note
      fields.set(f.id, field)
      if (resolved instanceof Enum) addEnum(resolved)
      else if (resolved instanceof Type) addMessage(resolved)
    }
  }

  const topics: [string, string][] = []
  for (const [rvm, message] of Object.entries(TOPIC_MESSAGES)) {
    const found = (root as Namespace).lookup(PACKAGE + message)
    if (!(found instanceof Type)) throw new Error(`${rvm}: no message ${PACKAGE}${message}`)
    addMessage(found)
    topics.push([rvm, name(found.fullName)])
  }

  const json = JSON.stringify
  const out: string[] = [
    '// Generated by scripts/gen-topic-schemas.ts from worker/proto. Do not edit: run',
    '// npm run gen:topic-schemas. Field names and notes are upstream meaning',
    '// (bretterer/rivian-python-client), not verified here.',
    '',
    `export type FieldKind = 'scalar' | 'enum' | 'message'`,
    '',
    'export interface FieldSchema {',
    '  name: string',
    '  /** A scalar type such as int32, or the full name of an enum or message. */',
    '  type: string',
    '  kind: FieldKind',
    '  repeated?: true',
    '  note?: string',
    '}',
    '',
    'export interface MessageSchema {',
    '  note?: string',
    '  fields: Record<number, FieldSchema>',
    '}',
    '',
    '/** Messages by full name, every one reachable from a topic. */',
    'export const MESSAGES: Record<string, MessageSchema> = {',
  ]
  for (const full of [...messages.keys()].sort()) {
    const m = messages.get(full) as { note?: string; fields: Map<number, Field> }
    out.push(`  ${json(full)}: {`)
    if (m.note) out.push(`    note: ${json(m.note)},`)
    out.push('    fields: {')
    for (const [id, f] of m.fields) out.push(`      ${id}: ${json(f)},`)
    out.push('    },', '  },')
  }
  out.push('}', '', '/** Enum value names by enum full name and number. */')
  out.push('export const ENUMS: Record<string, Record<number, string>> = {')
  for (const full of [...enums.keys()].sort())
    out.push(`  ${json(full)}: ${json(enums.get(full))},`)
  out.push('}', '', '/** The message of each read topic. */')
  out.push('export const TOPIC_MESSAGES: Record<string, string> = {')
  for (const [rvm, full] of topics) out.push(`  ${json(rvm)}: ${json(full)},`)
  out.push('}', '')

  return execFileSync(
    join(repo, 'node_modules/.bin/biome'),
    ['format', `--stdin-file-path=${OUTPUT}`],
    { cwd: repo, input: out.join('\n'), encoding: 'utf8' },
  )
}

if (import.meta.main) {
  writeFileSync(join(repo, OUTPUT), generate())
  console.log(`Wrote ${OUTPUT}`)
}
