import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'
import { stripVTControlCharacters } from 'node:util'
import type { McpServer } from '@modelcontextprotocol/server'
import { emptySession } from '../src/rivian-api.ts'
import { registerQueryTools } from '../src/tools.ts'

afterEach(() => mock.restoreAll())

test('query tools report unavailable authentication as an MCP tool error', async () => {
  const handlers: (() => Promise<{ isError?: boolean; content: { text: string }[] }>)[] = []
  const server = {
    registerTool(
      _name: string,
      _config: unknown,
      handler: (args: object) => ReturnType<(typeof handlers)[number]>,
    ) {
      handlers.push(() => handler({}))
    },
  } as unknown as McpServer
  registerQueryTools(server, {
    session: async () => {
      throw new Error('Not logged in.')
    },
    vehicleId: async () => 'vehicle',
    signIn: 'Sign in again.',
  })
  assert.equal(handlers.length, 7)
  for (const handler of handlers) {
    const result = await handler()
    assert.equal(result.isError, true)
    assert.equal(result.content[0].text, 'Not logged in.')
  }
})

test('query tools report upstream failures as an MCP tool error', async () => {
  let handler: () => Promise<{ isError?: boolean; content: { text: string }[] }> = async () => {
    throw new Error('not registered')
  }
  const server = {
    registerTool(name: string, _config: unknown, callback: typeof handler) {
      if (name === 'rivian_get_ota_status') handler = callback
    },
  } as unknown as McpServer
  registerQueryTools(server, {
    session: async () => emptySession(),
    vehicleId: async () => {
      throw new Error('No vehicles found.')
    },
    signIn: 'Sign in again.',
  })
  const result = await handler()
  assert.equal(result.isError, true)
  assert.equal(result.content[0].text, 'No vehicles found.')
})

type ToolConfig = {
  annotations?: { readOnlyHint?: boolean }
  inputSchema?: { safeParse(value: unknown): { success: boolean } }
}

function registeredTools() {
  const tools = new Map<string, ToolConfig>()
  const server = {
    registerTool(name: string, config: ToolConfig) {
      tools.set(name, config)
    },
  } as unknown as McpServer
  registerQueryTools(server, {
    session: async () => emptySession(),
    vehicleId: async () => 'v',
    signIn: 'Sign in again.',
  })
  return tools
}

test('every query tool is registered with readOnlyHint true', () => {
  const tools = registeredTools()
  assert.equal(tools.size, 7)
  for (const [name, config] of tools) {
    assert.equal(config.annotations?.readOnlyHint, true, name)
  }
})

test('rivian_get_vehicle_state accepts plain property names', () => {
  const schema = registeredTools().get('rivian_get_vehicle_state')?.inputSchema
  assert.ok(schema)
  assert.equal(schema.safeParse({}).success, true)
  assert.equal(schema.safeParse({ properties: [] }).success, true)
  assert.equal(
    schema.safeParse({ properties: ['batteryLevel', 'doorFrontLeftLocked'] }).success,
    true,
  )
})

test('rivian_get_vehicle_state rejects names that could alter the query', () => {
  const schema = registeredTools().get('rivian_get_vehicle_state')?.inputSchema
  assert.ok(schema)
  for (const name of ['battery level', 'a }', '{ x', 'x { y }', '1abc', 'a-b', '', 'a\nb']) {
    assert.equal(schema.safeParse({ properties: [name] }).success, false, JSON.stringify(name))
  }
})

type ToolResult = { isError?: boolean; content: { text: string }[] }

/** Every query tool, called with no arguments against a mocked fetch. */
async function callAll(response: () => Response): Promise<Map<string, ToolResult>> {
  const handlers = new Map<string, (args: object) => Promise<ToolResult>>()
  const server = {
    registerTool(name: string, _config: unknown, handler: (args: object) => Promise<ToolResult>) {
      handlers.set(name, handler)
    },
  } as unknown as McpServer
  registerQueryTools(server, {
    session: async () => ({ ...emptySession(), accessToken: 'a', userSessionToken: 'u' }),
    vehicleId: async () => 'v',
    signIn: 'Reconnect the Rivian connector.',
  })
  const fetch = mock.method(globalThis, 'fetch', async () => response())
  const results = new Map<string, ToolResult>()
  for (const [name, handler] of handlers) results.set(name, await handler({}))
  assert.ok(fetch.mock.callCount() >= handlers.size)
  return results
}

const HTML_404 = () =>
  new Response('<!DOCTYPE html><html><body><h1>Page not found</h1></body></html>', {
    status: 404,
    headers: { 'Content-Type': 'text/html' },
  })

test('an HTML 404 from Rivian is not an expired session in any tool, and the page is not shown', async () => {
  const results = await callAll(HTML_404)
  assert.equal(results.size, 7)
  for (const [name, result] of results) {
    assert.equal(result.isError, true, name)
    assert.equal(
      result.content[0].text,
      'Rivian sent an unexpected response (HTTP 404). It may have blocked the request or moved the endpoint. Try again later.',
      name,
    )
    assert.doesNotMatch(result.content[0].text, /<|html/i, name)
  }
})

test('an UNAUTHENTICATED GraphQL error reads as an expired session in every tool', async () => {
  const results = await callAll(
    () =>
      new Response(
        JSON.stringify({
          data: null,
          errors: [{ message: 'Unauthenticated', extensions: { code: 'UNAUTHENTICATED' } }],
        }),
      ),
  )
  for (const [name, result] of results) {
    assert.equal(result.isError, true, name)
    assert.equal(
      result.content[0].text,
      'Rivian session expired. Reconnect the Rivian connector.',
      name,
    )
  }
})

test('HTTP 401 reads as an expired session', async () => {
  const results = await callAll(() => new Response('Unauthorized', { status: 401 }))
  assert.equal(
    results.get('rivian_get_user_info')?.content[0].text,
    'Rivian session expired. Reconnect the Rivian connector.',
  )
})

test('a null charging history is an error, not plain text', async () => {
  const results = await callAll(() => new Response(JSON.stringify({ data: { currentUser: null } })))
  const history = results.get('rivian_get_charging_history')
  assert.equal(history?.isError, true)
  assert.equal(
    history?.content[0].text,
    'Rivian returned no charging history, which usually means the session expired. Reconnect the Rivian connector.',
  )
  const user = results.get('rivian_get_user_info')
  assert.equal(user?.isError, true)
  assert.match(user?.content[0].text ?? '', /^Rivian returned no account data/)
})

test('a Rivian outage page is reported as unavailable, not as an expired session', async () => {
  const results = await callAll(
    () =>
      new Response('<html>Bad gateway</html>', {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      }),
  )
  for (const [name, result] of results) {
    assert.equal(result.isError, true, name)
    assert.equal(
      result.content[0].text,
      'Rivian API unavailable (HTTP 502). Try again later.',
      name,
    )
  }
})

test('a GraphQL validation error keeps its message and is not called an expired session', async () => {
  const results = await callAll(
    () =>
      new Response(
        JSON.stringify({
          errors: [
            {
              message: 'Cannot query field "nope" on type "VehicleState".',
              extensions: { code: 'GRAPHQL_VALIDATION_FAILED' },
            },
          ],
        }),
        { status: 400 },
      ),
  )
  const state = results.get('rivian_get_vehicle_state')
  assert.equal(state?.isError, true)
  assert.equal(state?.content[0].text, 'Cannot query field "nope" on type "VehicleState".')
})

type Handler = (args: object) => Promise<{ isError?: boolean; content: { text: string }[] }>

function toolHandler(tool: string): Handler {
  const handlers = new Map<string, Handler>()
  const server = {
    registerTool(name: string, _config: unknown, handler: Handler) {
      handlers.set(name, handler)
    },
  } as unknown as McpServer
  registerQueryTools(server, {
    session: async () => emptySession(),
    vehicleId: async () => 'v',
    signIn: 'Sign in again.',
  })
  const handler = handlers.get(tool)
  assert.ok(handler, tool)
  return handler
}

/** Answers each GraphQL operation from `responses`; a function value may throw. */
function mockOperations(responses: Record<string, unknown>) {
  const seen: string[] = []
  globalThis.fetch = (async (_url: unknown, options: RequestInit) => {
    const { operationName } = JSON.parse(options.body as string)
    seen.push(operationName)
    const answer = responses[operationName]
    const data = typeof answer === 'function' ? answer() : answer
    return { ok: true, json: async () => ({ data }) }
  }) as unknown as typeof fetch
  return seen
}

const rangeState = {
  vehicleState: {
    distanceToEmpty: { timeStamp: 't', value: 300 },
    batteryLevel: { timeStamp: 't', value: 80 },
  },
}

test('rivian_get_vehicle_state labels range with the account distance unit', async () => {
  const seen = mockOperations({
    GetVehicleState: rangeState,
    getUserSettings: {
      currentUser: { settings: { distanceUnit: { value: 'MILES' }, temperatureUnit: null } },
    },
  })
  const result = await toolHandler('rivian_get_vehicle_state')({})
  assert.equal(result.isError, undefined)
  // `vlt run` sets FORCE_COLOR, so the text holds color codes.
  assert.match(stripVTControlCharacters(result.content[0].text), /Range\s+300 mi$/m)
  assert.deepEqual(seen.sort(), ['GetVehicleState', 'getUserSettings'])
})

test('rivian_get_vehicle_state still answers when the settings query fails', async () => {
  mockOperations({
    GetVehicleState: rangeState,
    getUserSettings: () => {
      throw new Error('settings unavailable')
    },
  })
  const result = await toolHandler('rivian_get_vehicle_state')({})
  assert.equal(result.isError, undefined)
  assert.match(result.content[0].text, /km or mi, as set in the vehicle/)
})

test('rivian_get_vehicle_state skips the settings query when no field needs a unit', async () => {
  const seen = mockOperations({
    GetVehicleState: { vehicleState: { batteryLevel: { timeStamp: 't', value: 80 } } },
  })
  await toolHandler('rivian_get_vehicle_state')({ properties: ['batteryLevel'] })
  assert.deepEqual(seen, ['GetVehicleState'])
})
