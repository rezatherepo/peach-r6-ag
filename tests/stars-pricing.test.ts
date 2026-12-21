import { describe, expect, it } from 'vitest'
import { starsForUsd } from '@/lib/stars-pricing'

describe('starsForUsd (BUG-26)', () => {
  it('calculates Telegram Stars at $0.02 per star rounded up for plans and packs', () => {
    expect(starsForUsd(9.99)).toBe(500)
    expect(starsForUsd(29.99)).toBe(1500)
    expect(starsForUsd(49.99)).toBe(2500)
    expect(starsForUsd(4.99)).toBe(250)
    expect(starsForUsd(24.99)).toBe(1250)
  })
})
