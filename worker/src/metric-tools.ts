// MCP tools over the decoded metrics: list_metrics and get_metric_series. The metrics table for
// most metrics, JSON in charge_samples for the charging ones (metrics.ts). All read only. Table,
// metric and JSON path come from the METRICS catalog, never from input.

import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { text } from '../../src/tools.ts'
import { DAY_MS } from './battery.ts'
import { dateArg, dayEnd, dayStart, RECORDED_READ_ONLY } from './mcp.ts'
import { METRIC_NAMES, METRICS, type MetricDef, metricDef } from './metrics.ts'
import {
  chargeMetricBoundsSql,
  METRIC_BOUNDS_SQL,
  type MetricSourceSpec,
  metricBucketsSql,
  metricRowsSql,
} from './queries.ts'
import { utcIso } from './timezone.ts'
import { enumLabel } from './topic-present.ts'
import { pickVehicle, vehicleArg } from './topic-tools.ts'

const MAX_ROWS = 500
const DEFAULT_ROWS = 200
const DEFAULT_SERIES_DAYS = 7
const BUCKET_MS = { hour: 3_600_000, day: DAY_MS } as const

/** The rows of a metric: the spec for queries.ts and the key bound as ?2. */
function source(def: MetricDef): { spec: MetricSourceSpec; key: string } {
  return def.from === 'metrics'
    ? { spec: 'metrics', key: def.metric }
    : { spec: { jsonPaths: def.from.jsonPaths }, key: def.from.rvm }
}

/** A state's label: stored for topic metrics, from the enum for charging states. */
function label(def: MetricDef, value: number | null, stored: string | null): string | null {
  if (stored !== null) return stored
  if (def.from !== 'metrics' && def.from.enumType && value !== null) {
    return enumLabel(def.from.enumType, value)
  }
  return null
}

/** The reading of one row: a number, or a label for a state. */
const reading = (def: MetricDef, value: number | null, stored: string | null) =>
  def.kind === 'state' ? label(def, value, stored) : value

const unitText = (def: MetricDef) => (def.unit ? ` ${def.unit}` : '')

interface Bounds {
  first_ts: number | null
  last_ts: number | null
  value: number | null
  label: string | null
}

async function metricBounds(db: D1Database, vehicleId: string): Promise<Map<string, Bounds>> {
  const out = new Map<string, Bounds>()
  const table = METRICS.filter((m) => m.from === 'metrics').map((m) => m.metric)
  const { results } = await db
    .prepare(METRIC_BOUNDS_SQL)
    .bind(vehicleId, JSON.stringify(table))
    .all<Bounds & { metric: string }>()
  for (const r of results) out.set(r.metric, r)
  for (const def of METRICS) {
    if (def.from === 'metrics') continue
    const row = await db
      .prepare(chargeMetricBoundsSql(def.from.jsonPaths))
      .bind(vehicleId, def.from.rvm)
      .first<Bounds>()
    if (row) out.set(def.metric, row)
  }
  return out
}

export function registerMetricTools(server: McpServer, env: Env): void {
  server.registerTool(
    'list_metrics',
    {
      description: [
        `List the ${METRICS.length} decoded metrics the recorder keeps, such as range_km, tire_fl_bar,`,
        'parked_24h_kwh and soc_pct: per metric its unit, what it is, the topic it comes from, whether',
        'its field is confirmed against live payloads or upstream meaning only, the times of its first',
        'and latest row, and the latest value (a label for states such as location). Metrics never',
        'recorded show null times. Use it to find a metric name and see what is recorded; for one',
        'metric over time use get_metric_series; for raw topic values use get_topic_snapshot.',
        'Returns text plus structured data.',
        RECORDED_READ_ONLY,
      ].join(' '),
      inputSchema: z.object({ vehicle_id: vehicleArg }),
      annotations: { readOnlyHint: true },
    },
    async ({ vehicle_id: requested }) => {
      const vehicle = await pickVehicle(env.DB, requested)
      if ('answer' in vehicle) return text(vehicle.answer)
      const bounds = await metricBounds(env.DB, vehicle.id)
      const metrics = METRICS.map((def) => {
        const b = bounds.get(def.metric)
        const latest = b && b.last_ts !== null ? reading(def, b.value, b.label) : null
        return {
          metric: def.metric,
          unit: def.unit,
          kind: def.kind,
          description: def.description,
          source: def.source,
          topic: def.topic,
          first_at: b?.first_ts == null ? null : utcIso(b.first_ts),
          last_at: b?.last_ts == null ? null : utcIso(b.last_ts),
          latest,
        }
      })
      const lines = metrics.map((m) => {
        const def = metricDef(m.metric) as MetricDef
        const when =
          m.last_at === null
            ? 'never recorded'
            : `latest ${m.latest}${unitText(def)} at ${m.last_at}, first ${m.first_at}`
        return `${m.metric}: ${when}. ${m.description} (${m.source}, ${m.topic})`
      })
      const recorded = metrics.filter((m) => m.last_at !== null).length
      return {
        ...text(
          [
            `${metrics.length} metrics, ${recorded} recorded (vehicle ${vehicle.id})`,
            '',
            ...lines,
          ].join('\n'),
        ),
        structuredContent: { vehicle_id: vehicle.id, metrics },
      }
    },
  )

  server.registerTool(
    'get_metric_series',
    {
      description: [
        'Get one decoded metric over time, oldest first: every recorded row, or hourly or daily UTC',
        'buckets with count, min, max, avg and the last value. States such as location or gear give',
        'count and last only. Rows mark stored changes, not a fixed interval, so avg is not',
        `time-weighted. Covers the last ${DEFAULT_SERIES_DAYS} days unless since or until say otherwise. Pages hold up to`,
        `${MAX_ROWS} rows or buckets; pass next_cursor back as cursor for the next page (null when done).`,
        'To find metric names use list_metrics; for raw topic rows use get_topic_history. Returns',
        'text plus structured data, and "No rows" when nothing is recorded in the range.',
        RECORDED_READ_ONLY,
      ].join(' '),
      inputSchema: z.object({
        metric: z
          .enum(METRIC_NAMES)
          .describe('Metric name from list_metrics, for example range_km or tire_fl_bar.'),
        since: dateArg(
          `Only rows on or after this date. Defaults to ${DEFAULT_SERIES_DAYS} days before until`,
        ),
        until: dateArg('Only rows on or before this date. Defaults to now'),
        bucket: z
          .enum(['none', 'hour', 'day'])
          .default('none')
          .describe('none for every row, hour or day for UTC buckets. Defaults to none.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_ROWS)
          .default(DEFAULT_ROWS)
          .describe(
            `Most rows or buckets to return, from 1 to ${MAX_ROWS}. Defaults to ${DEFAULT_ROWS}.`,
          ),
        cursor: z
          .number()
          .int()
          .optional()
          .describe('next_cursor from the previous page. It replaces since.'),
        vehicle_id: vehicleArg,
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ metric, since, until, bucket, limit, cursor, vehicle_id: requested }) => {
      const def = metricDef(metric) as MetricDef
      const vehicle = await pickVehicle(env.DB, requested)
      if ('answer' in vehicle) return text(vehicle.answer)
      const to = until ? dayEnd(until) : Date.now()
      let from = since ? dayStart(since) : to - DEFAULT_SERIES_DAYS * DAY_MS
      if (cursor !== undefined) from = Math.max(from, cursor)
      const { spec, key } = source(def)
      const head = `${metric}${def.unit ? ` (${def.unit})` : ''}, vehicle ${vehicle.id}`
      if (bucket === 'none') {
        const { results } = await env.DB.prepare(metricRowsSql(spec))
          .bind(vehicle.id, key, from, to, limit + 1)
          .all<{ ts: number; value: number | null; label: string | null }>()
        const page = results.slice(0, limit)
        const last = page.at(-1)
        const nextCursor = results.length > limit && last ? last.ts + 1 : null
        const rows = page.map((r) =>
          def.kind === 'state'
            ? { at: utcIso(r.ts), label: label(def, r.value, r.label) }
            : { at: utcIso(r.ts), value: r.value },
        )
        const body = rows.length
          ? rows
              .map((r) => `${r.at} ${'label' in r ? r.label : `${r.value}${unitText(def)}`}`)
              .join('\n')
          : 'No rows recorded for that metric and range.'
        const more = nextCursor === null ? '' : `\n\nMore rows: pass cursor ${nextCursor}.`
        return {
          ...text(`${head}, ${rows.length} rows\n\n${body}${more}`),
          structuredContent: {
            metric,
            unit: def.unit,
            vehicle_id: vehicle.id,
            bucket,
            rows,
            next_cursor: nextCursor,
          },
        }
      }
      const size = BUCKET_MS[bucket]
      const { results } = await env.DB.prepare(metricBucketsSql(spec))
        .bind(vehicle.id, key, from, to, size, limit + 1)
        .all<{
          from_ts: number
          n: number
          min: number | null
          max: number | null
          avg: number | null
          last: number | null
          last_label: string | null
        }>()
      const page = results.slice(0, limit)
      const last = page.at(-1)
      const nextCursor = results.length > limit && last ? last.from_ts + size : null
      const round = (x: number | null) => (x === null ? null : Number(x.toFixed(3)))
      const buckets = page.map((b) =>
        def.kind === 'state'
          ? { from: utcIso(b.from_ts), n: b.n, last: label(def, b.last, b.last_label) }
          : {
              from: utcIso(b.from_ts),
              n: b.n,
              min: round(b.min),
              max: round(b.max),
              avg: round(b.avg),
              last: round(b.last),
            },
      )
      const body = buckets.length
        ? buckets
            .map((b) =>
              'min' in b
                ? `${b.from} n ${b.n}, min ${b.min}, max ${b.max}, avg ${b.avg}, last ${b.last}${unitText(def)}`
                : `${b.from} n ${b.n}, last ${b.last}`,
            )
            .join('\n')
        : 'No rows recorded for that metric and range.'
      const more = nextCursor === null ? '' : `\n\nMore buckets: pass cursor ${nextCursor}.`
      return {
        ...text(`${head}, ${buckets.length} ${bucket} buckets (UTC)\n\n${body}${more}`),
        structuredContent: {
          metric,
          unit: def.unit,
          vehicle_id: vehicle.id,
          bucket,
          buckets,
          next_cursor: nextCursor,
        },
      }
    },
  )
}
