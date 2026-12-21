import manifest from '@/worker/manifest.json'
import type { Capability, WorkerInput } from '@/lib/providers/types'

export type WorkflowModel = { dir: string; file: string; source: string }

export type WorkflowEntry = {
  capability: Capability
  file: string
  engine: string
  gpu?: string
  outputType: string
  description: string
  defaults: Record<string, string | number>
  numeric: string[]
  required: string[]
  models: WorkflowModel[]
  customNodes: string[]
}

export type WorkerManifest = {
  version: number
  handlerVersion: string
  placeholderPattern: string
  workflows: Record<string, WorkflowEntry>
}

export const WORKER_MANIFEST = manifest as unknown as WorkerManifest
export const WORKFLOW_KEYS = Object.keys(WORKER_MANIFEST.workflows)
export const PLACEHOLDER_PATTERN = /\{\{([a-z0-9_]+)\}\}/g
export const PLACEHOLDER_FULL = /^\{\{([a-z0-9_]+)\}\}$/

export const PHOTO_PLACEHOLDER_ALIASES = {
  input_image: 'photo_0',
  ref_image: 'photo_0',
  source_image: 'photo_0',
  ref_image_2: 'photo_1',
  ref_image_3: 'photo_2',
  photo_0: 'photo_0',
  photo_1: 'photo_1',
  photo_2: 'photo_2',
} as const

export type WorkflowNode = { class_type: string; inputs: Record<string, unknown>; _meta?: { title?: string } }
export type ComfyWorkflow = Record<string, WorkflowNode>

export type WorkflowParam = string | number
export type WorkflowParams = Record<string, WorkflowParam>

export function getWorkflowEntry(workflowKey: string): WorkflowEntry {
  const entry = WORKER_MANIFEST.workflows[workflowKey]
  if (!entry) throw new Error(`Unknown workflow key: ${workflowKey}`)
  return entry
}

/** Freeform clips without a reference video reuse the scene I2V workflows. */
const CAPABILITY_FALLBACK: Partial<Record<Capability, Capability>> = { freeform_video: 'scene_video' }

export function workflowsForCapability(capability: Capability): string[] {
  const direct = WORKFLOW_KEYS.filter(key => WORKER_MANIFEST.workflows[key].capability === capability)
  if (direct.length > 0) return direct
  const fallback = CAPABILITY_FALLBACK[capability]
  return fallback ? WORKFLOW_KEYS.filter(key => WORKER_MANIFEST.workflows[key].capability === fallback) : []
}

/** Every `{{placeholder}}` used anywhere in a workflow template. */
export function findPlaceholders(workflow: ComfyWorkflow): string[] {
  const found = new Set<string>()
  for (const node of Object.values(workflow)) {
    for (const value of Object.values(node.inputs)) {
      if (typeof value !== 'string') continue
      for (const match of value.matchAll(PLACEHOLDER_PATTERN)) found.add(match[1])
    }
  }
  return [...found].sort()
}

/** Node ids referenced as `["<nodeId>", <outputIndex>]` inside a workflow. */
export function findNodeReferences(workflow: ComfyWorkflow): { nodeId: string; input: string; targetId: string; outputIndex: number }[] {
  const refs: { nodeId: string; input: string; targetId: string; outputIndex: number }[] = []
  for (const [nodeId, node] of Object.entries(workflow)) {
    for (const [input, value] of Object.entries(node.inputs)) {
      if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && typeof value[1] === 'number') {
        refs.push({ nodeId, input, targetId: value[0], outputIndex: value[1] })
      }
    }
  }
  return refs
}

/**
 * Build the placeholder map for a workflow: manifest defaults, then prompt text,
 * then numeric/string config overrides, then output prefix.
 */
export function buildWorkflowParams(
  workflowKey: string,
  input: { prompt?: string; negativePrompt?: string; config?: Record<string, unknown>; outputPrefix?: string },
): WorkflowParams {
  const entry = getWorkflowEntry(workflowKey)
  const numeric = new Set(entry.numeric)
  const params: WorkflowParams = {}
  for (const [key, value] of Object.entries(entry.defaults)) {
    params[key] = numeric.has(key) ? Number(value) : value
  }
  if ('prompt' in params && input.prompt !== undefined) params.prompt = input.prompt.trim()
  if ('negative_prompt' in params && input.negativePrompt !== undefined) params.negative_prompt = input.negativePrompt.trim()
  for (const [key, value] of Object.entries(input.config ?? {})) {
    if (value === undefined || !(key in params)) continue
    params[key] = numeric.has(key) ? Number(value) : String(value)
  }
  if (input.outputPrefix && 'output_prefix' in params) params.output_prefix = input.outputPrefix
  return params
}

/** Substitute `{{placeholders}}` in a ComfyUI API-format graph. Whole-value placeholders keep their type (number/string). */
export function applyWorkflowParams(workflow: ComfyWorkflow, params: WorkflowParams): ComfyWorkflow {
  const result: ComfyWorkflow = {}
  for (const [nodeId, node] of Object.entries(workflow)) {
    const inputs: Record<string, unknown> = {}
    for (const [name, value] of Object.entries(node.inputs)) {
      if (typeof value !== 'string' || !value.includes('{{')) {
        inputs[name] = value
        continue
      }
      const full = value.match(PLACEHOLDER_FULL)
      if (full) {
        if (!(full[1] in params)) throw new Error(`Missing workflow param "${full[1]}" (node ${nodeId}.${name})`)
        inputs[name] = params[full[1]]
        continue
      }
      inputs[name] = value.replace(PLACEHOLDER_PATTERN, (_match, key: string) => {
        if (!(key in params)) throw new Error(`Missing workflow param "${key}" (node ${nodeId}.${name})`)
        return String(params[key])
      })
    }
    result[nodeId] = { ...node, inputs }
  }
  return result
}

/** Convenience: run input -> params -> filled graph, using the manifest defaults and the request's output key as prefix. */
export function prepareWorkflow(workflow: ComfyWorkflow, workflowKey: string, input: Pick<WorkerInput, 'prompt' | 'negativePrompt' | 'config' | 'output'>): ComfyWorkflow {
  const params = buildWorkflowParams(workflowKey, {
    prompt: input.prompt,
    negativePrompt: input.negativePrompt,
    config: input.config as Record<string, unknown>,
    outputPrefix: input.output.key.replace(/\.[a-z0-9]+$/i, ''),
  })
  return applyWorkflowParams(workflow, params)
}