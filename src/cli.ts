#!/usr/bin/env node

import { createInterface } from 'node:readline'
import { formatOTAStatus, formatVehicleState } from './format.ts'
import { promptSecret } from './prompt.ts'
import * as rivian from './rivian-api.ts'
import { clearSession, loadSession, SESSION_FILE, saveSession } from './session.ts'
import { c, logo } from './ui.ts'

const session = rivian.emptySession()

// What session.json holds for this run: a full session, or a sign-in that waits for its code
let saved: 'session' | 'pending' | null = null

function prompt(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close()
      resolve(answer.trim())
    })
  })
}

async function ensureAuth() {
  const result = loadSession(session)
  if (result === true) {
    saved = 'session'
    return
  }

  // OTP was already initiated (e.g. via MCP login) - just complete it
  if (result === 'needs_otp') {
    saved = 'pending'
    const email = process.env.RIVIAN_EMAIL || (await prompt(`${c.dim('Rivian email:')} `))
    const code = await promptSecret(`${c.dim('Verification code:')} `)
    await rivian.validateOtp(session, email, code)
    // Rivian accepts a code once, so a failed save must not suggest retrying it
    saved = null
    saveSession(session)
    saved = 'session'
    return
  }

  let email = process.env.RIVIAN_EMAIL
  let password = process.env.RIVIAN_PASSWORD

  if (!email) email = await prompt(`${c.dim('Rivian email:')} `)
  if (!password) password = await promptSecret(`${c.dim('Rivian password:')} `)

  await rivian.createCsrfToken(session)
  const { mfa } = await rivian.login(session, email, password).catch((err) => {
    // There is no session yet, so a rejection is about the credentials
    if (err instanceof rivian.SessionExpiredError && err.definite) {
      throw new Error('Rivian rejected the sign-in. Check your email and password.')
    }
    throw err
  })

  if (mfa || rivian.needsOtp(session)) {
    const code = await promptSecret(`${c.dim('Verification code:')} `)
    await rivian.validateOtp(session, email, code)
  }

  saveSession(session)
  saved = 'session'
}

async function resolveVehicleId() {
  const user = rivian.required(await rivian.getUserInfo(session), 'account data')
  if (!user.vehicles?.length) throw new Error('No vehicles found on your Rivian account.')
  return user.vehicles[0].id
}

/**
 * What to do about session.json after a failure. Only a rejection by Rivian deletes it: a network
 * error, a server error or an unexpected page says nothing about the session.
 */
function nextStep(err: rivian.RivianError): string | null {
  if (!saved) return null
  const pending = saved === 'pending'
  const rejected =
    (err instanceof rivian.SessionExpiredError && err.definite) ||
    (pending && err.reason === 'OTP_TOKEN_EXPIRED')
  if (rejected) {
    try {
      // False means another process saved a new sign-in in the meantime; the next run uses it
      if (!clearSession(session)) return 'Run the command again.'
    } catch (e) {
      return `Could not delete ${SESSION_FILE}: ${(e as Error).message}. Delete it, then run the command again.`
    }
    return pending
      ? 'The pending sign-in was removed. Run the command again to get a new code.'
      : 'The saved session was removed. Run the command again to sign in.'
  }
  return pending
    ? 'The pending sign-in was kept. Run the command again to retry the code. To start over, run "npx rivian-mcp logout".'
    : 'The saved session was kept. To sign in from scratch, run "npx rivian-mcp logout".'
}

process.on('SIGINT', () => process.exit(130))

const command = process.argv[2]

if (!command || command === 'help' || command === '--help' || command === '-h') {
  console.log('')
  console.log(`  ${logo()}`)
  console.log('')
  console.log(`  ${c.dim('Usage:')} rivian ${c.brand('<command>')}`)
  console.log('')
  console.log(`  ${c.brand('ota')}      Check software update status`)
  console.log(`  ${c.brand('stats')}    Show full vehicle state`)
  console.log(`  ${c.brand('logout')}   Delete the saved session`)
  console.log(`  ${c.brand('help')}     Show this help message`)
  console.log('')
  process.exit(0)
}

try {
  if (command === 'logout') {
    console.log(
      clearSession() ? `Signed out. Deleted ${SESSION_FILE}` : 'Not signed in. No saved session.',
    )
    process.exit(0)
  }

  await ensureAuth()

  if (command === 'ota') {
    const vehicleId = await resolveVehicleId()
    const data = rivian.required(
      await rivian.getOTAUpdateDetails(session, vehicleId),
      'update data',
    )
    console.log('')
    console.log(`  ${logo()}`)
    console.log('')
    console.log(formatOTAStatus(data))
    console.log('')
  } else if (command === 'stats') {
    const vehicleId = await resolveVehicleId()
    const [state, settings] = await Promise.all([
      rivian.getVehicleState(session, vehicleId),
      rivian.getUserSettings(session).catch(() => null),
    ])
    const report = formatVehicleState(rivian.required(state, 'vehicle state'), settings)
    console.log('')
    console.log(`  ${logo()}`)
    console.log('')
    console.log(report)
    console.log('')
  } else {
    console.error(c.red(`Unknown command: ${command}`))
    console.error(c.dim('Run "rivian help" for usage.'))
    process.exit(1)
  }
} catch (e) {
  const err = e as rivian.RivianError
  if (err.code === 'ABORT_ERR') process.exit(130)
  console.error(`${c.red('Error:')} ${err.message}`)
  if (err.code) console.error(c.dim(`  Code: ${err.code}`))
  if (err.reason) console.error(c.dim(`  Reason: ${err.reason}`))
  const next = nextStep(err)
  if (next) console.error(next)
  process.exit(1)
}
