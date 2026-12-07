#!/usr/bin/env node
// Prints the voice scoreboard from a results.csv export.
// Usage: node tools/scoreboard.mjs results.csv [--all]
//   By default only each player's first game counts, and only answers where the clip played in full.
//   --all counts every game.

import fs from 'node:fs';

const file = process.argv[2];
const all = process.argv.includes('--all');
if (!file) { console.error('Usage: node tools/scoreboard.mjs results.csv [--all]'); process.exit(1); }

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.length > 1);
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

const rows = parseCsv(fs.readFileSync(file, 'utf8'))
  .filter((r) => all || (r.first_game === 'true' && r.heard_full !== 'false'));

const label = { human: 'Real human', tts: 'Our TTS (BharatGen)' };
const stats = {};
const players = new Set();
for (const r of rows) {
  players.add(r.player_id);
  const s = (stats[r.source] ||= { heard: 0, human: 0 });
  s.heard++;
  if (r.guess === 'human') s.human++;
}

// 95% confidence interval for a proportion (Wilson score).
function wilson(k, n) {
  if (!n) return [0, 0];
  const z = 1.96, p = k / n, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d;
  const h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d;
  return [c - h, c + h];
}
const pct = (x) => (100 * x).toFixed(1) + '%';

console.log(`Players: ${players.size}   Answers: ${rows.length}   (${all ? 'all games' : 'first games, full listens only'})\n`);
console.log('Source                 Clips heard   Judged human   95% range');
for (const src of ['human', 'tts']) {
  const s = stats[src];
  if (!s) continue;
  const [lo, hi] = wilson(s.human, s.heard);
  console.log(`${label[src].padEnd(22)} ${String(s.heard).padStart(11)}   ${pct(s.human / s.heard).padStart(12)}   ${pct(lo)}–${pct(hi)}`);
}
if (stats.tts && stats.human) {
  const t = stats.tts.human / stats.tts.heard;
  const h = stats.human.human / stats.human.heard;
  console.log(`\nHeadline: visitors judged our AI voice human ${pct(t)} of the time, versus ${pct(h)} for real human voices.`);
}
