import { describe, expect, it } from 'vitest'
import { cleanUnlockCost, freeformLockReason, freeformPlanLocked, freeformQuote, quoteFor } from '@/lib/pricing'

const eight = { durationSeconds: 8 as const }
const fifteen = { durationSeconds: 15 as const }

describe('quoteFor (preset scene)', () => {
  it('charges 200 for an 8 s preview and 400 for 15 s at 720p', () => {
    expect(quoteFor(eight, '720p')).toBe(200)
    expect(quoteFor(fifteen, '720p')).toBe(400)
  })

  it('doubles the price for 1080p', () => {
    expect(quoteFor(eight, '1080p')).toBe(400)
    expect(quoteFor(fifteen, '1080p')).toBe(800)
  })
})

describe('cleanUnlockCost', () => {
  it('matches the 720p base price', () => {
    expect(cleanUnlockCost(eight)).toBe(200)
    expect(cleanUnlockCost(fifteen)).toBe(400)
  })
})

describe('freeformQuote (video)', () => {
  it('scales per second by quality tier', () => {
    expect(freeformQuote({ durationSeconds: 8, quality: '480p' })).toBe(96)
    expect(freeformQuote({ durationSeconds: 8, quality: '720p' })).toBe(200)
    expect(freeformQuote({ durationSeconds: 8, quality: '1080p' })).toBe(400)
    expect(freeformQuote({ durationSeconds: 5, quality: '720p' })).toBe(125)
    expect(freeformQuote({ durationSeconds: 30, quality: '720p' })).toBe(750)
    expect(freeformQuote({ durationSeconds: 30, quality: '1080p' })).toBe(1500)
  })

  it('adds 110 per reference-video second, capped at 5 seconds', () => {
    expect(freeformQuote({ durationSeconds: 8, quality: '720p', refVideoSeconds: 0 })).toBe(200)
    expect(freeformQuote({ durationSeconds: 8, quality: '720p', refVideoSeconds: 3 })).toBe(200 + 330)
    expect(freeformQuote({ durationSeconds: 8, quality: '720p', refVideoSeconds: 5 })).toBe(200 + 550)
    expect(freeformQuote({ durationSeconds: 8, quality: '720p', refVideoSeconds: 9 })).toBe(200 + 550)
    expect(freeformQuote({ durationSeconds: 8, quality: '720p', refVideoSeconds: -2 })).toBe(200)
  })

  it('adds 30 Peaches when a photo is attached to freeform video', () => {
    expect(freeformQuote({ durationSeconds: 8, quality: '480p', hasPhoto: true })).toBe(126)
    expect(freeformQuote({ durationSeconds: 8, quality: '720p', hasPhoto: true })).toBe(230)
    expect(freeformQuote({ durationSeconds: 8, quality: '1080p', hasPhoto: true })).toBe(430)
    expect(freeformQuote({ durationSeconds: 12, quality: '720p', refVideoSeconds: 3, hasPhoto: true })).toBe(12 * 25 + 330 + 30)
  })
})

describe('freeformQuote (photo mode)', () => {
  it('ignores duration and returns a flat tier price', () => {
    expect(freeformQuote({ durationSeconds: 8, quality: '480p', kind: 'photo' })).toBe(30)
    expect(freeformQuote({ durationSeconds: 8, quality: '720p', kind: 'photo' })).toBe(30)
    expect(freeformQuote({ durationSeconds: 8, quality: '1080p', kind: 'photo' })).toBe(60)
    expect(freeformQuote({ durationSeconds: 30, quality: '720p', kind: 'photo', refVideoSeconds: 5 })).toBe(30)
    expect(freeformQuote({ durationSeconds: 8, quality: '720p', kind: 'photo', hasPhoto: true })).toBe(30)
    expect(freeformQuote({ durationSeconds: 8, quality: '1080p', kind: 'photo', hasPhoto: true })).toBe(60)
  })
})

describe('freeformPlanLocked', () => {
  it('locks Starter to <= 8 s video and non-1080p', () => {
    expect(freeformPlanLocked('Starter', 8, '720p')).toBe(false)
    expect(freeformPlanLocked('Starter', 8, '480p')).toBe(false)
    expect(freeformPlanLocked('Starter', 8, '1080p')).toBe(true)
    expect(freeformPlanLocked('Starter', 12, '720p')).toBe(true)
    expect(freeformPlanLocked('Starter', 30, '480p')).toBe(true)
  })

  it('ignores the duration limit for Starter photo mode, but still locks 1080p', () => {
    expect(freeformPlanLocked('Starter', 30, '720p', 'photo')).toBe(false)
    expect(freeformPlanLocked('Starter', 8, '480p', 'photo')).toBe(false)
    expect(freeformPlanLocked('Starter', 8, '1080p', 'photo')).toBe(true)
  })

  it('treats free and Starter identically for locks and returns clear lock reasons', () => {
    expect(freeformPlanLocked('free', 8, '1080p')).toBe(true)
    expect(freeformPlanLocked('starter', 12, '720p')).toBe(true)
    expect(freeformPlanLocked('free', 30, '720p', 'photo')).toBe(false)
    expect(freeformLockReason('Starter', 8, '1080p')).toMatch(/1080p/)
    expect(freeformLockReason('Starter', 12, '720p')).toMatch(/8 seconds/)
    expect(freeformLockReason('Studio', 30, '1080p')).toBeNull()
  })

  it('never locks Studio or Pro', () => {
    expect(freeformPlanLocked('Studio', 30, '1080p')).toBe(false)
    expect(freeformPlanLocked('Pro', 30, '1080p')).toBe(false)
  })
})
