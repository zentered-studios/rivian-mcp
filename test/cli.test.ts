import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, test } from 'node:test'

// The CLI runs as a child process with its own home directory and a mocked fetch.
const home = mkdtempSync(join(tmpdir(), 'rivian-mcp-cli-'))
const dir = join(home, '.rivian-mcp')
const file = join(dir, 'session.json')
const root = join(import.meta.dirname, '..')

after(() => rmSync(home, { recursive: true, force: true }))
beforeEach(() => rmSync(dir, { recursive: true, force: true }))

const SIGNED_IN = { accessToken: 'access', userSessionToken: 'user', authenticated: true }

function save(session: object) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(file, JSON.stringify({ ...session, savedAt: Date.now() }), { mode: 0o600 })
}

function rivian(command: string, answers: object = {}, input = '') {
  const run = spawnSync(
    process.execPath,
    ['--import', join(root, 'test/mock-rivian.ts'), join(root, 'src/cli.ts'), command],
    {
      encoding: 'utf8',
      input,
      timeout: 20_000,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        USERPROFILE: home,
        NO_COLOR: '1',
        RIVIAN_EMAIL: 'owner@example.com',
        RIVIAN_PASSWORD: 'test-password',
        MOCK_RIVIAN: JSON.stringify(answers),
      },
    },
  )
  return { code: run.status, out: run.stdout, err: run.stderr }
}

test('logout deletes the saved session without contacting Rivian', () => {
  save(SIGNED_IN)
  const first = rivian('logout')
  assert.equal(first.code, 0)
  assert.match(first.out, /Signed out\. Deleted .*session\.json/)
  assert.equal(existsSync(file), false)
  assert.doesNotMatch(first.err, /\[mock\]/)

  const second = rivian('logout')
  assert.equal(second.code, 0)
  assert.match(second.out, /Not signed in\. No saved session\./)
})

test('help lists logout', () => {
  assert.match(rivian('help').out, /logout\s+Delete the saved session/)
})
