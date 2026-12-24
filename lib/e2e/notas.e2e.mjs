// Ponta a ponta do Notas com a biblioteca de salas: quem organiza fecha a aba, volta, sai;
// alguém troca de celular no meio da rodada. E o que é só do Notas: a faixa, os temas próprios, espiar e virar a carta.
//
// Uso: node lib/e2e/notas.e2e.mjs <pasta do notas> [caminho do chrome]
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const { createRelay } = require('../../dist/server.js');

const GAME_DIR = path.resolve(process.argv[2] || '../notas');
const CHROME = process.argv[3] || process.env.CHROME_PATH;
const RELAY_PORT = 3991;
const GAME_PORT = 3992;
const AWAY_S = 4;
const Q = `brokers=${encodeURIComponent(`ws://localhost:${RELAY_PORT}/mqtt`)}&away=${AWAY_S}`;
const BASE = `http://localhost:${GAME_PORT}/`;
const SHOTS = 'test-results/notas';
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

async function openPage(ctx, label, url) {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !m.location().url.startsWith('https://fonts.') && errors.push(`${label} console: ${m.text()}`));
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
const newCtx = () => browser.newContext({ viewport: { width: 390, height: 844 } });
const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png` }).catch(() => undefined);
const has = (page, sel) => page.locator(sel).first().isVisible().catch(() => false);
const textOf = (page) => page.locator('#app').innerText();
const myNumber = async (page) => Number(await page.locator('.card .peek-num, .card .num').first().textContent());
const check = (ok, message) => {
  if (!ok) throw new Error(message);
};

async function enter(name, code) {
  const ctx = await newCtx();
  const page = await openPage(ctx, name, `${BASE}?sala=${code}&${Q}`);
  await page.fill('[data-draft="name"]', name);
  await page.click('form[data-form="home"] button[type="submit"]');
  phones.set(name, { ctx, page });
  return page;
}

let ok = false;
try {
  step('faixa que não serve: avisa, e o que foi escrito continua nos campos');
  const anaCtx = await newCtx();
  const ana = await openPage(anaCtx, 'Ana', `${BASE}?${Q}`);
  phones.set('Ana', { ctx: anaCtx, page: ana });
  await ana.fill('[data-draft="name"]', 'Ana');
  await ana.fill('[data-draft="min"]', '50');
  await ana.fill('[data-draft="max"]', 'x10');
  await ana.click('form[data-form="home"] button[type="submit"]');
  await until(async () => (await ana.locator('.err').innerText()).includes('maior que o inicial'), 'aviso da faixa');
  check((await ana.inputValue('[data-draft="min"]')) === '50' && (await ana.inputValue('[data-draft="max"]')) === '10', 'a faixa escrita se perdeu');
  await ana.click('[data-action="preset"][data-max="100"]');
  check((await ana.inputValue('[data-draft="min"]')) === '1', 'o atalho não mudou a faixa');

  step('temas próprios vêm de um arquivo, e só eles viram sugestão quando os do Notas estão desligados');
  await ana.click('[data-action="toggleImport"]');
  await ana.setInputFiles('[data-file="import"]', { name: 'temas.txt', mimeType: 'text/plain', buffer: Buffer.from('Coisas pesadas | levinho | pesadíssimo\nBichos do sítio\n') });
  await until(async () => (await ana.inputValue('[data-draft="import"]')).includes('Bichos'), 'o texto do arquivo');
  await ana.click('[data-action="saveImport"]');
  await until(async () => (await textOf(ana)).includes('Meus temas (2)'), 'temas guardados');
  await ana.uncheck('[data-pref="useBuiltin"]');
  await shot(ana, '00-inicio');

  step('Ana cria a sala');
  await ana.click('form[data-form="home"] button[type="submit"]');
  await until(() => has(ana, '.big-code'), 'lobby da Ana');
  const code = (await ana.locator('.big-code').innerText()).trim();
  step(`sala ${code}`);

  for (const n of ['Bia', 'Caio']) await enter(n, code);
  await until(async () => (await textOf(ana)).includes('3 pessoas na sala'), 'três na sala');
  await shot(ana, '01-lobby');
  await ana.click('[data-action="start"]');

  step('rodada 1: Ana escolhe uma sugestão, todos têm números diferentes');
  await until(() => has(ana, '[data-action="pickOption"]'), 'sugestões de tema para a Ana');
  check((await ana.locator('[data-action="pickOption"]').count()) === 2, 'as sugestões da Ana não são os dois temas dela');
  const bia = phones.get('Bia').page;
  if (await has(bia, '[data-action="pickOption"]')) throw new Error('Bia não organiza e viu as sugestões');
  await ana.click('[data-action="pickOption"][data-i="0"]');
  await until(async () => !(await textOf(bia)).includes('escolhendo o tema'), 'Bia ver o tema');
  const nums = {};
  for (const [n, { page }] of phones) {
    await until(() => has(page, '[data-peek]'), `${n} ver a carta`);
    nums[n] = await myNumber(page);
  }
  if (new Set(Object.values(nums)).size !== 3) throw new Error('números repetidos: ' + JSON.stringify(nums));

  step('segurar a carta mostra o número, e soltar esconde; virar mostra para todo mundo');
  const card = await bia.locator('[data-peek]').boundingBox();
  await bia.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
  await bia.mouse.down();
  await until(() => has(bia, '.peeking'), 'Bia espiar');
  await sleep(200);
  await shot(bia, '02-espiando');
  await bia.mouse.up();
  await until(async () => !(await has(bia, '.peeking')), 'o número da Bia sumir');
  await bia.click('[data-action="reveal"]');
  await until(async () => Number(await ana.locator('.flips b').innerText()) === nums.Bia, 'Ana ver o número da Bia virado');
  check(Number(await bia.locator('.card.face .num').innerText()) === nums.Bia, 'a carta virada da Bia mostra outro número');
  await shot(ana, '02-rodada');
  await sleep(500); // logo depois de virar, um segundo toque no mesmo lugar é toque duplo e não desvira
  await bia.click('[data-action="hide"]');
  await until(async () => (await has(bia, '[data-peek]')) && !(await has(ana, '.flips b')), 'desvirar esconde de todos');
  await sleep(500);
  await bia.click('[data-action="reveal"]');
  await until(() => has(ana, '.flips b'), 'Bia vira de novo');

  step('Ana (quem organiza) fecha a aba e reabre: volta com o mesmo número');
  await ana.close();
  const ana2 = await openPage(anaCtx, 'Ana', `${BASE}?${Q}`);
  phones.get('Ana').page = ana2;
  await until(() => has(ana2, '[data-action="resume"]'), 'botão "Voltar para a sala"');
  await shot(ana2, '03-voltar');
  await ana2.click('[data-action="resume"]');
  await until(() => has(ana2, '[data-peek]'), 'Ana de volta na rodada');
  if ((await myNumber(ana2)) !== nums.Ana) throw new Error('Ana voltou com outro número');

  step('Caio troca de celular no meio da rodada: "sou eu" e mantém o número');
  await phones.get('Caio').ctx.close();
  const caio2 = await enter('Caio', code);
  await until(() => has(caio2, '[data-action="claim"]'), 'pergunta "é você?"');
  await caio2.click('[data-action="claim"]');
  await until(() => has(caio2, '[data-peek]'), 'Caio na rodada pelo celular novo');
  if ((await myNumber(caio2)) !== nums.Caio) throw new Error('Caio voltou com outro número');

  step('Duda entra, some, e a mesa vota para tirá-la');
  const duda = await enter('Duda', code);
  await until(() => has(duda, '[data-peek], .hint'), 'Duda na rodada');
  const places = () => bia.locator('.flips li').count();
  await until(async () => (await places()) === 4, 'a fila da Bia guarda o lugar da Duda');
  await ana2.locator('.aba').click();
  await ana2.locator('.folha .pessoa', { hasText: 'Duda' }).click();
  await ana2.locator('.folha [data-faz="voto"]').click();
  await until(async () => /Falta 1 voto/.test(await ana2.locator('.folha').innerText()), 'voto contado');
  await sleep(400);
  await shot(ana2, '04-pessoa');
  await ana2.locator('.folha [data-faz="fecha"]').click();
  await caio2.locator('.lembrete [data-faz="pessoa"]').waitFor();
  await shot(caio2, '05-aviso-votacao');
  await caio2.locator('.lembrete [data-faz="pessoa"]').click();
  await caio2.locator('.folha [data-faz="voto"]').click();
  await until(async () => (await textOf(duda)).includes('A mesa votou para tirar você'), 'Duda fica sabendo');
  await until(async () => (await places()) === 3, 'o lugar da Duda some da fila da Bia');
  await bia.locator('.aba').click();
  await until(async () => (await bia.locator('.folha .pessoa', { hasText: 'Bia' }).innerText()).includes('virou a carta'), 'a aba "Mesa" diz quem virou');
  check((await bia.locator('.folha .pessoa', { hasText: 'Duda' }).count()) === 0, 'Duda continua na mesa da Bia');
  check((await bia.locator('.folha [data-faz="opcao"]').count()) === 0, 'Bia não organiza e pode encerrar a rodada');
  await bia.locator('.folha [data-faz="fecha"]').click();

  step('Ana encerra pela aba "Mesa": todos voltam para a espera, e ela começa outra rodada');
  await ana2.locator('.aba').click();
  await ana2.locator('.folha [data-faz="opcao"]', { hasText: 'Encerrar a partida' }).click();
  for (const p of [ana2, bia, caio2]) await until(() => has(p, '.big-code'), 'de volta na espera');
  await ana2.click('[data-action="toggleRange"]');
  await ana2.fill('[data-draft="max"]', '50');
  await ana2.click('form[data-form="range"] button[type="submit"]');
  await until(async () => (await textOf(bia)).includes('Cartas de 1 até 50'), 'Bia ver a faixa nova');
  await ana2.click('[data-action="start"]');

  step('rodada 2: Ana escreve o tema; na rodada 3 os campos estão vazios de novo');
  await ana2.click('[data-action="toggleCustom"]');
  await ana2.fill('[data-draft="ct"]', 'Coisas que cabem na mochila');
  await ana2.fill('[data-draft="chi"]', 'rasga o zíper');
  await ana2.press('[data-draft="chi"]', 'Enter');
  await until(async () => /coisas que cabem na mochila[^]*rasga o zíper/i.test(await textOf(bia)), 'Bia ver o tema escrito');
  await ana2.click('[data-action="next"]');
  await until(() => has(ana2, '[data-action="pickOption"]'), 'a rodada nova começa pela lista');
  await ana2.click('[data-action="toggleCustom"]');
  check((await ana2.inputValue('[data-draft="ct"]')) === '', 'o tema da rodada passada ficou escrito');
  await ana2.click('[data-action="toggleCustom"]');
  await ana2.click('[data-action="pickOption"][data-i="0"]');

  step('Ana sai da sala: quem chegou depois dela passa a organizar e começa outra rodada');
  await ana2.click('[data-action="leave"]');
  await until(() => has(ana2, 'form[data-form="home"]'), 'Ana no início');
  // quem organiza agora é quem chegou primeiro entre Bia e Caio
  const pair = { Bia: bia, Caio: caio2 };
  let lead;
  await until(async () => {
    for (const [n, p] of Object.entries(pair)) if (await has(p, '[data-action="next"]')) lead = n;
    return !!lead;
  }, 'alguém com os controles de quem organiza');
  const follow = lead === 'Bia' ? 'Caio' : 'Bia';
  step(`${lead} organiza agora`);
  await pair[lead].click('[data-action="next"]');
  await until(() => has(pair[lead], '[data-action="pickOption"]'), `sugestões agora para ${lead}`);
  if (await has(pair[follow], '[data-action="pickOption"]')) throw new Error(`${follow} não organiza e viu as sugestões`);
  await pair[lead].click('[data-action="pickOption"][data-i="1"]');
  await until(async () => /rodada 4/i.test(await textOf(pair[follow])), `${follow} na rodada 4`);
  await shot(pair[lead], '06-novo-organizador');

  step(`${lead} some sem sair (fecha o navegador): depois de ausente, ${follow} assume`);
  await phones.get(lead).ctx.close();
  await until(() => has(pair[follow], '[data-action="next"]'), `${follow} com os controles`, (AWAY_S + 12) * 1000);
  await pair[follow].click('[data-action="next"]');
  await until(async () => /rodada 5/i.test(await textOf(pair[follow])), `rodada 5 com ${follow}`);
  await shot(pair[follow], '07-assumiu');

  if (errors.length) throw new Error('Erros no navegador:\n' + errors.join('\n'));
  ok = true;
  console.log('\nNotas ponta a ponta: OK');
} catch (e) {
  console.error('\nFALHOU:', e.message);
  if (errors.length) console.error(errors.join('\n'));
  for (const [n, { page }] of phones) {
    if (page.isClosed()) continue;
    await shot(page, `falha-${n}`);
    const vis = await page.evaluate(() => document.visibilityState).catch(() => '?');
    console.error(`  ${n} [${vis}]:`, (await textOf(page).catch(() => '')).replace(/\s+/g, ' ').slice(0, 400));
  }
} finally {
  await browser.close();
  server.kill();
  await relay.close();
  process.exit(ok ? 0 : 1);
}
