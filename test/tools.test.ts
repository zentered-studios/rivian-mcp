import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { McpServer } from '@modelcontextprotocol/server'
import { emptySession } from '../src/rivian-api.ts'
import { registerQueryTools } from '../src/tools.ts'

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
  registerQueryTools(server, { session: async () => emptySession(), vehicleId: async () => 'v' })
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

type Handler = (args: object) => Promise<{ isError?: boolean; content: { text: string }[] }>

function toolHandler(tool: string): Handler {
  const handlers = new Map<string, Handler>()
  const server = {
    registerTool(name: string, _config: unknown, handler: Handler) {
      handlers.set(name, handler)
    },
  } as unknown as McpServer
  registerQueryTools(server, { session: async () => emptySession(), vehicleId: async () => 'v' })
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
  assert.match(result.content[0].text, /Range\S*\s+\S*300\S* mi$/m)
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
