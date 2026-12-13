// Resolves `cloudflare:workers` to a local stand-in, so Worker modules load under node:test.
// `.html` imports resolve to an empty view too: Wrangler bundles them as text, and
// worker/dist/app.html exists only after `npm run worker:build`.
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') {
      const url = new URL('./cloudflare-workers.ts', import.meta.url).href
      return { url, shortCircuit: true }
    }
    if (specifier.endsWith('.html')) {
      const url = new URL('./html-module.ts', import.meta.url).href
      return { url, shortCircuit: true }
    }
    return next(specifier, context)
  },
})
