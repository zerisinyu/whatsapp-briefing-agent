import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import 'dotenv/config'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

export interface Config {
  /** Group JID allowlist; empty array = summarize all groups */
  groupAllowlist: string[]
  /** Minutes of silence after which the offline queue is considered drained */
  silenceMinutes: number
  /** Hard timeout for the collection phase (minutes) */
  maxCollectMinutes: number
  /** How many hours to look back on the very first run (avoids dumping full history) */
  lookbackCapHours: number
  /** Groups with fewer messages than this are folded into a single line */
  minMessagesForSummary: number
  /** Max messages per group fed into the summarizer (keeps the most recent) */
  maxMessagesPerGroup: number
  /** Language the briefing is written in, e.g. "English", "简体中文", "Español" */
  briefingLanguage: string
}

export interface LLMConfig {
  baseURL: string
  apiKey: string
  model: string
}

export function loadConfig(): Config {
  const raw = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'))
  return {
    groupAllowlist: raw.groupAllowlist ?? [],
    silenceMinutes: raw.silenceMinutes ?? 3,
    maxCollectMinutes: raw.maxCollectMinutes ?? 20,
    lookbackCapHours: raw.lookbackCapHours ?? 72,
    minMessagesForSummary: raw.minMessagesForSummary ?? 5,
    maxMessagesPerGroup: raw.maxMessagesPerGroup ?? 500,
    briefingLanguage: raw.briefingLanguage ?? 'English'
  }
}

/**
 * LLM connection comes entirely from environment variables so the same code
 * works with any OpenAI-compatible endpoint (OpenAI, DeepSeek, Groq, Together,
 * OpenRouter, …) or a local model via Ollama's OpenAI-compatible API.
 */
export function loadLLMConfig(): LLMConfig {
  const baseURL = process.env.LLM_BASE_URL
  const model = process.env.LLM_MODEL
  // Local runtimes (e.g. Ollama) don't need a real key; any placeholder works.
  const apiKey = process.env.LLM_API_KEY ?? 'not-needed'
  if (!baseURL) throw new Error('Missing LLM_BASE_URL. Copy .env.example to .env and fill it in.')
  if (!model) throw new Error('Missing LLM_MODEL. Copy .env.example to .env and fill it in.')
  return { baseURL, apiKey, model }
}

export function log(msg: string) {
  console.log(`[${new Date().toISOString()}] ${msg}`)
}
