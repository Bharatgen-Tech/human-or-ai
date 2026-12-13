#!/usr/bin/env node
// Turns raw recordings into game-ready clips and writes public/clips/manifest.json.
//
// Usage:
//   node tools/prepare-clips.mjs <input-folder> [--keep-length]
//
// The input folder needs two sub-folders, one for each kind of voice:
//   a folder with "human" in its name    real human recordings   (e.g. human/, "Human Audio/")
//   a folder named tts/ or ai/, or with "(AI)" or "TTS" in its name   BharatGen TTS output
//                                                                   (e.g. tts/, "TTS Audio (AI)/")
// Any audio format ffmpeg reads works (wav, mp3, m4a, ogg, flac...). Always run it on the full set:
// the clips already in public/clips are replaced. A clip whose recording hasn't changed keeps its id.
//
// Voices: when a TTS clip clones a person's voice (or reads their sentence), name the TTS file after
// the human recording, either exactly the same (s07.wav) or with a prefix ending in "__"
// (T023__s07.wav). The two then share a "voice" id. A game never plays two clips of one voice,
// and players at neighbouring laptops never get the same voice (see public/deck.js).
//
// Matching lengths: if clip length gave the answer away, players would stop listening. So each
// human recording that has a TTS twin is cut at a natural pause close to its twin's length, with a
// short fade. --keep-length turns this off and keeps the whole recording.
//
// Each clip is trimmed of leading/trailing silence, set to the same loudness (-16 LUFS),
// made mono 44.1 kHz and encoded as 64 kbps MP3. Output names are opaque hashes, so the
// file name never gives the answer away. tools/clip-map.json records which original file
// each clip came from (it is not deployed).

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'clips');
const AUDIO = /\.(wav|mp3|m4a|aac|ogg|oga|opus|flac|webm|aiff?)$/i;

const args = process.argv.slice(2);
const keepLength = args.includes('--keep-length');
const input = args.find((a) => !a.startsWith('--'));
if (!input || !fs.existsSync(input)) {
  console.error('Usage: node tools/prepare-clips.mjs <input-folder> [--keep-length]   (with a human folder and a tts/ai folder inside)');
  process.exit(1);
}

// Find the two folders.
const dirs = fs.readdirSync(input, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.') && d.name !== '__MACOSX');
const humanDirs = dirs.filter((d) => /human/i.test(d.name));
const ttsDirs = dirs.filter((d) => !/human/i.test(d.name) && /(^|[^a-z])(tts|ai)([^a-z]|$)/i.test(d.name));
if (humanDirs.length !== 1 || ttsDirs.length !== 1) {
  console.error(`Expected one human folder and one tts/ai folder in ${input}; found: ${dirs.map((d) => d.name).join(', ') || 'none'}`);
  process.exit(1);
}

const FILTER = [
  // Trim silence at the start, then reverse, trim the (new) start, reverse back. A quarter second of
  // natural room is kept at each end, so a line doesn't start or stop abruptly.
  'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.25',
  'areverse',
  'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.25',
  'areverse',
  // Resampling first avoids an ffmpeg 6 hang in loudnorm with trimmed 16 kHz input.
  'aresample=44100',
  'loudnorm=I=-16:TP=-1.5:LRA=11',
].join(',');

async function duration(file) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Math.round(parseFloat(stdout) * 10) / 10;
}

function list(dir, source) {
  return fs.readdirSync(path.join(input, dir.name)).sort()
    .filter((name) => AUDIO.test(name) && !name.startsWith('.'))
    .map((name) => ({ source, file: path.join(input, dir.name, name), base: path.parse(name).name.toLowerCase() }));
}
const humans = list(humanDirs[0], 'human');
const tts = list(ttsDirs[0], 'tts');
if (!humans.length || !tts.length) { console.error('No audio files found in one of the folders.'); process.exit(1); }

// Pair each TTS file with the human recording of the same sentence, if there is one.
const humanBases = new Set(humans.map((h) => h.base));
for (const h of humans) h.voiceKey = h.base;
for (const t of tts) {
  const afterPrefix = t.base.includes('__') ? t.base.slice(t.base.indexOf('__') + 2) : null;
  if (afterPrefix && humanBases.has(afterPrefix)) t.voiceKey = afterPrefix;
  else if (humanBases.has(t.base)) t.voiceKey = t.base;
  else t.voiceKey = 'tts:' + t.base;
}
const jobs = [...humans, ...tts];
const voiceId = (key) => 'v' + createHash('sha256').update(key).digest('hex').slice(0, 10);

fs.mkdirSync(OUT, { recursive: true });
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clips-'));

const ENCODE = ['-ac', '1', '-ar', '44100', '-b:a', '64k'];

// Step 1: trim silence and even out loudness, to a WAV.
async function normalise(j, n) {
  j.wav = path.join(tmpDir, n + '.wav');
  await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', j.file, '-af', FILTER, '-ac', '1', '-ar', '44100', j.wav]);
  j.secondsIn = await duration(j.file);
  j.secondsNorm = await duration(j.wav);
}

// Loudness of a recording every 10 ms, in dB, smoothed over 50 ms.
async function loudness(file) {
  const { stdout } = await run('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-ac', '1', '-ar', '16000', '-f', 's16le', '-'],
    { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
  const pcm = new Int16Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.length / 2));
  const step = 160;
  const raw = [];
  for (let i = 0; i + step <= pcm.length; i += step) {
    let sum = 0;
    for (let k = i; k < i + step; k++) sum += pcm[k] * pcm[k];
    raw.push(sum / step);
  }
  return raw.map((_, i) => {
    let sum = 0;
    let n = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(raw.length - 1, i + 2); k++) { sum += raw[k]; n++; }
    return 10 * Math.log10(sum / n / (32768 * 32768) + 1e-10);
  });
}

// Where to cut a recording so it lasts about `target` seconds: the quietest moment (a pause between
// words) near the target, a little longer rather than shorter. null if it is short enough already.
async function cutPoint(j, target) {
  if (j.secondsNorm <= target + 1.2) return null;
  const db = await loudness(j.wav);
  const lo = Math.max(1.4, target - 0.8);
  const hi = Math.min(target + 1.2, j.secondsNorm - 0.5);
  let best = null;
  for (let i = Math.ceil(lo * 100); i <= Math.floor(hi * 100) && i < db.length; i++) {
    const t = i / 100;
    const cost = db[i] + 3 * Math.abs(t - target); // 3 dB per second away from the target
    if (!best || cost < best.cost) best = { t, cost, db: db[i] };
  }
  if (best) j.cutDb = Math.round(best.db);
  return best ? best.t : null;
}

// Step 2: cut (if needed) and encode to MP3, named by a hash of the result.
async function encode(j, n, cut) {
  const tmp = path.join(tmpDir, n + '.mp3');
  const af = cut ? ['-af', `atrim=0:${cut},afade=t=out:st=${Math.max(0, cut - 0.08).toFixed(2)}:d=0.08`] : [];
  await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', j.wav, ...af, ...ENCODE, tmp]);
  const id = 'c' + createHash('sha256').update(fs.readFileSync(tmp)).digest('hex').slice(0, 12);
  return { j, id, tmp, cut, seconds: await duration(tmp), secondsIn: j.secondsIn };
}

async function pool(items, fn, label) {
  const out = new Array(items.length);
  let next = 0;
  let done = 0;
  async function worker() {
    while (next < items.length) {
      const n = next++;
      out[n] = await fn(items[n], n);
      done += 1;
      if (done % 50 === 0 || done === items.length) process.stdout.write(`  ${label} ${done}/${items.length}\n`);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(8, os.cpus().length)) }, worker));
  return out;
}

await pool(jobs, normalise, 'normalised');
const ttsLength = new Map(tts.map((t) => [t.voiceKey, t.secondsNorm]));
const results = await pool(jobs, async (j, n) => {
  const twin = j.source === 'human' && !keepLength ? ttsLength.get(j.voiceKey) : undefined;
  const cut = twin ? await cutPoint(j, twin) : null;
  return encode(j, n, cut);
}, 'encoded');

// Replace the old clips.
for (const f of fs.readdirSync(OUT)) {
  if (f.endsWith('.mp3') || f === 'manifest.json') fs.unlinkSync(path.join(OUT, f));
}
const clips = [];
const originals = {};
for (const r of results) {
  if (originals[r.id]) { console.warn(`Skipping ${path.basename(r.j.file)}: same audio as ${originals[r.id].original}`); continue; }
  fs.renameSync(r.tmp, path.join(OUT, r.id + '.mp3'));
  clips.push({ id: r.id, file: r.id + '.mp3', source: r.j.source, voice: voiceId(r.j.voiceKey), seconds: r.seconds });
  originals[r.id] = { source: r.j.source, original: path.basename(r.j.file), voice: voiceId(r.j.voiceKey), seconds_in: r.secondsIn, seconds: r.seconds, cut_at: r.cut, cut_db: r.j.cutDb };
}
fs.rmSync(tmpDir, { recursive: true, force: true });

// Sort by id so the manifest order doesn't hint at the source.
clips.sort((a, b) => a.id.localeCompare(b.id));
const version = 'm' + createHash('sha256').update(clips.map((c) => c.id + c.voice).join(',')).digest('hex').slice(0, 10);

fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify({ placeholder: false, version, clips }, null, 1) + '\n');
fs.writeFileSync(path.join(ROOT, 'tools', 'clip-map.json'), JSON.stringify(originals, null, 2) + '\n');

// Summary.
const count = (s) => clips.filter((c) => c.source === s).length;
const voices = new Set(clips.map((c) => c.voice));
const twins = [...voices].filter((v) => clips.filter((c) => c.voice === v).length > 1).length;
function spread(s) {
  const l = clips.filter((c) => c.source === s).map((c) => c.seconds).sort((a, b) => a - b);
  return `${l[0]}–${l[l.length - 1]} s (median ${l[Math.floor(l.length / 2)]} s)`;
}
console.log(`\n${clips.length} clips: ${count('human')} human, ${count('tts')} TTS; ${voices.size} voices, ${twins} with both versions.`);
console.log(`Human length: ${spread('human')}.  TTS length: ${spread('tts')}.`);
console.log(`Manifest version ${version}.`);
if (voices.size < 20) console.warn('Warning: with fewer than 20 voices, neighbouring games will share voices.');
const odd = clips.filter((c) => c.seconds < 1.5 || c.seconds > 12);
if (odd.length) console.warn(`Note: ${odd.length} clip(s) are under 1.5 s or over 12 s; 3–8 s works best.`);
