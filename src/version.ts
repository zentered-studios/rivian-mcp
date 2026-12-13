// The package version for the MCP serverInfo. Git keeps package.json at 1.0.0 and
// semantic-release writes the real version at publish time, so read it at runtime.
// src/ and the bundled dist/ both sit one level below package.json. Not for the Worker.
import { readFileSync } from 'node:fs'

const PACKAGE_JSON = new URL('../package.json', import.meta.url)

export function packageVersion(file: URL = PACKAGE_JSON): string {
  try {
    const { version } = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown }
    return typeof version === 'string' ? version : '0.0.0'
  } catch {
    return '0.0.0'
  }
}
