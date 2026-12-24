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
const RELAY_PORT = 3921;
const GAME_PORT = 3922;
const AWAY_S = 4;
const Q = `brokers=${encodeURIComponent(`ws://localhost:${RELAY_PORT}/mqtt`)}&away=${AWAY_S}`;
const BASE = `http://localhost:${GAME_PORT}/`;
const SHOTS = 'test-results/noite-feliz';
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

/** A pessoa na grade. Embaixo do nome podem aparecer outros nomes: só vale o do começo. */
const personIn = (who) => `.target:has(.t-name:text-matches("^${who}"))`;
/** Marca alguém pelo nome e confirma. Sem nome, confirma sem marcar ninguém. */
async function choose(page, who, action) {
  if (who) await page.click(personIn(who));
  await page.click(`button.btn[data-action="${action}"]:enabled`);
}
const at = (page, phase) => has(page, `html[data-phase="${phase}"] .palco`);

let ok = false;
try {
  const NAMES = ['Ana', 'Bia', 'Caio', 'Duda', 'Edu', 'Fabi'];
  step('Ana cria a sala e a vila entra');
  const dev = await device('Ana');
  const ana = await openPage(dev, `${BASE}?${Q}`);
  phones.set('Ana', { dev, page: ana });
  await ana.fill('[data-draft="name"]', 'Ana');
  await ana.click('form[data-form="home"] button[type="submit"]');
  await until(() => has(ana, '.code-tiles'), 'sala criada');
  const code = new URL(ana.url()).searchParams.get('sala');
  for (const n of NAMES.slice(1)) await enter(n, code);
  await until(async () => (await textOf(ana)).includes('6 pessoas'), 'seis pessoas na sala');
  await shot(ana, '01-lobby');

  step('distribui papéis; cada um vê o seu');
  await ana.click('[data-action="start"]');
  const role = {};
  for (const n of NAMES) {
    const p = P(n);
    await until(() => has(p, '.role-card'), `${n} ver a carta`);
    await p.click('.role-card');
    role[n] = (await p.locator('.role-name').innerText()).trim();
    if (n === 'Bia') await shot(p, '02-papel');
    await p.click('[data-action="seen"]');
  }
  console.log('  papéis:', JSON.stringify(role));
  const grinch = NAMES.find((n) => role[n] === 'Grinch');
  const noel = NAMES.find((n) => role[n] === 'Papai Noel');
  const duende = NAMES.find((n) => role[n] === 'Duende');
  const kids = NAMES.filter((n) => role[n] === 'Criança boazinha');
  if (!grinch || !noel || !duende || kids.length !== 3) throw new Error('papéis inesperados para 6 pessoas');

  step('noite 1: Grinch ataca, Duende espia, uma criança fecha a aba e volta');
  for (const n of NAMES) await until(() => at(P(n), 'night'), `${n} ver a noite`);
  const [victim, sleepy, kid3] = kids;
  await choose(P(grinch), victim, 'grinch');
  await choose(P(noel), noel, 'noel');
  await choose(P(duende), grinch, 'duende');
  await until(async () => (await textOf(P(duende))).includes(`${grinch} é Grinch!`), 'Duende descobre o Grinch');
  if (!(await P(duende).locator('.dock .btn').isDisabled())) throw new Error('o Duende não pode espiar outra pessoa');
  await shot(P(duende), '03-duende');
  await choose(P(kid3), grinch, 'suspect');
  await choose(P(victim), null, 'suspect');
  await shot(P(grinch), '04-grinch-pronto');
  // a criança fecha a aba antes de escolher e abre de novo
  await P(sleepy).close();
  const again = await openPage(phones.get(sleepy).dev, `${BASE}?${Q}`);
  phones.get(sleepy).page = again;
  await until(() => has(again, '[data-action="resume"]'), 'botão de voltar para a sala');
  await again.click('[data-action="resume"]');
  await until(() => has(again, 'html[data-phase="night"] .target'), 'volta direto para a noite');
  await choose(again, grinch, 'suspect');

  step('dia 1: notícia, quem organiza sai e volta, votação');
  for (const n of NAMES) await until(() => at(P(n), 'day'), `${n} ver o dia`);
  const story = await P(kid3).locator('.news').innerText();
  if (!story.includes(victim) || !story.includes('Grinch')) throw new Error('notícia da noite errada: ' + story);
  if (!(await textOf(P(kid3))).includes(`${grinch} (2)`)) throw new Error('desconfianças da noite não apareceram');
  if (await P(kid3).locator(`.target:has-text("${grinch}") small:has-text("Grinch")`).count()) throw new Error('papel do Grinch vazou');
  await shot(P(kid3), '05-dia');
  if (await P(victim).locator('[data-action="vote"]').count()) throw new Error('quem saiu não deveria votar');
  if (!(await P(kid3).locator(`${personIn(kid3)}:disabled`).count())) throw new Error('ninguém deveria votar em si mesmo');
  for (const n of NAMES) {
    if (n === victim) continue;
    await P(n).click(personIn(n === grinch ? noel : grinch));
  }
  await until(async () => (await textOf(ana)).includes('5 de 5 votaram'), 'todos votarem');
  const hostName = 'Ana';
  await P(hostName).close();
  const anaAgain = await openPage(phones.get(hostName).dev, `${BASE}?sala=${code}&${Q}`);
  phones.get(hostName).page = anaAgain;
  await until(() => has(anaAgain, '[data-action="closeVote"]'), 'quem organiza volta e pode encerrar');
  await anaAgain.click('[data-action="closeVote"]');

  step('fim: vila ganha e todo mundo vê os papéis');
  for (const n of NAMES) await until(async () => (await textOf(P(n))).includes('A vila salvou o Natal'), `${n} ver o fim`);
  if (!(await textOf(P(kid3))).includes('Grinch')) throw new Error('papéis não aparecem no fim');
  await shot(P(kid3), '06-fim');
  await anaAgain.click('[data-action="start"]');
  for (const n of NAMES) await until(() => has(P(n), '.role-card'), `${n} ver o papel novo`);

  step('quem organiza encerra pela aba "Mesa": ninguém ganha e os papéis aparecem');
  if (await has(anaAgain, '#app [data-action="finish"]')) throw new Error('encerrar só na aba "Mesa"');
  await anaAgain.locator('.aba').click();
  await anaAgain.locator('[data-faz="opcao"]', { hasText: 'Encerrar a partida' }).click();
  for (const n of NAMES) await until(async () => (await textOf(P(n))).includes('Partida encerrada'), `${n} ver a partida encerrada`);
  const last = await textOf(P(kid3));
  if (/ganhou|Não foi dessa vez|salvou o Natal|roubou o Natal/.test(last)) throw new Error('encerrar não dá vitória a ninguém: ' + last);
  if ((await P(kid3).locator('.people .tag').count()) !== NAMES.length) throw new Error('faltam papéis na tela do fim');
  await shot(P(kid3), '07-encerrada');

  if (errors.length) throw new Error('Erros no navegador:\n' + errors.join('\n'));
  ok = true;
  console.log('\nNoite Feliz ponta a ponta: OK');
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
