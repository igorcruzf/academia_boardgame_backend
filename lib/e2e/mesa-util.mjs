// Base dos testes que recebem `..`: sobe a Igoteca com todos os jogos, um retransmissor e os celulares simulados.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const { createRelay } = require('../../dist/server.js');

const REPOS = path.resolve(process.argv[2] || '..');
const CHROME = process.argv[3] || process.env.CHROME_PATH;
const PORT = Number(process.env.MESA_PORTA) || 4005; // outra porta, para rodar dois testes ao mesmo tempo
const RELAY = PORT - 4;
const ORIGIN = `http://localhost:${PORT}`;
const Q = `brokers=${encodeURIComponent(`ws://localhost:${RELAY}/mqtt`)}`;
const SHOTS = `test-results/${path.basename(process.argv[1]).replace(/(\.e2e)?\.mjs$/, '')}`;
fs.mkdirSync(SHOTS, { recursive: true });

// O catálogo da Igoteca: jogo novo entra sozinho nos testes que passam por todos.
const catalog = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(REPOS, 'igorcruzf.github.io/jogos.js'), 'utf8'), catalog);
/** Os jogos com sala: { id, dir }, o nome no catálogo e a pasta (só no Academia são diferentes). */
const roomGames = catalog.window.IGOTECA_JOGOS.filter((j) => [j.celulares].flat().includes('cada'))
  .map((j) => ({ id: j.id, dir: new URL(j.url).pathname.replaceAll('/', '') }));
/** As pastas dos que usam /base.js: a sala, os botões e as telas têm os mesmos nomes em todos. */
const gameIds = roomGames.map((g) => g.dir)
  .filter((dir) => fs.existsSync(path.join(REPOS, dir, 'index.html')) && fs.readFileSync(path.join(REPOS, dir, 'index.html'), 'utf8').includes('/base.js'));

/**
 * O quarto argumento dos testes que passam por todos os jogos divide o teste em partes, para rodar ao mesmo tempo:
 * `notas,cifra` passa só por esses jogos; `casos`, só pelos casos do fim. Sem ele, tudo.
 */
const part = process.argv[4] && process.argv[4].split(',');
const tour = roomGames.filter((g) => !part || part.includes(g.id));
const cases = !part || part.includes('casos');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, ORIGIN).pathname);
  if (p.endsWith('/')) p += 'index.html';
  const first = p.split('/')[1];
  let file = path.join(REPOS, 'igorcruzf.github.io', p);
  if (first === 'academia_boardgame') file = path.join(process.env.ACADEMIA_DIST || path.join(REPOS, first, 'dist'), p.slice(first.length + 1));
  else if (p.split('/').length > 2 && fs.existsSync(path.join(REPOS, first, 'index.html'))) file = path.join(REPOS, p);
  fs.readFile(file, (err, body) => {
    if (err) return res.writeHead(404).end();
    // O Academia é compilado para o retransmissor da porta 4001: troca pela daqui.
    if (first === 'academia_boardgame' && file.endsWith('.js')) body = String(body).replaceAll('ws://localhost:4001/mqtt', `ws://localhost:${RELAY}/mqtt`);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
  });
});
await new Promise((r) => server.listen(PORT, r));
const relay = createRelay();
await new Promise((r) => relay.server.listen(RELAY, r));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, timeout = 20000) {
  const start = Date.now();
  let last;
  for (;;) {
    try {
      if (await fn()) return;
    } catch (e) {
      last = e; // a página pode estar trocando de endereço
    }
    if (Date.now() - start > timeout) throw new Error(`Timeout esperando: ${label}${last ? ` (${last.message.split('\n')[0]})` : ''}`);
    await sleep(120);
  }
}
const step = (msg) => console.log('•', msg);

const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
const errors = [];
const phones = new Map();

async function phone(name) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name} em ${page.url()}: ${e.message}`));
  // Como uma pessoa: espera a tela assentar. Logo depois de mudar de fase, os jogos ignoram toques (base.js).
  const click = page.click.bind(page);
  page.click = async (...args) => {
    await settled(page);
    return click(...args);
  };
  phones.set(name, page);
  return page;
}
/** A tela assentou: antes disso, os botões da partida ignoram o toque. O `page.click` daqui já espera sozinho. */
const settled = (page) => page.waitForSelector('html:not([data-busy])', { state: 'attached' });
const all = () => [...phones.entries()];
const shot = (name, file) => phones.get(name).screenshot({ path: `${SHOTS}/${file}.png` });
const scene = (page) => page.evaluate(() => {
  const d = document.querySelector('#igoteca-mesa')?.shadowRoot.querySelector('.cena');
  return d && d.open && !d.classList.contains('saindo') ? d.innerText : '';
});
/** dir vazio = a própria Igoteca. */
const at = (page, dir) => new URL(page.url()).pathname === (dir ? `/${dir}/` : '/');
const codeOf = (url) => (new URL(url).searchParams.get('sala') || (/#\/sala\/([A-Z]+)/.exec(url) || [])[1] || '');

/** Todo mundo está no mesmo jogo, na mesma sala, e cada um vê os outros. */
async function together(dir, names) {
  await until(async () => names.every((n) => at(phones.get(n), dir)), `todos em ${dir || 'igoteca'}`);
  for (const n of names) {
    const page = phones.get(n);
    await until(async () => (await scene(page)) === '' && page.evaluate(() => !!window.Mesa), `${n}: a cena abre para a sala de ${dir}`, 25000);
  }
  const codes = new Set(names.map((n) => codeOf(phones.get(n).url())));
  assert.equal(codes.size, 1, `uma sala só em ${dir}: ${[...codes]}`);
  assert.match([...codes][0], /^[A-Z]{4}$/);
  if (dir === 'academia_boardgame') for (const n of names) await phones.get(n).evaluate(() => [...document.querySelectorAll('button')].find((b) => /^Placar$/i.test(b.innerText.trim())).click()); // a lista de nomes dele
  for (const n of names) {
    await until(async () => {
      const txt = (await phones.get(n).innerText('body')).toLowerCase();
      return names.every((x) => txt.includes(x.toLowerCase()));
    }, `${n} vê a mesa toda em ${dir}`);
  }
  return [...codes][0];
}

/** A aba "Mesa" é a mesma em todos os jogos, em qualquer momento. */
async function openTab(page) {
  await page.locator('.aba').click();
  await page.locator('.folha [data-faz="estante"], .folha a.botao').first().waitFor();
}
async function openShelf(page) {
  await openTab(page);
  await page.locator('.folha [data-faz="estante"]').click();
  await page.locator('.jogo').first().waitFor();
}

/** A folha de uma pessoa, na aba "Mesa": passar a organização, votar para tirar. */
async function openPerson(page, name) {
  await openTab(page);
  await page.locator('.folha button.pessoa', { hasText: name }).click();
  await page.locator('.folha #titulo', { hasText: name }).waitFor();
  await sleep(500); // o botão pode nascer embaixo do dedo: até 450 ms, no mesmo lugar, é toque duplo
}
const closeSheet = (page) => page.locator('.folha [data-faz="fecha"]').click();
/** O aviso da Mesa que está na tela agora. */
const notice = (page) => page.evaluate(() => {
  const l = document.querySelector('#igoteca-mesa')?.shadowRoot.querySelector('.lembrete');
  return l && !l.hidden ? l.innerText : '';
});

/** Roda o roteiro; se falhar, deixa uma foto e o endereço de cada celular. */
async function run(script) {
  try {
    await script();
    assert.deepEqual(errors, []);
    console.log('\nTudo certo.');
  } catch (e) {
    for (const [n] of all()) await shot(n, `erro-${n}`).catch(() => {});
    for (const [n, p] of all()) console.log(n, p.url(), JSON.stringify(await scene(p).catch(() => '?')).slice(0, 160));
    console.error(e, errors);
    process.exitCode = 1;
  } finally {
    await browser.close();
    server.close();
    await relay.close().catch(() => {});
    setTimeout(() => process.exit(), 500);
  }
}

export { ORIGIN, Q, REPOS, catalog, gameIds, roomGames, tour, cases, sleep, until, step, settled, phone, phones, all, shot, scene, at, codeOf, together, openTab, openShelf, openPerson, closeSheet, notice, run };
