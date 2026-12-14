// Decodes recorded Parallax payloads at read time. Pure, no I/O.
// Two labeled outputs per sample:
// - confirmedValues: fields checked against live payloads, with units in the key, or null.
// - decodeFields: every field under its upstream proto name (topic-schemas.ts, generated from
//   bretterer/rivian-python-client). That is upstream meaning, not verified here.
// Varints above 2^53 keep their exact digits as a string; see `Field.big` in parallax.ts.

import {
  CHARGING_RVMS,
  decodeCharging,
  decodeGnss,
  decodeOdometerKm,
  decodePowerState,
  type Field,
  fromBase64,
  RVM_GNSS,
  RVM_ODOMETER,
  RVM_POWER,
  readMessage,
} from './parallax.ts'
import { ENUMS, type FieldSchema, MESSAGES, TOPIC_MESSAGES } from './topic-schemas.ts'
import { DECODED_TOPICS, decodeTopic } from './topics.ts'

/** Nested messages below this depth show as hex. */
const MAX_DEPTH = 8

const VARINT_TYPES = new Set(['int32', 'int64', 'uint32', 'uint64', 'sint32', 'sint64', 'bool'])
const FIXED64_TYPES = new Set(['double', 'fixed64', 'sfixed64'])
const FIXED32_TYPES = new Set(['float', 'fixed32', 'sfixed32'])

/** Bytes fields that hold key material: shown as their length unless `secrets` is set. */
const SECRET_BYTES = /credential|spake|salt/
/** String fields that hold a signed key blob, as message suffix and field name. */
const SECRET_STRINGS = [{ message: '.SignedCloud', field: 'payload' }]

export interface DecodeOptions {
  /** Show key credentials instead of "<N bytes>". Defaults to false. */
  secrets?: boolean
}

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
const masked = (bytes: Uint8Array) => `<${bytes.length} bytes>`
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })

/** A safe integer as a number, anything larger as its exact digits. */
const integer = (n: bigint): number | string =>
  n >= BigInt(Number.MIN_SAFE_INTEGER) && n <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(n)
    : n.toString()

const float32 = (n: number) => Number(n.toPrecision(7))

/** The wire type a scalar, enum or message is sent with, unpacked. */
function wireOf(schema: FieldSchema): number {
  if (schema.kind === 'enum') return 0
  if (schema.kind === 'message') return 2
  if (VARINT_TYPES.has(schema.type)) return 0
  if (FIXED64_TYPES.has(schema.type)) return 1
  if (FIXED32_TYPES.has(schema.type)) return 5
  return 2
}

/** A varint as its schema type says. `raw` is the unsigned 64-bit value. */
function varintValue(schema: FieldSchema, raw: bigint): unknown {
  if (schema.kind === 'enum') {
    const n = Number(BigInt.asIntN(32, raw))
    return ENUMS[schema.type]?.[n] ?? n
  }
  switch (schema.type) {
    case 'bool':
      return raw !== 0n
    case 'int32':
      return Number(BigInt.asIntN(32, raw))
    case 'uint32':
      return Number(BigInt.asUintN(32, raw))
    case 'int64':
      return integer(BigInt.asIntN(64, raw))
    case 'sint32':
    case 'sint64': {
      const n = BigInt.asUintN(64, raw)
      return integer((n >> 1n) ^ -(n & 1n))
    }
    default:
      return integer(BigInt.asUintN(64, raw))
  }
}

/** A fixed-width scalar from its little-endian bytes. */
function fixedValue(type: string, view: DataView, at: number): unknown {
  switch (type) {
    case 'double':
      return view.getFloat64(at, true)
    case 'float':
      return float32(view.getFloat32(at, true))
    case 'fixed64':
      return integer(view.getBigUint64(at, true))
    case 'sfixed64':
      return integer(view.getBigInt64(at, true))
    case 'fixed32':
      return view.getUint32(at, true)
    default:
      return view.getInt32(at, true)
  }
}

/** The exact unsigned value of a varint field. */
const rawVarint = (f: Field): bigint => f.big ?? BigInt(f.value as number)

/** The value of a fixed-width field: readFields reads wire 1 and 5 as floats. */
function fixedField(type: string, f: Field): unknown {
  if (type === 'double') return f.value
  if (type === 'float') return float32(f.value as number)
  const bytes = new Uint8Array(f.wire === 1 ? 8 : 4)
  const view = new DataView(bytes.buffer)
  if (f.wire === 1) view.setFloat64(0, f.value as number, true)
  else view.setFloat32(0, f.value as number, true)
  return fixedValue(type, view, 0)
}

/** Packed repeated scalars: varints or fixed-width values back to back, or null if broken. */
function unpack(schema: FieldSchema, bytes: Uint8Array): unknown[] | null {
  const wire = wireOf(schema)
  const values: unknown[] = []
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let i = 0
  while (i < bytes.length) {
    if (wire === 0) {
      let raw = 0n
      let shift = 0n
      let byte: number
      do {
        if (i >= bytes.length) return null
        byte = bytes[i++]
        raw |= BigInt(byte & 0x7f) << shift
        shift += 7n
      } while (byte & 0x80)
      values.push(varintValue(schema, raw))
    } else {
      const size = wire === 1 ? 8 : 4
      if (i + size > bytes.length) return null
      values.push(fixedValue(schema.type, view, i))
      i += size
    }
  }
  return values
}

/** Printable UTF-8 text: no control characters but tab and line breaks. */
function printable(bytes: Uint8Array): string | null {
  try {
    const text = utf8.decode(bytes)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
    return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text) ? null : text
  } catch {
    return null
  }
}

/** A length-delimited field without a schema: text, a nested message, or hex. */
function guessBytes(bytes: Uint8Array, depth: number): unknown {
  const text = printable(bytes)
  if (text !== null) return text
  if (depth < MAX_DEPTH) {
    const { fields, complete } = readMessage(bytes)
    if (complete && fields.length > 0 && fields.every((f) => f.field > 0)) {
      return walk(null, fields, depth + 1, {})
    }
  }
  return hex(bytes)
}

function unknownValue(f: Field, depth: number): unknown {
  if (f.wire === 0) return integer(rawVarint(f))
  if (f.wire === 5) return float32(f.value as number)
  if (f.wire === 1) return f.value
  return guessBytes(f.value as Uint8Array, depth)
}

function knownValue(
  message: string,
  schema: FieldSchema,
  f: Field,
  depth: number,
  options: DecodeOptions,
): unknown {
  if (schema.kind === 'message') {
    const bytes = f.value as Uint8Array
    if (depth >= MAX_DEPTH) return hex(bytes)
    const { fields, complete } = readMessage(bytes)
    // Bytes that do not parse as a message are not this message: shown raw.
    return complete ? walk(schema.type, fields, depth + 1, options) : hex(bytes)
  }
  if (f.wire === 0) return varintValue(schema, rawVarint(f))
  if (f.wire !== 2) return fixedField(schema.type, f)
  const bytes = f.value as Uint8Array
  const secret =
    !options.secrets &&
    ((schema.type === 'bytes' && SECRET_BYTES.test(schema.name)) ||
      SECRET_STRINGS.some((s) => message.endsWith(s.message) && schema.name === s.field))
  if (secret) return masked(bytes)
  if (schema.type === 'bytes') return hex(bytes)
  return printable(bytes) ?? hex(bytes)
}

/** Decodes the fields of one message. `message` null: no schema, every field is unknown. */
function walk(
  message: string | null,
  fields: Field[],
  depth: number,
  options: DecodeOptions,
): Record<string, unknown> {
  const schema = message ? MESSAGES[message] : undefined
  const out: Record<string, unknown> = {}
  const add = (key: string, value: unknown, repeated: boolean) => {
    if (repeated) {
      const list = (out[key] as unknown[] | undefined) ?? []
      if (Array.isArray(value)) list.push(...value)
      else list.push(value)
      out[key] = list
    } else out[key] = value
  }
  const unknownSeen = new Map<number, number>()
  for (const f of fields) unknownSeen.set(f.field, (unknownSeen.get(f.field) ?? 0) + 1)
  for (const f of fields) {
    const field = schema?.fields[f.field]
    if (field) {
      const expected = wireOf(field)
      if (f.wire === expected) {
        add(field.name, knownValue(message as string, field, f, depth, options), !!field.repeated)
        continue
      }
      // Packed repeated scalars and enums arrive as one length-delimited field.
      if (field.repeated && f.wire === 2 && expected !== 2) {
        const values = unpack(field, f.value as Uint8Array)
        if (values) {
          add(field.name, values, true)
          continue
        }
      }
    }
    // No schema entry, or a wire type the schema does not allow.
    add(`unknown_${f.field}`, unknownValue(f, depth), (unknownSeen.get(f.field) ?? 0) > 1)
  }
  return out
}

/**
 * Every field of a topic payload under its upstream proto name, `unknown_<n>` for a field the
 * schema does not know or one sent with another wire type. {} for an empty payload, null for an
 * unknown topic or a payload that is not base64. Key credentials in
 * device_table.vas_keyper.devices show as "<N bytes>" unless `secrets` is set.
 */
export function decodeFields(
  rvm: string,
  payload: string,
  { secrets = false }: DecodeOptions = {},
): Record<string, unknown> | null {
  const message = TOPIC_MESSAGES[rvm]
  if (!message) return null
  let bytes: Uint8Array
  try {
    bytes = fromBase64(payload)
  } catch {
    return null
  }
  return walk(message, readMessage(bytes).fields, 0, { secrets })
}

const definedOnly = (data: Record<string, unknown>) => {
  const entries = Object.entries(data).filter(([, v]) => v !== undefined && v !== null)
  return entries.length ? Object.fromEntries(entries) : null
}

/**
 * Values checked against live payloads, with units in the key, or null. The same decoders the
 * recorder uses: decodeTopic, decodeCharging, decodeGnss, the power state and the odometer.
 */
export function confirmedValues(rvm: string, payload: string): Record<string, unknown> | null {
  try {
    if (CHARGING_RVMS.includes(rvm)) {
      const data = decodeCharging(rvm, payload)
      return data ? definedOnly(data) : null
    }
    if (rvm === RVM_GNSS) {
      const g = decodeGnss(payload)
      return g
        ? definedOnly({
            lat: g.lat,
            lon: g.lon,
            altM: g.alt,
            speedMps: g.speedMps,
            bearingDeg: g.bearing,
          })
        : null
    }
    if (rvm === RVM_POWER) return definedOnly({ powerState: decodePowerState(payload) })
    if (rvm === RVM_ODOMETER) return definedOnly({ odometerKm: decodeOdometerKm(payload) })
    return decodeTopic(rvm, payload)
  } catch {
    return null
  }
}

/** True when confirmedValues can return values for this topic. */
export function hasConfirmed(rvm: string): boolean {
  return (
    CHARGING_RVMS.includes(rvm) ||
    rvm === RVM_GNSS ||
    rvm === RVM_POWER ||
    rvm === RVM_ODOMETER ||
    DECODED_TOPICS.includes(rvm)
  )
}

/**
 * What a topic carries, from the comment on its upstream message, without the topic name
 * upstream puts first. Null when upstream says nothing more.
 */
export function topicNote(rvm: string): string | null {
  const note = MESSAGES[TOPIC_MESSAGES[rvm] ?? '']?.note
  if (!note) return null
  const rest = note
    .replace(
      /^[a-z_0-9]+(\.[a-zA-Z_0-9]+)+( and [a-z_0-9]+(\.[a-zA-Z_0-9]+)+)?( \(same shape\))?(\s*--\s*|\.\s*|\s+|$)/,
      '',
    )
    .trim()
  return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : null
}
