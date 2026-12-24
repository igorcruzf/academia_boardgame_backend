// Ponta a ponta do Sem eco com a biblioteca de salas: vários "celulares" (Chromium) contra um
// retransmissor local, fechando abas e trocando de aparelho no meio da partida.
//
// Uso: node lib/e2e/sem-eco.e2e.mjs <pasta do sem-eco> [caminho do chrome]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const { createRelay } = require('../../dist/server.js');

const GAME_DIR = path.resolve(process.argv[2] || '../sem-eco');
const CHROME = process.argv[3] || process.env.CHROME_PATH;
const RELAY_PORT = 3911;
const GAME_PORT = 3912;
const AWAY_S = 4;
const Q = `brokers=${encodeURIComponent(`ws://localhost:${RELAY_PORT}/mqtt`)}&away=${AWAY_S}`;
const BASE = `http://localhost:${GAME_PORT}/`;
const SHOTS = 'test-results/sem-eco';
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

/** Joga uma rodada inteira com os celulares abertos. Devolve o nome de quem adivinhou. */
async function playRound(names, outcome = 'correct') {
  const pages = () => names.map((n) => [n, phones.get(n).page]);
  let guesser;
  await until(async () => {
    for (const [n, p] of pages()) if (await has(p, '[data-action="sel"]')) guesser = n;
    return !!guesser;
  }, 'alguém escolher o número');
  const gp = phones.get(guesser).page;
  await gp.click('[data-action="sel"][data-n="2"]');
  await gp.click('[data-action="pick"]');
  for (const [n, p] of pages()) {
    if (n === guesser) continue;
    await until(() => has(p, 'form[data-form="clue"]'), `${n} ver o campo de dica`);
    const inputs = p.locator('form[data-form="clue"] input');
    const count = await inputs.count();
    for (let i = 0; i < count; i++) await inputs.nth(i).fill(`dica${n}${i}`);
    await p.click('.dock button[type="submit"]');
  }
  for (const [n, p] of pages()) {
    if (n === guesser) continue;
    await until(() => has(p, '[data-action="ready"]'), `${n} poder dar pronto`);
    await p.click('[data-action="ready"]');
  }
  await until(() => has(gp, `[data-action="judge"][data-outcome="${outcome}"]`), 'hora do palpite');
  await gp.click(`[data-action="judge"][data-outcome="${outcome}"]`);
  const any = pages().find(([n]) => n !== guesser)[1];
  await until(() => has(any, '[data-action="next"]'), 'resultado');
  await any.click('[data-action="next"]');
  return guesser;
}

let ok = false;
try {
  step('Ana cria a sala');
  const anaDev = await device('Ana');
  const ana = await openPage(anaDev, `${BASE}?${Q}`);
  phones.set('Ana', { dev: anaDev, page: ana });
  await shot(ana, '01-inicio');
  await ana.fill('[data-draft="name"]', 'Ana');
  await ana.click('form[data-form="home"] button[type="submit"]');
  await until(() => has(ana, '.code-tiles'), 'lobby da Ana');
  const code = (await ana.locator('.code-tiles').innerText()).replace(/\s/g, '');
  step(`sala ${code}`);

  for (const n of ['Bia', 'Caio', 'Duda']) await enter(n, code);
  await until(async () => (await textOf(ana)).includes('4 pessoas na sala'), 'quatro na sala');
  await shot(ana, '02-lobby');
  await until(() => ana.locator('[data-action="start"]').isEnabled(), 'botão de começar');
  await ana.click('[data-action="start"]');

  step('rodada 1 normal');
  const all = ['Ana', 'Bia', 'Caio', 'Duda'];
  await playRound(all);
  await until(async () => (await textOf(phones.get('Bia').page)).includes('1 acerto'), 'placar 1');

  step('quem criou a sala fecha a aba: o jogo continua');
  await ana.close();
  const rest = ['Bia', 'Caio', 'Duda'];
  await until(() => has(phones.get('Bia').page, '.roster [aria-label^="Ana"]'), 'Bia vê a mesa');
  await sleep((AWAY_S + 2) * 1000); // vira ausente
  await playRound(rest);
  await until(async () => (await textOf(phones.get('Caio').page)).includes('2 acertos'), 'placar 2 sem a Ana');
  await shot(phones.get('Bia').page, '03-sem-ana');

  step('Ana abre o site de novo e volta para a sala');
  const ana2 = await openPage(anaDev, `${BASE}?${Q}`);
  phones.get('Ana').page = ana2;
  await until(() => has(ana2, '[data-action="resume"]'), 'botão "Voltar para a sala"');
  await shot(ana2, '04-voltar');
  await ana2.click('[data-action="resume"]');
  await until(async () => (await textOf(ana2)).includes('2 acertos'), 'Ana de volta, com o placar');
  await playRound(all);
  await until(async () => (await textOf(ana2)).includes('3 acertos'), 'Ana jogando de novo');

  step('Bia troca de celular: entra com o mesmo nome e continua');
  const biaOld = phones.get('Bia').page;
  await biaOld.context().close();
  const bia2 = await enter('Bia', code);
  await until(() => has(bia2, '[data-action="claim"]'), 'pergunta "é você?"');
  await shot(bia2, '05-sou-eu');
  await bia2.click('[data-action="claim"]');
  await until(async () => (await textOf(bia2)).includes('3 acertos'), 'Bia no celular novo');
  await playRound(all);
  await until(async () => (await textOf(bia2)).includes('4 acertos'), 'rodada com a Bia nova');

  step('quem vai adivinhar fecha o app na hora de escolher: a vez passa sozinha');
  let guesser;
  await until(async () => {
    for (const n of all) if (await has(phones.get(n).page, '[data-action="sel"]')) guesser = n;
    return !!guesser;
  }, 'próximo a adivinhar');
  await phones.get(guesser).page.close();
  const others = all.filter((n) => n !== guesser);
  let next;
  await until(async () => {
    for (const n of others) if (await has(phones.get(n).page, '[data-action="sel"]')) next = n;
    return !!next;
  }, 'a vez passar para outra pessoa', (AWAY_S + 10) * 1000);
  step(`${guesser} saiu, ${next} adivinha agora`);
  await playRound(others);
  await shot(phones.get(others[0]).page, '06-vez-pulada');

  step(`a mesa vota e tira ${guesser} (que sumiu)`);
  const [v1, v2, v3] = others.map((n) => phones.get(n).page);
  await v1.locator('.aba').click();
  await v1.locator('.folha .pessoa', { hasText: guesser }).click();
  await v1.locator('.folha [data-faz="voto"]').click();
  await until(async () => /Falta 1 voto/.test(await v1.locator('.folha').innerText()), 'voto contado');
  await sleep(400);
  await shot(v1, '07-pessoa');
  await v1.locator('.folha [data-faz="painel"]').click();
  assert.match(await v1.locator('.folha .pessoa', { hasText: guesser }).innerText(), /ausente, 1 de 2 votos/);
  await v1.locator('.folha [data-faz="fecha"]').click();
  await v2.locator('.lembrete [data-faz="pessoa"]').waitFor();
  await shot(v2, '08-aviso-votacao');
  await v2.locator('.lembrete [data-faz="pessoa"]').click();
  await v2.locator('.folha [data-faz="voto"]').click();
  await until(async () => (await v2.locator('.lembrete').innerText()).includes(`${guesser} saiu da mesa`), 'confirma que saiu');
  await until(async () => !(await v3.locator('.lembrete').isVisible()), 'o aviso some para os outros');
  await until(async () => (await v3.locator(`.roster [aria-label^="${guesser}"]`).count()) === 0, `${guesser} some da mesa`);
  // o aparelho de quem foi tirado: ao abrir de novo, fica sabendo
  const kickedPage = await openPage(phones.get(guesser).dev, `${BASE}?${Q}`);
  phones.get(guesser).page = kickedPage;
  if (await has(kickedPage, '[data-action="resume"]')) await kickedPage.click('[data-action="resume"]');
  await until(async () => (await textOf(kickedPage)).includes('A mesa votou para tirar você'), 'aviso para quem foi tirado');
  await shot(kickedPage, '09-tirado');

  step('sair da sala de verdade');
  const leaver = phones.get(others[0]).page;
  await leaver.click('button[data-action="leave"]');
  await until(() => has(leaver, 'form[data-form="home"]'), 'volta para o início');
  await until(async () => !(await textOf(phones.get(others[1]).page)).includes(others[0] + '\n'), 'some da lista', 8000).catch(() => undefined);

  if (errors.length) throw new Error('Erros no navegador:\n' + errors.join('\n'));
  ok = true;
  console.log('\nSem eco ponta a ponta: OK');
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
