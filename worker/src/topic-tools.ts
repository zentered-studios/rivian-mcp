// MCP tools over the recorded Parallax topics: topic_samples for most topics, charge_samples
// for the four charging topics. Decoded at read time by topic-decode.ts. All read only.

import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { text } from '../../src/tools.ts'
import { DAY_MS } from './battery.ts'
import { dateArg, dayEnd, dayStart, RECORDED_READ_ONLY, recordedVehicles } from './mcp.ts'
import { stateEventsPageSql, topicCatalogSql, topicHistorySql } from './queries.ts'
import { SILENCE_MS } from './state-events.ts'
import { utcIso } from './timezone.ts'
import { confirmedValues, decodeFields, hasConfirmed } from './topic-decode.ts'
import { TOPIC_TITLES } from './topic-meta.ts'
import { fieldPairs, presentFields } from './topic-present.ts'
import { ALL_TOPICS, type TopicTable, tableFor } from './topics.ts'

/** list_topics counts rows over this many days unless `since` says otherwise. */
const DEFAULT_CATALOG_DAYS = 7
const MAX_HISTORY = 500
const DEFAULT_HISTORY = 50
const DEFAULT_EVENTS = 100
/** Sample lines in the text stop here; structured data holds the full value. */
const MAX_LINE_VALUE = 300

const SORTED_TOPICS = [...ALL_TOPICS].sort()

const LABELS = [
  '`confirmed` holds values checked against live payloads, with units in the key, or null.',
  '`fields` holds every field under its upstream proto name (bretterer/rivian-python-client),',
  'made readable: the unit ends the key (distance_to_empty_km, pressure_bar), enums read as',
  'short labels (normal, front left), epoch times as ISO UTC. That is upstream meaning, not',
  'verified here. `field_notes` names fields that are unknown or unconfirmed by their path;',
  'unknown_<n> marks a field upstream does not describe. With include_payload, `upstream_fields`',
  'adds the raw upstream decode and `payload` the base64 protobuf.',
].join(' ')

export const vehicleArg = z
  .string()
  .optional()
  .describe('Vehicle id, as in recorder_status. Omit when the recorder knows one vehicle.')
const prefixArg = z
  .string()
  .optional()
  .describe('Only topics whose name starts with this, for example "comfort" or "charging.session".')
const includePayloadArg = z
  .boolean()
  .default(false)
  .describe(
    'Also return the raw upstream decode (upstream_fields) and the base64 protobuf, and show key credentials in full. Defaults to false.',
  )

/** The vehicle a call reads, or a text answer when there is none or the choice is unclear. */
export async function pickVehicle(
  db: D1Database,
  requested: string | undefined,
): Promise<{ id: string } | { answer: string }> {
  const vehicles = await recordedVehicles(db)
  if (requested !== undefined) {
    return vehicles.includes(requested)
      ? { id: requested }
      : {
          answer: `No recorded data for vehicle ${requested}. Recorded vehicles: ${vehicles.join(', ') || 'none'}.`,
        }
  }
  if (vehicles.length === 1) return { id: vehicles[0] }
  if (vehicles.length === 0) return { answer: 'Nothing recorded yet.' }
  return { answer: `Several vehicles are recorded; pass vehicle_id: ${vehicles.join(', ')}.` }
}

/** Topics by table, so each table gets one query. */
function byTable(topics: readonly string[]): [TopicTable, string[]][] {
  const groups = new Map<TopicTable, string[]>()
  for (const rvm of topics) {
    const table = tableFor(rvm)
    groups.set(table, [...(groups.get(table) ?? []), rvm])
  }
  return [...groups]
}

interface CatalogRow {
  rvm: string
  n: number
  first_ts: number | null
  last_ts: number | null
  payload: string | null
}

/** One catalog row per topic, in the order of `topics`. */
async function catalog(
  db: D1Database,
  vehicleId: string,
  topics: readonly string[],
  from: number,
  to: number,
): Promise<CatalogRow[]> {
  const rows = new Map<string, CatalogRow>()
  for (const [table, rvms] of byTable(topics)) {
    const { results } = await db
      .prepare(topicCatalogSql(table))
      .bind(vehicleId, JSON.stringify(rvms), from, to)
      .all<CatalogRow>()
    for (const row of results) rows.set(row.rvm, row)
  }
  return topics.map(
    (rvm) => rows.get(rvm) ?? { rvm, n: 0, first_ts: null, last_ts: null, payload: null },
  )
}

/** The decoded view of one stored row. */
function sample(rvm: string, payload: string, includePayload: boolean) {
  const shown = presentFields(rvm, payload, { secrets: includePayload })
  const notes = shown && Object.keys(shown.notes).length > 0 ? shown.notes : null
  return {
    confirmed: confirmedValues(rvm, payload),
    fields: shown?.fields ?? null,
    ...(notes ? { field_notes: notes } : {}),
    ...(includePayload
      ? { upstream_fields: decodeFields(rvm, payload, { secrets: true }), payload }
      : {}),
  }
}

/** One text line: `key value` pairs, cut for long values. */
function valueText(value: unknown): string {
  const pairs = fieldPairs(value).join('; ') || 'empty'
  return pairs.length > MAX_LINE_VALUE
    ? `${pairs.slice(0, MAX_LINE_VALUE)}... (full value in structured data)`
    : pairs
}

const selectTopics = (topics: readonly string[] | undefined, prefix: string | undefined) =>
  (topics ?? SORTED_TOPICS).filter((rvm) => !prefix || rvm.startsWith(prefix))

export function registerTopicTools(server: McpServer, env: Env): void {
  server.registerTool(
    'list_topics',
    {
      description: [
        `List the ${ALL_TOPICS.length} Parallax topics the recorder stores, each with a plain title of`,
        'what it carries (`meaning`, from upstream), the table that holds it, rows recorded in the',
        'period, and the times of its first and latest row. `decoded` reads confirmed when some',
        'values are checked against live payloads, else upstream (field names only). Values are not',
        'returned. Topics with no row are listed as never',
        `received. Rows are counted over the last ${DEFAULT_CATALOG_DAYS} days unless since or until say otherwise. Use it`,
        'to find a topic name. For the latest values use get_topic_snapshot; for one topic over time',
        'use get_topic_history; for lock and power changes use list_state_events. Returns text plus',
        'structured data, and "No topic starts with" when the prefix matches none.',
        RECORDED_READ_ONLY,
      ].join(' '),
      inputSchema: z.object({
        since: dateArg(
          `Count rows from this date. Defaults to ${DEFAULT_CATALOG_DAYS} days before until`,
        ),
        until: dateArg('Count rows up to this date. Defaults to now'),
        prefix: prefixArg,
        vehicle_id: vehicleArg,
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ since, until, prefix, vehicle_id: requested }) => {
      const topics = selectTopics(undefined, prefix)
      if (topics.length === 0) return text(`No topic starts with "${prefix}".`)
      const vehicle = await pickVehicle(env.DB, requested)
      if ('answer' in vehicle) return text(vehicle.answer)
      const now = Date.now()
      const to = until ? dayEnd(until) : now
      const from = since ? dayStart(since) : to - DEFAULT_CATALOG_DAYS * DAY_MS
      const rows = await catalog(env.DB, vehicle.id, topics, from, to)
      const list = rows.map((r) => ({
        topic: r.rvm,
        meaning: TOPIC_TITLES[r.rvm] ?? null,
        table: tableFor(r.rvm),
        rows_in_period: r.n,
        first_at: r.first_ts === null ? null : utcIso(r.first_ts),
        last_at: r.last_ts === null ? null : utcIso(r.last_ts),
        decoded: hasConfirmed(r.rvm) ? ('confirmed' as const) : ('upstream' as const),
      }))
      const received = list.filter((t) => t.first_at !== null).length
      const lines = list.map((t) =>
        t.first_at === null
          ? `${t.topic}: never received`
          : `${t.topic}: ${t.rows_in_period} rows in period, latest ${t.last_at ?? 'none by the end of the period'}, decoded ${t.decoded}${t.meaning ? `. ${t.meaning}` : ''}`,
      )
      return {
        ...text(
          [
            `${list.length} topics, ${received} received, rows counted ${utcIso(from)} to ${utcIso(to)} (vehicle ${vehicle.id})`,
            '',
            ...lines,
          ].join('\n'),
        ),
        structuredContent: {
          vehicle_id: vehicle.id,
          from: utcIso(from),
          to: utcIso(to),
          topics: list,
        },
      }
    },
  )

  server.registerTool(
    'get_topic_snapshot',
    {
      description: [
        'Get the latest recorded value of each Parallax topic at a moment: per topic the time of the',
        `row at or before \`at\`, its age in minutes, and its decoded value. ${LABELS}`,
        'Every topic is returned in full, including saved places, navigation, Wi-Fi and network',
        'details, the driver profile and keys; key credential bytes show as "<N bytes>" unless',
        'include_payload is true. Topics that publish one message per item (such as',
        'device_table.vas_keyper.devices, one per key) show only the newest item here; use',
        'get_topic_history for the rest. Topics with no row by then are listed under `never`. To',
        'find topic names use list_topics; for lock and power changes use list_state_events.',
        'Returns text plus structured data, and "No topic matches" when the selection is empty.',
        RECORDED_READ_ONLY,
      ].join(' '),
      inputSchema: z.object({
        at: z
          .string()
          .datetime({ offset: true })
          .optional()
          .describe(
            'Moment to read, ISO 8601 with offset, for example 2026-12-01T08:00:00Z. Defaults to now.',
          ),
        topics: z
          .array(z.enum(ALL_TOPICS))
          .max(ALL_TOPICS.length)
          .optional()
          .describe('Topic names from list_topics. Omit for every topic.'),
        prefix: prefixArg,
        include_payload: includePayloadArg,
        vehicle_id: vehicleArg,
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ at, topics, prefix, include_payload: includePayload, vehicle_id: requested }) => {
      const selected = selectTopics(topics, prefix)
      if (selected.length === 0) return text('No topic matches that selection.')
      const vehicle = await pickVehicle(env.DB, requested)
      if ('answer' in vehicle) return text(vehicle.answer)
      const atMs = at ? Date.parse(at) : Date.now()
      // An empty count range: only the latest row matters here.
      const rows = await catalog(env.DB, vehicle.id, selected, atMs + 1, atMs)
      const samples = rows.flatMap((r) =>
        r.last_ts === null || r.payload === null
          ? []
          : [
              {
                topic: r.rvm,
                at: utcIso(r.last_ts),
                age_min: Math.round((atMs - r.last_ts) / 60_000),
                ...sample(r.rvm, r.payload, includePayload),
              },
            ],
      )
      const never = rows.filter((r) => r.last_ts === null).map((r) => r.rvm)
      const lines = samples.map(
        (s) => `${s.topic} ${s.at} (${s.age_min} min old): ${valueText(s.confirmed ?? s.fields)}`,
      )
      if (never.length) lines.push('', `No row by then: ${never.join(', ')}`)
      return {
        ...text(
          [
            `Latest values at ${utcIso(atMs)}: ${samples.length} of ${selected.length} topics (vehicle ${vehicle.id})`,
            '',
            ...lines,
          ].join('\n'),
        ),
        structuredContent: { vehicle_id: vehicle.id, at: utcIso(atMs), samples, never },
      }
    },
  )

  server.registerTool(
    'get_topic_history',
    {
      description: [
        'Get the recorded rows of one Parallax topic over time, newest first by default. Each row',
        `has its time and decoded value. ${LABELS} Every topic is returned in full; key credential`,
        'bytes show as "<N bytes>" unless include_payload is true. The recorder stores a row when the',
        'value changes, so rows mark changes, not a fixed interval. Pages hold up to',
        `${MAX_HISTORY} rows; pass next_cursor back as cursor for the next page (null when done). To find`,
        'topic names use list_topics; for the latest value of many topics use get_topic_snapshot; for',
        'lock and power changes use list_state_events. Returns text plus structured data, and "No rows"',
        'when nothing is recorded in the range.',
        RECORDED_READ_ONLY,
      ].join(' '),
      inputSchema: z.object({
        topic: z
          .enum(ALL_TOPICS)
          .describe('Topic name from list_topics, for example dynamics.vehicle.range.'),
        since: dateArg('Only rows on or after this date'),
        until: dateArg('Only rows on or before this date'),
        order: z
          .enum(['newest', 'oldest'])
          .default('newest')
          .describe('newest or oldest first. Defaults to newest.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_HISTORY)
          .default(DEFAULT_HISTORY)
          .describe(
            `Most rows to return, from 1 to ${MAX_HISTORY}. Defaults to ${DEFAULT_HISTORY}.`,
          ),
        cursor: z
          .number()
          .int()
          .optional()
          .describe(
            'next_cursor from the previous page. It replaces the open end of the range: until when newest first, since when oldest first.',
          ),
        include_payload: includePayloadArg,
        vehicle_id: vehicleArg,
      }),
      annotations: { readOnlyHint: true },
    },
    async ({
      topic,
      since,
      until,
      order,
      limit,
      cursor,
      include_payload: includePayload,
      vehicle_id: requested,
    }) => {
      const vehicle = await pickVehicle(env.DB, requested)
      if ('answer' in vehicle) return text(vehicle.answer)
      const table = tableFor(topic)
      let from = since ? dayStart(since) : 0
      let to = until ? dayEnd(until) : Number.MAX_SAFE_INTEGER
      if (cursor !== undefined) {
        if (order === 'newest') to = Math.min(to, cursor)
        else from = Math.max(from, cursor)
      }
      const { results } = await env.DB.prepare(topicHistorySql(table, order))
        .bind(vehicle.id, topic, from, to, limit + 1)
        .all<{ ts: number; payload: string }>()
      const page = results.slice(0, limit)
      const last = page.at(-1)
      // Rows are unique per ts, so one past the last row starts the next page without a repeat.
      const nextCursor =
        results.length > limit && last ? (order === 'newest' ? last.ts - 1 : last.ts + 1) : null
      const samples = page.map((r) => ({
        at: utcIso(r.ts),
        ...sample(topic, r.payload, includePayload),
      }))
      const body = samples.length
        ? samples.map((s) => `${s.at} ${valueText(s.confirmed ?? s.fields)}`).join('\n')
        : 'No rows recorded for that topic and range.'
      const more = nextCursor === null ? '' : `\n\nMore rows: pass cursor ${nextCursor}.`
      return {
        ...text(
          `${topic} (${table}, vehicle ${vehicle.id}), ${samples.length} rows\n\n${body}${more}`,
        ),
        structuredContent: {
          topic,
          vehicle_id: vehicle.id,
          table,
          samples,
          next_cursor: nextCursor,
        },
      }
    },
  )

  server.registerTool(
    'list_state_events',
    {
      description: [
        'List recorded lock and power changes, newest first: one row per change with its time, kind',
        '(lock or power) and value. Lock values are locked (all four doors) or unlocked (any door);',
        'power values are sleep, standby, ready or go. The value unknown marks where the recorder',
        'stopped knowing the state: the lock query fell back to GPS only, Rivian ended the session, or',
        `the feed was silent for over ${SILENCE_MS / 60_000} minutes (stamped with the last message time). The state stays`,
        'unknown until the next row. Pages hold up to',
        `${MAX_HISTORY} rows; pass next_cursor back as cursor for the next page (null when done). For energy`,
        'used while parked locked or unlocked use get_parked_energy; for other recorded topics use',
        'get_topic_history; for the live state use recorder_status. Returns text plus structured data,',
        'and "No lock or power changes" when nothing is recorded in the range.',
        RECORDED_READ_ONLY,
      ].join(' '),
      inputSchema: z.object({
        kind: z
          .enum(['lock', 'power'])
          .optional()
          .describe('Only lock or only power changes. Omit for both.'),
        since: dateArg('Only changes on or after this date'),
        until: dateArg('Only changes on or before this date'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_HISTORY)
          .default(DEFAULT_EVENTS)
          .describe(
            `Most rows to return, from 1 to ${MAX_HISTORY}. Defaults to ${DEFAULT_EVENTS}.`,
          ),
        cursor: z
          .number()
          .int()
          .optional()
          .describe('next_cursor from the previous page. It replaces until.'),
        vehicle_id: vehicleArg,
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ kind, since, until, limit, cursor, vehicle_id: requested }) => {
      const vehicle = await pickVehicle(env.DB, requested)
      if ('answer' in vehicle) return text(vehicle.answer)
      const from = since ? dayStart(since) : 0
      let to = until ? dayEnd(until) : Number.MAX_SAFE_INTEGER
      if (cursor !== undefined) to = Math.min(to, cursor)
      // Two more than the page: a lock and a power row can share the last ts, and the page
      // keeps both, so the cursor never splits a timestamp.
      const statement = env.DB.prepare(stateEventsPageSql(kind !== undefined))
      const { results } = await (kind
        ? statement.bind(vehicle.id, from, to, limit + 2, kind)
        : statement.bind(vehicle.id, from, to, limit + 2)
      ).all<{ kind: string; ts: number; value: string }>()
      const page = results.slice(0, limit)
      while (page.length < results.length && results[page.length].ts === page.at(-1)?.ts) {
        page.push(results[page.length])
      }
      const last = page.at(-1)
      const nextCursor = results.length > page.length && last ? last.ts - 1 : null
      const events = page.map((e) => ({ at: utcIso(e.ts), kind: e.kind, value: e.value }))
      const body = events.length
        ? events.map((e) => `${e.at} ${e.kind} ${e.value}`).join('\n')
        : 'No lock or power changes recorded in that range.'
      const more = nextCursor === null ? '' : `\n\nMore rows: pass cursor ${nextCursor}.`
      return {
        ...text(`${events.length} changes (vehicle ${vehicle.id})\n\n${body}${more}`),
        structuredContent: { vehicle_id: vehicle.id, events, next_cursor: nextCursor },
      }
    },
  )
}
