#!/usr/bin/env node
// Renders public/og-image.png (1200x630), the preview image WhatsApp shows for a shared link,
// in the bharatgen.com style. Needs Playwright with Chromium.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const pub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const u = (p) => pathToFileURL(path.join(pub, p)).href;
const ttsName = 'Sooktam';

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
@font-face{font-family:"Bricolage Grotesque";src:url("${u('brand/fonts/bricolage-600.woff2')}");font-weight:600}
@font-face{font-family:"Inter";src:url("${u('brand/fonts/inter-400.woff2')}");font-weight:400}
@font-face{font-family:"Inter";src:url("${u('brand/fonts/inter-600.woff2')}");font-weight:600}
body{margin:0;width:1200px;height:630px;overflow:hidden;position:relative;background:#FBFBFC;font-family:Inter,sans-serif;color:#1D2530}
.a,.b{position:absolute;border-radius:50%;filter:blur(60px);opacity:.75}
.a{width:760px;height:760px;right:-200px;top:-330px;background:radial-gradient(closest-side,#FCDDB8,rgba(252,221,184,0))}
.b{width:640px;height:640px;left:-260px;bottom:-330px;background:radial-gradient(closest-side,#D6EAFB,rgba(214,234,251,0))}
.wrap{position:absolute;inset:0;padding:64px 80px;display:flex;flex-direction:column}
.logo{height:46px;align-self:flex-start}
h1{font-family:"Bricolage Grotesque";font-weight:600;font-size:132px;line-height:1;letter-spacing:-.02em;color:#3F4955;margin:62px 0 30px}
.ul{position:relative;display:inline-block}
.ul svg{position:absolute;left:-2%;width:104%;bottom:-14px;height:30px;overflow:visible}
.ul path{fill:none;stroke:#F59222;stroke-width:11;stroke-linecap:round}
p{font-size:38px;color:#56606D;margin:0;line-height:1.3}
p b{color:#1D2530;font-weight:600}
.cta{position:absolute;right:80px;bottom:70px;display:flex;align-items:center;gap:18px;background:#05539C;color:#fff;font-weight:600;font-size:30px;padding:20px 34px;border-radius:999px}
.bars{position:absolute;right:96px;top:220px;display:flex;gap:12px;align-items:center}
.bars i{width:16px;border-radius:8px;background:#4F463D}.bars i:nth-child(even){background:#F59222}
</style></head><body><div class="a"></div><div class="b"></div>
<div class="bars"><i style="height:50px"></i><i style="height:96px"></i><i style="height:140px"></i><i style="height:80px"></i><i style="height:120px"></i><i style="height:60px"></i><i style="height:104px"></i></div>
<div class="wrap"><img class="logo" src="${u('brand/logo.svg')}">
<h1>Human or <span class="ul">AI?<svg viewBox="0 0 300 18" preserveAspectRatio="none"><path d="M4 12 C 60 4, 120 16, 180 9 S 270 6, 296 10"/></svg></span></h1>
<p>Can you tell a real voice from <b>${ttsName}</b>,<br>BharatGen’s AI voice?</p></div>
<div class="cta">Play: 10 clips, 2 minutes →</div>
</body></html>`;

const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'og-')), 'og.html');
fs.writeFileSync(tmp, html);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.goto(pathToFileURL(tmp).href);
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: path.join(pub, 'og-image.png') });
await browser.close();
fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
console.log('Wrote public/og-image.png');
