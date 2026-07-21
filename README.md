# WhatsApp Group Briefing Agent

A small self-hosted agent that reads the WhatsApp group chats **you are already a member of** and sends **you** a daily briefing — a short summary plus the important bits (events, links, decisions, and anything that @-mentions you) — to your own **"Message Yourself"** chat. Nothing to install on your phone; the briefing just shows up in WhatsApp.

It works with any **OpenAI-compatible LLM** (OpenAI, DeepSeek, Groq, OpenRouter, …) or a **local model via Ollama**, so your chat content can stay entirely on your own machine if you want.

---

## ⚠️ Please read first — responsible use

- **Personal use only.** This is meant for summarizing groups **for your own eyes**. It sends messages to no one but yourself.
- **Get consent.** Even though it only reads and never posts, you are running software over other people's messages. **Tell the groups / community you are in and get the members' (and admins') agreement before using it.** Don't run it on groups where people would not be comfortable with it.
- **Don't misuse it.** No surveillance of others, no scraping/redistributing people's messages, no building profiles, no sharing the summaries or the stored data with third parties.
- **It uses an unofficial WhatsApp client** ([Baileys](https://github.com/WhiskeySockets/Baileys)), which is against WhatsApp's Terms of Service. Read-only listening + only messaging yourself is the lowest-risk pattern, but the risk of your number being banned is **not zero**. Use at your own risk.
- **No warranty.** See [Usage & License](#usage--license).

If you're not comfortable telling your groups you're doing this, don't do it.

---

## How it works

```
(optional) pmset wakes the Mac 07:40  ->  launchd starts the agent 07:45
  -> Baileys connects to WhatsApp as a "linked device" and receives the messages
     that queued while it was offline
  -> stores them in a local SQLite file (data/messages.db — stays on your machine)
  -> an OpenAI-compatible LLM writes the briefing
  -> sends it to your "Message Yourself" chat  ->  disconnects and exits
```

- **Read-only** except for the one message it sends to yourself. A hardcoded guard makes it impossible to send to a group or another contact.
- **Incremental by design:** each run summarizes only messages received **since the last successful briefing** (tracked with the SQLite rowid), so nothing is summarized twice — even if you skip days or run it manually.
- **Media is never downloaded** — images/videos/files/voice notes are recorded as placeholders (with captions) only.

## Requirements

- **macOS** (the optional scheduler uses `launchd` + `pmset`; the agent itself is plain Node and runs anywhere)
- **Node.js 20+** (`node --version`)
- A WhatsApp account on your phone
- An LLM: an API key for any OpenAI-compatible provider, **or** [Ollama](https://ollama.com) for a fully local/offline model

## Setup

### 1. Install dependencies

```sh
git clone <your-fork-url> whatsapp-briefing-agent
cd whatsapp-briefing-agent
npm install
```

### 2. Configure the LLM backend

```sh
cp .env.example .env
```

Edit `.env` and set the three variables for your provider. `.env.example` has ready-to-uncomment blocks for OpenAI, DeepSeek, Groq, OpenRouter, and local Ollama. For example, fully local with Ollama:

```sh
# after: ollama pull llama3.1
LLM_BASE_URL=http://localhost:11434/v1
LLM_API_KEY=ollama
LLM_MODEL=llama3.1
```

### 3. Pair with WhatsApp (scan a QR code)

```sh
npm run pair
```

On your phone: **WhatsApp → Settings → Linked Devices → Link a Device**, then scan the QR code in the terminal. Credentials are saved to `auth/` and reused every run — **you won't scan again**.

> Tip: use a terminal window that's wide enough and a monospace font, or the QR code won't render correctly. Avoid re-pairing unless necessary — repeatedly re-linking devices is a ban-risk signal.

### 4. (Optional) Pick which groups to summarize

```sh
npm run list-groups
```

By default **all** groups are summarized. To limit it, copy the JIDs you want into `groupAllowlist` in `config.json` (empty array = all groups).

### 5. Test it

```sh
npm run daily -- --dry-run   # builds the briefing and prints it, does NOT send
```

Check the output. When you're happy:

```sh
npm run daily                # real run: sends to your "Message Yourself" chat
```

### 6. (Optional) Schedule it every morning (macOS)

```sh
./scripts/install.sh
sudo pmset repeat wakeorpoweron MTWRFSU 07:40:00   # wake the Mac each morning
```

`install.sh` fills in the paths for your machine and loads a `launchd` job that runs `npm run daily` at 07:45. The Mac must be on AC power (macOS doesn't guarantee scheduled wake on battery with the lid closed).

## Everyday use

Once scheduled, do nothing — the briefing arrives in WhatsApp each morning.

| Command | What it does |
|---|---|
| `npm run daily` | Full flow: receive → summarize → send |
| `npm run daily -- --dry-run` | Summarize and print only (no send, pointer not advanced) |
| `npm run collect` | Only receive & store messages (no summary; handy as an extra top-up during the day) |
| `npm run summarize` | Skip collection; summarize the existing backlog and send |
| `npm run list-groups` | List all groups and their JIDs |
| `tail -f logs/agent.log` | View scheduled-run logs |

## Configuration (`config.json`)

| Field | Default | Meaning |
|---|---|---|
| `groupAllowlist` | `[]` | Group JIDs to include; empty = all groups |
| `silenceMinutes` | `3` | Minutes of no new messages before the offline queue is considered drained |
| `maxCollectMinutes` | `20` | Hard cap on the collection phase |
| `lookbackCapHours` | `72` | On the very first run, how far back to look (avoids dumping full history) |
| `minMessagesForSummary` | `5` | Groups quieter than this are folded into one line |
| `maxMessagesPerGroup` | `500` | Max messages per group sent to the LLM (keeps the most recent) |
| `briefingLanguage` | `"English"` | Language the briefing is written in (e.g. `"简体中文"`, `"Español"`) |

LLM connection (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`) lives in `.env`, not here.

> If your model has a small context window (many local models are 8K–32K tokens), lower `maxMessagesPerGroup`, and/or reduce `SINGLE_CALL_CHAR_BUDGET` in `src/summarize.ts` so large days are summarized group-by-group and merged.

## Privacy

Chat data lives only in `data/messages.db` on your machine. The only thing that leaves your computer is the text sent to your chosen LLM for summarizing — and with **Ollama** even that stays local. `auth/`, `data/`, `logs/`, and `.env` are git-ignored and must never be committed.

## Troubleshooting

- **"WhatsApp not paired yet"** — run `npm run pair`.
- **"Missing LLM_BASE_URL / LLM_MODEL"** — copy `.env.example` to `.env` and fill it in.
- **"Device was logged out"** — someone removed this linked device (or WhatsApp did). Delete `auth/` and run `npm run pair` again.
- **`failed to decrypt message` / `No session found`** in the logs — a Baileys/WhatsApp quirk for the newer "lid" identity system; the odd individual message may be missed, but it doesn't crash the run.
- **Didn't run in the morning** — the Mac was asleep/off, or wasn't on AC power. Check `logs/agent.log`; if a send fails, the briefing is saved to `logs/briefing-fallback-*.txt`.
- **Upgrading Baileys** — the version is pinned in `package.json`. WhatsApp's protocol changes often; check the Baileys repo before bumping it.

## Project structure

```
src/
  index.ts        main flow (collect -> summarize -> send)
  wa.ts           Baileys connection, message parsing, guarded send
  store.ts        SQLite storage (dedup, incremental rowid pointer, state)
  summarize.ts    LLM briefing generation (OpenAI-compatible; grouping + merge)
  config.ts       config.json + .env loading
  pairing.ts      first-time QR pairing
  list-groups.ts  list groups and JIDs
scripts/
  install.sh                                   install the launchd schedule (macOS)
  com.example.whatsapp-briefing-agent.plist    launchd template (07:45)
auth/     WhatsApp credentials (git-ignored, never commit)
data/     message database (git-ignored)
logs/     run logs and send-failure fallbacks (git-ignored)
```

## Usage & License

Provided **as-is, without warranty of any kind**. You are solely responsible for how you use it, including compliance with WhatsApp's Terms of Service, applicable laws, and the consent of the people in your groups. **Intended for personal use with the agreement of your community members** — not for surveillance, data collection about others, or redistribution of anyone's messages. Not affiliated with WhatsApp or Meta.
