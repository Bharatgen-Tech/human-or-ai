#!/usr/bin/env node
// Turns raw recordings into game-ready clips and writes public/clips/manifest.json.
//
// Usage:
//   node tools/prepare-clips.mjs <input-folder> [--keep-length] [--fresh]
//
// One language (English): the input folder needs two sub-folders, one for each kind of voice:
//   a folder with "human" in its name    real human recordings   (e.g. human/, "Human Audio/")
//   a folder named tts/ or ai/, or with "(AI)" or "TTS" in its name   BharatGen TTS output
//                                                                   (e.g. tts/, "TTS Audio (AI)/")
// Many languages: the same two sub-folders, but each holds one folder per language, named after the language
// (see public/languages.js), with "_Ref" / "_Gen" or similar after it:
//   All_lang_human_audio/Hindi_Ref/*.wav     All_lang_tts_audio/Hindi_Gen/*.wav
//   All_lang_human_audio/Ind_English_Ref/    All_lang_tts_audio/Ind_English_Gen/     (Indian English: language "en")
// Clips are tagged with their language code (`lang` in manifest.json). A language folder with only one kind of
// voice is fine: its clips play on their own.
//
// Any audio format ffmpeg reads works (wav, mp3, m4a, ogg, flac...). A clip whose recording hasn't changed keeps its id.
// What happens to the clips already in public/clips:
//   one language   the English clips are replaced by this set; other languages' clips stay.
//   many languages the new clips are added to what is there (English included), so running it again with more
//                  languages, or the same ones, never loses anything. Add --fresh to throw everything else away.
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
import { createRequire } from 'node:module';

const run = promisify(execFile);
const Languages = createRequire(import.meta.url)('../public/languages.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'clips');
const AUDIO = /\.(wav|mp3|m4a|aac|ogg|oga|opus|flac|webm|aiff?)$/i;

const args = process.argv.slice(2);
const keepLength = args.includes('--keep-length');
const fresh = args.includes('--fresh');
const input = args.find((a) => !a.startsWith('--'));
if (!input || !fs.existsSync(input)) {
  console.error('Usage: node tools/prepare-clips.mjs <input-folder> [--keep-length] [--fresh]   (with a human folder and a tts/ai folder inside)');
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

// Audio files directly inside a folder.
function audioIn(folder) {
  return fs.readdirSync(folder).sort().filter((name) => AUDIO.test(name) && !name.startsWith('.'));
}
const subdirs = (folder) => fs.readdirSync(folder, { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith('.') && d.name !== '__MACOSX').map((d) => d.name);

// Many languages when the human and tts folders hold language folders (Hindi_Ref, Tamil_Gen...) instead of audio.
const humanRoot = path.join(input, humanDirs[0].name);
const ttsRoot = path.join(input, ttsDirs[0].name);
const languageFolders = (root) => subdirs(root).map((name) => ({ name, code: Languages.codeForFolder(name) }));
const manyLanguages = languageFolders(humanRoot).some((f) => f.code) || languageFolders(ttsRoot).some((f) => f.code);

function list(root, source) {
  if (!manyLanguages) {
    return audioIn(root).map((name) => ({ source, lang: 'en', file: path.join(root, name), base: path.parse(name).name.toLowerCase() }));
  }
  const out = [];
  for (const f of languageFolders(root)) {
    if (!f.code) { console.warn(`Skipping folder ${f.name}: not a language we know (see public/languages.js)`); continue; }
    for (const name of audioIn(path.join(root, f.name))) {
      out.push({ source, lang: f.code, file: path.join(root, f.name, name), base: path.parse(name).name.toLowerCase() });
    }
  }
  return out;
}
const humans = list(humanRoot, 'human');
const tts = list(ttsRoot, 'tts');
if (!humans.length && !tts.length) { console.error('No audio files found in the folders.'); process.exit(1); }
if (!manyLanguages && (!humans.length || !tts.length)) { console.error('No audio files found in one of the folders.'); process.exit(1); }

// Pair each TTS file with the human recording of the same sentence (in the same language), if there is one.
// A voice key is the human file's name; with many languages it starts with the language code, so Hindi's
// 000123 and Tamil's 000123 are different voices.
const keyOf = (lang, base) => (manyLanguages ? lang + ':' + base : base);
const humanBases = new Set(humans.map((h) => keyOf(h.lang, h.base)));
for (const h of humans) h.voiceKey = keyOf(h.lang, h.base);
for (const t of tts) {
  const afterPrefix = t.base.includes('__') ? t.base.slice(t.base.indexOf('__') + 2) : null;
  if (afterPrefix && humanBases.has(keyOf(t.lang, afterPrefix))) t.voiceKey = keyOf(t.lang, afterPrefix);
  else if (humanBases.has(keyOf(t.lang, t.base))) t.voiceKey = keyOf(t.lang, t.base);
  else t.voiceKey = 'tts:' + keyOf(t.lang, t.base);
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

// Moves a file; copies it when the temp folder is on another drive (as in Docker, with the repo mounted in).
function move(from, to) {
  try { fs.renameSync(from, to); } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.copyFileSync(from, to);
    fs.unlinkSync(from);
  }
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

// What stays from the clips already there (see the header): everything when adding languages, the
// non-English clips after a one-language run, nothing with --fresh.
const processed = new Set(jobs.map((j) => j.lang));
let before = [];
let beforeMap = {};
try { before = JSON.parse(fs.readFileSync(path.join(OUT, 'manifest.json'), 'utf8')).clips || []; } catch { /* first run */ }
try { beforeMap = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'clip-map.json'), 'utf8')); } catch { /* none yet */ }
const kept = fresh ? [] : before.filter((c) => manyLanguages || !processed.has(Languages.langOf(c)));

const clips = [];
const originals = {};
for (const c of kept) { clips.push(c); if (beforeMap[c.id]) originals[c.id] = beforeMap[c.id]; }
const seen = new Set(clips.map((c) => c.id));
for (const r of results) {
  if (seen.has(r.id)) {
    const was = originals[r.id] ? originals[r.id].original : 'a clip already there';
    if (!kept.some((c) => c.id === r.id)) console.warn(`Skipping ${path.basename(r.j.file)}: same audio as ${was}`);
    continue;
  }
  seen.add(r.id);
  fs.mkdirSync(OUT, { recursive: true });
  move(r.tmp, path.join(OUT, r.id + '.mp3'));
  clips.push({ id: r.id, file: r.id + '.mp3', source: r.j.source, voice: voiceId(r.j.voiceKey), lang: r.j.lang, seconds: r.seconds });
  originals[r.id] = { source: r.j.source, lang: r.j.lang, original: path.basename(r.j.file), voice: voiceId(r.j.voiceKey), seconds_in: r.secondsIn, seconds: r.seconds, cut_at: r.cut, cut_db: r.j.cutDb };
}
// Drop clip files nobody uses any more.
for (const f of fs.readdirSync(OUT)) {
  if (f.endsWith('.mp3') && !seen.has(f.slice(0, -4))) fs.unlinkSync(path.join(OUT, f));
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
const perLang = {};
for (const c of clips) { const l = Languages.langOf(c); (perLang[l] ||= { clips: 0, voices: new Set() }); perLang[l].clips += 1; perLang[l].voices.add(c.voice); }
console.log('By language: ' + Object.entries(perLang).map(([l, v]) => `${l} ${v.clips} clips / ${v.voices.size} voices`).join(', ') + '.');
const thin = Object.entries(perLang).filter(([, v]) => v.voices.size < 5).map(([l]) => l);
if (thin.length) console.warn(`Note: ${thin.join(', ')} ha${thin.length > 1 ? 've' : 's'} fewer than 5 voices, so those games repeat voices often.`);
if (!manyLanguages && voices.size < 20) console.warn('Warning: with fewer than 20 voices, neighbouring games will share voices.');
const odd = clips.filter((c) => c.seconds < 1.5 || c.seconds > 12);
if (odd.length) console.warn(`Note: ${odd.length} clip(s) are under 1.5 s or over 12 s; 3–8 s works best.`);
