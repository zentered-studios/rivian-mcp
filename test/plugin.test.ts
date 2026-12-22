import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const root = join(import.meta.dirname, '..')

// Claude Code loads a project skill from .claude/skills/<name>/SKILL.md, not from
// .claude/skills/SKILL.md. The plugin scans only skills/ unless the manifest adds a directory.
test('the plugin manifest lists the project skills directory and every skill is a folder', () => {
  const manifest = JSON.parse(readFileSync(join(root, '.claude-plugin/plugin.json'), 'utf8'))
  assert.deepEqual(manifest.skills, ['./.claude/skills/'])
  const entries = readdirSync(join(root, '.claude/skills'))
  assert.deepEqual(entries, ['rivian-api'])
  for (const name of entries) {
    const file = join(root, '.claude/skills', name, 'SKILL.md')
    assert.ok(existsSync(file), `${file} is missing`)
    assert.match(readFileSync(file, 'utf8'), new RegExp(`^---\\n+name: ${name}\\n`))
  }
})
