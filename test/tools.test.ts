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
