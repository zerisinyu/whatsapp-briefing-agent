/** First-time pairing: show a QR code in the terminal; credentials are saved to auth/ and reused on every later run */
import { connectWA, isPaired } from './wa.js'
import { log } from './config.js'

async function main() {
  if (isPaired()) {
    console.log('Already paired (auth/creds.json exists). To re-pair, delete the auth/ directory first.')
    console.log('Note: avoid re-pairing unless necessary — frequently re-linking devices is a ban-risk signal.')
    process.exit(0)
  }
  const conn = await connectWA({ showQR: true })
  log('Paired! Credentials saved to auth/.')
  log('Next: `npm run list-groups` to see your groups, or `npm run daily -- --dry-run` for a test run.')
  conn.close()
  setTimeout(() => process.exit(0), 2_000)
}

main().catch((e) => {
  console.error(`Pairing failed: ${e?.message ?? e}`)
  process.exit(1)
})
