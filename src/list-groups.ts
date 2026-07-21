/** List every group the account is in (including community structure) to fill config.json's groupAllowlist */
import { connectWA } from './wa.js'

async function main() {
  const conn = await connectWA()
  const groups = await conn.sock.groupFetchAllParticipating()

  const rows = Object.values(groups).map((g) => ({
    jid: g.id,
    name: g.subject,
    kind: g.isCommunity
      ? 'community parent'
      : g.isCommunityAnnounce
        ? 'community announce'
        : g.linkedParent
          ? 'community subgroup'
          : 'regular group',
    parent: g.linkedParent ?? '',
    size: g.participants?.length ?? 0
  }))
  rows.sort((a, b) => a.kind.localeCompare(b.kind) || b.size - a.size)

  console.log(`\n${rows.length} groups:\n`)
  for (const r of rows) {
    console.log(`${r.name}`)
    console.log(`  JID: ${r.jid}  |  kind: ${r.kind}  |  members: ${r.size}${r.parent ? `  |  community: ${r.parent}` : ''}`)
  }
  console.log('\nTo summarize only some groups: put their JIDs in config.json\'s groupAllowlist (empty = all groups).')

  conn.close()
  setTimeout(() => process.exit(0), 2_000)
}

main().catch((e) => {
  console.error(`Failed: ${e?.message ?? e}`)
  process.exit(1)
})
