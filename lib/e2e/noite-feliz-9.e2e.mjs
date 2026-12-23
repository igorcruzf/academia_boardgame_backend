// Ponta a ponta do Noite Feliz: seis "celulares" (Chromium) contra um retransmissor local,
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

const GAME_DIR = path.resolve(process.argv[2] || '../noite-feliz');
const CHROME = process.argv[3] || process.env.CHROME_PATH;
const RELAY_PORT = 3923;
const GAME_PORT = 3924;
const AWAY_S = 4;
const Q = `brokers=${encodeURIComponent(`ws://localhost:${RELAY_PORT}/mqtt`)}&away=${AWAY_S}`;
const BASE = `http://localhost:${GAME_PORT}/`;
const SHOTS = 'test-results/noite-feliz-9';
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
  const NAMES = ['Ana', 'Bia', 'Caio', 'Duda', 'Edu', 'Fabi', 'Gui', 'Hugo', 'Iris'];
  const dev = await device('Ana');
  const ana = await openPage(dev, `${BASE}?${Q}`);
  phones.set('Ana', { dev, page: ana });
  await ana.fill('[data-draft="name"]', 'Ana');
  await ana.click('form[data-form="home"] button[type="submit"]');
  await until(() => has(ana, '.code-tiles'), 'sala criada');
  const code = new URL(ana.url()).searchParams.get('sala');
  for (const n of NAMES.slice(1)) await enter(n, code);
  await until(async () => (await textOf(ana)).includes('9 pessoas'), 'nove pessoas');
  await shot(ana, '01-lobby-9');
  await ana.click('[data-action="start"]');
  const role = {};
  for (const n of NAMES) {
    const p = P(n);
    await until(() => has(p, '.role-card'), `${n} ver a carta`);
    await p.click('.role-card');
    role[n] = (await p.locator('.role-name').innerText()).trim();
    await p.click('[data-action="seen"]');
  }
  console.log('  papéis:', JSON.stringify(role));
  const by = (r) => NAMES.filter((n) => role[n] === r);
  const [g1, g2] = by('Grinch');
  const [rena] = by('Rena');
  const [mamae] = by('Mamãe Noel');
  const [noel] = by('Papai Noel');
  const [duende] = by('Duende');
  const [boneco] = by('Boneco de neve');
  for (const n of NAMES) await until(() => has(P(n), '.night'), `${n} ver a noite`);

  step('Grinches discordam, depois combinam a Rena; Mamãe Noel não faz nada');
  await choose(P(g1), rena, 'grinch');
  await choose(P(g2), noel, 'grinch');
  await until(async () => (await textOf(P(g1))).includes('ainda não marcaram a mesma'), 'aviso de discordância');
  await shot(P(g1), '02-grinch-discorda');
  await P(g2).click('[data-action="redo"]');
  await choose(P(g2), rena, 'grinch');
  await until(async () => (await textOf(P(mamae))).includes(`atacou ${rena}`), 'Mamãe Noel vê o ataque');
  await shot(P(mamae), '03-mamae');
  await P(mamae).click('[data-action="mamaeNone"]');
  await choose(P(noel), noel, 'noel');
  await choose(P(duende), boneco, 'duende');
  for (const n of NAMES) {
    if ([g1, g2, mamae, noel, duende].includes(n)) continue;
    await choose(P(n), 'Ninguém', 'suspect');
  }

  step('Rena dá coice num Grinch');
  await until(() => has(P(rena), '.targets'), 'Rena escolhe');
  await shot(P(rena), '04-rena');
  await choose(P(rena), g1, 'coice');
  for (const n of NAMES) await until(() => has(P(n), '.day'), `${n} ver o dia`);
  const news = await P(boneco).locator('.news').innerText();
  if (!news.includes(rena) || !news.includes(g1)) throw new Error('notícia sem Rena e coice: ' + news);
  await shot(P(boneco), '05-dia');

  step('vila vota no Boneco de neve: ele ganha sozinho');
  for (const n of NAMES) {
    if (n === rena || n === g1) continue;
    // embaixo de cada nome aparece quem já votou nele: só vale o nome do começo, depois da inicial
    await P(n).locator('.target', { hasText: new RegExp(`^\\s*.?\\s*${n === boneco ? g2 : boneco}`) }).click();
  }
  await until(async () => (await textOf(ana)).includes('7 de 7 votaram'), 'todos votarem');
  await ana.click('[data-action="closeVote"]');
  for (const n of NAMES) await until(async () => (await textOf(P(n))).includes('Boneco de neve ganhou'), `${n} ver o fim`);
  await shot(P(boneco), '06-fim-boneco');
  if (errors.length) throw new Error('Erros no navegador:\n' + errors.join('\n'));
  ok = true;
  console.log('\nNoite Feliz com 9 (Mamãe Noel, Rena, Boneco): OK');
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
