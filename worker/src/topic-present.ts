// Readable topic fields for the topic tools. Pure, no I/O. Built on decodeFields: the same
// upstream names, with the unit appended to the key, short enum labels, ISO UTC times and a note
// on every field upstream has no meaning for. See topic-meta.ts for the curated units and notes.

import { utcIso } from './timezone.ts'
import { type DecodeOptions, decodeFields } from './topic-decode.ts'
import { FIELD_META, type FieldMeta, UNIT_SUFFIX } from './topic-meta.ts'
import { ENUMS, type FieldSchema, MESSAGES, TOPIC_MESSAGES } from './topic-schemas.ts'

export const UNKNOWN_NOTE = 'Unknown: upstream has no meaning for this field'

/** Field names that carry no meaning: field_3, unknown_7, a single letter. */
const UNKNOWN_NAME = /^(field_\d+|unknown_\d+|[a-z])$/
/** Field names that hold a time; shown as ISO UTC when the value is epoch milliseconds. */
const TIME_NAME = /(^|_)(timestamp|time|at)$/
const MIN_EPOCH_MS = 1e12
const MAX_EPOCH_MS = 4e12

export interface Presented {
  fields: Record<string, unknown>
  /** Notes by output path; `[]` marks every item of a list. */
  notes: Record<string, string>
}

const prefixes = new Map<string, number>()

/** Tokens every name of an enum starts with, leaving at least one token of each name. */
function commonPrefix(type: string): number {
  const cached = prefixes.get(type)
  if (cached !== undefined) return cached
  const names = Object.values(ENUMS[type] ?? {}).map((n) => n.split('_'))
  let k = 0
  if (names.length > 0) {
    const shortest = Math.min(...names.map((n) => n.length))
    while (k < shortest - 1 && names.every((n) => n[k] === names[0][k])) k++
  }
  prefixes.set(type, k)
  return k
}

/**
 * A short label for an enum value: the name without the common prefix of the enum, lower case,
 * with spaces. RANGE_THRESHOLD_NORMAL reads `normal`. A number the enum does not name reads
 * `unknown (17)`.
 */
export function enumLabel(type: string, value: string | number): string {
  const name = typeof value === 'number' ? ENUMS[type]?.[value] : value
  if (name === undefined) return `unknown (${value})`
  return name.split('_').slice(commonPrefix(type)).join(' ').toLowerCase()
}

/** The key with the unit suffix, unless the name already ends with it. */
function keyWithUnit(name: string, meta: FieldMeta | undefined): string {
  const suffix = meta?.unit ? UNIT_SUFFIX[meta.unit] : ''
  return suffix && !name.endsWith(suffix) ? `${name}${suffix}` : name
}

function timeValue(name: string, meta: FieldMeta | undefined, value: unknown): unknown {
  if (typeof value !== 'number' || !Number.isFinite(value) || meta?.as === 'raw') return value
  if (meta?.as === 'epoch_ms') return value > 0 ? utcIso(value) : value
  if (meta?.as === 'epoch_s') return value > 0 ? utcIso(value * 1000) : value
  if (TIME_NAME.test(name) && value >= MIN_EPOCH_MS && value <= MAX_EPOCH_MS) return utcIso(value)
  return value
}

function noteFor(name: string, schema: FieldSchema | undefined, meta: FieldMeta | undefined) {
  if (meta?.note) return meta.note
  const unknown =
    meta?.unknown ||
    (schema?.note !== undefined && /^(unknown|unmapped)/i.test(schema.note)) ||
    UNKNOWN_NAME.test(name)
  return unknown ? UNKNOWN_NOTE : undefined
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function present(
  message: string | null,
  data: Record<string, unknown>,
  path: string,
  notes: Record<string, string>,
): Record<string, unknown> {
  const schemaFields = message ? Object.values(MESSAGES[message]?.fields ?? {}) : []
  const out: Record<string, unknown> = {}
  for (const [name, raw] of Object.entries(data)) {
    const schema = schemaFields.find((f) => f.name === name)
    const meta = message ? FIELD_META[`${message}.${name}`] : undefined
    const key = keyWithUnit(name, meta)
    const at = path ? `${path}.${key}` : key
    const note = noteFor(name, schema, meta)
    if (note) notes[at] = note
    const one = (value: unknown, itemPath: string): unknown => {
      if (isRecord(value)) {
        return present(schema?.kind === 'message' ? schema.type : null, value, itemPath, notes)
      }
      if (schema?.kind === 'enum' && (typeof value === 'string' || typeof value === 'number')) {
        return enumLabel(schema.type, value)
      }
      return timeValue(name, meta, value)
    }
    out[key] = Array.isArray(raw) ? raw.map((v) => one(v, `${at}[]`)) : one(raw, at)
  }
  return out
}

/**
 * Every field of a topic payload in readable form, or null for an unknown topic or a payload
 * that is not base64. Key credentials stay masked unless `secrets` is set, as in decodeFields.
 */
export function presentFields(
  rvm: string,
  payload: string,
  options: DecodeOptions = {},
): Presented | null {
  const decoded = decodeFields(rvm, payload, options)
  if (!decoded) return null
  const notes: Record<string, string> = {}
  return { fields: present(TOPIC_MESSAGES[rvm] ?? null, decoded, '', notes), notes }
}

/**
 * `key value` pairs for a text line. Nested keys join with dots, list items carry their
 * 1-based index; a list of plain values joins with commas.
 */
export function fieldPairs(value: unknown, prefix = ''): string[] {
  const label = (v: unknown) => (prefix ? `${prefix} ${v}` : String(v))
  if (Array.isArray(value)) {
    if (value.every((v) => v === null || typeof v !== 'object')) return [label(value.join(', '))]
    return value.flatMap((v, i) => fieldPairs(v, `${prefix}[${i + 1}]`))
  }
  if (isRecord(value)) {
    const entries = Object.entries(value)
    if (entries.length === 0) return prefix ? [label('{}')] : []
    return entries.flatMap(([k, v]) => fieldPairs(v, prefix ? `${prefix}.${k}` : k))
  }
  return [label(value)]
}
