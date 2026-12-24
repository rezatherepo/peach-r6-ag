import { z } from 'zod'

export const promptEnhanceSchema = z.object({
  prompt: z.string().trim().min(1, 'Describe your scene first.').max(500),
  kind: z.enum(['video', 'photo']).default('video'),
  hasRefVideo: z.boolean().optional(),
  hasPhoto: z.boolean().optional(),
  mood: z.enum(['intimate', 'editorial', 'cinematic']).optional(),
})

export type PromptEnhanceInput = z.infer<typeof promptEnhanceSchema>

export type PromptEnhanceResult = {
  enhanced: string
  tips: string[]
  targetAspectRatio: '9:16'
}

const CAMERA_BY_MOOD: Record<'intimate' | 'editorial' | 'cinematic', string> = {
  intimate: 'vertical 9:16 portrait frame, gentle slow dolly-in, soft warm window light',
  editorial: 'vertical 9:16 studio framing, crisp diffused key light, shallow depth of field',
  cinematic: 'vertical 9:16 35mm cinema frame, subtle handheld drift, atmospheric rim lighting',
}

/**
 * Structures a user's scene or still description for 9:16 portrait realism across
 * SpicyAPI Wan 3.0, Seedance Spicy, and Seedream 5.5 without exceeding the 500-char limit.
 */
export function enhancePrompt(raw: PromptEnhanceInput): PromptEnhanceResult {
  const cleaned = raw.prompt
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')

  const mood = raw.mood ?? 'intimate'
  const additions: string[] = [CAMERA_BY_MOOD[mood]]

  if (raw.kind === 'photo') {
    additions.push('natural skin texture, balanced skin highlights, clean portrait composition')
  } else if (raw.hasRefVideo) {
    additions.push('match reference motion cadence cleanly, natural body articulation, stable background lighting')
  } else {
    additions.push('smooth fluid motion, lifelike skin micro-texture and natural hair movement, subtle room ambience audio')
  }

  if (raw.hasPhoto) {
    additions.push('clear frontal eye contact and faithful facial structure')
  }

  const suffix = additions.join(', ')
  let enhanced = `${cleaned}, ${suffix}.`
  if (enhanced.length > 500) {
    const budget = 500 - (cleaned.length + 3)
    if (budget > 24) {
      const trimmedSuffix = suffix.slice(0, budget).replace(/,\s*[^,]*$/, '')
      enhanced = `${cleaned}${trimmedSuffix ? `, ${trimmedSuffix}` : ''}.`.slice(0, 500)
    } else {
      enhanced = `${cleaned.slice(0, 499)}.`
    }
  }

  const tips: string[] = [
    '9:16 vertical framing works best for single-subject focus.',
    raw.kind === 'photo'
      ? 'Keep lighting words simple (soft window light, warm evening lamp) for natural skin tones.'
      : raw.hasRefVideo
        ? 'Mention clothing, setting, and lighting; let your reference clip drive the motion.'
        : 'Specify one clear camera move (slow push-in or steady tripod) to maximize realism.',
  ]

  return {
    enhanced,
    tips,
    targetAspectRatio: '9:16',
  }
}
