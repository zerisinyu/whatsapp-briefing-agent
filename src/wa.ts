import makeWASocket, {
  Browsers,
  DisconnectReason,
  jidNormalizedUser,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket
} from '@whiskeysockets/baileys'
import { Boom } from '@hapi/boom'
import pino from 'pino'
import qrcode from 'qrcode-terminal'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, log } from './config.js'

const AUTH_DIR = join(ROOT, 'auth')

export interface WAConnection {
  sock: WASocket
  /** Normalized own JID (the "Message Yourself" target) */
  selfJid: string
  close: () => void
}

export function isPaired(): boolean {
  return existsSync(join(AUTH_DIR, 'creds.json'))
}

/**
 * Establish a WhatsApp connection.
 * - showQR: print a QR code in the terminal (pairing mode)
 * - resolves when connected; rejects on logout / invalid pairing
 * - `restartRequired` (common right after pairing) reconnects once automatically
 */
export async function connectWA(opts: { showQR?: boolean } = {}): Promise<WAConnection> {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR)
  const logger = pino({ level: 'error' })

  return new Promise((resolve, reject) => {
    const start = () => {
      const sock = makeWASocket({
        auth: state,
        logger,
        // Present as a macOS desktop client: WhatsApp keeps a longer offline message queue for desktop devices
        browser: Browsers.macOS('Desktop'),
        // Don't steal notifications from your phone (stay a background device)
        markOnlineOnConnect: false,
        syncFullHistory: false
      })

      sock.ev.on('creds.update', saveCreds)

      sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update

        if (qr && opts.showQR) {
          console.log('\nScan with your phone: WhatsApp -> Settings -> Linked Devices -> Link a Device\n')
          qrcode.generate(qr, { small: true })
        }

        if (connection === 'open') {
          const selfJid = jidNormalizedUser(sock.user!.id)
          log(`Connected to WhatsApp. Own JID: ${selfJid}`)
          resolve({ sock, selfJid, close: () => sock.end(undefined) })
        }

        if (connection === 'close') {
          const code = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode
          if (code === DisconnectReason.restartRequired) {
            log('Connection requires restart (normal right after pairing), reconnecting...')
            start()
          } else if (code === DisconnectReason.loggedOut) {
            reject(new Error('Device was logged out. Delete the auth/ directory and run `npm run pair` again.'))
          } else {
            reject(new Error(`Connection closed, status ${code}: ${lastDisconnect?.error?.message ?? 'unknown reason'}`))
          }
        }
      })
    }
    start()
  })
}

/** Extract readable text from a Baileys message; pure media returns a placeholder, media is never downloaded */
export function extractText(msg: WAMessage): string | null {
  const m = msg.message
  if (!m) return null
  if (m.conversation) return m.conversation
  if (m.extendedTextMessage?.text) return m.extendedTextMessage.text
  if (m.imageMessage) return m.imageMessage.caption ? `[image] ${m.imageMessage.caption}` : '[image]'
  if (m.videoMessage) return m.videoMessage.caption ? `[video] ${m.videoMessage.caption}` : '[video]'
  if (m.documentMessage) return `[file] ${m.documentMessage.fileName ?? ''}`.trim()
  if (m.audioMessage) return '[voice message]'
  if (m.stickerMessage) return null // stickers add nothing to a summary
  if (m.pollCreationMessageV3 ?? m.pollCreationMessage) {
    const poll = m.pollCreationMessageV3 ?? m.pollCreationMessage
    return `[poll] ${poll?.name ?? ''}`.trim()
  }
  return null
}

/** Whether a message @-mentions the account owner */
export function mentionsMe(msg: WAMessage, selfJid: string): boolean {
  const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid ?? []
  const selfUser = selfJid.split('@')[0]
  return mentioned.some((j) => jidNormalizedUser(j).split('@')[0] === selfUser)
}

/**
 * Send a message — the ONLY allowed send path.
 * Hardcoded guard: the target must be your own JID, so a briefing can never be sent to a group or another person.
 */
export async function sendToSelf(conn: WAConnection, text: string) {
  const target = jidNormalizedUser(conn.selfJid)
  if (target !== conn.selfJid || !target.endsWith('@s.whatsapp.net')) {
    throw new Error(`Safety check failed: refusing to send to ${target} (self only)`)
  }
  await conn.sock.sendMessage(target, { text })
}
