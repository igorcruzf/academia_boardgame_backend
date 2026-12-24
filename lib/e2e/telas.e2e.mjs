// As telas de cada jogo cabem? Cinco pessoas jogam uma partida ao acaso, e cada tela nova é medida em quatro
// tamanhos: celular em pé, celular pequeno, celular deitado e computador. No fim, quem organiza encerra a partida
// pela aba "Mesa", e a tela do fim é medida também.
//
//   node lib/e2e/telas.e2e.mjs <pasta com todos os repositórios> [caminho do chrome] [lista]
//
// A lista é separada por vírgula. `ponteiro` mede tudo do jogo; `ponteiro:coop`, só um jeito de jogar (o data-mode do
// botão); `ponteiro:solo`, só a página de um celular só. Sem lista, mede todos os jogos.
//
// Durante a partida (html[data-screen="game"]) a página não rola, a peça cabe no palco, as partes não se cobrem e
// texto e botões estão à vista. Em toda tela: a aba "Mesa" não cobre botão nem texto, nada passa dos lados, nenhum
// texto fica cortado ou miúdo e todo botão tem altura para o dedo. Fotos em test-results/telas/<jogo>/.
import fs from 'node:fs';
import path from 'node:path';
import { ORIGIN, Q, REPOS, phone, phones, codeOf, openTab, run, sleep, step, until, gameIds } from './mesa-util.mjs';

const SIZES = { em: [390, 664], pequeno: [360, 560], deitado: [780, 340], computador: [1280, 800] };
const NAMES = ['Ana', 'Bruno', 'Carla', 'Davi', 'Edu'];
const PLAY_MS = 40000; // no máximo; para antes quando faz tempo que não aparece tela nova
const QUIET_MS = 11000;
const MIN_FONT = 11;
// O que a partida ao acaso não toca: tiraria alguém da sala, voltaria para a espera ou mudaria as opções.
const NEVER = ['leave', 'share', 'reload', 'finish', 'lobby', 'restart', 'skipTurn', 'setMode', 'mode', 'team', 'shuffleTeams'];
const NEVER_SOLO = [...NEVER, 'setup', 'home', 'remove', 'up'];
const WORDS = ['girafa', 'panela', 'jangada', 'sino', 'bicicleta'];
const wanted = process.argv[4] ? process.argv[4].split(',') : gameIds;

const measure = (page) => page.evaluate((minFont) => {
  const app = document.getElementById('app');
  const css = (e) => getComputedStyle(e);
  const box = (e) => e.getBoundingClientRect();
  const seen = (e) => box(e).width > 1 && box(e).height > 1 && css(e).visibility !== 'hidden' && css(e).opacity !== '0';
  const short = (text) => text.trim().replace(/\s+/g, ' ').slice(0, 34);
  const name = (e) => short(e.innerText || e.getAttribute('aria-label') || e.placeholder || String(e.className));
  const page = document.documentElement;
  const live = page.dataset.screen === 'game';
  const everything = [...app.querySelectorAll('*')];
  // o que cobre a tela inteira (uma placa, por exemplo): o resto está embaixo dele
  const full = everything.filter((e) => css(e).position === 'fixed' && seen(e) && box(e).width >= innerWidth - 2 && box(e).height >= innerHeight - 2 && css(e).pointerEvents !== 'none').pop();
  const scope = full || app;
  const touch = everything.filter((e) => scope.contains(e) && e.matches('button, input, a, summary, textarea, select') && seen(e));
  const tab = document.querySelector('#igoteca-mesa')?.shadowRoot.querySelector('.aba');
  const t = tab && box(tab);
  const out = (r) => r.top < -1 || r.left < -1 || r.bottom > innerHeight + 1 || r.right > innerWidth + 1;
  /** Quantos px, na largura, a aba "Mesa" cobre deste retângulo. */
  const under = (r) => (t && t.width && Math.min(r.bottom, t.bottom) - Math.max(r.top, t.top) > 1 ? Math.round(Math.min(r.right, t.right) - Math.max(r.left, t.left)) : 0);
  const bad = [];

  if (page.scrollWidth > innerWidth + 1) bad.push(`passa ${page.scrollWidth - innerWidth} px dos lados`);
  for (const e of touch) {
    if (under(box(e)) > 1) bad.push(`a aba cobre ${under(box(e))} px de "${name(e)}"`);
    if (e.matches('button') && Math.min(e.offsetHeight, e.offsetWidth) < 40) bad.push(`"${name(e)}" tem ${e.offsetWidth} x ${e.offsetHeight} px`);
    if (live && out(box(e))) bad.push(`"${name(e)}" fica fora da tela`);
  }

  const texts = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const node = texts.currentNode;
    const e = node.parentElement;
    if (!node.data.trim() || !seen(e)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    let lines = [...range.getClientRects()];
    const picture = e.closest('svg'); // letra de um desenho que a moldura corta de propósito não conta
    if (picture) lines = lines.filter((r) => { const f = box(picture); return r.left >= f.left - 1 && r.right <= f.right + 1 && r.top >= f.top - 1 && r.bottom <= f.bottom + 1; });
    if (!lines.length) continue;
    const covered = Math.max(...lines.map(under));
    if (covered > 2) bad.push(`a aba cobre ${covered} px do texto "${short(node.data)}"`);
    if (live && lines.some(out)) bad.push(`o texto "${short(node.data)}" fica fora da tela`);
    if (parseFloat(css(e).fontSize) < minFont) bad.push(`o texto "${short(node.data)}" tem letra de ${css(e).fontSize}`);
    if (css(e).overflowX !== 'visible' && e.scrollWidth > e.clientWidth + 2) bad.push(`o texto "${short(node.data)}" está cortado`);
  }

  if (live) {
    if (page.scrollHeight > innerHeight + 1) bad.push(`a página rola ${page.scrollHeight - innerHeight} px`);
    for (const e of everything) {
      const o = css(e).overflowY;
      if ((o === 'auto' || o === 'scroll') && e.scrollHeight > e.clientHeight + 1) bad.push(`${e.className || e.tagName} rola ${e.scrollHeight - e.clientHeight} px por dentro`);
    }
    const parts = [...app.children].filter((e) => seen(e) && css(e).position !== 'fixed');
    for (const [i, a] of parts.entries()) {
      if (a.scrollWidth > a.clientWidth + 1) bad.push(`.${a.classList[0]} passa ${a.scrollWidth - a.clientWidth} px dos lados`);
      if (!a.matches('.palco') && a.scrollHeight > a.clientHeight + 2) bad.push(`.${a.classList[0]} passa ${a.scrollHeight - a.clientHeight} px por baixo`);
      for (const b of parts.slice(i + 1)) {
        const [r, s] = [box(a), box(b)];
        if (Math.min(r.right, s.right) - Math.max(r.left, s.left) > 1 && Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top) > 1) bad.push(`.${b.classList[0]} por cima de .${a.classList[0]}`);
      }
    }
  }
  return [...new Set(bad)];
}, MIN_FONT);

/** O que muda de uma tela para outra: a fase e o que dá para tocar nela. */
const face = (page) => page.evaluate(() => {
  const app = document.getElementById('app');
  const acts = [...new Set([...app.querySelectorAll('[data-action], form')].map((e) => e.dataset.action || `form:${e.dataset.form}`))].sort();
  const title = app.querySelector('.painel h2, h2, h1, .kicker, .lead');
  const { phase, screen } = document.documentElement.dataset;
  return { phase: phase || '', screen, acts: acts.join(','), title: (title ? title.innerText : '').replace(/\s+/g, ' ').slice(0, 44) };
});

/** Uma pessoa sem paciência: preenche o que houver e toca num botão, quase sempre no principal. */
const playOnce = (page, never = NEVER) => page.evaluate(({ skip, words }) => {
  const any = (list) => list[Math.floor(Math.random() * list.length)];
  for (const i of document.querySelectorAll('#app input:not([type="checkbox"]):not([type="radio"]):not([type="range"])')) {
    if (i.value || i.disabled) continue;
    i.value = i.inputMode === 'numeric' ? String(1 + Math.floor(Math.random() * 9)) : any(words);
    i.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const fromMesa = (b) => Object.keys(b.dataset).some((k) => k.startsWith('mesa')); // "Trocar de jogo" abre a estante por cima
  const buttons = [...document.querySelectorAll('#app button')].filter((b) => !b.disabled && b.offsetWidth > 1 && !fromMesa(b) && !skip.includes(b.dataset.action));
  const spots = [...document.querySelectorAll('#app svg [data-action]')]; // um tabuleiro desenhado, com as casas de tocar
  if (spots.length && Math.random() < 0.35) return any(spots).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  const main = buttons.filter((b) => b.matches('.btn-go'));
  const b = main.length && Math.random() < 0.6 ? any(main) : any(buttons);
  if (b) b.click();
}, { skip: never, words: WORDS });

const problems = [];

/** Guarda e mede as telas de um jogo (ou de um dos jeitos de jogar). */
function album(label) {
  const folder = `test-results/telas/${label.replace(':', '-')}`;
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  const seen = new Set();
  const phases = new Set();
  let failed = 0;
  return {
    seen,
    async look(page) {
      const f = await face(page);
      const key = `${f.screen}|${f.phase}|${f.acts}`;
      if (seen.has(key) || seen.size > 40) return;
      seen.add(key);
      phases.add(f.phase || f.screen);
      const n = String(seen.size).padStart(2, '0');
      for (const [size, [width, height]] of Object.entries(SIZES)) {
        await page.setViewportSize({ width, height });
        await sleep(90);
        const now = await face(page);
        if (now.phase !== f.phase || now.screen !== f.screen) continue; // outra pessoa fez a partida andar
        const bad = await measure(page);
        await page.screenshot({ path: `${folder}/${n}-${size}.png` });
        if (!bad.length) continue;
        failed += 1;
        problems.push(`${label} ${n} ${f.phase || f.screen} "${f.title}" ${size} (${width} x ${height}): ${bad.join('; ')}`);
      }
      await page.setViewportSize({ width: 390, height: 664 });
    },
    close() {
      step(`${label}: ${seen.size} telas (${[...phases].join(', ')}), ${failed ? `${failed} medidas com problema` : 'todas cabem'}`);
    },
  };
}

async function newPhone(name) {
  const page = await phone(name);
  await page.setViewportSize({ width: 390, height: 664 });
  // Responde "sim" às perguntas da página, como quem tem certeza.
  await page.addInitScript(() => new MutationObserver((list) => {
    for (const m of list) for (const x of m.addedNodes) if (x.className === 'ask-dialog') setTimeout(() => x.querySelector('[value="yes"]')?.click(), 60);
  }).observe(document, { childList: true, subtree: true }));
  return page;
}

async function closePhones() {
  for (const page of phones.values()) await page.context().close();
  phones.clear();
}

/** Mede uma partida em sala. Devolve os outros jeitos de jogar que a espera oferece. */
async function measureRoom(id, mode) {
  const { seen, look, close } = album(mode ? `${id}:${mode}` : id);
  let code = '';
  async function enter(name) {
    const page = await newPhone(name);
    await page.goto(`${ORIGIN}/${id}/?${code ? `sala=${code}&` : ''}${Q}`);
    await page.locator('[data-draft="name"]').waitFor();
    await look(page);
    await page.fill('[data-draft="name"]', name);
    await page.click('form[data-form="home"] button[type="submit"]');
    await until(() => page.locator('#app [data-action="share"]').first().isVisible(), `${name} na sala`);
  }
  await enter('Ana');
  const ana = phones.get('Ana');
  code = codeOf(ana.url());
  await Promise.all(NAMES.slice(1).map(enter));
  const start = ana.locator('[data-action="start"]:not([disabled])').first();
  await until(async () => (await start.count()) > 0, 'dá para começar');
  if (mode) {
    await sleep(800);
    await ana.click(`[data-action="setMode"][data-mode="${mode}"]`);
    await sleep(600);
  }
  const others = await ana.locator('[data-action="setMode"][aria-checked="false"]').evaluateAll((list) => list.map((e) => e.dataset.mode));
  for (const n of NAMES) await look(phones.get(n));
  await start.click();

  const end = Date.now() + PLAY_MS;
  let news = Date.now();
  while (Date.now() < end && Date.now() - news < QUIET_MS) {
    const before = seen.size;
    for (const n of NAMES) await look(phones.get(n));
    if (seen.size > before) news = Date.now();
    for (const n of [...NAMES].sort(() => Math.random() - 0.5).slice(0, 3)) await playOnce(phones.get(n));
    await sleep(260);
  }

  if ((await face(ana)).screen !== 'game') await start.click({ timeout: 3000 }).catch(() => {}); // acabou sozinha: outra, para encerrar no meio
  await until(async () => (await face(ana)).screen === 'game', `${id}: a partida está rolando`, 6000).catch(() => {});
  if ((await face(ana)).screen === 'game') {
    await openTab(ana);
    await ana.locator('[data-faz="opcao"]', { hasText: 'Encerrar a partida' }).click({ timeout: 4000 });
    await until(async () => (await Promise.all(NAMES.map((n) => face(phones.get(n))))).every((f) => f.screen !== 'game'), `${id}: a partida encerra para todo mundo`, 15000);
    await sleep(300);
    for (const n of NAMES) await look(phones.get(n));
  }
  await closePhones();
  close();
  return others;
}

/** Mede a página de um celular só (um-celular.html). */
async function measureSolo(id) {
  const { seen, look, close } = album(`${id}:solo`);
  const page = await newPhone('Ana');
  await page.goto(`${ORIGIN}/${id}/um-celular.html`);
  await look(page);
  const field = page.locator('form[data-form="add"] input');
  if (await field.count()) for (const n of NAMES) {
    await field.fill(n);
    await field.press('Enter');
  }
  await look(page);
  await page.click('[data-action="start"]');
  const end = Date.now() + PLAY_MS;
  let news = Date.now();
  while (Date.now() < end && Date.now() - news < QUIET_MS) {
    const before = seen.size;
    await look(page);
    if (seen.size > before) news = Date.now();
    await playOnce(page, NEVER_SOLO);
    await sleep(120);
  }
  await closePhones();
  close();
}

await run(async () => {
  for (const item of wanted) {
    const [id, mode] = item.split(':');
    if (mode === 'solo') await measureSolo(id);
    else if (mode) await measureRoom(id, mode);
    else {
      for (const other of await measureRoom(id)) await measureRoom(id, other);
      if (fs.existsSync(path.join(REPOS, id, 'um-celular.html'))) await measureSolo(id);
    }
  }
  for (const p of problems) console.log(`  ✗ ${p}`);
  if (problems.length) throw new Error(`${problems.length} medidas com problema`);
});
