/**
 * Main flow: collect (connect and receive until silent) -> summarize (LLM) -> send (to yourself) -> exit
 *
 * Usage:
 *   npm run daily                    full flow
 *   npm run daily -- --dry-run       build the briefing, print only, don't send or advance the pointer
 *   npm run collect                  only receive & store messages, no summary (alias --collect-only)
 *   npm run summarize                skip collection, summarize the existing backlog and send (alias --no-collect)
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, loadConfig, loadLLMConfig, log } from './config.js'
import { Store } from './store.js'
import { connectWA, extractText, isPaired, mentionsMe, sendToSelf, type WAConnection } from './wa.js'
import { buildBriefing, bundleMessages } from './summarize.js'

const args = process.argv.slice(2)
const DRY_RUN = args.includes('--dry-run')
const COLLECT_ONLY = args.includes('--collect-only')
const NO_COLLECT = args.includes('--no-collect')

const cfg = loadConfig()
const store = new Store()

/** Receive messages until no new ones arrive for silenceMinutes (queue drained) or the hard timeout hits */
async function collect(conn: WAConnection): Promise<number> {
  let stored = 0
  let lastMessageAt = Date.now()
  let pendingDelivered = false

  conn.sock.ev.on('connection.update', (u) => {
    if (u.receivedPendingNotifications) {
      pendingDelivered = true
      log('WhatsApp finished delivering the queued offline notifications')
    }
  })

  conn.sock.ev.on('messages.upsert', ({ messages }) => {
    for (const msg of messages) {
      const jid = msg.key.remoteJid
      if (!jid || !jid.endsWith('@g.us')) continue // groups only
      if (msg.key.fromMe) continue
      const text = extractText(msg)
      if (!text) continue
      const ok = store.insertMessage({
        id: msg.key.id ?? `${jid}-${msg.messageTimestamp}`,
        chat_jid: jid,
        chat_name: null,
        sender_name: msg.pushName ?? msg.key.participant?.split('@')[0] ?? null,
        ts: Number(msg.messageTimestamp),
        text,
        mentions_me: mentionsMe(msg, conn.selfJid) ? 1 : 0
      })
      if (ok) {
        stored++
        lastMessageAt = Date.now()
      }
    }
  })

  const startedAt = Date.now()
  const silenceMs = cfg.silenceMinutes * 60_000
  const maxMs = cfg.maxCollectMinutes * 60_000
  log(`Collecting messages (silence threshold ${cfg.silenceMinutes} min, cap ${cfg.maxCollectMinutes} min)...`)

  await new Promise<void>((resolve) => {
    const timer = setInterval(() => {
      const now = Date.now()
      const silentFor = now - lastMessageAt
      if (pendingDelivered && silentFor >= silenceMs) {
        clearInterval(timer)
        resolve()
      } else if (now - startedAt >= maxMs) {
        log('Reached the collection time cap, stopping')
        clearInterval(timer)
        resolve()
      }
    }, 5_000)
  })

  // Backfill group names from metadata
  try {
    const groups = await conn.sock.groupFetchAllParticipating()
    const names = new Map<string, string>()
    for (const [jid, meta] of Object.entries(groups)) names.set(jid, meta.subject)
    store.updateChatNames(names)
  } catch (e) {
    log(`Failed to fetch group names (non-fatal): ${e}`)
  }

  log(`Collection done, ${stored} new group messages`)
  return stored
}

/**
 * Decide which rowid this briefing starts after (the progress pointer).
 * Priority:
 *   1) last_briefing_rowid exists -> use it
 *   2) only the first run has happened -> look back lookbackCapHours so the
 *      first briefing doesn't dump the entire stored history at once
 */
function resolveSinceRowid(): number {
  const rawRowid = store.getState('last_briefing_rowid')
  if (rawRowid != null) return Number(rawRowid)

  const capTs = Math.floor(Date.now() / 1000) - cfg.lookbackCapHours * 3600
  return store.getMaxRowidUpToTs(capTs)
}

async function sendWithRetry(conn: WAConnection, text: string): Promise<void> {
  let lastErr: unknown
  for (let i = 1; i <= 3; i++) {
    try {
      await sendToSelf(conn, text)
      return
    } catch (e) {
      lastErr = e
      log(`Send failed (attempt ${i}/3): ${e}`)
      await new Promise((r) => setTimeout(r, 5_000 * i))
    }
  }
  throw lastErr
}

async function main() {
  if (!isPaired()) {
    console.error('WhatsApp not paired yet. Run: npm run pair')
    process.exit(2)
  }
  // Summarizing needs the LLM config; --collect-only does not.
  const llm = COLLECT_ONLY ? null : loadLLMConfig()

  const conn = await connectWA()
  try {
    if (!NO_COLLECT) await collect(conn)
    if (COLLECT_ONLY) return

    // Briefing boundary: only messages received since the last successful send.
    // The SQLite auto-increment rowid is the progress pointer — independent of
    // message time, offline redelivery order, and clock skew, so nothing repeats.
    const sinceRowid = resolveSinceRowid()
    const rows = store.getMessagesSinceRowid(sinceRowid)
    // Max rowid in this batch; advanced only after a successful send.
    const newMaxRowid = rows.reduce((m, r) => Math.max(m, r.rowid), sinceRowid)
    const bundles = bundleMessages(rows, cfg)
    log(`Incremental briefing: ${rows.length} new messages since rowid ${sinceRowid}, ${bundles.length} groups`)

    let briefing: string
    if (rows.length === 0) {
      briefing = `☀️ *WhatsApp Group Briefing ${new Date().toISOString().slice(0, 10)}*\n\nNo new messages since the last briefing.`
    } else {
      const tsList = rows.map((r) => r.ts)
      briefing = await buildBriefing(bundles, cfg, llm!, {
        from: new Date(Math.min(...tsList) * 1000),
        to: new Date(Math.max(...tsList) * 1000)
      })
    }

    if (DRY_RUN) {
      console.log('\n===== Briefing (dry-run: not sent, pointer not advanced) =====\n')
      console.log(briefing)
      return
    }

    try {
      await sendWithRetry(conn, briefing)
      store.setState('last_briefing_rowid', String(newMaxRowid))
      log(`Briefing sent to "Message Yourself"; pointer advanced to rowid ${newMaxRowid}`)
    } catch (e) {
      mkdirSync(join(ROOT, 'logs'), { recursive: true })
      const fallback = join(ROOT, 'logs', `briefing-fallback-${new Date().toISOString().slice(0, 10)}.txt`)
      appendFileSync(fallback, briefing + '\n')
      log(`Send ultimately failed, briefing saved to ${fallback}`)
      process.exitCode = 1
    }
  } finally {
    conn.close()
    store.close()
    // Baileys sockets/timers can keep the process alive; force exit once done.
    setTimeout(() => process.exit(process.exitCode ?? 0), 3_000).unref()
  }
}

main().catch((e) => {
  console.error(`Run failed: ${e?.message ?? e}`)
  process.exit(1)
})
