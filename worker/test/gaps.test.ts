import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  describeGaps,
  GAP_MIN_MS,
  gapsView,
  missingKm,
  type OdometerSpan,
  odometerGaps,
  recordingGaps,
  silenceGaps,
} from '../src/gaps.ts'

const H = 3_600_000
const T0 = Date.UTC(2026, 11, 1)

const drive = (start: number, end: number, odoStart: number, odoEnd: number): OdometerSpan => ({
  startedAt: T0 + start * H,
  endedAt: T0 + end * H,
  distanceM: (odoEnd - odoStart) * 1000 || 5000,
  startOdometerKm: odoStart,
  endOdometerKm: odoEnd,
})

test('missingKm needs both odometers and at least 2 km', () => {
  assert.equal(missingKm(null, drive(0, 1, 10, 20)), null)
  assert.equal(missingKm(drive(0, 1, 10, 20), drive(2, 3, 21, 30)), null)
  assert.equal(missingKm(drive(0, 1, 10, 20), drive(2, 3, 62, 70)), 42)
  assert.equal(
    missingKm({ ...drive(0, 1, 10, 20), endOdometerKm: null }, drive(2, 3, 62, 70)),
    null,
  )
})

test('an odometer jump between drives is a gap from the end of one to the start of the next', () => {
  const drives = [drive(0, 1, 10, 20), drive(5, 6, 62, 70), drive(8, 9, 70, 80)]
  assert.deepEqual(odometerGaps(drives, T0, T0 + 24 * H), [
    { kind: 'odometer', from: T0 + H, to: T0 + 5 * H, km: 42 },
  ])
  assert.deepEqual(odometerGaps(drives, T0 + 6 * H, T0 + 24 * H), [], 'outside the period')
})

test('a power unknown marker until the next value is a silence', () => {
  const power = [
    { ts: T0, value: 'sleep' },
    { ts: T0 + H, value: 'unknown' },
    { ts: T0 + 3 * H, value: 'sleep' },
  ]
  assert.deepEqual(silenceGaps(power, T0, T0 + 24 * H, T0 + 24 * H), [
    { kind: 'silence', from: T0 + H, to: T0 + 3 * H, km: null },
  ])
})

test('a marker with no value after it is an ongoing silence', () => {
  const power = [{ ts: T0 - 48 * H, value: 'unknown' }]
  const gaps = silenceGaps(power, T0, T0 + 24 * H, T0 + 24 * H)
  assert.deepEqual(gaps, [{ kind: 'silence', from: T0 - 48 * H, to: null, km: null }])
  assert.deepEqual(gapsView(gaps, T0 + 24 * H), [
    {
      kind: 'silence',
      from: '2026-11-29T00:00:00Z',
      to: null,
      ongoing: true,
      hours: 72,
      km: null,
    },
  ])
})

test('silences shorter than GAP_MIN_MS are not reported', () => {
  const power = [
    { ts: T0, value: 'unknown' },
    { ts: T0 + GAP_MIN_MS - 1, value: 'sleep' },
  ]
  assert.deepEqual(silenceGaps(power, T0, T0 + 24 * H, T0 + 24 * H), [])
})

test('describeGaps names each gap and stays empty without one', () => {
  const now = T0 + 24 * H
  assert.equal(describeGaps([], now), '')
  const text = describeGaps(
    recordingGaps({
      drives: [drive(0, 1, 10, 20), drive(5, 6, 62, 70)],
      power: [
        { ts: T0 + 2 * H, value: 'unknown' },
        { ts: T0 + 4 * H, value: 'sleep' },
        { ts: T0 + 10 * H, value: 'unknown' },
      ],
      from: T0,
      to: now,
      now,
    }),
    now,
  )
  assert.equal(
    text,
    [
      'Missing data: 42 km driven without recording between 2026-12-01 01:00 UTC and 2026-12-01 05:00 UTC.',
      'Missing data: the recorder received nothing from 2026-12-01 02:00 UTC to 2026-12-01 04:00 UTC (2 h). Drives and charging in that time are not recorded.',
      'Missing data: no data from Rivian since 2026-12-01 10:00 UTC (14 h, ongoing). Drives and charging since then are not recorded; check recorder_status.',
    ].join('\n'),
  )
})
