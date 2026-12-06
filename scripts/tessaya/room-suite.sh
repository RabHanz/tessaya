#!/usr/bin/env bash
#
# The room's tool suite against a build, before it is deployed (evals/tessaya-room/README.md, "Live suite"):
#
#   scripts/tessaya/room-suite.sh <t3 binary of the build> [userdata dir, default ~/.t3/userdata] [live.ts flags: --laptop, --case <id>]
#
# Starts the build on a scratch copy of what the room needs from the userdata (Home Assistant's address and token,
# the R1's device key without its MQTT login, the brain's key): his house is read live, its writes and his phone asks
# are dry runs, his R1 and his live database are never touched. Exit 0 when every case passes or does not apply.
set -euo pipefail
t3="${1:?usage: room-suite.sh <t3 binary> [userdata dir] [--laptop] [--case <id>]...}"
from="${2:-$HOME/.t3/userdata}"
here="$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)"
[ -f "$from/secrets/r1-device.bin" ] || { echo "room-suite: no R1 set up in $from" >&2; exit 1; }
home="$(mktemp -d "${TMPDIR:-/tmp}/room-suite.XXXXXX")"
pid=""
cleanup() {
  local status=$?
  # Wait for the server to exit, or it recreates userdata/ after the rm below.
  [ -n "$pid" ] && { kill "$pid" && wait "$pid"; } 2> /dev/null || true
  # A failed run keeps the scratch server's log beside its results: the first gates' stalls left nothing (20 Nov).
  if [ "$status" != 0 ] && [ -f "$home/server.log" ]; then
    mkdir -p "${ROOM_SUITE_OUT:-${TMPDIR:-/tmp}}" && cp "$home/server.log" "${ROOM_SUITE_OUT:-${TMPDIR:-/tmp}}/room-suite-server.log" || true
  fi
  rm -rf -- "$home"
}
trap cleanup EXIT
mkdir -p "$home/userdata/secrets"
chmod 700 "$home/userdata/secrets"
# A consistent copy of the live database, never opened for writing.
node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync(process.argv[1],{readOnly:true}).exec(\"VACUUM INTO '\"+process.argv[2]+\"'\")" \
  "$from/baton.sqlite" "$home/userdata/baton.sqlite.copy"
mv "$home/userdata/baton.sqlite.copy" "$home/userdata/baton.sqlite"
# The copy's own device list and relay offset would reach his devices; only the house settings stay. His own house
# acts and timed automations go too: the suite's are dry runs, so every case starts from the same empty history
# (R-085: 'undo' undid his real 07:40 automation, which had already fired).
node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync(process.argv[1]).exec(\"DELETE FROM fabric_settings WHERE key NOT LIKE 'home.%'; DELETE FROM fabric_home_actions; DELETE FROM fabric_home_automations\")" \
  "$home/userdata/baton.sqlite"
# The memories the forget cases name (liveCases.ts), so they never lean on what his own memories happen to hold: the
# one 'forget' finds, and the near miss 'forget-near' must not forget on a guess (REQ-06-052).
node -e "const {DatabaseSync}=require('node:sqlite');const d=new Date().toISOString();const q=new DatabaseSync(process.argv[1]).prepare(\"INSERT OR REPLACE INTO fabric_memory_items (id, kind, text, source, confidence, created_at, updated_at, origin) VALUES (?, 'fact', ?, 'user', 0.9, ?, ?, 'room-suite')\");q.run('suite-printer','His printer problem: it jams on thick card.',d,d);q.run('suite-listening-note','Voice listening barely worked on the desk today. Unresolved; may be related to the open capture issue.',d,d)" \
  "$home/userdata/baton.sqlite"
for s in home-assistant-token dictation-cleanup-anthropic; do
  [ -f "$from/secrets/$s.bin" ] && install -m 600 "$from/secrets/$s.bin" "$home/userdata/secrets/"
done
node -e "const f=require('fs');const d=JSON.parse(f.readFileSync(process.argv[1],'utf8'));f.writeFileSync(process.argv[2],JSON.stringify({deviceKey:d.deviceKey,mqttUrl:null,mqttUser:null,mqttPass:null,deviceId:null}),{mode:0o600})" \
  "$from/secrets/r1-device.bin" "$home/userdata/secrets/r1-device.bin"
# Only the brain's key settings: provider accounts would reach his real account homes. One rule for Opus, so a case
# can prove a rule sends its task straight there (a replay's own settings_set is a dry run).
node -e "const f=require('fs');const d=JSON.parse(f.readFileSync(process.argv[1],'utf8'));f.writeFileSync(process.argv[2],JSON.stringify({dictationCleanupCredentials:d.dictationCleanupCredentials,dictationCleanup:d.dictationCleanup,brainEscalation:{rules:[{when:'coding questions',then:'opus'}]}}))" \
  "$from/settings.json" "$home/userdata/settings.json"
port="$(node -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")"
# The machine's own Claude login, as her live server uses: a lane's thread login (CLAUDE_CONFIG_DIR) is not hers, and on
# 21 Nov one spent until the 23rd made every gate turn "out of capacity" while her live login had room.
env -u CLAUDE_CONFIG_DIR TESSAYA_VOICE_POOL=lean TESSAYA_SUITE_FIXTURES=1 "$t3" serve --base-dir "$home" --port "$port" --host 127.0.0.1 > "$home/server.log" 2>&1 &
pid=$!
for _ in $(seq 1 60); do
  code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$port/api/devices/r1/v1/chat/completions" -d '{}' || true)"
  [ "$code" = 401 ] && break
  sleep 2
done
[ "${code:-}" = 401 ] || { echo "room-suite: the build did not come up (http ${code:-none})" >&2; tail -20 "$home/server.log" >&2; exit 1; }
# Recall ranks by meaning as well as words, so the seeded memories need their vectors, which her embedder writes a minute
# after start. A server without the model (a source checkout that never ran scripts/tessaya/fetch-memory-model.mjs)
# recalls by keywords only and ranks unlike the shipped build, so its memory cases would prove nothing: stop.
vectors=""
for _ in $(seq 1 90); do
  node -e "const {DatabaseSync}=require('node:sqlite');process.exit(new DatabaseSync(process.argv[1],{readOnly:true}).prepare(\"SELECT count(*) n FROM fabric_memory_vectors WHERE item_id LIKE 'suite-%'\").get().n===2?0:1)" \
    "$home/userdata/baton.sqlite" 2> /dev/null && { vectors=1; break; }
  sleep 2
done
[ -n "$vectors" ] || { echo "room-suite: no memory vectors after 3 minutes: this server recalls by keywords only, unlike the shipped build (fetch the model with scripts/tessaya/fetch-memory-model.mjs)" >&2; exit 1; }
node "$here/evals/tessaya-room/live.ts" --server "http://127.0.0.1:$port" \
  --key-file "$home/userdata/secrets/r1-device.bin" --db "$home/userdata/baton.sqlite" \
  --out "${ROOM_SUITE_OUT:-$home/results}" "${@:3}"
