import { describe, expect, it } from 'vitest'
import { categories, findScene, scenes } from '@/lib/data'

describe('scene catalog source data', () => {
  it('has the 48 seeded scenes with unique ids and slugs', () => {
    expect(scenes).toHaveLength(48)
    expect(new Set(scenes.map(scene => scene.id)).size).toBe(48)
    expect(new Set(scenes.map(scene => scene.slug)).size).toBe(48)
  })

  it('keeps every scene renderable', () => {
    for (const scene of scenes) {
      expect([8, 15]).toContain(scene.durationSeconds)
      expect(['Solo', 'Duo', 'Trio']).toContain(scene.cast)
      expect(scene.referenceCount).toBe(scene.cast === 'Solo' ? 1 : 2)
      expect(['Starter', 'Studio']).toContain(scene.requiredPlan)
      expect(scene.categories.length).toBeGreaterThan(0)
      expect(scene.title.length).toBeGreaterThan(0)
    }
  })

  it('marks exactly one try-free scene', () => {
    expect(scenes.filter(scene => scene.isTryFree)).toHaveLength(1)
    expect(scenes.find(scene => scene.isTryFree)?.slug).toBe('soft-focus')
  })

  it('exposes 16 filter chips including All, Try free and New', () => {
    expect(categories).toHaveLength(16)
    expect(categories.slice(0, 3)).toEqual(['All', 'Try free', 'New'])
  })

  it('findScene resolves by id and slug, and falls back to the first scene', () => {
    expect(findScene('soft-focus').title).toBe('Soft focus')
    expect(findScene('does-not-exist').id).toBe(scenes[0].id)
  })
})