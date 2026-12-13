import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lockRecordingText } from '../src/mcp.ts'
import './support/cloudflare-stub.ts'

test('lockRecordingText names each lock recording state', () => {
  assert.equal(lockRecordingText({ state: 'on', detail: null }), 'on')
  assert.equal(
    lockRecordingText({ state: 'waiting', detail: null }),
    'waiting for the first lock value',
  )
  assert.equal(
    lockRecordingText({ state: 'off', detail: 'Rivian rejected the lock fields: [...]' }),
    'off, GPS only until the recorder restarts. Rivian rejected the lock fields: [...]',
  )
})
