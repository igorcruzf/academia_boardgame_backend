// Ponta a ponta do Impostor: quatro "celulares" (Chromium) numa sala contra um retransmissor local
// (palavra, votação, última chance do impostor, aba fechada e reaberta, saída no meio, rodada encerrada pela aba
// "Mesa") e o modo de um celular só.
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
  page.on('console', (m) => m.type() === 'error' && !m.location().url.startsWith('https://fonts.') && errors.push(`${dev.label} console: ${m.text()}`));
  // Como uma pessoa: espera a tela assentar. Logo depois de mudar de fase, o jogo ignora toques (base.js).
  const click = page.click.bind(page);
  page.click = async (...args) => {
    await page.waitForSelector('html:not([data-busy])', { state: 'attached' });
    return click(...args);
  };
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

/** Quem organiza começa; cada um olha o seu cartão. Devolve o impostor, o grupo e a palavra. */
async function deal(host, names, { hint = true } = {}) {
  await P(host).click('[data-action="start"]');
  const roles = {};
  for (const n of names) {
    await until(() => has(P(n), '.card-secret[data-peek]'), `${n} ver o cartão`);
    roles[n] = await secretOf(P(n));
  }
  const imps = names.filter((n) => roles[n].includes('IMPOSTOR'));
  const crew = names.filter((n) => !imps.includes(n));
  if (imps.length !== 1) throw new Error('esperava 1 impostor: ' + JSON.stringify(roles));
  const words = new Set(crew.map((n) => roles[n].split('\n').filter(Boolean)[1]));
  if (words.size !== 1) throw new Error('palavras diferentes: ' + [...words]);
  if (!roles[crew[0]].includes('Animais')) throw new Error('tema errado');
  if (roles[imps[0]].includes('Animais') !== hint) throw new Error('a dica do impostor não segue a opção: ' + roles[imps[0]]);
  return { imp: imps[0], crew, word: [...words][0] };
}
/** Todo mundo vota no impostor. */
async function catchImpostor(host, names, { imp, crew }) {
  await P(host).click('[data-action="openVote"]');
  for (const n of names) {
    await until(() => has(P(n), 'button.target'), `${n} votar`);
    await P(n).click(`.target:has-text("${n === imp ? crew[0] : imp}")`);
  }
  await until(async () => /última chance/i.test(await textOf(P(imp))), 'o impostor lê que é a última chance');
}
const knows = async (page, word) => (await page.locator('#app').innerHTML()).includes(word);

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
  await ana.click('[data-action="tema"][data-id="animais"]');
  await until(() => has(ana, '[data-id="animais"][aria-pressed="true"]'), 'tema escolhido');
  await shot(ana, '01-lobby');

  step('rodada 1: pego, o impostor fala o palpite e alguém do grupo mostra a palavra');
  const one = await deal('Ana', NAMES);
  await P(one.crew[0]).locator('.card-secret').dispatchEvent('pointerdown');
  await shot(P(one.crew[0]), '02-palavra');
  await P(one.crew[0]).locator('.card-secret').dispatchEvent('pointerup');
  await until(async () => !(await has(P(one.crew[0]), '.card-secret.open')), 'soltou, a palavra some');
  await P(one.imp).locator('.card-secret').dispatchEvent('pointerdown');
  await shot(P(one.imp), '03-impostor');
  await P(one.imp).locator('.card-secret').dispatchEvent('pointerup');
  // fecha e reabre a aba de alguém do grupo: volta com a mesma palavra
  const who = one.crew[1];
  await P(who).close();
  const again = await openPage(phones.get(who).dev, `${BASE}?${Q}`);
  phones.get(who).page = again;
  await until(() => has(again, '[data-action="resume"]'), 'voltar para a sala');
  await again.click('[data-action="resume"]');
  await until(() => has(again, '.card-secret'), 'volta no cartão');
  if (!(await secretOf(again)).includes(one.word)) throw new Error('voltou com outra palavra');

  await catchImpostor('Ana', NAMES, one);
  await shot(P(one.imp), '04-ultima-chance');
  await shot(P(one.crew[0]), '05-pegaram');
  if (await knows(P(one.imp), one.word)) throw new Error('a palavra chegou ao impostor antes do palpite');
  if (await has(P(one.imp), '[data-action="showWord"]')) throw new Error('quem foi pego não mostra a palavra');
  if (await has(ana, '[data-action="start"]')) throw new Error('outra rodada antes do palpite');
  await P(one.crew[0]).click('[data-action="showWord"]');
  for (const n of NAMES) {
    await until(() => knows(P(n), one.word), `${n} vê a palavra`);
    const text = await textOf(P(n));
    if (!/acertou, o impostor venceu\. Se errou, venceu o grupo\./.test(text)) throw new Error(`${n} não lê os dois finais: ${text}`);
  }
  await shot(P(one.crew[0]), '06-revelacao');

  step('rodada 2: quem foi pego sai da sala, e a palavra aparece na hora');
  const two = await deal('Ana', NAMES);
  await catchImpostor('Ana', NAMES, two);
  await P(two.imp).click('[data-action="leave"]');
  await until(() => has(P(two.imp), 'form[data-form="home"]'), 'saiu da sala');
  for (const n of two.crew) await until(() => knows(P(n), two.word), `${n} vê a palavra`);

  step('rodada 3: sem a dica do tema; quem organiza encerra no meio, pela aba "Mesa"');
  let host;
  await until(async () => {
    for (const n of two.crew) if (await has(P(n), '[data-action="start"]')) host = n;
    return host;
  }, 'alguém organiza');
  await P(host).click('[data-action="lobby"]');
  await P(host).click('[data-action="hint"]');
  for (const n of two.crew) await until(async () => !(await P(n).isChecked('[data-action="hint"]')), `${n} vê a opção desligada`);
  await deal(host, two.crew, { hint: false });
  await P(host).click('.aba');
  await P(host).click('.folha [data-faz="opcao"]:has-text("Encerrar a partida")');
  for (const n of two.crew) await until(() => has(P(n), '.code-tiles'), `${n} volta para a espera`);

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
  await until(() => has(solo, '[data-action="again"]'), 'revelação');
  if (!(await textOf(solo)).includes([...seen][0])) throw new Error('um celular: a palavra não aparece no fim');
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
