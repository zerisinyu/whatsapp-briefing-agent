import OpenAI from 'openai'
import type { Config, LLMConfig } from './config.js'
import { log } from './config.js'
import type { StoredMessage } from './store.js'

/**
 * Total character budget fed into a single call. Above this, each group is
 * summarized separately and the partials are merged. Tune down for models with
 * a smaller context window (many local models are 8K–32K tokens).
 */
const SINGLE_CALL_CHAR_BUDGET = 100_000

function systemPrompt(language: string): string {
  return `You are a WhatsApp group-chat briefing assistant. The user has no time to read their groups, so you read them and write a daily briefing.

Rules:
- Write the ENTIRE briefing in ${language}. Translate content from other languages into ${language}.
- Use only formatting WhatsApp supports: *bold*, - bullet lists. Do NOT use Markdown headings (#), tables, or code blocks.
- Structure:
  1. Open with a "Highlights" section: the 2-3 most notable things across all groups, one per line.
  2. One section per active group, starting with the *group name*: a 3-5 sentence summary, then an "Important" sub-list when relevant — events (time/place), links, decisions made, useful questions and answers, and any message that @-mentions or directly addresses the user (quote it and say who wrote it).
  3. Fold quiet groups or pure small-talk with no substance into a final "Other groups" section, one line each.
- Never drop a message that @-mentions or directly addresses the user; surface it at the top of Highlights.
- Be concise: keep the whole thing under ~4000 characters. Omit empty sections rather than writing "none".
- Only use the messages given to you. Do not invent anything. Keep links verbatim.`
}

export interface GroupBundle {
  jid: string
  name: string
  messages: StoredMessage[]
}

/** Group messages by chat, filter by allowlist, and cap each group to the most recent N */
export function bundleMessages(messages: StoredMessage[], cfg: Config): GroupBundle[] {
  const byChat = new Map<string, StoredMessage[]>()
  for (const m of messages) {
    if (cfg.groupAllowlist.length > 0 && !cfg.groupAllowlist.includes(m.chat_jid)) continue
    let arr = byChat.get(m.chat_jid)
    if (!arr) byChat.set(m.chat_jid, (arr = []))
    arr.push(m)
  }
  const bundles: GroupBundle[] = []
  for (const [jid, msgs] of byChat) {
    msgs.sort((a, b) => a.ts - b.ts)
    bundles.push({
      jid,
      name: msgs.find((m) => m.chat_name)?.chat_name ?? jid,
      messages: msgs.slice(-cfg.maxMessagesPerGroup)
    })
  }
  // Busiest groups first
  bundles.sort((a, b) => b.messages.length - a.messages.length)
  return bundles
}

function renderGroup(b: GroupBundle): string {
  const lines = b.messages.map((m) => {
    const t = new Date(m.ts * 1000).toISOString().replace('T', ' ').slice(0, 16)
    const flag = m.mentions_me ? ' [@me]' : ''
    return `[${t}] ${m.sender_name ?? 'unknown'}${flag}: ${m.text}`
  })
  return `## Group: ${b.name} (${b.messages.length} messages)\n${lines.join('\n')}`
}

async function callLLM(client: OpenAI, llm: LLMConfig, system: string, userContent: string): Promise<string> {
  const resp = await client.chat.completions.create({
    model: llm.model,
    max_tokens: 8192,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: userContent }
    ]
  })
  return resp.choices[0]?.message?.content ?? ''
}

/**
 * Build the briefing. Single call when the total fits the budget; otherwise
 * summarize each group separately (partials) and merge into the final briefing.
 */
export async function buildBriefing(
  bundles: GroupBundle[],
  cfg: Config,
  llm: LLMConfig,
  window: { from: Date; to: Date }
): Promise<string> {
  const client = new OpenAI({ baseURL: llm.baseURL, apiKey: llm.apiKey })
  const system = systemPrompt(cfg.briefingLanguage)
  const windowDesc = `Time range: ${window.from.toISOString()} to ${window.to.toISOString()}`

  const rendered = bundles.map(renderGroup)
  const totalChars = rendered.reduce((n, r) => n + r.length, 0)

  let body: string
  if (totalChars <= SINGLE_CALL_CHAR_BUDGET) {
    log(`Summarizing: single call (${bundles.length} groups, ~${totalChars} chars)`)
    body = await callLLM(client, llm, system, `${windowDesc}\n\nMessage logs per group:\n\n${rendered.join('\n\n')}`)
  } else {
    log(`Summarizing: large volume (~${totalChars} chars), per-group calls then merge`)
    const partials: string[] = []
    for (const [i, b] of bundles.entries()) {
      const part = await callLLM(
        client,
        llm,
        system,
        `${windowDesc}\n\nSummarize ONLY this one group and output its section (*group name* + summary + Important list):\n\n${rendered[i]}`
      )
      partials.push(part)
      log(`  summarized ${b.name}`)
    }
    body = await callLLM(
      client,
      llm,
      system,
      `${windowDesc}\n\nBelow are per-group sections that are already written. Merge them into one briefing: add a "Highlights" section at the top (2-3 most important things across groups, with any message addressing the user first), then order the group sections by importance, folding groups with no substance into "Other groups". Keep the ${cfg.briefingLanguage} language and WhatsApp formatting.\n\n${partials.join('\n\n---\n\n')}`
    )
  }
  const dateStr = window.to.toISOString().slice(0, 10)
  return `☀️ *WhatsApp Group Briefing ${dateStr}*\n\n${body}`
}
