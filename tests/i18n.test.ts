import { describe, expect, it } from 'vitest'
import { languages, translations } from '@/lib/i18n'

describe('i18n dictionary parity (BUG-25)', () => {
  it('matches all English keys across Español, Deutsch and Français with non-empty values and keeps Peaches untranslated', () => {
    const baseKeys = Object.keys(translations.English).sort()
    expect(baseKeys.length).toBeGreaterThan(70)
    for (const language of languages) {
      const dict = translations[language] as Record<string, string>
      expect(Object.keys(dict).sort()).toEqual(baseKeys)
      expect(dict.Peaches).toBe('Peaches')
      for (const key of baseKeys) {
        expect(typeof dict[key]).toBe('string')
        expect(dict[key].trim().length, `${language}:${key}`).toBeGreaterThan(0)
      }
    }
  })
})
