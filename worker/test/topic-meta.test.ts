import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FIELD_META, TOPIC_TITLES } from '../src/topic-meta.ts'
import { MESSAGES } from '../src/topic-schemas.ts'
import { ALL_TOPICS } from '../src/topics.ts'

test('every recorded topic has one plain sentence as its title, and no other topic has one', () => {
  assert.deepEqual(Object.keys(TOPIC_TITLES).sort(), [...ALL_TOPICS].sort())
  for (const [rvm, title] of Object.entries(TOPIC_TITLES)) {
    assert.match(title, /^[A-Z0-9'].*\.$/, rvm)
    assert.doesNotMatch(title, /—/, `${rvm}: no em dash`)
  }
})

test('every FIELD_META key names a field of a known message', () => {
  for (const key of Object.keys(FIELD_META)) {
    const dot = key.lastIndexOf('.')
    const message = MESSAGES[key.slice(0, dot)]
    assert.ok(message, `${key}: no such message`)
    const names = Object.values(message.fields).map((f) => f.name)
    assert.ok(names.includes(key.slice(dot + 1)), `${key}: no such field`)
  }
})

// Catches drift after npm run gen:topic-schemas: a new unit or epoch comment needs an entry.
const UNIT_NOTE =
  /^(epoch (milli)?seconds|km\b|meters|m\/s|degrees|kg|bar|°C|percent|kWh|kW\b|Wh\/km|minutes|seconds|dBm|fraction)/i

test('every field whose upstream comment names a unit or an epoch has FIELD_META', () => {
  for (const [message, schema] of Object.entries(MESSAGES)) {
    for (const field of Object.values(schema.fields)) {
      if (field.note && UNIT_NOTE.test(field.note)) {
        const meta = FIELD_META[`${message}.${field.name}`]
        assert.ok(meta?.unit || meta?.as, `${message}.${field.name}: ${field.note}`)
      }
    }
  }
})
