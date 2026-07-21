#!/bin/zsh
# Install the daily scheduled task: launchd (starts the agent at 07:45) plus a
# reminder to set pmset (wakes the Mac at 07:40). macOS only.
set -e

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
NPM_PATH="$(command -v npm)"
LABEL="com.example.whatsapp-briefing-agent"
TEMPLATE="$PROJECT_DIR/scripts/$LABEL.plist"
PLIST_DST="$HOME/Library/LaunchAgents/$LABEL.plist"

if [ -z "$NPM_PATH" ]; then
  echo "npm not found on PATH. Install Node.js first." >&2
  exit 1
fi

mkdir -p "$HOME/Library/LaunchAgents" "$PROJECT_DIR/logs"

# Fill the template placeholders with real paths
sed -e "s#__PROJECT_DIR__#$PROJECT_DIR#g" -e "s#__NPM_PATH__#$NPM_PATH#g" "$TEMPLATE" > "$PLIST_DST"

# Reload (idempotent: unload the old one, then load the new one)
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST_DST"

echo "✅ launchd job installed: runs the daily briefing at 07:45"
echo
echo "⚠️  One more step (needs sudo, run it once) — wake the Mac at 07:40 every day:"
echo
echo "    sudo pmset repeat wakeorpoweron MTWRFSU 07:40:00"
echo
echo "Notes:"
echo "  - The Mac must be on AC power; macOS does not guarantee scheduled wake on battery with the lid closed."
echo "  - Current schedule:  pmset -g sched"
echo "  - Tail the logs:     tail -f '$PROJECT_DIR/logs/agent.log'"
echo "  - Trigger once now:  launchctl kickstart gui/$(id -u)/$LABEL"
echo "  - Uninstall:         launchctl bootout gui/$(id -u)/$LABEL && rm '$PLIST_DST'"
