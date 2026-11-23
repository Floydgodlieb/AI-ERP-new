// The only code that talks to the local Ollama daemon. It fails soft: any problem yields
// available:false / null, and the caller uses its rule-based fallback.
import { totalmem } from 'node:os'
import type { z } from 'zod'
import type { AiSettings } from '../../shared/types'

export interface AiModel { name: string; size: number; vision: boolean }
export interface AiStatus { available: boolean; engine: 'ollama' | 'rules'; model: string | null; models: AiModel[] }

// research/ai.md section C. An entry without a tag matches every size of that family.
const TEXT_ORDER = [
  'mistral-small3.2', 'gemma4:26b', 'qwen3.5:27b', 'gemma4:12b', 'qwen3.5:9b', 'granite4.2:8b', 'ministral-3:8b',
  'llama3.1', 'qwen3:8b', 'qwen3.5:4b', 'gemma3:4b', 'granite4.2:3b', 'ministral-3:3b', 'qwen3:4b', 'llama3.2',
]
const VISION_ORDER = ['qwen3-vl', 'gemma4', 'qwen3.5', 'ministral-3', 'mistral-small3.2', 'granite3.2-vision', 'llama3.2-vision']

const base = (s: AiSettings) => s.base_url.replace(/\/+$/, '')
const isA = (name: string, pref: string) => name === pref || name.startsWith(pref + (pref.includes(':') ? '-' : ':'))

/** Installed generative models, or null when the daemon does not answer within 1.5 s. */
async function installed(settings: AiSettings): Promise<AiModel[] | null> {
  try {
    const res = await fetch(`${base(settings)}/api/tags`, { signal: AbortSignal.timeout(1500) })
    if (!res.ok) return null
    const tags = (await res.json()) as { models?: { name: string; size: number; capabilities?: string[] }[] }
    return (tags.models ?? [])
      .filter((m) => !m.capabilities || m.capabilities.includes('completion')) // drops embedding-only models
      .map((m) => ({ name: m.name, size: m.size, vision: !!m.capabilities?.includes('vision') }))
  } catch {
    return null
  }
}

/** The configured model when installed; else the first of the preference list that fits in 60% of RAM; else the largest that fits. */
function choose(models: AiModel[], configured: string | null, vision: boolean): AiModel | undefined {
  const usable = models.filter((m) => !vision || m.vision)
  const own = usable.find((m) => m.name === configured || m.name === `${configured}:latest`)
  if (own) return own
  const fits = usable.filter((m) => m.size <= 0.6 * totalmem())
  for (const pref of vision ? VISION_ORDER : TEXT_ORDER) {
    const m = fits.find((f) => isA(f.name, pref))
    if (m) return m
  }
  return fits.sort((a, b) => b.size - a.size)[0]
}

export async function aiStatus(settings: AiSettings): Promise<AiStatus> {
  const models = settings.enabled ? await installed(settings) : null
  const model = models && choose(models, settings.model, false)
  return model
    ? { available: true, engine: 'ollama', model: model.name, models: models! }
    : { available: false, engine: 'rules', model: null, models: models ?? [] }
}

export interface GenerateRequest<T> {
  settings: AiSettings
  system: string // keep byte-identical per task: Ollama caches the evaluated prefix
  prompt: string
  schema: object // JSON Schema the output is constrained to
  parse: z.ZodType<T>
  images?: string[] // raw base64; routes the request to an installed vision model
  numPredict: number
  timeoutMs: number
}
export interface Generated<T> { data: T; engine: string; ms: number }

// One request at a time: the daemon serialises anyway, and waiting here keeps a queued request's timeout from running.
let queue: Promise<unknown> = Promise.resolve()

/** Schema-constrained generation. Never throws: null means "use the fallback". */
export function generateJson<T>(req: GenerateRequest<T>): Promise<Generated<T> | null> {
  const run = queue.then(() => generate(req))
  queue = run
  return run
}

async function generate<T>(req: GenerateRequest<T>): Promise<Generated<T> | null> {
  const { settings } = req
  if (!settings.enabled) return null
  const started = performance.now()
  try {
    const models = await installed(settings)
    const model = models && choose(models, settings.model, !!req.images?.length)
    if (!model) return null
    // shortcut: a cold model load (3-5 s here, longer from a cold disk) counts against timeoutMs; add time when the model is not in /api/ps if first calls time out.
    const res = await fetch(`${base(settings)}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(req.timeoutMs),
      body: JSON.stringify({
        model: model.name,
        stream: false,
        think: false,
        format: req.schema,
        keep_alive: '30m',
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.prompt, ...(req.images?.length ? { images: req.images } : {}) },
        ],
        // the same num_ctx everywhere: changing it reloads the model. Never num_gpu.
        options: { temperature: 0, seed: 42, num_ctx: 8192, num_predict: req.numPredict },
      }),
    })
    if (!res.ok) return null
    const out = (await res.json()) as { message?: { content?: string }; done_reason?: string; prompt_eval_count?: number }
    if (out.done_reason === 'length') return null
    // A prompt longer than num_ctx is cut silently and the model then invents values. The only sign is a low
    // token count (it includes cached tokens). Whitespace runs count once: layout padding costs about one token
    // per run, so raw length would reject column-aligned PDF text (measured: 4.3 chars/token raw, 2.3 collapsed).
    const chars = (req.system + req.prompt).replace(/\s+/g, ' ').length
    if ((out.prompt_eval_count ?? 0) < chars / 5) return null
    const parsed = req.parse.safeParse(JSON.parse(out.message?.content ?? ''))
    if (!parsed.success) return null
    return { data: parsed.data, engine: `ollama:${model.name}`, ms: Math.round(performance.now() - started) }
  } catch {
    return null // daemon down, timeout, invalid JSON
  }
}
