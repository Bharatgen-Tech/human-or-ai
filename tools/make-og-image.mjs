#!/usr/bin/env node
// Renders public/og-image.png (1200x630), the preview image WhatsApp shows for a shared link.
// Needs Playwright with Chromium.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'og-image.png');

const html = `<!DOCTYPE html><html><head><style>
body{margin:0;width:1200px;height:630px;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
background:#0B4F9C;color:#fff;display:flex;align-items:center;justify-content:space-between;padding:0 90px;box-sizing:border-box}
.l{max-width:720px}.b{font-size:34px;font-weight:800}.t{font-size:20px;color:#F39C1F;font-weight:600;margin-bottom:40px}
h1{font-size:68px;line-height:1.08;margin:0 0 26px}p{font-size:32px;margin:0;opacity:.9}
.pill{display:inline-block;margin-top:34px;background:#F39C1F;padding:12px 28px;border-radius:40px;font-size:28px;font-weight:700}
svg{width:260px;height:260px}
</style></head><body><div class="l"><div class="b">BharatGen</div><div class="t">GenAI for Bharat, by Bharat</div>
<h1>Can you tell AI voice from a real human?</h1><p>10 voices. Listen and guess.</p><span class="pill">Human or AI? Play now</span></div>
<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="48" fill="#F39C1F"/><polygon points="40,28 40,72 76,50" fill="#fff"/></svg>
</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(html);
await page.screenshot({ path: out });
await browser.close();
console.log('Wrote ' + out);
