// Ponta a ponta do Impostor: quatro "celulares" (Chromium) numa sala contra um retransmissor local
// (palavra, votação, chute do impostor, aba fechada e reaberta) e o modo de um celular só.
//
// Uso: node lib/e2e/impostor.e2e.mjs <pasta do impostor> [caminho do chrome]
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const { createRelay } = require('../../dist/server.js');

const GAME_DIR = path.resolve(process.argv[2] || '../impostor');
const CHROME = process.argv[3] || process.env.CHROME_PATH;
const RELAY_PORT = 3971;
const GAME_PORT = 3972;
const AWAY_S = 4;
const Q = `brokers=${encodeURIComponent(`ws://localhost:${RELAY_PORT}/mqtt`)}&away=${AWAY_S}`;
const BASE = `http://localhost:${GAME_PORT}/`;
const SHOTS = 'test-results/impostor';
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
const shot = async (page, name) => { await sleep(900); return page.screenshot({ path: `${SHOTS}/${name}.png` }).catch(() => undefined); };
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

const NAMES = ['Ana', 'Bia', 'Caio', 'Duda'];
async function secretOf(page) {
  await page.locator('.card-secret').first().dispatchEvent('pointerdown');
  await until(() => has(page, '.card-secret.open'), 'cartão aberto');
  const txt = await page.locator('.card-secret .front').first().innerText();
  await page.locator('.card-secret').first().dispatchEvent('pointerup');
  return txt;
}

let okRun = false;
try {
  const dev = await device('Ana');
  const ana = await openPage(dev, `${BASE}?${Q}`);
  phones.set('Ana', { dev, page: ana });
  await shot(ana, '00-inicio');
  await ana.fill('[data-draft="name"]', 'Ana');
  await ana.click('form[data-form="home"] button[type="submit"]');
  await until(() => has(ana, '.code-tiles'), 'sala criada');
  const code = new URL(ana.url()).searchParams.get('sala');
  for (const n of NAMES.slice(1)) await enter(n, code);
  await until(async () => (await textOf(ana)).includes('Duda'), 'quatro na sala');
  await ana.click('[data-action="tema"][data-tema="animais"]');
  await until(() => has(ana, '[data-tema="animais"].on'), 'tema escolhido');
  await shot(ana, '01-lobby');

  for (let r = 1; r <= 2; r++) {
    step(`rodada ${r}`);
    await ana.click('[data-action="start"]');
    const roles = {};
    for (const n of NAMES) {
      await until(() => has(P(n), '.card-secret'), `${n} ver o cartão`);
      roles[n] = await secretOf(P(n));
    }
    const imp = NAMES.filter((n) => roles[n].includes('IMPOSTOR'));
    const crew = NAMES.filter((n) => !imp.includes(n));
    if (imp.length !== 1) throw new Error('esperava 1 impostor: ' + JSON.stringify(roles));
    const words = new Set(crew.map((n) => roles[n].split('\n').filter(Boolean)[1]));
    if (words.size !== 1) throw new Error('palavras diferentes: ' + [...words]);
    const word = [...words][0];
    if (!roles[crew[0]].includes('Animais')) throw new Error('tema errado');
    if (r === 1) {
      await P(crew[0]).locator('.card-secret').dispatchEvent('pointerdown');
      await shot(P(crew[0]), '02-palavra');
      await P(crew[0]).locator('.card-secret').dispatchEvent('pointerup');
      await P(imp[0]).locator('.card-secret').dispatchEvent('pointerdown');
      await shot(P(imp[0]), '03-impostor');
      await P(imp[0]).locator('.card-secret').dispatchEvent('pointerup');
      // fecha e reabre a aba de alguém do grupo: volta com a mesma palavra
      const who = crew[1];
      await P(who).close();
      const again = await openPage(phones.get(who).dev, `${BASE}?${Q}`);
      phones.get(who).page = again;
      await until(() => has(again, '[data-action="resume"]'), 'voltar para a sala');
      await again.click('[data-action="resume"]');
      await until(() => has(again, '.card-secret'), 'volta no cartão');
      if (!(await secretOf(again)).includes(word)) throw new Error('voltou com outra palavra');
    }
    await ana.click('[data-action="openVote"]');
    for (const n of NAMES) {
      await until(() => has(P(n), '.targets'), `${n} votar`);
      const target = imp.includes(n) ? crew[0] : imp[0];
      await P(n).locator('.target', { hasText: target }).click();
      if (r === 1 && n === NAMES[0]) await shot(P(n), '04-votacao');
    }
    if (r === 1) {
      await until(() => has(P(imp[0]), 'form[data-form="guess"]'), 'impostor chutar');
      await shot(P(imp[0]), '05-chute');
      await P(imp[0]).fill('[data-draft="guess"]', word.toLowerCase());
      await P(imp[0]).click('form[data-form="guess"] button[type="submit"]');
      await until(async () => /impostor vence/i.test(await textOf(P(crew[0]))), 'chute certo vira o jogo');
    } else {
      await until(() => has(P(imp[0]), 'form[data-form="guess"]'), 'impostor chutar');
      await P(imp[0]).fill('[data-draft="guess"]', 'xyz nada a ver');
      await P(imp[0]).click('form[data-form="guess"] button[type="submit"]');
      await until(async () => /grupo venceu/i.test(await textOf(P(crew[0]))), 'grupo vence');
      await shot(P(crew[0]), '06-revelacao');
    }
  }

  step('um celular só');
  const solo = await openPage(await device('Solo'), `${BASE}um-celular.html`);
  for (const n of ['Eva', 'Fábio', 'Gil']) {
    await solo.fill('[data-draft]', n);
    await solo.click('form[data-form="add"] button[type="submit"]');
  }
  await shot(solo, '07-um-celular');
  await solo.click('[data-action="start"]');
  let imps = 0;
  const seen = new Set();
  for (let k = 0; k < 3; k++) {
    await until(() => has(solo, '[data-action="show"]'), 'passar o celular');
    if (k === 0) await shot(solo, '08-passe');
    await solo.click('[data-action="show"]');
    const t = await solo.locator('.card-secret').innerText();
    if (t.includes('IMPOSTOR')) imps++;
    else seen.add(t.split('\n').filter(Boolean)[1]);
    await solo.click('[data-action="hide"]');
  }
  if (imps !== 1 || seen.size !== 1) throw new Error(`um celular: ${imps} impostores, ${seen.size} palavras`);
  await until(() => has(solo, '[data-action="reveal"]'), 'falar as pistas');
  await solo.click('[data-action="reveal"]');
  await until(() => has(solo, '.word-reveal'), 'revelação');
  await shot(solo, '09-revela');

  if (errors.length) throw new Error('Erros no navegador:\n' + errors.join('\n'));
  okRun = true;
  console.log('\nImpostor ponta a ponta: OK');
} catch (e) {
  console.error('\nFALHOU:', e.message);
  if (errors.length) console.error(errors.join('\n'));
  for (const [n, { page }] of phones) if (!page.isClosed()) await shot(page, `falha-${n}`);
} finally {
  await browser.close();
  server.kill();
  await relay.close();
  process.exit(okRun ? 0 : 1);
}
