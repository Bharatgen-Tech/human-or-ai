#!/usr/bin/env node
// Turns raw recordings into game-ready clips and writes public/clips/manifest.json.
//
// Usage:
//   node tools/prepare-clips.mjs <input-folder>
//
// The input folder needs two sub-folders:
//   <input-folder>/human/        real human recordings
//   <input-folder>/tts/ (or ai/) BharatGen TTS output
// Any audio format ffmpeg reads works (wav, mp3, m4a, ogg, flac...).
//
// Name a recording after its sentence (for example s07.wav) when the human and the TTS
// read the same sentence: a game never plays both versions of one sentence.
//
// Each clip is trimmed of leading/trailing silence, set to the same loudness (-16 LUFS),
// made mono 44.1 kHz and encoded as 64 kbps MP3. Output names are opaque hashes, so the
// file name never gives the answer away. Existing clips in public/clips are replaced.
// tools/clip-map.json records which original file each clip came from (not deployed).

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'clips');
const AUDIO = /\.(wav|mp3|m4a|aac|ogg|oga|opus|flac|webm|aiff?)$/i;
const SOURCES = ['human', 'tts'];

const input = process.argv[2];
if (!input) {
  console.error('Usage: node tools/prepare-clips.mjs <input-folder>   (with human/ and tts/ inside)');
  process.exit(1);
}

const FILTER = [
  // Trim silence at the start, then reverse, trim the (new) start, reverse back.
  'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.08',
  'areverse',
  'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.08',
  'areverse',
  'loudnorm=I=-16:TP=-1.5:LRA=11',
].join(',');

function duration(file) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Math.round(parseFloat(out.toString()) * 10) / 10;
}

const jobs = [];
for (const source of SOURCES) {
  let dir = path.join(input, source);
  if (source === 'tts' && !fs.existsSync(dir)) dir = path.join(input, 'ai');
  if (!fs.existsSync(dir)) { console.error(`Missing folder: ${dir}`); process.exit(1); }
  for (const name of fs.readdirSync(dir).sort()) {
    if (AUDIO.test(name) && !name.startsWith('.')) jobs.push({ source, file: path.join(dir, name), script: path.parse(name).name.toLowerCase() });
  }
}
if (!jobs.length) { console.error('No audio files found.'); process.exit(1); }

fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) {
  if (f.endsWith('.mp3') || f === 'manifest.json') fs.unlinkSync(path.join(OUT, f));
}

// Only mark a sentence as shared if both sources have it; otherwise it's just a unique clip.
const bySource = Object.fromEntries(SOURCES.map((s) => [s, new Set(jobs.filter((j) => j.source === s).map((j) => j.script))]));
const shared = (script) => SOURCES.every((s) => bySource[s].has(script));

const clips = [];
const originals = {};
for (const j of jobs) {
  const tmp = path.join(OUT, '.tmp.mp3');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', j.file, '-af', FILTER, '-ac', '1', '-ar', '44100', '-b:a', '64k', tmp]);
  const hash = createHash('sha256').update(fs.readFileSync(tmp)).digest('hex').slice(0, 12);
  const id = 'c' + hash;
  fs.renameSync(tmp, path.join(OUT, id + '.mp3'));
  const secs = duration(path.join(OUT, id + '.mp3'));
  const clip = { id, file: id + '.mp3', source: j.source, seconds: secs };
  if (shared(j.script)) clip.script = j.script;
  clips.push(clip);
  originals[id] = { source: j.source, original: path.basename(j.file), seconds_in: duration(j.file) };
  console.log(`${j.source.padEnd(5)} ${path.basename(j.file).padEnd(28)} -> ${clip.file}  ${secs}s`);
}

// Shuffle so the manifest order doesn't hint at the source either.
for (let i = clips.length - 1; i > 0; i--) {
  const k = Math.floor(Math.random() * (i + 1));
  [clips[i], clips[k]] = [clips[k], clips[i]];
}

fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify({ placeholder: false, clips }, null, 2) + '\n');
fs.writeFileSync(path.join(ROOT, 'tools', 'clip-map.json'), JSON.stringify(originals, null, 2) + '\n');

const count = (s) => clips.filter((c) => c.source === s).length;
const lens = clips.map((c) => c.seconds);
console.log(`\n${clips.length} clips: ${count('human')} human, ${count('tts')} TTS. Length ${Math.min(...lens)}–${Math.max(...lens)} s.`);
if (count('human') < 6 || count('tts') < 6) {
  console.warn('Warning: aim for at least 10 clips per source, so each game is a fresh mix.');
}
const short = clips.filter((c) => c.seconds < 3 || c.seconds > 12);
if (short.length) console.warn(`Warning: ${short.length} clip(s) are outside 3–12 s; 5–8 s works best.`);
