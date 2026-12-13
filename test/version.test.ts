import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { packageVersion } from '../src/version.ts'

test('packageVersion reports the version in package.json', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(packageVersion(), pkg.version)
})

test('packageVersion falls back when package.json is unreadable', () => {
  assert.equal(packageVersion(new URL('file:///nonexistent/package.json')), '0.0.0')
})
