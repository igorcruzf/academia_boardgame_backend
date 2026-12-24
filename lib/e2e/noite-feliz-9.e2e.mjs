// Ponta a ponta do Noite Feliz com nove "celulares" (Chromium) contra um retransmissor local: Mamãe Noel, Rena,
// Boneco de neve, Grinches que discordam, e as telas da noite iguais em todos os papéis.
//
// Uso: node lib/e2e/noite-feliz-9.e2e.mjs <pasta do noite-feliz> [caminho do chrome]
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
/** Troca uma escolha confirmada. Dois toques seguidos no mesmo lugar contam como um (base.js), e o botão é no mesmo lugar. */
async function redo(page) {
  await sleep(500);
  await page.click('[data-action="redo"]');
}
const at = (page, phase) => has(page, `html[data-phase="${phase}"] .palco`);

/** O que se vê de longe, sem ler: onde está cada coisa, o tamanho e a cor. Das pessoas, só não entra qual está marcada. */
const silhouette = (page) => page.evaluate(() => [...document.querySelectorAll('.painel, .painel h2, .painel .lead, .palco, .role-card, .target, .target .dot, .dock, .dock .btn')].map((e) => {
  const r = e.getBoundingClientRect();
  const { backgroundColor, opacity, boxShadow } = getComputedStyle(e);
  const look = e.matches('.target') ? opacity : `${backgroundColor} ${opacity} ${boxShadow}`;
  return `${e.className.trim()} ${[r.x, r.y, r.width, r.height].map(Math.round)} ${look}`;
}).join('\n'));
/** Quem organiza tem um botão a mais ("Amanhecer agora"), então não entra na comparação. */
async function sameNight([first, ...others], when) {
  for (const [width, height] of [[360, 560], [780, 340], [390, 844]]) {
    await Promise.all([first, ...others].map((n) => P(n).setViewportSize({ width, height })));
    await sleep(500); // a entrada da tela
    const model = (await silhouette(P(first))).split('\n');
    for (const n of others) {
      const look = (await silhouette(P(n))).split('\n');
      const i = model.findIndex((line, k) => line !== look[k]);
      if (i >= 0) throw new Error(`${when}, ${width}x${height}: a tela de ${n} (${role[n]}) é diferente da de ${first} (${role[first]}):\n  ${look[i]}\n  ${model[i]}`);
    }
  }
}

const role = {};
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
  for (const n of NAMES) await until(() => at(P(n), 'night'), `${n} ver a noite`);

  step('de longe, a noite é igual em todos os papéis: no começo, com alguém marcado, com a carta aberta');
  const guests = NAMES.slice(1);
  const mark = (n) => P(n).click(personIn(n === noel ? duende : noel)); // nenhum dos dois é Grinch: todo papel pode marcar
  await sameNight(guests, 'no começo');
  for (const n of NAMES) await mark(n);
  if (!(await P(mamae).locator('.dock .btn').isDisabled())) throw new Error('a Mamãe Noel espera os Grinches');
  await sameNight(guests, 'com alguém marcado');
  for (const n of guests) await P(n).click('.role-card');
  await sameNight(guests, 'com a carta aberta');
  for (const n of guests) await P(n).click('.role-card');
  for (const n of NAMES) if (n !== mamae) await mark(n); // desmarca
  await sleep(500); // o mesmo de `redo`: quem acabou de desmarcar pode marcar a mesma pessoa

  step('Grinches discordam, depois combinam a Rena; Mamãe Noel vê o ataque e a escolha de disfarce some');
  await choose(P(g1), rena, 'grinch');
  await choose(P(g2), noel, 'grinch');
  await until(async () => (await textOf(P(g1))).includes('ainda não marcaram a mesma'), 'aviso de discordância');
  await shot(P(g1), '02-grinch-discorda');
  await redo(P(g2));
  await choose(P(g2), rena, 'grinch');
  await until(async () => (await textOf(P(mamae))).includes(`Atacaram ${rena}`), 'Mamãe Noel vê o ataque');
  await shot(P(mamae), '03-mamae');
  await sameNight(guests, 'com o ataque decidido');
  if (await P(mamae).locator('.target[aria-pressed="true"]').count()) throw new Error('quem a Mamãe Noel marcou antes do ataque continua marcado');
  // tocar em quem foi atacado é o chocolate; em outro, o carvão; sem ninguém, não faz nada. Dá para mudar até amanhecer
  await P(mamae).click(personIn(rena));
  await until(async () => (await textOf(P(mamae))).includes(`Salvar ${rena} com o chocolate`), 'chocolate para quem foi atacado');
  await P(mamae).click(personIn(noel));
  await until(async () => (await textOf(P(mamae))).includes(`Dar carvão para ${noel}`), 'carvão para outra pessoa');
  await P(mamae).click('button.btn[data-action="mamae"]');
  await redo(P(mamae));
  await P(mamae).click(personIn(noel)); // desmarca
  await choose(P(mamae), null, 'mamae');
  await choose(P(noel), noel, 'noel');
  await choose(P(duende), boneco, 'duende');
  for (const n of NAMES) {
    if ([g1, g2, mamae, noel, duende].includes(n)) continue;
    if (n === boneco) await sameNight(guests, 'com quase todos prontos');
    await choose(P(n), null, 'suspect');
  }

  step('Rena dá coice num Grinch');
  await until(() => at(P(rena), 'rena'), 'Rena escolhe');
  await shot(P(rena), '04-rena');
  await choose(P(rena), g1, 'coice');
  for (const n of NAMES) await until(() => at(P(n), 'day'), `${n} ver o dia`);
  const news = await P(boneco).locator('.news').innerText();
  if (!news.includes(rena) || !news.includes(g1)) throw new Error('notícia sem Rena e coice: ' + news);
  await shot(P(boneco), '05-dia');

  step('vila vota no Boneco de neve: ele ganha sozinho');
  for (const n of NAMES) {
    if (n === rena || n === g1) continue;
    await P(n).click(personIn(n === boneco ? g2 : boneco));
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
