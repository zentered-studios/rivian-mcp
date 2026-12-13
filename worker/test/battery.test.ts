import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseBattery } from '../src/battery.ts'

test('parseBattery reads the stored packEnergyKwh key as pack capacity', () => {
  // Rows in D1 keep the original key; the value is capacity, about 139 kWh at any SoC.
  const data = JSON.stringify({ socPct: 21, packEnergyKwh: 139.1, rangeKm: 90 })
  assert.deepEqual(parseBattery({ ts: 5, data }), [{ ts: 5, socPct: 21, packCapacityKwh: 139.1 }])
})

test('parseBattery keeps a sample without capacity and drops one without SoC', () => {
  assert.deepEqual(parseBattery({ ts: 5, data: '{"socPct":50}' }), [
    { ts: 5, socPct: 50, packCapacityKwh: null },
  ])
  assert.deepEqual(parseBattery({ ts: 5, data: '{"packEnergyKwh":139}' }), [])
})
