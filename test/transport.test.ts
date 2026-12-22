import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'
import {
  emptySession,
  getUserInfo,
  getVehicles,
  SessionExpiredError,
  validateOtp,
} from '../src/rivian-api.ts'

afterEach(() => mock.restoreAll())

test('Rivian requests supply a bounded abort signal', async () => {
  const controller = new AbortController()
  const timeout = mock.method(AbortSignal, 'timeout', () => controller.signal)
  const fetch = mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    assert.equal(options.signal, controller.signal)
    return new Response(JSON.stringify({ data: { currentUser: { firstName: 'Test' } } }))
  })
  const result = await getUserInfo(emptySession())
  assert.equal(result.firstName, 'Test')
  assert.deepEqual(timeout.mock.calls[0].arguments, [30_000])
  assert.equal(fetch.mock.callCount(), 1)
})

test('an aborted Rivian request fails with a useful error and is not retried', async () => {
  const controller = new AbortController()
  mock.method(AbortSignal, 'timeout', () => controller.signal)
  const fetch = mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
        once: true,
      })
    })
  })
  const request = getUserInfo(emptySession())
  controller.abort(new DOMException('Request timed out', 'TimeoutError'))
  await assert.rejects(request, /Network error contacting Rivian API: Request timed out/)
  assert.equal(fetch.mock.callCount(), 1)
})

test('an expired OTP token is a bad code, not an expired session', async () => {
  mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        JSON.stringify({
          errors: [
            {
              message: 'OTP token expired',
              extensions: { code: 'UNAUTHENTICATED', reason: 'OTP_TOKEN_EXPIRED' },
            },
          ],
        }),
      ),
  )
  const session = { ...emptySession(), otpToken: 'otp' }
  await assert.rejects(validateOtp(session, 'owner@example.com', '123456'), (err: Error) => {
    assert.ok(!(err instanceof SessionExpiredError))
    assert.equal(err.message, 'OTP token expired')
    return true
  })
})

test('getVehicles treats a null user as a probable expiry, not a crash', async () => {
  mock.method(
    globalThis,
    'fetch',
    async () => new Response(JSON.stringify({ data: { currentUser: null } })),
  )
  await assert.rejects(getVehicles(emptySession()), (err: Error) => {
    assert.ok(err instanceof SessionExpiredError)
    assert.equal(err.definite, false)
    return true
  })
})

test('only HTTP 401 and UNAUTHENTICATED are definite expiries', async () => {
  const definite = async (response: Response) => {
    mock.method(globalThis, 'fetch', async () => response)
    try {
      await getUserInfo(emptySession())
    } catch (err) {
      mock.restoreAll()
      return err instanceof SessionExpiredError ? err.definite : null
    }
    return null
  }
  assert.equal(await definite(new Response('', { status: 401 })), true)
  assert.equal(
    await definite(
      new Response(JSON.stringify({ errors: [{ extensions: { code: 'UNAUTHENTICATED' } }] })),
    ),
    true,
  )
  for (const status of [200, 403, 404, 503]) {
    assert.equal(await definite(new Response('<html></html>', { status })), null, `HTTP ${status}`)
  }
})

// Rivian retired an endpoint with a 404 HTML page for every caller (issue #86).
test('HTTP 403, 404 and a page that is not JSON are not reported as an expired session', async () => {
  for (const [status, body] of [
    [403, '<html></html>'],
    [404, '<html></html>'],
    [404, '{}'],
    [200, '<html></html>'],
  ] as const) {
    mock.method(globalThis, 'fetch', async () => new Response(body, { status }))
    await assert.rejects(getUserInfo(emptySession()), (err: Error) => {
      assert.ok(!(err instanceof SessionExpiredError), `HTTP ${status}`)
      assert.equal(
        err.message,
        `Rivian sent an unexpected response (HTTP ${status}). It may have blocked the request or moved the endpoint. Try again later.`,
      )
      return true
    })
    mock.restoreAll()
  }
})
