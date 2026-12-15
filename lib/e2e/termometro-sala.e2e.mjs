// Ponta a ponta do Termômetro em sala: quatro "celulares" (Chromium) contra um retransmissor local,
// fechando a aba no meio da noite e quem organiza saindo e voltando no meio do dia.
//
// Uso: node lib/e2e/noite-feliz.e2e.mjs <pasta do noite-feliz> [caminho do chrome]
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const { createRelay } = require('../../dist/server.js');

const GAME_DIR = path.resolve(process.argv[2] || '../termometro');
const CHROME = process.argv[3] || process.env.CHROME_PATH;
const RELAY_PORT = 3941;
const GAME_PORT = 3942;
const AWAY_S = 4;
const Q = `brokers=${encodeURIComponent(`ws://localhost:${RELAY_PORT}/mqtt`)}&away=${AWAY_S}`;
const BASE = `http://localhost:${GAME_PORT}/`;
const SHOTS = 'test-results/termometro-sala';
mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, timeout = 15000) {
  const start = Date.now();
  for (;;) {
    try {
      if (await fn()) return;
    } catch {
      /* tenta de novo */
    }
    if (Date.now() - start > timeout) throw new Error('Timeout esperando: ' + label);
    await sleep(120);
  }
}
const step = (msg) => console.log('•', msg);

const relay = createRelay();
await new Promise((r) => relay.server.listen(RELAY_PORT, r));
const server = spawn(process.execPath, ['dev-server.js'], { cwd: GAME_DIR, env: { ...process.env, PORT: String(GAME_PORT) }, stdio: 'ignore' });
await until(async () => (await fetch(BASE)).ok, 'servidor do jogo');

const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
const errors = [];
const phones = new Map(); // nome -> { ctx, page }

async function device(label) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  return { ctx, label };
}
async function openPage(dev, url) {
  const page = await dev.ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${dev.label}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !m.location().url.endsWith('/mesa.js') && errors.push(`${dev.label} console: ${m.text()}`));
  // Diz "Sim" às perguntas de confirmação (a caixa é do próprio jogo, não do navegador).
  await page.addInitScript(() => {
    new MutationObserver((list) => {
      for (const m of list) for (const n of m.addedNodes) if (n.className === 'ask-dialog') setTimeout(() => n.querySelector('[value="yes"]').click(), 50);
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto(url);
  return page;
}
const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png` }).catch(() => undefined);
const has = (page, sel) => page.locator(sel).first().isVisible().catch(() => false);
const textOf = (page) => page.locator('#app').innerText();

async function enter(name, code) {
  const dev = await device(name);
  const page = await openPage(dev, `${BASE}?sala=${code}&${Q}`);
  await page.fill('[data-draft="name"]', name);
  await page.click('form[data-form="home"] button[type="submit"]');
  phones.set(name, { dev, page });
  return page;
}
const P = (n) => phones.get(n).page;

/** Escolhe um alvo pelo nome e confirma. */
async function choose(page, who, action) {
  await page.locator('.target', { hasText: who }).first().click();
  await page.click(`button.btn[data-action="${action}"]`);
}

let ok = false;
try {
  const NAMES = ['Ana', 'Bia', 'Caio', 'Duda'];
  const dev = await device('Ana');
  const ana = await openPage(dev, `${BASE}?${Q}`);
  phones.set('Ana', { dev, page: ana });
  await ana.fill('[data-draft="name"]', 'Ana');
  await ana.click('form[data-form="home"] button[type="submit"]');
  await until(() => has(ana, '.code-tiles'), 'sala criada');
  const code = new URL(ana.url()).searchParams.get('sala');
  for (const n of NAMES.slice(1)) await enter(n, code);
  await until(async () => (await textOf(ana)).includes('Duda'), 'quatro na sala');
  await shot(ana, '01-lobby');
  await ana.click('[data-action="start"]');
  for (let r = 0; r < 4; r++) {
    step(`rodada ${r + 1}`);
    let cap;
    await until(async () => {
      for (const n of NAMES) if (await has(P(n), '[data-action="open"]:not([disabled])')) cap = n;
      return !!cap;
    }, 'capitão ver o tema');
    if (r === 0) { await shot(P(cap), '02-capitao'); await P(cap).click('[data-action="swap"]'); await sleep(300); }
    await P(cap).click('[data-action="open"]');
    const nums = {};
    for (const n of NAMES) {
      if (n === cap) continue;
      await until(() => has(P(n), '.num'), `${n} ver o número`);
      nums[n] = Number(await P(n).locator('.num').innerText());
    }
    if (new Set(Object.values(nums)).size !== 3) throw new Error('números repetidos');
    if (r === 0) {
      const other = NAMES.find((n) => n !== cap);
      await shot(P(other), '03-numero');
      await P(other).close();
      const again = await openPage(phones.get(other).dev, `${BASE}?${Q}`);
      phones.get(other).page = again;
      await until(() => has(again, '[data-action="resume"]'), 'botão de voltar');
      await again.click('[data-action="resume"]');
      await until(async () => Number(await again.locator('.num').innerText()) === nums[other], 'volta com o mesmo número');
    }
    const order = Object.keys(nums).sort((a, b) => (r === 1 ? nums[b] - nums[a] : nums[a] - nums[b]));
    for (const n of order) await P(cap).locator('.pool .pill', { hasText: n }).click();
    if (r === 0) await shot(P(cap), '04-ordenar');
    await P(cap).click('[data-action="reveal"]');
    for (const n of NAMES) await until(() => has(P(n), '.cards'), `${n} ver a revelação`);
    await sleep(1400);
    const title = await P(NAMES.find((n) => n !== cap)).locator('.reveal h2').innerText();
    if (r === 1 ? !title.includes('2 fora') : !title.includes('Na mosca')) throw new Error(`rodada ${r}: ${title}`);
    if (r === 1) await shot(P(cap), '05-revelar');
    await P(cap).click('[data-action="next"]');
  }
  for (const n of NAMES) await until(() => has(P(n), '.end'), `${n} ver o fim`);
  await shot(ana, '06-fim');
  if (errors.length) throw new Error('Erros no navegador:\n' + errors.join('\n'));
  ok = true;
  console.log('\nTermômetro em sala ponta a ponta: OK');
} catch (e) {
  console.error('\nFALHOU:', e.message);
  if (errors.length) console.error(errors.join('\n'));
  for (const [n, { page }] of phones) if (!page.isClosed()) await shot(page, `falha-${n}`);
} finally {
  await browser.close();
  server.kill();
  await relay.close();
  process.exit(ok ? 0 : 1);
}
