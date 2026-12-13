import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { test } from 'node:test'

// Guards the Worker bundle: wrangler.jsonc has no `nodejs_compat` flag, so a `node:` import
// anywhere reachable from worker/src/index.ts breaks the deploy. Walks the relative `.ts`
// imports from the entry, the shared src/ modules included, and collects `node:` specifiers.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g

function nodeImports(entry: string): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    for (const [, spec] of readFileSync(file, 'utf8').matchAll(SPECIFIER)) {
      if (spec.startsWith('node:')) found.push(`${relative(process.cwd(), file)}: ${spec}`)
      else if (spec.startsWith('.') && spec.endsWith('.ts')) visit(join(dirname(file), spec))
    }
  }
  visit(entry)
  return found
}

test('nothing reachable from the Worker entry imports a node: module', () => {
  assert.deepEqual(nodeImports(join(import.meta.dirname, '../src/index.ts')), [])
})

test('the import walk finds node: imports', () => {
  // This test file imports node: modules, so the walk must report them.
  assert.ok(nodeImports(import.meta.filename).length > 0)
})
