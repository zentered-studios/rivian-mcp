import assert from 'node:assert/strict'
import { test } from 'node:test'
import './support/cloudflare-stub.ts'

const { providerOptions } = await import('../src/provider.ts')

const handler = { fetch: () => new Response() }

test('a connector grant renews on every refresh for 30 idle days', () => {
  const options = providerOptions('https://rec.example', handler, handler)
  assert.equal(options.refreshTokenIdleTTL, 30 * 24 * 60 * 60)
})
