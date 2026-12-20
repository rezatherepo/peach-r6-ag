import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTs from 'eslint-config-next/typescript'

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores(['.next/**', 'out/**', 'build/**', 'next-env.d.ts', '.shots/**', 'coverage/**', 'node_modules/**']),
  {
    rules: {
      'react/no-unescaped-entities': 'off',
      // The prototype hydrates its localStorage mock layer inside effects; those contexts are
      // replaced by API-backed hooks in Phase 11. Keep the rule visible as a warning until then.
      'react-hooks/set-state-in-effect': 'warn',
    },
  },
])