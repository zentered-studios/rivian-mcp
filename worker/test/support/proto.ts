// A minimal protobuf writer for test fixtures. Each helper returns the bytes of one field;
// `payload` joins them into the base64 the recorder stores.

const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** A varint. Negative numbers become 64-bit two's complement, as protobuf sends int32 and int64. */
export function rawVarint(n: number | bigint): Uint8Array {
  let v = BigInt.asUintN(64, BigInt(n))
  const out: number[] = []
  do {
    const byte = Number(v & 0x7fn)
    v >>= 7n
    out.push(v ? byte | 0x80 : byte)
  } while (v)
  return Uint8Array.from(out)
}

const tag = (field: number, wire: number) => rawVarint(field * 8 + wire)

export const varint = (field: number, n: number | bigint) => concat([tag(field, 0), rawVarint(n)])

/** A sint32 or sint64: zigzag before the varint. */
export const sint = (field: number, n: number) => {
  const v = BigInt(n)
  return varint(field, (v << 1n) ^ (v < 0n ? -1n : 0n))
}

export function double(field: number, n: number): Uint8Array {
  const out = new Uint8Array(8)
  new DataView(out.buffer).setFloat64(0, n, true)
  return concat([tag(field, 1), out])
}

export function float(field: number, n: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setFloat32(0, n, true)
  return concat([tag(field, 5), out])
}

export const bytes = (field: number, value: Uint8Array) =>
  concat([tag(field, 2), rawVarint(value.length), value])

export const string = (field: number, value: string) =>
  bytes(field, new TextEncoder().encode(value))

/** A nested message made of the given fields. */
export const message = (field: number, ...fields: Uint8Array[]) => bytes(field, concat(fields))

/** Packed repeated varints. */
export const packed = (field: number, values: number[]) =>
  bytes(field, concat(values.map((v) => rawVarint(v))))

export const payload = (...fields: Uint8Array[]) => btoa(String.fromCharCode(...concat(fields)))
