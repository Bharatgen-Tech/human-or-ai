#!/usr/bin/env bash
# Creates placeholder clips (plain tones) so the game can be tried before the real audio arrives.
# Lower tones stand in for "human", higher tones for "tts". The game shows a "Placeholder audio" banner.
set -euo pipefail
cd "$(dirname "$0")/.."

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/human" "$WORK/tts"

for i in $(seq -w 1 10); do
  ffmpeg -v error -f lavfi -i "sine=frequency=$((200 + 10#$i * 15)):duration=2.5" "$WORK/human/h$i.wav"
  ffmpeg -v error -f lavfi -i "sine=frequency=$((600 + 10#$i * 25)):duration=2.5" "$WORK/tts/t$i.wav"
done

node tools/prepare-clips.mjs "$WORK"
# Mark the manifest as placeholder so the game shows the warning banner.
node -e "const f='public/clips/manifest.json',fs=require('fs'),m=JSON.parse(fs.readFileSync(f));m.placeholder=true;fs.writeFileSync(f,JSON.stringify(m,null,2)+'\n')"
echo "Placeholder clips ready."
