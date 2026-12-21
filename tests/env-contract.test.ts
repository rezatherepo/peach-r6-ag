import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ENV_SCHEMA_KEYS, getServerEnv } from '@/lib/env'

const envExampleText = readFileSync(fileURLToPath(new URL('../.env.example', import.meta.url)), 'utf8')

function extractEnvExampleKeys(text: string): string[] {
  const keys: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const match = trimmed.match(/^([A-Z][A-Z0-9_]+)=/)
    if (match) keys.push(match[1])
  }
  return keys
}

describe('environment contract parity (.env.example vs lib/env.ts)', () => {
  it('declares identical key sets with zero drift', () => {
    const fileKeys = extractEnvExampleKeys(envExampleText)
    const schemaKeys = [...ENV_SCHEMA_KEYS]

    const fileSet = new Set(fileKeys)
    const schemaSet = new Set(schemaKeys)

    expect(fileKeys).toHaveLength(fileSet.size)
    expect(schemaKeys).toHaveLength(schemaSet.size)

    const missingInSchema = fileKeys.filter(k => !schemaSet.has(k))
    const missingInFile = schemaKeys.filter(k => !fileSet.has(k))

    expect(missingInSchema).toEqual([])
    expect(missingInFile).toEqual([])
  })

  it('parses server defaults cleanly in demo mode when optional keys are unset', () => {
    const parsed = getServerEnv()
    expect(parsed.R2_SIGNED_URL_TTL_SECONDS).toBe(900)
    expect(parsed.COMFY_TIMEOUT_SECONDS).toBe(1200)
    expect(parsed.PEACH_HTTP_TIMEOUT_SECONDS).toBe(300)
  })
})
