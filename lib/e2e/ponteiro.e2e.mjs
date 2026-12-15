// Ponta a ponta do Ponteiro: quatro "celulares" (Chromium) em dois times contra um retransmissor local
// (dica, ponteiro arrastado, aposta de lado, revelação, aba reaberta no meio) e o modo de um celular só.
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
const TEAM_OF = {};

// arrasta o ponteiro até `frac` do mostrador (0 = extremo esquerdo, 1 = direito)
async function dragTo(page, frac) {
  const box = await page.locator('[data-dial] svg').boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + (212 / 232) * box.height;
  const r = (150 / 400) * box.width;
  const a = Math.PI - frac * Math.PI;
  await page.mouse.move(cx + r * Math.cos(Math.PI / 2), cy - r);
  await page.mouse.down();
  await page.mouse.move(cx + r * Math.cos(a), cy - r * Math.sin(a), { steps: 6 });
  await page.mouse.up();
}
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
    await P(psy).locator('.option').first().click();
    await until(() => has(P(psy), '.band'), 'alvo para quem dá a dica');
    if (r === 1) await shot(P(psy), '02-dica');
    await P(psy).fill('[data-draft="clue"]', `Dica ${r}`);
    await P(psy).click('form[data-form="clue"] button[type="submit"]');
    await until(() => has(P(mate), '[data-dial]'), 'time pode arrastar');
    if (await has(P(rival), '[data-dial]')) throw new Error('outro time pode arrastar');
    if (!(await textOf(P(rival))).includes(`Dica ${r}`)) throw new Error('dica não chegou');
    await dragTo(P(mate), 0.25 + 0.2 * r);
    await until(async () => {
      const a = await P(rival).locator('[data-needle] line').getAttribute('x2');
      const b = await P(mate).locator('[data-needle] line').getAttribute('x2');
      return a === b;
    }, 'ponteiro sincronizado');
    if (r === 1) await shot(P(mate), '03-ponteiro');
    if (r === 2) {
      // fecha e reabre a aba de quem aposta: volta na mesma fase
      await P(rival).close();
      const again = await openPage(phones.get(rival).dev, `${BASE}?${Q}`);
      phones.get(rival).page = again;
      await until(() => has(again, '[data-action="resume"]'), 'voltar para a sala');
      await again.click('[data-action="resume"]');
      await until(async () => (await textOf(again)).includes(`Dica ${r}`), 'voltou na rodada');
    }
    await P(mate).click('[data-action="lock"]');
    await until(() => has(P(rival), '.sides'), 'aposta do outro time');
    if (await has(P(mate), '.sides')) throw new Error('time da vez pode apostar');
    if (r === 1) await shot(P(rival), '04-aposta');
    await P(rival).locator('[data-action="side"]').first().click();
    for (const n of NAMES) await until(() => has(P(n), '.dial.is-open .band'), `${n} ver o alvo`);
    if (r === 1) await shot(P(mate), '05-revela');
    await P(rival).click('[data-action="next"]');
  }
  const score = await P('Ana').locator('.score').innerText();
  console.log('  placar:', score.replace(/\s+/g, ' '));

  step('um celular só');
  const solo = await openPage(await device('Solo'), `${BASE}um-celular.html`);
  await shot(solo, '06-um-celular');
  await solo.click('[data-action="start"]');
  for (let r = 0; r < 2; r++) {
    await until(() => has(solo, '[data-action="peek"]'), 'passar o celular');
    await solo.click('[data-action="peek"]');
    await solo.locator('.option').nth(1).click();
    await solo.fill('[data-clue]', 'Pizza fria');
    if (r === 0) await shot(solo, '07-um-alvo');
    await solo.click('[data-action="hide"]');
    if (await has(solo, '.band')) throw new Error('alvo à mostra para o time');
    await dragTo(solo, 0.7);
    await solo.click('[data-action="lock"]');
    await until(() => has(solo, '.sides'), 'aposta');
    await solo.locator('[data-action="side"]').first().click();
    await until(() => has(solo, '.dial.is-open'), 'revelação');
    if (r === 0) await shot(solo, '08-um-revela');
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
