// Ponta a ponta do Duvido (um celular só): sortear, marcar, conferir um "Duvido!", recarregar.
// Uso: node lib/e2e/duvido.e2e.mjs <pasta do duvido> [caminho do chrome]
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const DIR = path.resolve(process.argv[2] || '../duvido');
const PORT = 3952;
const BASE = `http://localhost:${PORT}/`;
const SHOTS = 'test-results/duvido';
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn(process.execPath, ['dev-server.js'], { cwd: DIR, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE)).ok) break; } catch {} await sleep(100); }
const browser = await chromium.launch(process.argv[3] ? { executablePath: process.argv[3] } : {});
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const shot = (n) => page.screenshot({ path: `${SHOTS}/${n}.png` });
let ok = false;
try {
  await page.goto(BASE);
  await shot('01-inicio');
  await page.click('[data-action="draw"]');
  await page.waitForSelector('.items');
  const items = await page.locator('.item span').allInnerTexts();
  if (items.length !== 10) throw new Error('lista sem 10 itens');
  await page.locator('.item').nth(2).click();
  await page.locator('.item').nth(5).click();
  await shot('02-lista');
  await page.click('[data-action="duvido"]');
  await page.fill('[data-check]', items[7].split('/')[0].trim());
  await page.waitForSelector('.verdict.yes');
  await shot('03-duvido-sim');
  await page.click('[data-action="markFound"]');
  await page.click('[data-action="duvido"]');
  await page.fill('[data-check]', 'Xyzabc inexistente');
  await page.waitForSelector('.verdict.no');
  await shot('04-duvido-nao');
  await page.click('.sheet [data-action="closeCheck"]');
  await page.reload();
  await page.waitForSelector('.items');
  const said = await page.locator('.item.said').count();
  if (said !== 3) throw new Error(`depois de recarregar: ${said} marcadas`);
  await page.click('[data-action="hide"]');
  await shot('05-escondida');
  if (errors.length) throw new Error(errors.join('\n'));
  ok = true;
  console.log('Duvido ponta a ponta: OK');
} catch (e) {
  console.error('FALHOU:', e.message);
  await shot('falha').catch(() => {});
} finally {
  await browser.close();
  server.kill();
  process.exit(ok ? 0 : 1);
}
