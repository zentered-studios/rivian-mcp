import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  age,
  describeRecorder,
  extraTopicsText,
  lockRecordingText,
  metricsText,
} from '../src/mcp.ts'
import type { RecorderStatus } from '../src/recorder.ts'
import './support/cloudflare-stub.ts'

test('lockRecordingText names each lock recording state', () => {
  assert.equal(lockRecordingText({ state: 'on', detail: null }), 'on')
  assert.equal(
    lockRecordingText({ state: 'on', detail: 'last lock query failed (1 of 3 in a row)' }),
    'on; last lock query failed (1 of 3 in a row)',
  )
  assert.equal(
    lockRecordingText({ state: 'waiting', detail: null }),
    'waiting for the first lock value',
  )
  assert.equal(
    lockRecordingText({ state: 'off', detail: 'Rivian rejected the lock fields: [...]' }),
    'off, GPS only until the recorder restarts. Rivian rejected the lock fields: [...]',
  )
})

const NOW = Date.UTC(2026, 11, 9, 1, 0)
const MIN = 60_000

function status(overrides: Partial<RecorderStatus> = {}): RecorderStatus {
  return {
    loggedIn: true,
    connected: true,
    vehicles: [{ id: 'v', name: 'Truck', model: 'R1T', modelYear: 2025 }],
    openDrives: [],
    lastMessageAt: NOW - 2 * MIN,
    stale: false,
    staleAfterMs: 10 * MIN,
    lastError: null,
    lastErrorAt: null,
    sessionAt: NOW - 3 * 24 * 60 * MIN,
    lockRecording: { state: 'on', detail: null },
    vehicleStates: [],
    extraTopics: { subscribed: 46, rejected: [], failed: [], throttled: [] },
    ...overrides,
  }
}

test('age reads in minutes, hours or days', () => {
  assert.equal(age(20_000), 'under a minute')
  assert.equal(age(2 * MIN), '2 min')
  assert.equal(age(89 * MIN), '89 min')
  assert.equal(age(192.3 * 60 * MIN), '8.0 days')
  assert.equal(age(5 * 60 * MIN), '5.0 h')
})

test('a healthy recorder reads ok with the message age and sign-in time', () => {
  const text = describeRecorder(status(), NOW)
  const lines = text.split('\n')
  assert.equal(lines[0], 'Recording: ok')
  assert.equal(lines[1], 'Logged in: yes (signed in 2026-12-06T01:00:00Z, 3.0 days ago)')
  assert.match(text, /^Last message: 2026-12-09T00:58:00Z \(2 min ago\)$/m)
  const lock = lines.findIndex((l) => l.startsWith('Lock recording:'))
  assert.equal(lines[lock + 1], 'Extra topics: 46 subscribed')
})

test('extraTopicsText lists rejected, failed and over-budget topics only when there are some', () => {
  assert.equal(
    extraTopicsText({ subscribed: 46, rejected: [], failed: [], throttled: [] }),
    '46 subscribed',
  )
  assert.equal(
    extraTopicsText({
      subscribed: 44,
      rejected: ['body.windows.states', 'charging.smart_charging.settings'],
      failed: ['dynamics.vehicle.range'],
      throttled: ['dynamics.vehicle.gear'],
    }),
    '44 subscribed, rejected: body.windows.states, charging.smart_charging.settings, failed on this connection: dynamics.vehicle.range, over budget: dynamics.vehicle.gear',
  )
})

test('a stale recorder says so on the first line even when logged in and connected', () => {
  const text = describeRecorder(
    status({
      stale: true,
      lastMessageAt: NOW - 192.3 * 60 * MIN,
      lastError: 'No data from Rivian for 11 min. Rivian sent an unexpected response (HTTP 404).',
      lastErrorAt: NOW - 5 * MIN,
    }),
    NOW,
  )
  const lines = text.split('\n')
  assert.equal(
    lines[0],
    'Recording: STALE, no data from Rivian for 8.0 days (threshold 10 min). Logged in and connected do not mean data arrives. If this lasts, reconnect the Rivian connector.',
  )
  assert.equal(lines[1].startsWith('Logged in: yes'), true)
  assert.equal(lines[2], 'Connected: yes')
  assert.match(text, /^Last error: No data from Rivian for 11 min\. .* \(2026-12-09T00:55:00Z\)$/m)
})

test('a signed-out recorder asks for a reconnect and shows no sign-in time', () => {
  const text = describeRecorder(status({ loggedIn: false, stale: false }), NOW)
  assert.equal(text.split('\n')[0], 'Recording: signed out. Reconnect the Rivian connector.')
  assert.match(text, /^Logged in: no, reconnect the Rivian connector$/m)
})

test('a recorder with no message yet says none recorded', () => {
  const text = describeRecorder(status({ lastMessageAt: null, stale: true }), NOW)
  assert.match(text, /^Recording: STALE, no data from Rivian for over 10 min/)
  assert.match(text, /^Last message: none recorded$/m)
})

test('a status from a Recorder without metrics reads fine and has no metrics line', () => {
  // A new Worker can call a Recorder that still runs the code from before metrics.
  const old = status()
  delete old.metrics
  const text = describeRecorder(old, NOW)
  assert.doesNotMatch(text, /^Metrics:/m)
  assert.match(text, /^Extra topics: 46 subscribed$/m)
})

test('the metrics line shows the version, the backfill state and a repair point', () => {
  const text = describeRecorder(
    status({ metrics: { version: 1, backfill: 'running', repairFrom: NOW - 60 * MIN } }),
    NOW,
  )
  assert.match(text, /^Metrics: version 1, backfill running, repair from 2026-12-09T00:00:00Z$/m)
  assert.equal(
    metricsText({ version: 2, backfill: 'paused (daily cap)', repairFrom: null }),
    'version 2, backfill paused (daily cap)',
  )
})
