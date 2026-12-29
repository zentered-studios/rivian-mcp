// MCP tools. All read only. Sign-in happens on the OAuth consent page in oauth.ts.

import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { registerQueryTools, text } from '../../src/tools.ts'
import { batterySamples, DAY_MS } from './battery.ts'
import { type DriveRow, enrichDrive, enrichDrives, loadPoints } from './enrich.ts'
import {
  DRIVES_SCHEMA,
  type DriveFacts,
  type DrivePayload,
  drivePayload,
  type RoutePoint,
  SPARSE_POINTS_PER_KM,
  toGeoJsonCollection,
  toGeoJsonFeature,
  toGpx,
} from './export.ts'
import { describeGaps, gapsView, type RecordingGap, recordingGaps } from './gaps.ts'
import { geocodeKey, type PlaceInfo, reverseGeocodeMany } from './geocode.ts'
import { registerMetricTools } from './metric-tools.ts'
import { RVM_CHARGE_BREAKDOWN } from './parallax.ts'
import {
  type BreakdownSample,
  DEFAULT_RADIUS_M,
  type LatLon,
  MIN_RATE_HOURS,
  type ParkedDrive,
  parkedEnergy,
  type RateFields,
} from './parked.ts'
import {
  canCompare,
  type Difference,
  describeParked,
  type ParkedAnswer,
  parkedAnswer,
  type Rate,
} from './parked-answer.ts'
import { BREAKDOWN_SQL, PARKED_DRIVES_SQL, STATE_EVENTS_SQL } from './queries.ts'
import type { RecorderStatus } from './recorder.ts'
import { SILENCE_MS, type StateEvent } from './state-events.ts'
import { MIN_AVG_SPEED_MPS, MIN_DRIVE_M } from './stats.ts'
import { localIso, timezoneAt, utcIso, zoneAbbreviation } from './timezone.ts'
import { registerTopicTools } from './topic-tools.ts'

export type { DriveRow } from './enrich.ts'

/** get_drive returns at most this many points by default so the result fits a model context. */
const DEFAULT_TRACK_POINTS = 500
/** export_drive simplifies the route to this many points unless asked otherwise. */
const DEFAULT_EXPORT_POINTS = 100
const MAX_POINTS = 2000
/** A date range export stops here, so one call stays bounded. */
const MAX_EXPORT_DRIVES = 50
/** list_drives hides drives shorter than this unless min_distance_km says otherwise. */
const DEFAULT_MIN_DISTANCE_KM = MIN_DRIVE_M / 1000
/** get_parked_energy covers this many days unless `since` says otherwise. */
const DEFAULT_PARKED_DAYS = 30
/** get_parked_energy reads at most this many days: charging adds about one row a minute. */
const MAX_PARKED_DAYS = 92

export const recorder = (env: Env) => env.RECORDER.get(env.RECORDER.idFromName('default'))
export const km = (m: number) => `${(m / 1000).toFixed(1)} km`
const kmh = (mps: number) => `${Math.round(mps * 3.6)} km/h`
export const iso = utcIso

/** What to do after Rivian ends the session. */
export const RECONNECT = 'Reconnect the Rivian connector.'

/** Shared closing sentence for tools that read only recorded data. */
export const RECORDED_READ_ONLY =
  'Read-only: it reads recorded data from the recorder database, calls no Rivian API and sends no command to the vehicle.'

export const dateArg = (what: string) =>
  z
    .string()
    .date()
    .optional()
    .describe(`${what}. Format YYYY-MM-DD, read as a UTC day, for example 2026-03-01.`)
const maxPointsArg = (fallback: number) =>
  z
    .number()
    .int()
    .min(2)
    .max(MAX_POINTS)
    .default(fallback)
    .describe(
      `Most route points to return, from 2 to ${MAX_POINTS}. The route is simplified (Douglas-Peucker) to fit. Defaults to ${fallback}.`,
    )

/** Human summary of a drive for the text content: places, local times, stats, quality. */
export function describeDrive(d: DriveFacts, open: boolean): string {
  const tz = timezoneAt(d.startLat, d.startLon)
  const endTz = timezoneAt(d.endLat, d.endLon) ?? tz
  const minutes = Math.round((d.endedAt - d.startedAt) / 60_000)
  const startLocal = localIso(d.startedAt, tz)
  const endLocal = localIso(d.endedAt, endTz)
  const startZone = zoneAbbreviation(d.startedAt, tz)
  const endZone = zoneAbbreviation(d.endedAt, endTz)
  const sameDay = startLocal.slice(0, 10) === endLocal.slice(0, 10)
  const startClock = startLocal.slice(0, 16).replace('T', ' ')
  const when = open
    ? `${startClock} ${startZone} -> in progress`
    : `${startClock}${startZone === endZone ? '' : ` ${startZone}`} -> ${(sameDay ? endLocal.slice(11, 16) : endLocal.slice(0, 16)).replace('T', ' ')} ${endZone} (${minutes} min)`
  const place = (p: typeof d.start, lat: number, lon: number) =>
    p?.label ?? `${lat.toFixed(4)}, ${lon.toFixed(4)}`
  const stats = [
    km(d.distanceM),
    `max ${kmh(d.maxSpeedMps)}`,
    d.elevation
      ? `+${Math.round(d.elevation.gainM)} m / -${Math.round(d.elevation.lossM)} m`
      : 'elevation unknown',
    d.energy
      ? `${d.energy.energyKwh} kWh (SoC ${d.energy.socStartPct}% -> ${d.energy.socEndPct}%)`
      : 'energy unknown (no battery samples)',
  ]
  const perKm = d.distanceM > 0 ? d.pointCount / (d.distanceM / 1000) : 0
  const quality = [`${d.pointCount} points (${perKm.toFixed(1)}/km)`]
  if (d.noise) quality.push('NOISE: parked GPS drift, not a drive')
  else if (perKm < SPARSE_POINTS_PER_KM && d.pointCount > 0) quality.push('SPARSE: coarse route')
  return [
    d.id,
    `  ${place(d.start, d.startLat, d.startLon)} -> ${place(d.end, d.endLat, d.endLon)}`,
    `  ${when}`,
    `  ${stats.join(', ')}`,
    `  ${quality.join(', ')}`,
  ].join('\n')
}

/** Vehicles with recorded drives or lock and power events. */
export async function recordedVehicles(db: D1Database): Promise<string[]> {
  const { results } = await db
    .prepare(
      'SELECT DISTINCT vehicle_id FROM state_events UNION SELECT DISTINCT vehicle_id FROM drives',
    )
    .all<{ vehicle_id: string }>()
  return results.map((r) => r.vehicle_id)
}

/**
 * Recording gaps in [from, to] for every vehicle with recorded data: silences from power
 * events and odometer jumps between drives. See gaps.ts.
 */
export async function loadGaps(
  db: D1Database,
  from: number,
  to: number,
  now = Date.now(),
): Promise<RecordingGap[]> {
  const gaps: RecordingGap[] = []
  for (const vehicleId of await recordedVehicles(db)) {
    const [drives, events] = await Promise.all([
      db
        .prepare(PARKED_DRIVES_SQL)
        .bind(vehicleId, from, to, MIN_DRIVE_M)
        .all<DriveRow>()
        .then(({ results }) => results.map(parkedDrive)),
      db
        .prepare(STATE_EVENTS_SQL)
        .bind(vehicleId, from, to)
        .all<StateEvent & { kind: string }>()
        .then(({ results }) => results),
    ])
    const power = events.filter((e) => e.kind === 'power')
    gaps.push(...recordingGaps({ drives, power, from, to, now }))
  }
  return gaps.sort((a, b) => a.from - b.from)
}

/** Tool text with the gap lines after it, and the gaps for structured output. */
export function withGaps(body: string, gaps: readonly RecordingGap[], now = Date.now()) {
  const note = describeGaps(gaps, now)
  return { text: note ? `${body}\n\n${note}` : body, gaps: gapsView(gaps, now) }
}

const driveById = (db: D1Database, id: string) =>
  db.prepare('SELECT * FROM drives WHERE id = ?').bind(id).first<DriveRow>()

/** The speed half of `isNoise` for closed drives, so a LIMIT never counts rows it would drop. */
const MIN_SPEED_SQL = `(ended_at <= started_at OR distance_m >= (ended_at - started_at) / 1000.0 * ${MIN_AVG_SPEED_MPS})`

export const dayStart = (date: string) => Date.parse(`${date}T00:00:00Z`)
export const dayEnd = (date: string) => Date.parse(`${date}T23:59:59.999Z`)

export function registerTools(server: McpServer, env: Env): void {
  registerQueryTools(server, {
    session: async () => (await recorder(env).rivianSession()).session,
    vehicleId: async () => {
      const [vehicle] = (await recorder(env).rivianSession()).vehicles
      if (!vehicle) throw new Error('No vehicles found on your Rivian account.')
      return vehicle.id
    },
    signIn: RECONNECT,
  })

  server.registerTool(
    'recorder_status',
    {
      description: [
        'Show whether recording works: a first line that reads ok, STALE (no data from Rivian for over',
        `${SILENCE_MS / 60_000} minutes, even when signed in and connected) or signed out, then whether the recorder holds a`,
        'signed-in Rivian session and since when, whether it is connected to the live feed, the vehicles',
        'it knows, the time and age of the last message with data, any drive still open with its',
        'distance so far, the live lock and power state, whether lock changes are recorded, the',
        'metrics version with its backfill state, and the last error with its time. Use it first when drives, charging or lock data look missing or',
        'stale. For recorded drives use list_drives; for live vehicle readings use rivian_get_vehicle_state.',
        'Takes no arguments and returns readable text. Read-only: it reads recorder state, calls no',
        'Rivian API and sends no command to the vehicle.',
      ].join(' '),
      annotations: { readOnlyHint: true },
    },
    async () => text(describeRecorder(await recorder(env).status(), Date.now())),
  )

  server.registerTool(
    'list_drives',
    {
      description: [
        'List drives the recorder captured, newest first, each with id, start and end place',
        '(neighborhood, city, region), local start and end time, distance, max speed, elevation gain and',
        'loss, energy used, and a quality line (GPS fix density; NOISE for parked drift, SPARSE for',
        `coarse routes). Drives under ${DEFAULT_MIN_DISTANCE_KM} km are hidden unless min_distance_km is`,
        'lower. Use it to find a drive id. For one route with its track use get_drive; to export for',
        'Roadbook use export_drive; for a visual card use show_drive. Returns text plus structured',
        'data, and "No drives recorded" when nothing matches. Recording gaps in the period (the',
        'recorder silent for an hour or more, or the odometer moving between drives) are listed as',
        '"Missing data" lines and in `gaps`, so an empty list is not read as no driving.',
        RECORDED_READ_ONLY,
      ].join(' '),
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(20)
          .describe('Most drives to return, from 1 to 100. Defaults to 20.'),
        since: dateArg('Only drives on or after this date'),
        until: dateArg('Only drives on or before this date'),
        min_distance_km: z
          .number()
          .min(0)
          .default(DEFAULT_MIN_DISTANCE_KM)
          .describe(
            `Hide drives shorter than this many kilometers, for example 5. 0 shows everything including GPS noise. Defaults to ${DEFAULT_MIN_DISTANCE_KM}.`,
          ),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ limit, since, until, min_distance_km: minKm }) => {
      const { results } = await env.DB.prepare(
        'SELECT * FROM drives WHERE started_at BETWEEN ? AND ? AND distance_m >= ? ORDER BY started_at DESC LIMIT ?',
      )
        .bind(
          since ? dayStart(since) : 0,
          until ? dayEnd(until) : Number.MAX_SAFE_INTEGER,
          minKm * 1000,
          limit,
        )
        .all<DriveRow>()
      // The period the list covers: since, or the oldest drive listed, or 30 days.
      const now = Date.now()
      const to = until ? Math.min(dayEnd(until), now) : now
      const from = since
        ? dayStart(since)
        : (results.at(-1)?.started_at ?? to - DEFAULT_PARKED_DAYS * DAY_MS)
      const gaps = await loadGaps(env.DB, from, to, now)
      if (results.length === 0) {
        const empty = withGaps('No drives recorded for that range.', gaps, now)
        return { ...text(empty.text), structuredContent: { drives: [], gaps: empty.gaps } }
      }
      const drives = await enrichDrives(env.DB, results)
      const total = drives.reduce((sum, d) => sum + d.distanceM, 0)
      const openIds = new Set(results.filter((r) => r.ended_at === null).map((r) => r.id))
      const body = drives.map((d) => describeDrive(d, openIds.has(d.id))).join('\n\n')
      const out = withGaps(`${drives.length} drives, ${km(total)}\n\n${body}`, gaps, now)
      return {
        ...text(out.text),
        structuredContent: {
          gaps: out.gaps,
          drives: drives.map((d) => ({
            id: d.id,
            started_at: utcIso(d.startedAt),
            ended_at: openIds.has(d.id) ? null : utcIso(d.endedAt),
            start: d.start?.label ?? null,
            end: d.end?.label ?? null,
            distance_km: Number((d.distanceM / 1000).toFixed(2)),
            duration_min: Math.round((d.endedAt - d.startedAt) / 60_000),
            energy_kwh: d.energy?.energyKwh ?? null,
            point_count: d.pointCount,
            noise: d.noise,
          })),
        },
      }
    },
  )

  server.registerTool(
    'get_drive',
    {
      description: [
        'Get one recorded drive by id: the summary line from list_drives plus a GeoJSON Feature. Its',
        'geometry is the route as a LineString; its properties carry the roadbook.drive/1 fields',
        '(source, UTC and local times, time zone, distance, duration, max speed, elevation, energy,',
        'start and end with coordinates and place labels, quality). Use it to inspect one route. To',
        'send a drive to Roadbook use export_drive; for a map card use show_drive. Returns "No drive',
        'with id" when the id is unknown.',
        RECORDED_READ_ONLY,
      ].join(' '),
      inputSchema: z.object({
        id: z.string().describe('Drive id from list_drives'),
        max_points: maxPointsArg(DEFAULT_TRACK_POINTS),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ id, max_points: maxPoints }) => {
      const row = await driveById(env.DB, id)
      if (!row) return text(`No drive with id ${id}.`)
      const points = await loadPoints(env.DB, id)
      const facts = await enrichDrive(env.DB, row, points)
      const feature = toGeoJsonFeature(drivePayload(facts, points, maxPoints))
      return {
        ...text(`${describeDrive(facts, row.ended_at === null)}\n\n${JSON.stringify(feature)}`),
        structuredContent: feature,
      }
    },
  )

  server.registerTool(
    'export_drive',
    {
      description: [
        'Export one finished drive, or every finished drive in a date range, as a payload to hand to',
        'another tool or save. The default format `roadbook` is the roadbook.drive/1 JSON that Roadbook',
        'import_drive accepts unchanged: pass the object as its `drive` argument (a date range gives',
        'roadbook.drives/1; pass that as `drives`), with an optional tripId to add to an existing trip.',
        'Each drive carries source {system, id} for idempotency, UTC and local times, distance_km,',
        'duration_min, max_speed_kmh, elevation gain and loss, energy_kwh (null without a close battery',
        'sample), start and end {lat, lng, label, city, region, country} and a simplified GeoJSON',
        'LineString. `geojson` gives a Feature or FeatureCollection, `gpx` a GPX 1.1 track.',
        `A range stops at ${MAX_EXPORT_DRIVES} drives and says so. With no id, since or until it exports`,
        'the latest drive. A drive still in progress is refused. To browse drives first use',
        'list_drives.',
        RECORDED_READ_ONLY,
      ].join(' '),
      inputSchema: z.object({
        id: z.string().optional().describe('Drive id from list_drives; omit for the latest drive'),
        since: dateArg('Export every drive from this date'),
        until: dateArg('Export every drive up to this date (no upper date bound when omitted)'),
        format: z
          .enum(['roadbook', 'geojson', 'gpx'])
          .default('roadbook')
          .describe(
            'Output format: roadbook (roadbook.drive/1 JSON), geojson (Feature or FeatureCollection) or gpx (GPX 1.1 track). Defaults to roadbook.',
          ),
        max_points: maxPointsArg(DEFAULT_EXPORT_POINTS),
        include_noise: z
          .boolean()
          .default(false)
          .describe('Also export drives flagged as parked GPS noise. Defaults to false.'),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ id, since, until, format, max_points: maxPoints, include_noise: includeNoise }) => {
      let rows: DriveRow[]
      if (id) {
        const row = await driveById(env.DB, id)
        if (!row) return text(`No drive with id ${id}.`)
        if (row.ended_at === null)
          return text(`Drive ${id} is still in progress; export it once it has ended.`)
        rows = [row]
      } else if (since || until) {
        const from = since ? dayStart(since) : 0
        const to = until ? dayEnd(until) : Number.MAX_SAFE_INTEGER
        const { results } = await env.DB.prepare(
          `SELECT * FROM drives WHERE started_at BETWEEN ? AND ? AND ended_at IS NOT NULL AND distance_m >= ? AND (? OR ${MIN_SPEED_SQL}) ORDER BY started_at ASC LIMIT ?`,
        )
          .bind(
            from,
            to,
            includeNoise ? 0 : MIN_DRIVE_M,
            includeNoise ? 1 : 0,
            MAX_EXPORT_DRIVES + 1,
          )
          .all<DriveRow>()
        rows = results
      } else {
        const { results } = await env.DB.prepare(
          `SELECT * FROM drives WHERE ended_at IS NOT NULL AND distance_m >= ? AND (? OR ${MIN_SPEED_SQL}) ORDER BY started_at DESC LIMIT 1`,
        )
          .bind(includeNoise ? 0 : MIN_DRIVE_M, includeNoise ? 1 : 0)
          .all<DriveRow>()
        rows = results
      }
      if (rows.length === 0) return text('No drives to export for that selection.')
      const truncated = rows.length > MAX_EXPORT_DRIVES
      if (truncated) rows = rows.slice(0, MAX_EXPORT_DRIVES)

      const drives: { payload: DrivePayload; points: RoutePoint[] }[] = []
      for (const row of rows) {
        const points = await loadPoints(env.DB, row.id)
        const facts = await enrichDrive(env.DB, row, points)
        if (facts.noise && !includeNoise && id === undefined) continue
        drives.push({ payload: drivePayload(facts, points, maxPoints), points })
      }
      if (drives.length === 0)
        return text('Only GPS noise in that selection; pass include_noise to export it.')
      const single = id !== undefined || (!since && !until)
      const notice = truncated
        ? [
            {
              type: 'text' as const,
              text: `Stopped at ${MAX_EXPORT_DRIVES} drives; narrow the date range for the rest.`,
            },
          ]
        : []

      if (format === 'gpx')
        return { content: [...text(toGpx(drives, maxPoints)).content, ...notice] }
      const payloads = drives.map((d) => d.payload)
      const body =
        format === 'geojson'
          ? single
            ? toGeoJsonFeature(payloads[0])
            : toGeoJsonCollection(payloads)
          : single
            ? payloads[0]
            : { schema: DRIVES_SCHEMA, drives: payloads }
      return {
        content: [...text(JSON.stringify(body)).content, ...notice],
        structuredContent: body,
      }
    },
  )

  server.registerTool(
    'get_parked_energy',
    {
      description: [
        'Answer whether the vehicle uses more energy parked locked or parked unlocked, at one parking',
        'place, while charging (overhead: charger energy that does not reach the pack) and while not',
        'charging (drain from the pack). The text opens with the answer: both rates, the difference',
        'with its bound, and kWh per 12 h and per day. When only one side has enough data, it compares',
        'that side against time with no lock record, labeled as not a locked-against-unlocked result,',
        'and lists the hours still missing. It also gives the share of parked time awake (ready or go)',
        'and asleep (sleep or standby) per lock state, with rates for awake and asleep time. Parked',
        'time (outside recorded drives) is split by lock state and by charging; each bucket reports',
        'hours, hours per power state, kWh delivered, kWh change in the pack (SoC times capacity) and',
        `average kW. A rate needs at least ${MIN_RATE_HOURS} h covered by battery samples and carries a bound`,
        'for the vehicle SoC estimate and rounding, not for pack capacity, temperature or wall losses.',
        'Time with no recorded lock state is its own unknown bucket;',
        'lock changes are recorded only since lock recording was added. Parked stretches where the',
        'odometer moved 2 km or more between drives (driving the recorder missed) are left out and',
        'listed with their km. The place defaults to the one with the most parked hours; pass lat and',
        'lon for another. Returns text plus structured data (answer, buckets, awake_buckets). For',
        'charging sessions use show_charging; for live locks use rivian_get_vehicle_state.',
        RECORDED_READ_ONLY,
      ].join(' '),
      inputSchema: z.object({
        since: dateArg(`Start of the period. Defaults to ${DEFAULT_PARKED_DAYS} days before until`),
        until: dateArg('End of the period. Defaults to now'),
        lat: z
          .number()
          .min(-90)
          .max(90)
          .optional()
          .describe(
            'Latitude of the parking place, for example 40.054. Needs lon. Omit both for the place with the most parked hours.',
          ),
        lon: z
          .number()
          .min(-180)
          .max(180)
          .optional()
          .describe('Longitude of the parking place, for example -105.285. Needs lat.'),
        radius_m: z
          .number()
          .int()
          .min(10)
          .max(5000)
          .default(DEFAULT_RADIUS_M)
          .describe(
            `Parked spots within this many meters of the place count, from 10 to 5000. Defaults to ${DEFAULT_RADIUS_M}.`,
          ),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ since, until, lat, lon, radius_m: radiusM }) => {
      if ((lat === undefined) !== (lon === undefined))
        return text('Pass both lat and lon, or neither.')
      const to = Math.min(until ? dayEnd(until) : Date.now(), Date.now())
      let from = since ? dayStart(since) : to - DEFAULT_PARKED_DAYS * DAY_MS
      const clamped = to - from > MAX_PARKED_DAYS * DAY_MS
      if (clamped) from = to - MAX_PARKED_DAYS * DAY_MS
      if (from >= to) return text('The period is empty: since must be before until and before now.')
      const vehicle =
        (await env.DB.prepare(
          'SELECT vehicle_id FROM charge_samples ORDER BY ts DESC LIMIT 1',
        ).first<{
          vehicle_id: string
        }>()) ??
        (await env.DB.prepare(
          'SELECT vehicle_id FROM drives ORDER BY started_at DESC LIMIT 1',
        ).first<{
          vehicle_id: string
        }>())
      if (!vehicle) return text('Nothing recorded yet.')
      const vehicleId = vehicle.vehicle_id
      const [drives, events, breakdown, battery] = await Promise.all([
        env.DB.prepare(PARKED_DRIVES_SQL)
          .bind(vehicleId, from, to, MIN_DRIVE_M)
          .all<DriveRow>()
          .then(({ results }) => results.map(parkedDrive)),
        env.DB.prepare(STATE_EVENTS_SQL)
          .bind(vehicleId, from, to)
          .all<StateEvent & { kind: string }>()
          .then(({ results }) => results),
        env.DB.prepare(BREAKDOWN_SQL)
          .bind(vehicleId, RVM_CHARGE_BREAKDOWN, from, to)
          .all<{
            ts: number
            total_kwh: number | null
            power_kw: number | null
            charging_state: number | null
          }>()
          .then(({ results }) =>
            results.map(
              (r): BreakdownSample => ({
                ts: r.ts,
                totalKwh: r.total_kwh,
                powerKw: r.power_kw,
                chargingState: r.charging_state,
              }),
            ),
          ),
        batterySamples(env.DB, vehicleId, from, to),
      ])
      const result = parkedEnergy({
        from,
        to,
        drives,
        lock: events.filter((e) => e.kind === 'lock'),
        power: events.filter((e) => e.kind === 'power'),
        battery,
        breakdown,
        place: lat !== undefined && lon !== undefined ? { lat, lon, radiusM } : null,
      })
      const coords: LatLon[] = [...(result.place ? [result.place] : []), ...result.places]
      const places = await reverseGeocodeMany(env.DB, coords).catch(
        () => new Map<string, PlaceInfo | null>(),
      )
      const label = (p: LatLon) => places.get(geocodeKey(p.lat, p.lon))?.label ?? null
      const notice = clamped
        ? `Periods stop at ${MAX_PARKED_DAYS} days; this one starts ${utcIso(from).slice(0, 10)}.\n`
        : ''
      const round3 = (n: number) => Number(n.toFixed(3))
      const answer = parkedAnswer(result)
      return {
        ...text(notice + describeParked(result, label, answer)),
        structuredContent: {
          vehicle_id: vehicleId,
          from: utcIso(from),
          to: utcIso(to),
          place: result.place && {
            lat: round3(result.place.lat),
            lon: round3(result.place.lon),
            label: label(result.place),
            radius_m: result.place.radiusM,
            hours: result.place.hours,
            auto: result.place.auto,
          },
          places: result.places.map((p) => ({ ...p, label: label(p) })),
          parked_hours: result.parkedHours,
          excluded_hours: result.excludedHours,
          unrecorded_hours: result.unrecordedHours,
          unrecorded: result.unrecorded.map((g) => ({
            from: utcIso(g.from),
            to: utcIso(g.to),
            km: g.km,
            hours: g.hours,
          })),
          lock_events: result.lockEvents,
          comparable: canCompare(result),
          min_rate_hours: MIN_RATE_HOURS,
          answer: answerJson(answer),
          buckets: result.buckets.map((b) => ({
            lock: b.lock,
            charging: b.charging,
            power_hours: b.powerHours,
            ...rateJson(b),
          })),
          awake_buckets: result.awakeBuckets.map((b) => ({
            state: b.state,
            charging: b.charging,
            ...rateJson(b),
          })),
        },
      }
    },
  )

  registerTopicTools(server, env)
  registerMetricTools(server, env)
}

function answerJson(a: ParkedAnswer) {
  const r = (x: Rate | null) => x && { kw: x.kw, error_kw: x.errorKw, hours: x.hours }
  const d = (x: Difference | null) =>
    x && {
      kw: x.kw,
      error_kw: x.errorKw,
      measurable: x.measurable,
      kwh_per_12h: x.kwhPer12h,
      kwh_per_day: x.kwhPerDay,
    }
  return {
    status: a.status,
    text: a.lines.join('\n'),
    comparisons: a.comparisons.map((c) => ({
      charging: c.charging,
      metric: c.metric,
      kind: c.kind,
      locked: r(c.locked),
      unlocked: r(c.unlocked),
      baseline: r(c.baseline),
      difference: d(c.difference),
      more_hours: c.moreHours && { hours: c.moreHours.hours, bound_kw: c.moreHours.boundKw },
    })),
    missing: a.missing.map((m) => ({
      lock: m.lock,
      charging: m.charging,
      hours: m.hours,
      needed_hours: m.neededHours,
    })),
    power_shares: a.shares,
    awake: a.awake.map((c) => ({
      charging: c.charging,
      metric: c.metric,
      awake: r(c.awake),
      asleep: r(c.asleep),
      difference: d(c.difference),
    })),
  }
}

function rateJson(b: RateFields) {
  return {
    hours: b.hours,
    delivered_kwh: b.deliveredKwh,
    pack_kwh: b.packKwh,
    pack_hours: b.packHours,
    delivered_kw: b.deliveredKw,
    pack_kw: b.packKw,
    overhead_kw: b.overheadKw,
    drain_kw: b.drainKw,
    pack_error_kw: b.packErrorKw,
    soc_jump_kwh: b.jumpKwh,
  }
}

function parkedDrive(r: DriveRow): ParkedDrive {
  return {
    startedAt: r.started_at,
    endedAt: r.ended_at,
    startLat: r.start_lat,
    startLon: r.start_lon,
    endLat: r.end_lat,
    endLon: r.end_lon,
    distanceM: r.distance_m,
    startOdometerKm: r.start_odometer_km,
    endOdometerKm: r.end_odometer_km,
  }
}

/** The lock recording line of recorder_status. */
export function lockRecordingText(r: RecorderStatus['lockRecording']): string {
  if (r.state === 'on') return r.detail ? `on; ${r.detail}` : 'on'
  if (r.state === 'waiting')
    return `waiting for the first lock value${r.detail ? `; ${r.detail}` : ''}`
  return `off, GPS only until the recorder restarts${r.detail ? `. ${r.detail}` : ''}`
}

/** The extra topics line of recorder_status. */
export function extraTopicsText(t: RecorderStatus['extraTopics']): string {
  const parts = [`${t.subscribed} subscribed`]
  if (t.rejected.length) parts.push(`rejected: ${t.rejected.join(', ')}`)
  if (t.failed.length) parts.push(`failed on this connection: ${t.failed.join(', ')}`)
  if (t.throttled.length) parts.push(`over budget: ${t.throttled.join(', ')}`)
  return parts.join(', ')
}

/** The metrics line of recorder_status. */
export function metricsText(m: NonNullable<RecorderStatus['metrics']>): string {
  const repair = m.repairFrom === null ? '' : `, repair from ${iso(m.repairFrom)}`
  return `version ${m.version}, backfill ${m.backfill}${repair}`
}

/** A duration for status text: minutes under 90 min, hours under 48 h, then days. */
export function age(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000))
  if (minutes < 1) return 'under a minute'
  if (minutes < 90) return `${minutes} min`
  if (minutes < 48 * 60) return `${(minutes / 60).toFixed(1)} h`
  return `${(minutes / 1440).toFixed(1)} days`
}

/**
 * The recorder_status text. The first line is the verdict: "Logged in" and "Connected" stayed
 * "yes" for 8 days while no data arrived (issue #86), so the age of the last data decides.
 */
export function describeRecorder(s: RecorderStatus, now: number): string {
  const silent = s.lastMessageAt === null ? null : age(now - s.lastMessageAt)
  const verdict = !s.loggedIn
    ? `Recording: signed out. ${RECONNECT}`
    : s.stale
      ? `Recording: STALE, no data from Rivian for ${silent ?? `over ${age(s.staleAfterMs)}`} (threshold ${age(s.staleAfterMs)}). Logged in and connected do not mean data arrives. If this lasts, ${RECONNECT.charAt(0).toLowerCase()}${RECONNECT.slice(1)}`
      : 'Recording: ok'
  const lines = [
    verdict,
    `Logged in: ${s.loggedIn ? 'yes' : 'no, reconnect the Rivian connector'}${s.loggedIn && s.sessionAt ? ` (signed in ${iso(s.sessionAt)}, ${age(now - s.sessionAt)} ago)` : ''}`,
    `Connected: ${s.connected ? 'yes' : 'no'}`,
    `Vehicles: ${s.vehicles.map((v) => v.name ?? v.model).join(', ') || 'none'}`,
    `Last message: ${s.lastMessageAt ? `${iso(s.lastMessageAt)} (${silent} ago)` : 'none recorded'}`,
    ...s.openDrives.map((d) => `Open drive: since ${iso(d.startedAt)}, ${km(d.distanceM)}`),
    ...s.vehicleStates.map((v) => {
      const vehicle = s.vehicles.find((x) => x.id === v.vehicleId)
      const name = vehicle?.name ?? vehicle?.model ?? v.vehicleId
      return `${name}: lock ${v.lock ?? 'unknown since restart'}, power ${v.power ?? 'unknown since restart'}`
    }),
    `Lock recording: ${lockRecordingText(s.lockRecording)}`,
    `Extra topics: ${extraTopicsText(s.extraTopics)}`,
    // A Recorder from before metrics sends none while a deploy rolls out.
    ...(s.metrics ? [`Metrics: ${metricsText(s.metrics)}`] : []),
  ]
  if (s.lastError) {
    lines.push(`Last error: ${s.lastError}${s.lastErrorAt ? ` (${iso(s.lastErrorAt)})` : ''}`)
  }
  return lines.join('\n')
}
