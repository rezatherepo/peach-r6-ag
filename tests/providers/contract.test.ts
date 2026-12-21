import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CAPABILITIES, WAN_FPS, capabilityForRender, resolveDimensions, wanFrames, workerConfigSchema, workerInputSchema, workerOutputSchema } from '@/lib/providers/types'
import { ROUTING_TABLE, nextProvider, providersFor } from '@/lib/providers/routing'
import { PHOTO_PLACEHOLDER_ALIASES, WORKFLOW_KEYS, WORKER_MANIFEST, applyWorkflowParams, buildWorkflowParams, findNodeReferences, findPlaceholders, getWorkflowEntry, prepareWorkflow, workflowsForCapability, type ComfyWorkflow } from '@/lib/providers/workflow'

const WORKFLOW_DIR = join(process.cwd(), 'worker', 'workflows')

function loadWorkflow(file: string): ComfyWorkflow {
  return JSON.parse(readFileSync(join(WORKFLOW_DIR, file), 'utf8')) as ComfyWorkflow
}

const sampleInput = {
  workflowKey: 'wan22_scene_video',
  capability: 'scene_video' as const,
  inputs: { photos: [{ url: 'https://r2.example.com/photo.jpg?sig=abc', role: 'identity' as const }] },
  prompt: 'Slow push-in on a quiet morning scene.',
  config: { width: 480, height: 854, frames: 129, fps: 16, seed: 7, steps: 4, cfg: 1, shift: 8 },
  output: { putUrl: 'https://r2.example.com/renders/u/r/raw.mp4?sig=abc', key: 'renders/u/r/raw.mp4', contentType: 'video/mp4' as const },
}

describe('Wan frame and dimension math', () => {
  it('returns 4k + 1 frame counts for every supported duration', () => {
    for (const seconds of [5, 8, 15, 30]) {
      const frames = wanFrames(seconds)
      expect((frames - 1) % 4).toBe(0)
      expect(frames).toBe(seconds * WAN_FPS + 1)
    }
    expect(wanFrames(5)).toBe(81)
    expect(wanFrames(8)).toBe(129)
    expect(wanFrames(15)).toBe(241)
    expect(wanFrames(30)).toBe(481)
  })

  it('resolves 9:16 and 16:9 sizes with even pixel counts', () => {
    expect(resolveDimensions('720p', 'portrait')).toEqual({ width: 720, height: 1280 })
    expect(resolveDimensions('720p', 'landscape')).toEqual({ width: 1280, height: 720 })
    expect(resolveDimensions('1080p', 'portrait')).toEqual({ width: 1080, height: 1920 })
    for (const quality of ['480p', '720p', '1080p'] as const) {
      for (const orientation of ['portrait', 'landscape'] as const) {
        const { width, height } = resolveDimensions(quality, orientation)
        expect(width % 2).toBe(0)
        expect(height % 2).toBe(0)
      }
    }
  })
})

describe('capability routing', () => {
  it('maps render shapes to capabilities', () => {
    expect(capabilityForRender({ kind: 'video', source: 'scene' })).toBe('scene_video')
    expect(capabilityForRender({ kind: 'video', source: 'freeform' })).toBe('freeform_video')
    expect(capabilityForRender({ kind: 'video', source: 'freeform', hasRefVideo: true })).toBe('freeform_video_ref')
    expect(capabilityForRender({ kind: 'photo', source: 'photo' })).toBe('photo_still')
    expect(capabilityForRender({ kind: 'photo', source: 'scene' })).toBe('photo_still')
  })

  it('has a provider chain for every capability, RunPod first', () => {
    for (const capability of CAPABILITIES) {
      expect(ROUTING_TABLE[capability].length).toBeGreaterThan(0)
      expect(ROUTING_TABLE[capability][0]).toBe('runpod')
      expect(providersFor(capability, { includeMock: true }).at(-1)).toBe('mock')
    }
  })

  it('falls back to the next provider and stops at the end of the chain', () => {
    expect(nextProvider('scene_video', ['runpod'])).toBe('spicyapi')
    expect(nextProvider('scene_video', ['runpod', 'spicyapi'])).toBeNull()
    expect(nextProvider('upscale_1080p', ['runpod'])).toBeNull()
  })

  it('covers every capability with at least one workflow', () => {
    const generation = ['scene_video', 'freeform_video', 'photo_still', 'freeform_video_ref'] as const
    for (const capability of generation) {
      expect(workflowsForCapability(capability).length).toBeGreaterThan(0)
    }
  })
})

describe('worker input/output contract', () => {
  it('accepts a valid request and defaults missing config', () => {
    const parsed = workerInputSchema.parse({
      workflowKey: 'wan22_scene_video',
      capability: 'scene_video',
      inputs: { photos: [{ url: 'https://r2.example.com/a.png?sig=1' }] },
      output: { putUrl: 'https://r2.example.com/out.mp4?sig=2', key: 'renders/u/r/out.mp4' },
    })
    expect(parsed.inputs.photos[0].role).toBe('identity')
    expect(parsed.config).toEqual({})
    expect(parsed.output.contentType).toBe('video/mp4')
  })

  it('accepts empty photos for post-processing, rejects > 3 photos, bad URLs and non-Wan frame counts', () => {
    expect(workerInputSchema.safeParse({ ...sampleInput, capability: 'interpolate', workflowKey: 'rife_interpolate', inputs: { photos: [], sourceClipUrl: 'https://r2.example.com/clip.mp4?sig=1' } }).success).toBe(true)
    expect(workerInputSchema.safeParse({ ...sampleInput, inputs: { photos: [{ url: 'https://r2.example.com/1.png' }, { url: 'https://r2.example.com/2.png' }, { url: 'https://r2.example.com/3.png' }, { url: 'https://r2.example.com/4.png' }] } }).success).toBe(false)
    expect(workerInputSchema.safeParse({ ...sampleInput, inputs: { photos: [{ url: 'not-a-url' }] } }).success).toBe(false)
    expect(workerInputSchema.safeParse({ ...sampleInput, config: { frames: 120 } }).success).toBe(false)
    expect(workerInputSchema.safeParse({ ...sampleInput, config: { split_step: 2, identity_weight: 0.8, interp_multiplier: 2 } }).success).toBe(true)
    expect(workerInputSchema.safeParse({ ...sampleInput, capability: 'unknown' }).success).toBe(false)
    expect(workerInputSchema.safeParse({ ...sampleInput, output: { putUrl: 'x', key: 'k' } }).success).toBe(false)
  })

  it('parses the worker response shape with top-level dimension and fps fields', () => {
    const ok = workerOutputSchema.parse({ ok: true, outputKey: 'renders/u/r/raw.mp4', contentType: 'video/mp4', width: 480, height: 854, frames: 129, fps: 16, durationMs: 1000, comfyPromptId: 'p1', workflowKey: 'wan22_scene_video' })
    expect(ok.ok).toBe(true)
    expect(ok.width).toBe(480)
    expect(ok.fps).toBe(16)
    expect('params' in workerOutputSchema.shape).toBe(false)
    const failed = workerOutputSchema.parse({ ok: false, error: { code: 'TIMEOUT', message: 'slow', retryable: true } })
    expect(failed.error?.retryable).toBe(true)
  })
})

describe('workflow templates + manifest', () => {
  it('has a manifest entry for every workflow key and a file on disk', () => {
    expect(WORKFLOW_KEYS.length).toBeGreaterThanOrEqual(6)
    for (const key of WORKFLOW_KEYS) {
      const entry = getWorkflowEntry(key)
      expect(entry.capability).toBeTruthy()
      const workflow = loadWorkflow(entry.file)
      expect(Object.keys(workflow).length).toBeGreaterThan(0)
    }
  })

  it('uses API-format nodes with class_type and inputs, and every node reference resolves', () => {
    for (const key of WORKFLOW_KEYS) {
      const workflow = loadWorkflow(getWorkflowEntry(key).file)
      for (const [nodeId, node] of Object.entries(workflow)) {
        expect(typeof node.class_type, `${key}:${nodeId}.class_type`).toBe('string')
        expect(node.class_type.length).toBeGreaterThan(0)
        expect(node.inputs, `${key}:${nodeId}.inputs`).toBeTypeOf('object')
      }
      for (const ref of findNodeReferences(workflow)) {
        expect(workflow[ref.targetId], `${key}: ${ref.nodeId}.${ref.input} -> ${ref.targetId}`).toBeDefined()
        expect(ref.outputIndex).toBeGreaterThanOrEqual(0)
        expect(ref.outputIndex).toBeLessThanOrEqual(2)
      }
    }
  })

  it('gives every {{placeholder}} a manifest default and documents required ones', () => {
    for (const key of WORKFLOW_KEYS) {
      const entry = getWorkflowEntry(key)
      const workflow = loadWorkflow(entry.file)
      const placeholders = findPlaceholders(workflow)
      expect(placeholders.length).toBeGreaterThan(0)
      for (const placeholder of placeholders) {
        expect(entry.defaults, `${key}: default for {{${placeholder}}}`).toHaveProperty(placeholder)
      }
      for (const required of entry.required) {
        expect(entry.defaults, `${key}: required ${required}`).toHaveProperty(required)
      }
      for (const numeric of entry.numeric) {
        expect(entry.defaults, `${key}: numeric ${numeric}`).toHaveProperty(numeric)
        expect(Number.isFinite(Number(entry.defaults[numeric])), `${key}: ${numeric} is numeric`).toBe(true)
        expect(workerConfigSchema.shape, `${key}: numeric ${numeric} in workerConfigSchema`).toHaveProperty(numeric)
      }
      for (const model of entry.models) {
        expect(model.dir.length).toBeGreaterThan(0)
        expect(model.file.length).toBeGreaterThan(0)
      }
    }
  })

  it('uses the same placeholder syntax the handler implements', () => {
    expect(WORKER_MANIFEST.placeholderPattern).toBe('\\{\\{([a-z0-9_]+)\\}\\}')
    for (const key of WORKFLOW_KEYS) {
      for (const placeholder of findPlaceholders(loadWorkflow(getWorkflowEntry(key).file))) {
        expect(placeholder).toMatch(/^[a-z0-9_]+$/)
      }
    }
  })

  it('fills every template without leaving a placeholder behind, with numeric params as numbers', () => {
    for (const key of WORKFLOW_KEYS) {
      const entry = getWorkflowEntry(key)
      const params = buildWorkflowParams(key, { prompt: 'A test prompt', negativePrompt: 'blur', config: { seed: 123 }, outputPrefix: 'peach/test' })
      for (const numericKey of entry.numeric) expect(typeof params[numericKey]).toBe('number')
      if ('prompt' in entry.defaults) expect(params.prompt).toBe('A test prompt')
      const filled = applyWorkflowParams(loadWorkflow(entry.file), params)
      expect(JSON.stringify(filled)).not.toContain('{{')
      if ('prompt' in entry.defaults) expect(JSON.stringify(filled)).toContain('A test prompt')
    }
  })

  it('keeps numeric model-sampling and length inputs as numbers after filling', () => {
    const filled = prepareWorkflow(loadWorkflow('wan22_scene_video.json'), 'wan22_scene_video', sampleInput)
    expect(filled['53'].inputs.width).toBe(480)
    expect(filled['53'].inputs.height).toBe(854)
    expect(filled['53'].inputs.length).toBe(129)
    expect(filled['59'].inputs.noise_seed).toBe(7)
    expect(filled['59'].inputs.end_at_step).toBe(2)
    expect(filled['60'].inputs.start_at_step).toBe(2)
    expect(filled['60'].inputs.end_at_step).toBe(4)
    expect(filled['14'].inputs.fps).toBe(16)
    expect(filled['52'].inputs.image).toBe('')
    expect(filled['15'].inputs.filename_prefix).toBe('renders/u/r/raw')
    expect(filled['37'].inputs.unet_name).toContain('wan2.2_i2v_high_noise_14B_fp8_scaled')
  })

  it('routes the Remix v3 template through ReActor before encoding the video', () => {
    const filled = prepareWorkflow(loadWorkflow('wan22_remix_v3_scene_video.json'), 'wan22_remix_v3_scene_video', sampleInput)
    expect(filled['20'].class_type).toBe('ReActorFaceSwap')
    expect(filled['20'].inputs.input_image).toEqual(['13', 0])
    expect(filled['14'].inputs.images).toEqual(['20', 0])
    expect(filled['37'].inputs.unet_name).toContain('Remix_NSFW_i2v_14b_high_lighting')
  })

  it('exposes multi-photo placeholder aliases and scene defaults matching handler.py', () => {
    expect(PHOTO_PLACEHOLDER_ALIASES).toEqual({
      input_image: 'photo_0',
      ref_image: 'photo_0',
      source_image: 'photo_0',
      ref_image_2: 'photo_1',
      ref_image_3: 'photo_2',
      photo_0: 'photo_0',
      photo_1: 'photo_1',
      photo_2: 'photo_2',
    })
    for (const key of ['wan22_scene_video', 'wan22_remix_v3_scene_video']) {
      const entry = getWorkflowEntry(key)
      expect(entry.defaults).toHaveProperty('ref_image_2')
      expect(entry.defaults).toHaveProperty('ref_image_3')
    }
    const handlerPy = readFileSync(join(process.cwd(), 'worker', 'handler.py'), 'utf8')
    for (const alias of Object.keys(PHOTO_PLACEHOLDER_ALIASES)) expect(handlerPy).toContain(`"${alias}"`)
    expect(handlerPy).not.toContain('"params":')
  })

  it('defines upscale_real_esrgan as an MP4 video workflow with VHS nodes', () => {
    const entry = getWorkflowEntry('upscale_real_esrgan')
    expect(entry.capability).toBe('upscale_1080p')
    expect(entry.outputType).toBe('video/mp4')
    expect(entry.required).toEqual(['input_video', 'width', 'height', 'fps'])
    expect(entry.numeric).toEqual(['width', 'height', 'fps'])
    const workflow = loadWorkflow(entry.file)
    expect(workflow['1'].class_type).toBe('VHS_LoadVideo')
    expect(workflow['5'].class_type).toBe('VHS_VideoCombine')
  })

  it('rejects unknown workflow keys and missing params', () => {
    expect(() => getWorkflowEntry('nope')).toThrow(/Unknown workflow key/)
    expect(() => buildWorkflowParams('nope', {})).toThrow(/Unknown workflow key/)
    const workflow = loadWorkflow('upscale_real_esrgan.json')
    expect(() => applyWorkflowParams(workflow, { input_video: 'a.mp4', width: 1080, height: 1920, fps: 16 })).toThrow(/Missing workflow param "model_upscale"/)
  })
})