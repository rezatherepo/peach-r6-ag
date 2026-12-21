import { describe, expect, it } from 'vitest'
import { sanitizePhotos, sanitizeRenders, sanitizeUserState, seedPhotos, seedRenders, seedUserState } from '@/lib/storage-sanitize'

describe('sanitizeUserState (BUG-01)', () => {
  it('handles the report repro payload without non-array notifications or null fields', () => {
    const out = sanitizeUserState({ name: null, peaches: 'nan', notifications: 'not-an-array', signedIn: true })
    expect(out.name).toBe(seedUserState.name)
    expect(out.peaches).toBe(seedUserState.peaches)
    expect(Array.isArray(out.notifications)).toBe(true)
    expect(out.notifications.some(n => !n.read)).toBe(true)
    expect(out.signedIn).toBe(true)
    expect(out.role).toBe('operator')
  })

  it('falls back safely on null, primitives, arrays, missing fields and negative/NaN peaches', () => {
    for (const input of [null, undefined, 'x', 42, [], { peaches: -10, plan: 'Enterprise', role: 'root', signedIn: 'yes' }]) {
      const out = sanitizeUserState(input)
      expect(out.name).toBe(seedUserState.name)
      expect(out.email).toBe(seedUserState.email)
      expect(out.plan).toBe('Starter')
      expect(out.role).toBe('operator')
      expect(out.peaches).toBe(seedUserState.peaches)
      expect(out.signedIn).toBe(true)
      expect(Array.isArray(out.notifications)).toBe(true)
      expect(Array.isArray(out.ledger)).toBe(true)
    }
  })

  it('filters garbage items from notifications and ledger while keeping valid entries and empty arrays', () => {
    const out = sanitizeUserState({
      name: 'Sam',
      peaches: 0,
      role: 'user',
      notifications: [null, 'bad', { id: 'n1', type: 'plan', title: 'Hi', body: 'World', createdAt: '2026-12-20T00:00:00.000Z', read: false }, { id: 'n2', type: 'bogus', read: 'nope' }],
      ledger: [null, 99, { id: 'l1', amount: -200, label: 'Render', createdAt: '2026-12-20T00:00:00.000Z' }, { id: 'l2', amount: 'nan', label: 'Bad' }],
    })
    expect(out.name).toBe('Sam')
    expect(out.role).toBe('user')
    expect(out.peaches).toBe(0)
    expect(out.notifications).toHaveLength(1)
    expect(out.notifications[0].id).toBe('n1')
    expect(out.ledger).toHaveLength(1)
    expect(out.ledger[0].amount).toBe(-200)

    const emptyOut = sanitizeUserState({ notifications: [], ledger: [], peaches: 0, signedIn: false })
    expect(emptyOut.notifications).toEqual([])
    expect(emptyOut.ledger).toEqual([])
    expect(emptyOut.signedIn).toBe(false)
  })
})

describe('sanitizeRenders (BUG-01)', () => {
  it('handles the report repro payload [null, {"id":"x"}] and non-array inputs', () => {
    const out = sanitizeRenders([null, { id: 'x' }])
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ id: 'x', status: 'processing', kind: 'video', source: 'scene', title: 'Custom scene', progress: 0, peachesCost: 0, unlocked: false, refunded: false })

    for (const bad of [null, 'x', 123, {}]) {
      expect(sanitizeRenders(bad)).toEqual(seedRenders)
    }
    expect(sanitizeRenders([])).toEqual([])
  })
})

describe('sanitizePhotos (BUG-01)', () => {
  it('drops invalid items and handles primitives/empty arrays', () => {
    expect(sanitizePhotos([null, 123, { id: 'p1', name: 'A', usedIn: 'bad', consentConfirmed: 'yes' }])).toEqual([
      { id: 'p1', name: 'A', tint: '#e8c1ad', addedAt: '2026-12-18T10:00:00.000Z', consentConfirmed: false, usedIn: 0 },
    ])
    for (const bad of [null, 'x', 42, {}]) {
      expect(sanitizePhotos(bad)).toEqual(seedPhotos)
    }
    expect(sanitizePhotos([])).toEqual([])
  })
})
