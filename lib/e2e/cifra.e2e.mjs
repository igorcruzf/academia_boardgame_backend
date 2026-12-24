// Ponta a ponta da Cifra: quatro "celulares" (Chromium) em dois times contra um retransmissor local.
// Pistas, palpites, interceptações, uma aba fechada e reaberta no meio, até um time vencer.
//
// Uso: node lib/e2e/cifra.e2e.mjs <pasta da cifra> [caminho do chrome]
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const { createRelay } = require('../../dist/server.js');

const GAME_DIR = path.resolve(process.argv[2] || '../cifra');
const CHROME = process.argv[3] || process.env.CHROME_PATH;
const RELAY_PORT = 3961;
const GAME_PORT = 3962;
const AWAY_S = 4;
const Q = `brokers=${encodeURIComponent(`ws://localhost:${RELAY_PORT}/mqtt`)}&away=${AWAY_S}`;
const BASE = `http://localhost:${GAME_PORT}/`;
const SHOTS = 'test-results/cifra';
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

const TEAM = { A: [], B: [] };
const other = (t) => (t === 'A' ? 'B' : 'A');
const wrongOf = (c) => [c[1], c[0], c[2]];

async function encOf(t) {
  let enc;
  await until(async () => {
    for (const n of TEAM[t]) if (await has(P(n), 'form[data-form="clues"]')) enc = n;
    return !!enc;
  }, `cifrador do time ${t}`);
  return enc;
}
async function pick(page, code) {
  for (let i = 0; i < 3; i++) await page.click(`.clues.pick li:nth-child(${i + 1}) .digit[data-n="${code[i]}"]`);
  await page.click('[data-action="sendCode"]');
}

/** Uma rodada: own/opp dizem se cada time acerta o próprio código / intercepta o do outro. */
async function playRound(r, plan, shots) {
  step(`rodada ${r}`);
  const enc = {};
  const code = {};
  for (const t of ['A', 'B']) {
    enc[t] = await encOf(t);
    code[t] = await P(enc[t]).$$eval('.write .num', (els) => els.map((el) => Number(el.firstChild.textContent)));
    if (code[t].length !== 3 || !code[t].every((n) => n >= 1 && n <= 4)) throw new Error(`${enc[t]} não vê o código: ${code[t]}`);
    const mate = TEAM[t].find((n) => n !== enc[t]);
    if (await has(P(mate), '.num')) throw new Error(`${mate} está vendo o código do cifrador`);
  }
  for (const t of ['A', 'B']) {
    const page = P(enc[t]);
    for (let i = 0; i < 3; i++) await page.fill(`[data-draft="c${i}"]`, `pista ${t}${r}-${i + 1}`);
    if (shots && t === 'A') await shot(page, '02-cifrador');
    await page.click('button[form="clues"]');
  }
  // o time que revela primeiro alterna a cada rodada
  for (const t of r % 2 ? ['A', 'B'] : ['B', 'A']) {
    const mate = TEAM[t].find((n) => n !== enc[t]);
    const spy = TEAM[other(t)][0];
    await until(() => has(P(mate), '.clues.pick'), `${mate} decifrar`);
    if (r > 1) {
      await until(() => has(P(spy), '.clues.pick'), `${spy} interceptar`);
      if (shots) await shot(P(spy), '04-interceptar');
      await pick(P(spy), plan.opp[t] ? code[t] : wrongOf(code[t]));
    }
    if (shots) await shot(P(mate), '03-decifrar');
    if (r === 1 && t === 'A' && shots) {
      // fecha a aba no meio do palpite e volta
      await P(mate).close();
      const again = await openPage(phones.get(mate).dev, `${BASE}?${Q}`);
      phones.get(mate).page = again;
      await until(() => has(again, '[data-action="resume"]'), 'voltar para a sala');
      await again.click('[data-action="resume"]');
      await until(() => has(again, '.clues.pick'), 'volta no palpite');
    }
    await pick(P(mate), plan.own[t] ? code[t] : wrongOf(code[t]));
    for (const n of [...TEAM.A, ...TEAM.B]) await until(() => has(P(n), '.answers'), `${n} ver a revelação`);
    if (shots && t === 'B') await shot(P(TEAM.A[0]), '05-revelacao');
    await P(spy).click('[data-action="continue"]');
  }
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
  for (const n of ['Bia', 'Caio', 'Duda']) await enter(n, code);
  await until(async () => (await textOf(ana)).includes('Duda'), 'quatro na sala');
  await shot(ana, '01-lobby');
  for (const [t, cls] of [['A', 'ta'], ['B', 'tb']]) {
    TEAM[t] = await ana.$$eval(`.team-col.${cls} li`, (els) => els.map((li) => li.firstChild.textContent.trim()));
  }
  step(`times: ${TEAM.A.join(', ')} x ${TEAM.B.join(', ')}`);
  if (TEAM.A.length !== 2 || TEAM.B.length !== 2) throw new Error('times desequilibrados');
  await ana.click('[data-action="start"]');
  await playRound(1, { own: { A: true, B: true }, opp: {} }, true);
  await playRound(2, { own: { A: true, B: true }, opp: { A: true, B: false } }, true);
  const notes = P(TEAM.B[0]);
  await until(() => has(notes, '.dock [data-action="notes"]'), 'botão das anotações');
  await notes.click('.dock [data-action="notes"]');
  await notes.click('.notebook [data-action="notes"][data-team="A"]');
  const sheet = await notes.locator('.sheets').innerText();
  for (const clue of ['pista A1-1', 'pista A2-3']) if (!sheet.includes(clue)) throw new Error(`faltou "${clue}" nas anotações: ${sheet}`);
  await shot(notes, '06-anotacoes');
  await notes.click('[data-action="closeNotes"]');
  await until(async () => !(await has(notes, '.notebook')), 'anotações fechadas');
  await playRound(3, { own: { A: true, B: true }, opp: { A: true, B: false } });
  for (const n of [...TEAM.A, ...TEAM.B]) await until(() => has(P(n), '.end'), `${n} ver o fim`);
  const t = await textOf(P(TEAM.A[1]));
  if (!/amarelo venceu/i.test(t)) throw new Error('esperava o Amarelo vencer: ' + t.slice(0, 200));
  await shot(P(TEAM.B[1]), '07-fim');
  await ana.click('[data-action="start"]');
  await encOf('A');
  if (errors.length) throw new Error('Erros no navegador:\n' + errors.join('\n'));
  okRun = true;
  console.log('\nCifra ponta a ponta: OK');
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
