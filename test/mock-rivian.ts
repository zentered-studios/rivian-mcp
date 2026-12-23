// Preloaded into the CLI by test/cli.test.ts. Answers every request from MOCK_RIVIAN, a JSON list
// of { status?, body?, network? } keyed by operation name, and lets a pipe act as the terminal.
type Answer = { status?: number; body?: unknown; network?: boolean }

const answers: Record<string, Answer> = JSON.parse(process.env.MOCK_RIVIAN || '{}')

globalThis.fetch = async (_url, init) => {
  const { operationName } = JSON.parse(String(init?.body))
  console.error(`[mock] ${operationName}`)
  const answer = answers[operationName]
  if (!answer) throw new Error(`no mock for ${operationName}`)
  if (answer.network) throw new TypeError('fetch failed')
  const body = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body)
  return new Response(body, { status: answer.status ?? 200 })
}

process.stdin.isTTY = true
process.stdin.setRawMode = () => process.stdin
