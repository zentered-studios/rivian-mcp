import chalk from 'chalk'

// ── Colors ───────────────────────────────────────────────────────────
// Amber on forest green, shared with the cloud UI. Not Rivian's brand colors.

export const c = {
  brand: chalk.hex('#f0b43c'),
  dim: chalk.dim,
  bold: chalk.bold,
  red: chalk.red,
  yellow: chalk.yellow,
  green: chalk.hex('#2f7a4f'),
}

// ── Logo ─────────────────────────────────────────────────────────────

export function logo() {
  return c.brand('  ━0━━━━0━  ') + c.bold('rivian-mcp') + c.dim(' · unofficial')
}

// ── Section headers ──────────────────────────────────────────────────

export function section(title: string) {
  const bar = '━'.repeat(Math.max(0, 40 - title.length - 1))
  return c.brand(`${title} ${bar}`)
}

// ── Progress bar ─────────────────────────────────────────────────────

export function bar(
  value: number,
  max = 100,
  width = 20,
  opts: { filledChar?: string; emptyChar?: string } = {},
) {
  const pct = Math.max(0, Math.min(1, value / max))
  const filled = Math.round(pct * width)
  const empty = width - filled

  const filledChar = opts.filledChar || '█'
  const emptyChar = opts.emptyChar || '░'

  let color = c.green
  if (pct <= 0.2) color = c.red
  else if (pct <= 0.4) color = c.yellow

  const filledStr = color(filledChar.repeat(filled))
  const emptyStr = c.dim(emptyChar.repeat(empty))

  return `${filledStr}${emptyStr}`
}

// ── Key-value alignment ──────────────────────────────────────────────

export function kv(label: string, value: unknown, suffix = '', labelWidth = 18) {
  if (value === null || value === undefined) return null
  const padded = label.padEnd(labelWidth)
  return `  ${c.dim(padded)} ${value}${suffix}`
}

// ── Table ────────────────────────────────────────────────────────────

export function table(headers: string[], rows: unknown[][], colWidths: number[]) {
  const lines: string[] = []

  const headerLine = headers.map((h, i) => c.dim(h.padEnd(colWidths[i]))).join('  ')
  lines.push(`  ${headerLine}`)

  const separator = colWidths.map((w) => '─'.repeat(w)).join('──')
  lines.push(`  ${c.dim(separator)}`)

  for (const row of rows) {
    const line = row.map((cell, i) => String(cell).padEnd(colWidths[i])).join('  ')
    lines.push(`  ${line}`)
  }

  return lines.join('\n')
}

// ── Vehicle diagram (doors/windows) ──────────────────────────────────

type Corner = 'fl' | 'fr' | 'rl' | 'rr'

type DoorStates = Partial<Record<Corner, { closed?: unknown; locked?: unknown }>>

const DOOR_NAMES: Record<Corner, string> = {
  fl: 'front left',
  fr: 'front right',
  rl: 'rear left',
  rr: 'rear right',
}
const CORNERS: Corner[] = ['fl', 'fr', 'rl', 'rr']

const hasValue = (v: unknown) => v !== null && v !== undefined && v !== ''

/** One plain line: all locked, which doors are unlocked, or that the lock state is unknown. */
export function lockSummary(doors: DoorStates) {
  const unlocked: string[] = []
  const unknown: string[] = []
  for (const corner of CORNERS) {
    const locked = doors[corner]?.locked
    if (!hasValue(locked)) unknown.push(DOOR_NAMES[corner])
    else if (locked !== 'locked') unlocked.push(DOOR_NAMES[corner])
  }
  if (!unlocked.length && !unknown.length) return 'Vehicle locked'
  const parts: string[] = []
  if (unlocked.length) parts.push(`Vehicle unlocked: ${unlocked.join(', ')}`)
  if (unknown.length === CORNERS.length) return 'Lock state unknown'
  if (unknown.length) parts.push(`Lock state unknown: ${unknown.join(', ')}`)
  return parts.join('. ')
}

export function vehicleDiagram(doors: DoorStates) {
  // The glyph carries the state; color only reinforces it
  const dot = (closed: unknown, locked: unknown) => {
    if (closed === 'open') return c.red('○')
    if (locked === 'locked') return c.green('●')
    if (hasValue(locked)) return c.yellow('◐')
    if (closed === 'closed') return c.yellow('?')
    return c.dim('·')
  }

  const fl = dot(doors.fl?.closed, doors.fl?.locked)
  const fr = dot(doors.fr?.closed, doors.fr?.locked)
  const rl = dot(doors.rl?.closed, doors.rl?.locked)
  const rr = dot(doors.rr?.closed, doors.rr?.locked)

  return [
    `        ┌───────────┐`,
    `     ${fl} ─┤           ├─ ${fr}`,
    `        │           │`,
    `     ${rl} ─┤           ├─ ${rr}`,
    `        └───────────┘`,
    `    ${c.dim('● locked  ◐ unlocked  ○ open  ? lock unknown  · no data')}`,
  ].join('\n')
}

// ── Tire diagram ─────────────────────────────────────────────────────

export function tireDiagram(tires: Partial<Record<Corner, string | null>>) {
  const okColor = (value: string | null | undefined) => {
    if (!value) return '--'
    const lower = value.toLowerCase()
    if (lower === 'ok' || lower === 'normal') return c.green(value)
    return c.yellow(value)
  }

  const fl = okColor(tires.fl)
  const fr = okColor(tires.fr)
  const rl = okColor(tires.rl)
  const rr = okColor(tires.rr)

  // Right-pad visible text to fixed width before adding color
  const padLeft = (label: string, val: string, rawVal: string | null | undefined, width = 10) => {
    const visible = `${label}: ${rawVal || '--'}`
    const padding = ' '.repeat(Math.max(0, width - visible.length))
    return `${padding}${label}: ${val}`
  }

  const flLabel = padLeft('FL', fl, tires.fl)
  const rlLabel = padLeft('RL', rl, tires.rl)

  return [
    `    ${flLabel}  ┤ ├  FR: ${fr}`,
    `                │ │`,
    `    ${rlLabel}  ┤ ├  RR: ${rr}`,
  ].join('\n')
}

// ── Closures line ────────────────────────────────────────────────────

export function closureStatus(name: string, closed: unknown, locked: unknown) {
  const parts = [closed, locked].filter(Boolean)
  if (!parts.length) return null
  const allGood = closed === 'closed' && locked === 'locked'
  const icon = allGood ? c.green('✓') : c.yellow('○')
  return `  ${icon} ${name}: ${parts.join(', ')}`
}
