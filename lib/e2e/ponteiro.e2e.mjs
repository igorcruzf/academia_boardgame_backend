// Ponta a ponta do Ponteiro: quatro "celulares" (Chromium) em dois times contra um retransmissor local
// (carta escolhida, ponteiro arrastado, aposta de lado, revelação, aba reaberta no meio, vez pulada) e o modo de um
// celular só. A dica é falada: nenhum celular pede para escrever nem para confirmar.
//
// Uso: node lib/e2e/ponteiro.e2e.mjs <pasta do ponteiro> [caminho do chrome]
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const { createRelay } = require('../../dist/server.js');

const GAME_DIR = path.resolve(process.argv[2] || '../ponteiro');
const CHROME = process.argv[3] || process.env.CHROME_PATH;
const RELAY_PORT = 3981;
const GAME_PORT = 3982;
const AWAY_S = 4;
const Q = `brokers=${encodeURIComponent(`ws://localhost:${RELAY_PORT}/mqtt`)}&away=${AWAY_S}`;
const BASE = `http://localhost:${GAME_PORT}/`;
const SHOTS = 'test-results/ponteiro';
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
const TEAM_OF = {};

// arrasta o ponteiro até `frac` do mostrador (0 = extremo esquerdo, 1 = direito), sem soltar
async function holdAt(page, frac) {
  const box = await page.locator('[data-dial] svg').boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + (198 / 222) * box.height;
  const r = (150 / 400) * box.width;
  const a = Math.PI - frac * Math.PI;
  await page.mouse.move(cx + r * Math.cos(Math.PI / 2), cy - r);
  await page.mouse.down();
  await page.mouse.move(cx + r * Math.cos(a), cy - r * Math.sin(a), { steps: 6 });
}
async function dragTo(page, frac) {
  await holdAt(page, frac);
  await page.mouse.up();
}
const cardOf = async (page) => (await page.locator('.ends').innerText()).replace(/\s+/g, ' ');
const needleOf = (page) => page.locator('[data-needle] line').getAttribute('x2');
async function whoIsPsychic() {
  for (const n of NAMES) if (await has(P(n), '.options')) return n;
  return null;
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
  for (const n of NAMES) {
    await until(async () => (await P(n).locator('.team li').count()) >= 4, `${n} ver os times`);
    const coral = await P(n).locator('.team.ta').innerText();
    TEAM_OF[n] = /você/.test(coral) ? 'A' : 'B';
  }
  if (Object.values(TEAM_OF).filter((t) => t === 'A').length !== 2) throw new Error('times desiguais: ' + JSON.stringify(TEAM_OF));
  await shot(ana, '01-lobby');
  await ana.click('[data-action="start"]');

  for (let r = 1; r <= 3; r++) {
    step(`rodada ${r}`);
    let psy = null;
    await until(async () => (psy = await whoIsPsychic()), 'quem dá a dica');
    const team = TEAM_OF[psy];
    const mate = NAMES.find((n) => TEAM_OF[n] === team && n !== psy);
    const rival = NAMES.find((n) => TEAM_OF[n] !== team);
    if (await has(P(mate), '.band')) throw new Error('alvo vazou para o time');
    await until(() => has(P(psy), '.band'), 'alvo para quem dá a dica');
    // tocou na carta errada: ainda dá para trocar, e ninguém mais viu
    await P(psy).click('.option:nth-child(2)');
    await P(psy).click('.option:nth-child(1)');
    if ((await P(psy).locator('.option[aria-pressed="true"]').count()) !== 1) throw new Error('mais de uma carta escolhida');
    if ((await cardOf(P(mate))) !== '? ?') throw new Error('a carta apareceu antes da hora');
    if (r === 1) await shot(P(psy), '02-carta');
    const chosen = (await P(psy).locator('.option').first().innerText()).replace('⟷', ' ').replace(/\s+/g, ' ');
    await P(psy).click('[data-action="card"]');
    await until(() => has(P(mate), '[data-dial]'), 'time pode arrastar');
    if (await has(P(rival), '[data-dial]')) throw new Error('outro time pode arrastar');
    for (const n of NAMES) await until(async () => (await cardOf(P(n))) === chosen, `a carta chegar para ${n}`);
    if (await has(P(mate), '.band')) throw new Error('alvo vazou para o time');
    if (!(await has(P(psy), '.band'))) throw new Error('quem dá a dica deixou de ver o alvo');
    for (const n of NAMES) if (await P(n).locator('#app input').count()) throw new Error(`${n} tem onde escrever`);
    if (await P(psy).locator('.palco button, .dock button').count()) throw new Error('quem dá a dica tem o que confirmar');
    if (r === 1) await shot(P(psy), '03-dica');
    const before = await needleOf(P(rival));
    await dragTo(P(mate), 0.25 + 0.2 * r);
    await until(async () => (await needleOf(P(rival))) === (await needleOf(P(mate))) && (await needleOf(P(rival))) !== before, 'ponteiro sincronizado');
    if (r === 1) await shot(P(mate), '04-ponteiro');
    if (r === 2) {
      // fecha e reabre a aba de quem aposta: volta na mesma fase
      await P(rival).close();
      const again = await openPage(phones.get(rival).dev, `${BASE}?${Q}`);
      phones.get(rival).page = again;
      await until(() => has(again, '[data-action="resume"]'), 'voltar para a sala');
      await again.click('[data-action="resume"]');
      await until(async () => (await cardOf(again)) === chosen, 'voltou na rodada');
      if ((await needleOf(again)) !== (await needleOf(P(mate)))) throw new Error('voltou com o ponteiro em outro lugar');
    }
    await P(mate).click('[data-action="lock"]');
    await until(() => has(P(rival), '.sides'), 'aposta do outro time');
    if (await has(P(mate), '.sides')) throw new Error('time da vez pode apostar');
    if (r === 1) await shot(P(rival), '05-aposta');
    await P(rival).click('[data-action="side"]');
    for (const n of NAMES) await until(() => has(P(n), '.dial.is-open .band'), `${n} ver o alvo`);
    if (r === 1) await shot(P(mate), '06-revela');
    await P(rival).click('[data-action="next"]');
  }
  const score = await P('Ana').locator('.score').innerText();
  console.log('  placar:', score.replace(/\s+/g, ' '));

  step('quem dá a dica some no meio do palpite: qualquer um pula a vez');
  let gone = null;
  await until(async () => (gone = await whoIsPsychic()), 'quem dá a dica');
  const holder = NAMES.find((n) => TEAM_OF[n] === TEAM_OF[gone] && n !== gone);
  const other = NAMES.find((n) => TEAM_OF[n] !== TEAM_OF[gone] && n !== 'Ana'); // não organiza a sala
  await P(gone).click('.option');
  await P(gone).click('[data-action="card"]');
  await until(() => has(P(holder), '[data-dial]'), 'time pode arrastar');
  await holdAt(P(holder), 0.8);
  const held = await needleOf(P(holder));
  await P(gone).close();
  await until(() => has(P(other), '.banner [data-action="skip"]'), 'aviso de que a pessoa sumiu', (AWAY_S + 12) * 1000);
  // com o dedo no ponteiro, nada se redesenha: a novidade espera a pessoa soltar
  if (await has(P(holder), '.banner')) throw new Error('a tela mudou no meio do arrasto');
  if ((await needleOf(P(holder))) !== held) throw new Error('a agulha saiu do dedo');
  await P(holder).mouse.up();
  await until(() => has(P(holder), '.banner [data-action="skip"]'), 'o aviso aparece quando a pessoa solta');
  await until(async () => (await needleOf(P(other))) === held, 'o ponteiro foi para onde a pessoa soltou');
  await shot(P(other), '07-sumiu');
  await P(other).click('[data-action="skip"]');
  await until(() => has(P(holder), '.options'), 'a vez passa para outra pessoa do time');
  if (await has(P(other), '.banner')) throw new Error('o aviso ficou na tela');

  step('um celular só');
  const solo = await openPage(await device('Solo'), `${BASE}um-celular.html`);
  await shot(solo, '08-um-celular');
  await solo.click('[data-action="start"]');
  for (let r = 0; r < 2; r++) {
    await until(() => has(solo, '[data-action="peek"]'), 'passar o celular');
    await solo.click('[data-action="peek"]');
    await solo.click('.option:nth-child(1)');
    await solo.click('.option:nth-child(2)');
    if (r === 0) await shot(solo, '09-um-alvo');
    await solo.click('[data-action="hide"]');
    await until(() => has(solo, '[data-dial]'), 'time pode arrastar');
    if (await has(solo, '.band')) throw new Error('alvo à mostra para o time');
    if (await solo.locator('#app input').count()) throw new Error('tem onde escrever');
    await dragTo(solo, 0.7);
    await solo.click('[data-action="lock"]');
    await until(() => has(solo, '.sides'), 'aposta');
    await solo.click('[data-action="side"]');
    await until(() => has(solo, '.dial.is-open'), 'revelação');
    if (r === 0) await shot(solo, '10-um-revela');
    await solo.click('[data-action="next"]');
  }
  await solo.reload();
  await until(() => has(solo, '[data-action="peek"]'), 'recarregou no meio');

  if (errors.length) throw new Error('Erros no navegador:\n' + errors.join('\n'));
  okRun = true;
  console.log('\nPonteiro ponta a ponta: OK');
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
