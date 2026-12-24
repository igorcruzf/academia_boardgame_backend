// Ponta a ponta do Termômetro (um celular só): partida inteira, recarregar no meio, esqueceu o número, largar no meio.
// Uso: node lib/e2e/termometro.e2e.mjs <pasta do termometro> [caminho do chrome]
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const DIR = path.resolve(process.argv[2] || '../termometro');
const CHROME = process.argv[3] || process.env.CHROME_PATH;
const PORT = 3932;
const BASE = `http://localhost:${PORT}/`;
const SHOTS = 'test-results/termometro';
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn(process.execPath, ['dev-server.js'], { cwd: DIR, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE)).ok) break; } catch {} await sleep(100); }
const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
// Como uma pessoa: espera a tela assentar. Logo depois de mudar de fase, o jogo ignora toques (base.js).
const click = page.click.bind(page);
page.click = async (...args) => {
  await page.waitForSelector('html:not([data-busy])', { state: 'attached' });
  return click(...args);
};
const shot = (n) => page.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true });
let ok = false;
try {
  await page.goto(BASE + 'um-celular.html');
  await shot('01-inicio-vazio');
  for (const n of ['Ana', 'Bia', 'Caio', 'Duda']) { await page.fill('[data-draft]', n); await page.press('[data-draft]', 'Enter'); }
  await page.click('[data-action="start"]');
  const rounds = 4;
  for (let r = 0; r < rounds; r++) {
    await page.waitForSelector('.theme-t');
    if (r === 0) { await shot('02-capitao'); await page.click('[data-action="swap"]'); }
    await page.click('[data-action="pass"]');
    const nums = {};
    for (let k = 0; k < 3; k++) {
      await page.waitForSelector('[data-action="show"]');
      if (r === 0 && k === 0) await shot('03-passe');
      await page.click('[data-action="show"]');
      const who = (await page.locator('.number .kicker').innerText()).split(',')[0].trim();
      nums[who] = Number(await page.locator('.num').innerText());
      if (r === 0 && k === 0) await shot('04-numero');
      await page.click('[data-action="hide"]');
    }
    if (new Set(Object.values(nums)).size !== 3) throw new Error('números repetidos');
    await page.waitForSelector('.pool');
    if (r === 1) { await page.reload(); await page.waitForSelector('.pool'); }
    if (r === 0) {
      await page.click('[data-action="forgot"]');
      await page.click('[data-action="peek"]');
      await page.click('[data-action="hide"]');
    }
    // rodada 0 e 2: ordem certa; rodada 1: invertida; rodada 3: certa
    const order = Object.keys(nums).sort((a, b) => (r === 1 ? nums[b] - nums[a] : nums[a] - nums[b]));
    for (const n of order) {
      await page.click(`.pool .pill:has-text("${n}")`);
      await sleep(500); // o próximo nome pode ficar embaixo do dedo: até 450 ms, no mesmo lugar, é toque duplo
    }
    if (r === 0) await shot('05-ordenar');
    await page.click('[data-action="reveal"]');
    await page.waitForSelector('.cards');
    await sleep(1500);
    const title = await page.locator('.painel h2').innerText();
    if (r === 1 ? !title.includes('2 fora') : !title.includes('Na mosca')) throw new Error(`rodada ${r}: ${title}`);
    if (r <= 1) await shot(`06-revelar-${r}`);
    await page.click('[data-action="next"]');
  }
  await page.waitForSelector('.end');
  const end = await page.locator('.end').innerText();
  if (!end.includes('agradável') && !end.includes('perfeita')) throw new Error('fim inesperado: ' + end);
  await shot('07-fim');
  // outra partida, largada no meio: pergunta antes e volta para os nomes, que continuam lá
  await page.click('[data-action="again"]');
  await page.waitForSelector('.theme-t');
  await page.click('[data-action="leave"]');
  await page.click('.ask-dialog [value="yes"]');
  await page.waitForSelector('[data-action="start"]');
  if ((await page.locator('#app').innerText()).match(/Ana|Bia|Caio|Duda/g)?.length < 4) throw new Error('os nomes sumiram ao largar a partida');
  if (errors.length) throw new Error(errors.join('\n'));
  ok = true;
  console.log('Termômetro ponta a ponta: OK');
} catch (e) {
  console.error('FALHOU:', e.message);
  await shot('falha').catch(() => {});
} finally {
  await browser.close();
  server.kill();
  process.exit(ok ? 0 : 1);
}
