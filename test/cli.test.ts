import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { emptySession, type Session } from '../src/rivian-api.ts'

// The CLI runs as a child process with its own home directory and a mocked fetch.
const home = mkdtempSync(join(tmpdir(), 'rivian-mcp-cli-'))
// SESSION_FILE is resolved from the home directory at import time.
process.env.HOME = home
process.env.USERPROFILE = home
const { CONFIG_DIR, saveSession, SESSION_FILE: file } = await import('../src/session.ts')
const root = join(import.meta.dirname, '..')

after(() => rmSync(home, { recursive: true, force: true }))
beforeEach(() => rmSync(CONFIG_DIR, { recursive: true, force: true }))

const SIGNED_IN = { accessToken: 'access', userSessionToken: 'user' }
const PENDING = { otpToken: 'otp' }

const save = (tokens: Partial<Session>) => saveSession({ ...emptySession(), ...tokens })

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

const graphqlError = (code: string, reason?: string) => ({
  body: { data: null, errors: [{ message: 'Rejected', extensions: { code, reason } }] },
})
const LOGIN_OK = {
  CreateCSRFToken: {
    body: { data: { createCsrfToken: { csrfToken: 'c', appSessionToken: 'a' } } },
  },
  Login: { body: { data: { login: { accessToken: 'new', userSessionToken: 'new-user' } } } },
}

for (const [name, answer] of [
  ['HTTP 401', { status: 401, body: 'Unauthorized' }],
  ['UNAUTHENTICATED', graphqlError('UNAUTHENTICATED')],
] as const) {
  test(`a session Rivian rejects with ${name} is cleared, and the next run signs in`, () => {
    save(SIGNED_IN)
    const first = rivian('ota', { getUserInfo: answer })
    assert.equal(first.code, 1)
    assert.match(first.err, /Error: Rivian session expired\./)
    assert.match(first.err, /The saved session was removed\. Run the command again to sign in\./)
    assert.equal(existsSync(file), false)

    const second = rivian('ota', { ...LOGIN_OK, getUserInfo: { body: { data: {} } } })
    assert.match(second.err, /\[mock\] Login/)
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).accessToken, 'new')
  })
}

for (const [name, answer] of [
  ['a network error', { network: true }],
  ['HTTP 500', { status: 500, body: '<html></html>' }],
  ['HTTP 403', { status: 403, body: '<html></html>' }],
  ['HTTP 404', { status: 404, body: '<html></html>' }],
  ['a GraphQL server error', graphqlError('INTERNAL_SERVER_ERROR')],
  ['an empty account', { body: { data: { currentUser: null } } }],
] as const) {
  test(`${name} keeps the session and names logout`, () => {
    save(SIGNED_IN)
    const before = readFileSync(file, 'utf8')
    const run = rivian('ota', { getUserInfo: answer })
    assert.equal(run.code, 1)
    assert.equal(readFileSync(file, 'utf8'), before)
    assert.match(
      run.err,
      /The saved session was kept\. To sign in from scratch, run "npx rivian-mcp logout"\./,
    )
    assert.doesNotMatch(run.err, /Cannot read properties/)
  })
}

const ACCOUNT = { body: { data: { currentUser: { vehicles: [{ id: 'v1' }] } } } }

for (const [command, answers] of [
  ['ota', { getOTAUpdateDetails: { body: { data: { getVehicle: null } } } }],
  ['stats', { GetVehicleState: { body: { data: { vehicleState: null } } } }],
] as const) {
  test(`${command} without data for the vehicle fails and names logout`, () => {
    save(SIGNED_IN)
    const run = rivian(command, { getUserInfo: ACCOUNT, ...answers })
    assert.equal(run.code, 1)
    assert.match(run.err, /Error: Rivian returned no (update data|vehicle state)/)
    assert.match(run.err, /The saved session was kept\. .*"npx rivian-mcp logout"\./)
    assert.equal(existsSync(file), true)
  })
}

test('an expired OTP token is cleared, and the next run starts a new sign-in', () => {
  save(PENDING)
  const first = rivian(
    'ota',
    { LoginWithOTP: graphqlError('UNAUTHENTICATED', 'OTP_TOKEN_EXPIRED') },
    '123456\n',
  )
  assert.equal(first.code, 1)
  assert.match(first.err, /The pending sign-in was removed\. Run the command again/)
  assert.equal(existsSync(file), false)

  const second = rivian('ota', { ...LOGIN_OK, getUserInfo: { body: { data: {} } } })
  assert.match(second.err, /\[mock\] Login\n/)
})

for (const [name, answer] of [
  ['a wrong code', graphqlError('BAD_USER_INPUT', 'INVALID_OTP')],
  ['a network error', { network: true }],
  ['HTTP 503', { status: 503, body: '' }],
] as const) {
  test(`${name} during verification keeps the pending sign-in`, () => {
    save(PENDING)
    const before = readFileSync(file, 'utf8')
    const run = rivian('ota', { LoginWithOTP: answer }, '123456\n')
    assert.equal(run.code, 1)
    assert.equal(readFileSync(file, 'utf8'), before)
    assert.match(run.err, /The pending sign-in was kept\. .*"npx rivian-mcp logout"\./)
  })
}

// Root ignores file modes
const asRoot = process.getuid?.() === 0

test('a failed save after an accepted code does not say to retry the code', {
  skip: asRoot,
}, () => {
  save(PENDING)
  chmodSync(file, 0o400)
  const verified = { loginWithOTP: { accessToken: 'new', userSessionToken: 'new-user' } }
  const run = rivian('ota', { LoginWithOTP: { body: { data: verified } } }, '123456\n')
  assert.equal(run.code, 1)
  assert.match(run.err, /Error: EACCES/)
  assert.doesNotMatch(run.err, /retry the code/)
})

test('a rejected session that cannot be deleted names the file', { skip: asRoot }, () => {
  save(SIGNED_IN)
  chmodSync(CONFIG_DIR, 0o500)
  try {
    const run = rivian('ota', { getUserInfo: { status: 401, body: 'Unauthorized' } })
    assert.equal(run.code, 1)
    assert.match(run.err, /Could not delete .*session\.json: EACCES.* Delete it, then run/)
    assert.doesNotMatch(run.err, /\n {4}at /)
  } finally {
    chmodSync(CONFIG_DIR, 0o700)
  }
})

test('a password Rivian rejects does not read as an expired session', () => {
  const run = rivian('ota', { ...LOGIN_OK, Login: graphqlError('UNAUTHENTICATED') })
  assert.equal(run.code, 1)
  assert.match(run.err, /Error: Rivian rejected the sign-in\. Check your email and password\./)
  assert.doesNotMatch(run.err, /expired|saved session/)
  assert.equal(existsSync(file), false)
})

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

test('rivian-mcp logout works without a terminal', () => {
  save(SIGNED_IN)
  const run = spawnSync(process.execPath, [join(root, 'src/mcp-server.ts'), 'logout'], {
    encoding: 'utf8',
    input: '',
    timeout: 20_000,
    env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, NO_COLOR: '1' },
  })
  assert.equal(run.status, 0)
  assert.match(run.stdout, /Signed out\. Deleted .*session\.json/)
  assert.equal(existsSync(file), false)
})

test('help lists logout', () => {
  assert.match(rivian('help').out, /logout\s+Delete the saved session/)
})
