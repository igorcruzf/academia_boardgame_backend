// Ponta a ponta do Kraken: "celulares" (Chromium) contra um retransmissor local, com a aba "Mesa" da
// Igoteca de verdade. Uma partida de seis pessoas (marcas da tripulação, ilhas abrindo uma por uma, dica
// que não vale, aba fechada e reaberta, capitão que some), o Kraken acordando no meio da fila, uma partida
// de três que fica sem capitão e uma com todo mundo junto. A dica é falada na mesa, então os capitães não
// digitam nem confirmam nada.
//
// Uso: node lib/e2e/kraken.e2e.mjs <pasta com os repositórios> [caminho do chrome]
import assert from 'node:assert/strict';
import { ORIGIN, Q, sleep, until, step, phone, phones, shot, openTab, closeSheet, run } from './mesa-util.mjs';

const URL_ = `${ORIGIN}/kraken/`;
const AWAY = `${Q}&away=4`;
const P = (n) => phones.get(n);
const has = (page, sel) => page.locator(sel).first().isVisible().catch(() => false);
const text = (page) => page.locator('#app').innerText();
const see = (page, sel, label) => until(() => has(page, sel), label || sel);
/** Toca num botão da partida: logo depois de mudar de fase, o jogo ignora toques. */
async function tap(page, sel) {
  await see(page, sel);
  await sleep(750);
  await page.locator(sel).click();
}
const SMALL = { width: 360, height: 560 }; // celular pequeno, com a barra do navegador
const USUAL = { width: 390, height: 664 };
const FLAT = { width: 780, height: 340 };

/** Diz "Sim" às perguntas do próprio jogo. */
async function yes(page) {
  await page.addInitScript(() => {
    new MutationObserver((list) => {
      for (const m of list) for (const n of m.addedNodes) if (n.className === 'ask-dialog') setTimeout(() => n.querySelector('[value="yes"]').click(), 60);
    }).observe(document, { childList: true, subtree: true });
  });
}
async function join(name, code) {
  const page = await phone(name);
  await page.setViewportSize(USUAL);
  await yes(page);
  await page.goto(`${URL_}?${code ? `sala=${code}&` : ''}${AWAY}`);
  await page.fill('[data-draft="name"]', name);
  if (!code) await shot(name, '00-inicio');
  await page.click('form[data-form="home"] button[type="submit"]');
  await see(page, '.codigo, .mar', `${name} entrou`);
  return page;
}
const isles = (page) => page.$$eval('.mar .ilha', (els) => els.map((e, i) => ({
  i, word: e.querySelector('.pal').textContent, kind: e.dataset.k || null, open: e.classList.contains('aberta'), can: e.tagName === 'BUTTON',
})));

/** O que está errado no desenho desta tela: palavra cortada, coisa tapada pela aba, rolagem. */
const layout = (page) => page.evaluate(() => {
  const bad = [];
  const sea = document.querySelector('.mar');
  if (document.documentElement.scrollWidth > innerWidth) bad.push('rola para o lado');
  if (document.documentElement.scrollHeight > innerHeight + 1) {
    const low = [document.querySelector('#app'), document.querySelector('#toast'), ...document.querySelectorAll('#app *')].map((e) => [e.getBoundingClientRect().bottom, `${e.tagName}.${e.className.baseVal ?? e.className}`]).sort((x, y) => y[0] - x[0]);
    bad.push(`rola ${document.documentElement.scrollHeight - innerHeight}px (${low[0][1]} ${Math.round(low[0][0])}, ${low[1][1]} ${Math.round(low[1][0])})`);
  }
  const tab = document.querySelector('#igoteca-mesa').shadowRoot.querySelector('.aba').getBoundingClientRect();
  const hits = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
  const isles = [...sea.querySelectorAll('.ilha')];
  if (isles.length !== 25) bad.push(`${isles.length} ilhas`);
  for (const el of isles) {
    const word = el.querySelector('.pal');
    const range = document.createRange();
    range.selectNodeContents(word);
    const [w, r] = [range.getBoundingClientRect(), el.getBoundingClientRect()];
    if (w.width > r.width + 1 || w.height > r.height + 1) bad.push(`${word.textContent} não cabe (${Math.round(w.width)}x${Math.round(w.height)} em ${Math.round(r.width)}x${Math.round(r.height)})`);
    if (parseFloat(getComputedStyle(word).fontSize) < 10.5) bad.push(`${word.textContent} com letra de ${getComputedStyle(word).fontSize}`);
    if (hits(r, tab)) bad.push(`${word.textContent} embaixo da aba`);
    const s = el.querySelector('.selo')?.getBoundingClientRect();
    if (s && Math.min(s.right, w.right) - Math.max(s.left, w.left) > 4 && Math.min(s.bottom, w.bottom) - Math.max(s.top, w.top) > 5) bad.push(`selo em cima de ${word.textContent}`);
    if (s && hits(s, tab)) bad.push(`selo de ${word.textContent} embaixo da aba`);
    if (r.bottom > innerHeight || r.top < 0) bad.push(`${word.textContent} fora da tela`);
  }
  for (const b of document.querySelectorAll('#app button, #app input')) if (hits(b.getBoundingClientRect(), tab)) bad.push(`botão "${b.innerText || b.getAttribute('aria-label')}" embaixo da aba`);
  return bad;
});
async function fits(name, file, sizes = { em: USUAL, pequeno: SMALL, deitado: FLAT }) {
  const page = P(name);
  for (const [k, size] of Object.entries(sizes)) {
    await page.setViewportSize(size);
    await sleep(250);
    await shot(name, `${file}-${k}`);
    assert.deepEqual(await layout(page), [], `${file} ${k} (${name})`);
  }
  await page.setViewportSize(USUAL);
}

/** Quem está em cada papel agora, pela tela de cada um. */
async function roles(names) {
  const r = { caps: [], diggers: [] };
  for (const n of names) {
    if (await has(P(n), '[data-action="mapShow"], [data-action="mapHide"]')) r.caps.push(n);
    else r.diggers.push(n);
  }
  return r;
}
/** O capitão da vez: o celular dele avisa que é hora de falar a dica. */
async function speaker(names) {
  let who;
  await until(async () => {
    for (const n of names) if (/Sua vez de falar/.test(await text(P(n)))) who = n;
    return !!who;
  }, 'capitão da vez');
  return who;
}
async function openMap(name) {
  const p = P(name);
  if (await has(p, '[data-action="mapShow"]')) await tap(p, '[data-action="mapShow"]');
  await see(p, '.mapa', `mapa de ${name}`);
  return isles(p);
}
async function digger(names) {
  let who;
  await until(async () => {
    for (const n of names) if (await has(P(n), 'button.ilha')) who = n;
    return !!who;
  }, 'alguém pode cavar');
  return who;
}
const touch = (name, i) => P(name).locator('.mar .ilha').nth(i).click();
/** As ilhas marcadas, na ordem em que vão abrir, como este celular mostra. */
const marks = (page) => page.$$eval('.mar .ilha', (els) => els.map((e, i) => [Number(e.classList.contains('aberta') ? 0 : e.querySelector('.selo')?.textContent), i]).filter(([n]) => n).sort((a, b) => a[0] - b[0]).map(([, i]) => i));
/** Toca nesta ilha assim que a marca de outra pessoa aparece nela: queria a mesma e chegou junto. */
const chime = (name, i) => P(name).evaluate((k) => new Promise((done) => {
  const look = () => {
    const isle = document.querySelectorAll('.mar .ilha')[k];
    if (!isle.querySelector('.selo')) return setTimeout(look, 10);
    isle.click();
    done();
  };
  look();
}), i);
/** Marca as ilhas e cava em todas. */
async function dig(name, ...list) {
  for (const i of list) await touch(name, i);
  assert.deepEqual(await marks(P(name)), list, `${name} marcou`);
  await tap(P(name), '[data-action="dig"]');
}
/** Anota, neste celular, cada momento da abertura: o que a tábua diz, quantas abriram e o placar. */
const film = (page) => page.evaluate(() => {
  const app = document.getElementById('app');
  window.__film = [];
  new MutationObserver(() => {
    const sea = app.querySelector('.mar.abrindo');
    if (!sea) return;
    const now = [app.querySelector('.agora').textContent, sea.querySelectorAll('.alvo.aberta').length, [...app.querySelectorAll('.lado > b')].map((b) => Number(b.textContent))];
    if (JSON.stringify(window.__film.at(-1)) !== JSON.stringify(now)) window.__film.push(now);
  }).observe(app, { childList: true });
});
const filmed = (page) => page.evaluate(() => window.__film);
/** Espera a tábua deste celular dizer isto enquanto as ilhas abrem. */
const opening = (page, title) => until(async () => (await has(page, '.mar.abrindo')) && (await page.locator('.agora').innerText()) === title, `abrindo: ${title}`);
const everyone = (names, fn, label) => until(async () => { for (const n of names) if (!(await fn(P(n)))) return false; return true; }, label);

/** Duas tripulações de três, duas partidas inteiras. */
async function six() {
  const names = ['Ana', 'Bruno', 'Carla', 'Davi', 'Edu', 'Fabi'];
  const ana = await join('Ana');
  const code = new URL(ana.url()).searchParams.get('sala');
  for (const n of names.slice(1)) await join(n, code);
  await everyone(names, async (p) => names.every((n) => p.innerText('.tripulacoes').then((t) => t.includes(n))), 'todos se veem');
  await until(async () => (await ana.locator('.tripulacao li').count()) === 6, 'seis na sala');
  await shot('Ana', '01-espera');
  await shot('Bruno', '01-espera-convidado');
  await P('Carla').setViewportSize({ width: 390, height: 1400 });
  await shot('Carla', '01-espera-inteira');
  await P('Carla').setViewportSize(USUAL);
  assert.equal(await P('Carla').locator('.btn-crew').count(), 2, 'pedir o mapa ou mudar de tripulação');
  await P('Carla').click('[data-action="captain"]');
  await until(async () => /mapa/.test(await ana.locator('.tripulacao li', { hasText: 'Carla' }).innerText()), 'Carla fica com o mapa');
  await ana.click('[data-action="deck"][data-id="doces"]');
  await until(async () => /Doces/i.test(await text(P('Bruno'))), 'tema escolhido');

  step('começa: só os capitães veem o mapa');
  await ana.click('[data-action="start"]');
  await everyone(names, (p) => has(p, '.mar'), 'o mar aparece');
  const { caps, diggers } = await roles(names);
  assert.equal(caps.length, 2, 'dois capitães');
  const first = await speaker(caps);
  const second = caps.find((n) => n !== first);
  for (const n of names) assert.ok((await isles(P(n))).every((x) => x.kind === null), `${n}: nada do mapa antes de abrir`);
  await fits(first, '02-capitao-antes');
  const map = await openMap(first);
  const count = (k) => map.filter((x) => x.kind === k).length;
  const team = count('A') === 9 ? 'A' : 'B';
  assert.deepEqual([count(team), count(team === 'A' ? 'B' : 'A'), count('N'), count('K')], [9, 8, 7, 1]);
  await fits(first, '03-capitao-mapa');
  assert.equal(await P(first).locator('#app input').count(), 0, 'a dica é falada: nada para digitar');

  step('a tripulação da vez marca as ilhas');
  const d1 = await digger(diggers);
  const d2 = [];
  for (const n of diggers) if (n !== d1 && (await has(P(n), 'button.ilha'))) d2.push(n);
  assert.equal(d2.length, 1, 'os dois da tripulação cavam, os outros não');
  const [mate] = d2;
  const [rival] = diggers.filter((n) => n !== d1 && n !== mate);
  const foe = team === 'A' ? 'B' : 'A';
  const mine = map.filter((x) => x.kind === team);
  const theirs = map.filter((x) => x.kind === foe);
  const deserts = map.filter((x) => x.kind === 'N');
  await fits(rival, '04-esperando');
  await fits(d1, '04-antes-de-marcar');
  assert.ok(await P(d1).locator('.dock .btn-go').isDisabled(), 'sem marca, não dá para cavar');
  await Promise.all([chime(d1, deserts[0].i), touch(mate, deserts[0].i)]);
  await sleep(750);
  for (const n of [d1, mate]) assert.deepEqual(await marks(P(n)), [deserts[0].i], 'os dois queriam a mesma ilha: a marca fica');
  await P(d1).locator('.mar .ilha').nth(mine[0].i).dblclick();
  await touch(d1, theirs[0].i);
  await touch(d1, deserts[0].i); // agora de propósito: tira a do colega
  await until(async () => (await marks(P(mate))).join() === `${mine[0].i},${theirs[0].i}`, 'toque duplo não desfaz; tirar vale para os dois');
  await sleep(750);
  await touch(mate, deserts[0].i);
  const row = [mine[0].i, theirs[0].i, deserts[0].i];
  await everyone(names, async (p) => (await marks(p)).join() === row.join(), 'todos veem as marcas, na ordem');
  await touch(mate, mine[1].i);
  await until(async () => (await marks(P(d1))).length === 4, 'mais uma');
  await P(d1).click('[data-action="dig"]');
  await until(async () => /As marcas mudaram/.test(await P(d1).locator('#toast.show').innerText()), 'mudaram a fila na hora de cavar: avisa');
  await sleep(500);
  await touch(mate, mine[1].i);
  await everyone(names, async (p) => (await marks(p)).join() === row.join(), 'voltou para três');
  await fits(d1, '05-marcando');
  await fits(first, '05-marcando-capitao');
  await fits(rival, '05-marcando-rival');

  step('as ilhas abrem uma por uma, com acerto e erro, para todo mundo');
  const crowd = [d1, first, second, rival]; // o colega fecha a aba no meio
  const sizes = { [d1]: USUAL, [first]: SMALL, [second]: FLAT, [rival]: SMALL };
  for (const n of crowd) {
    await P(n).setViewportSize(sizes[n]);
    await film(P(n));
  }
  const score = (a, b) => (team === 'A' ? [a, b] : [b, a]);
  await tap(P(d1), '[data-action="dig"]');
  await P(mate).goto('about:blank');
  const looks = async (title, file) => Promise.all(crowd.map(async (n) => {
    await opening(P(n), title);
    await shot(n, `${file}-${n === first ? 'capitao' : n === second ? 'capitao-rival' : n === rival ? 'rival' : 'quem-cavou'}`);
    assert.deepEqual(await layout(P(n)), [], `${file} (${n})`);
    assert.equal(await P(n).locator('button.ilha, .dock .btn').count(), 0, `${n}: ninguém age enquanto abre`);
  }));
  await looks('Cavando…', '06-cavando');
  await looks('Acertou!', '06-acertou');
  await looks('Errou!', '06-errou');
  await P(mate).goto(`${URL_}?${AWAY}`);
  await P(mate).click('[data-action="resume"]');
  await see(P(mate), '.mar', 'o colega voltou');
  assert.deepEqual([await has(P(mate), '.mar.abrindo'), (await isles(P(mate))).filter((x) => x.open).length], [false, 3], 'quem reabre o jogo vê direto o resultado');
  await everyone(crowd, async (p) => !(await has(p, '.mar.abrindo')), 'terminou de abrir');
  for (const n of crowd) {
    assert.deepEqual(await filmed(P(n)), [
      ['Cavando…', 0, score(9, 8)], ['Acertou!', 1, score(8, 8)], ['Errou!', 2, score(8, 7)], ['Errou!', 3, score(8, 7)],
    ], `o que ${n} viu`);
    await P(n).setViewportSize(USUAL);
  }
  await everyone(names, async (p) => /acertou 1 de 3\./.test(await text(p)), 'o resumo fica na tábua');
  await everyone(names, async (p) => (await p.locator('.aberta .selo.certo').count()) === 1 && (await p.locator('.aberta .selo.errado').count()) === 2, 'e o acerto e os erros, nas ilhas');
  assert.ok((await isles(P(mate))).filter((x) => !x.open).every((x) => x.kind === null));
  assert.equal(await speaker(caps), second, 'depois de cavar, a vez passa');
  await fits(d1, '07-resultado');
  await fits(first, '07-resultado-capitao');
  await fits(second, '07-resultado-rival');

  step('a dica do rival não vale: ele perde a vez e o capitão abre uma ilha');
  await see(P(first), '[data-action="invalid"]', 'pode recusar');
  await touch(rival, theirs[1].i);
  await until(async () => (await marks(P(first))).length === 1, 'já tinham marcado uma');
  await tap(P(first), '[data-action="invalid"]');
  await see(P(first), '[data-action="skipMark"]', 'abre uma ilha');
  await everyone(names, async (p) => !(await marks(p)).length, 'a marca some');
  await touch(first, mine[2].i);
  await fits(first, '08-abrir-ilha');
  await P(first).click('[data-action="mark"]');
  await everyone(names, async (p) => (await isles(p))[mine[2].i].open, 'a ilha aberta aparece');
  assert.equal(await speaker(caps), first, 'a vez volta');

  step('ampulheta');
  await tap(P(d1), '[data-action="sand"]');
  await everyone(names, (p) => has(p, '.areia.on'), 'a ampulheta vira para todos');
  const sand = async (p) => Number((await p.locator('[data-sand]').innerText()).replace(':', '')); // 1:00 = 100, 0:57 = 57
  await everyone(names, async (p) => (await sand(p)) <= 56, 'a areia corre');
  await shot(d1, '08-ampulheta');
  await tap(P(first), '[data-action="sand"]');
  await everyone(names, async (p) => (await sand(p)) >= 58, 'tocar de novo volta para 1 minuto em todos');

  step('o capitão some: alguém assume o mapa');
  const gone = P(first);
  await gone.goto('about:blank');
  await until(async () => { for (const n of diggers) if (await has(P(n), '[data-action="helm"]')) return true; return false; }, 'assumir o mapa', 30000);
  let heir;
  for (const n of diggers) if (!heir && (await has(P(n), '[data-action="helm"]'))) heir = n;
  await shot(heir, '09-assumir');
  await P(heir).click('[data-action="helm"]');
  await see(P(heir), '[data-action="mapShow"]', 'virou capitão');
  await gone.goto(`${URL_}?${AWAY}`);
  await gone.click('[data-action="resume"]');
  await until(async () => /já viu o mapa/.test(await text(gone)), 'o antigo capitão só assiste');
  assert.ok((await isles(gone)).filter((x) => !x.open).every((x) => x.kind === null));

  step('o Kraken acorda no meio da fila: o resto nem abre');
  const last = await digger(diggers.filter((n) => n !== heir));
  const beast = map.find((x) => x.kind === 'K');
  const watcher = last === 'Ana' ? names.find((n) => n !== last) : 'Ana'; // olha a aba "Mesa" enquanto as ilhas abrem
  const sheet = async () => (await P(watcher).locator('.folha').innerText()).match(/capitão|Encerrar a partida/g) || [];
  await openTab(P(watcher));
  const before = await sheet();
  assert.equal(before.filter((x) => x === 'capitão').length, 2);
  assert.equal(before.length, watcher === 'Ana' ? 3 : 2, 'quem organiza pode encerrar');
  await dig(last, mine[3].i, beast.i, mine[4].i);
  await opening(P(last), 'Acertou!');
  assert.equal(await P(last).locator('.fila .selo').count(), 3, 'a fila não entrega que vai acabar antes');
  assert.deepEqual(await sheet(), before, 'nem a aba "Mesa"');
  await closeSheet(P(watcher));
  await opening(P(last), 'O Kraken!');
  await shot(last, '10-kraken-abriu');
  assert.deepEqual(await layout(P(last)), [], '10-kraken-abriu');
  assert.equal(await P(last).evaluate(() => document.documentElement.dataset.awake), '1', 'o mar escurece');
  await everyone(names, (p) => has(p, '.final.acordou'), 'o Kraken acorda para todos');
  assert.equal((await isles(P(last)))[mine[4].i].open, false, 'a terceira ficou fechada');
  await sleep(1200);
  await shot(last, '10-kraken');
  await P(last).locator('.mar').scrollIntoViewIfNeeded();
  for (const n of names) assert.ok((await isles(P(n))).every((x) => x.kind), `${n} vê o mapa inteiro no fim`);
  await P(last).setViewportSize({ width: 390, height: 1500 });
  await shot(last, '10-kraken-inteiro');
  await P(last).setViewportSize(USUAL);

  step('outra partida: o outro lado começa, os capitães mudam e alguém vence');
  await ana.click('[data-action="start"]');
  await everyone(names, (p) => has(p, '.placar'), 'segunda partida');
  const again = await roles(names);
  assert.equal(again.caps.length, 2);
  assert.ok(!again.caps.includes(second), 'quem já foi capitão descansa');
  const cap = await speaker(again.caps);
  const chart = await openMap(cap);
  const us = chart.filter((x) => x.kind === 'A').length === 9 ? 'A' : 'B';
  assert.notEqual(us, team, 'quem começa alterna');
  const lucky = await digger(names);
  await P(lucky).setViewportSize(SMALL);
  await dig(lucky, ...chart.filter((c) => c.kind === us).map((x) => x.i));
  await opening(P(lucky), 'Acertou!');
  await shot(lucky, '11-fila-de-nove');
  assert.deepEqual(await layout(P(lucky)), [], 'nove marcas numa tela pequena');
  await everyone(names, (p) => has(p, '.vencedor'), 'vitória para todos ver');
  await P(lucky).setViewportSize(USUAL);
  await shot('Ana', '11-vitoria');
  await P('Ana').setViewportSize({ width: 1280, height: 800 });
  await sleep(300);
  await shot('Ana', '11-vitoria-computador');
  await P('Ana').setViewportSize(USUAL);
}

async function three() {
  step('três pessoas: quem não é capitão cava pelas duas tripulações');
  const trio = ['Gabi', 'Hugo', 'Iara'];
  const gabi = await join('Gabi');
  const code3 = new URL(gabi.url()).searchParams.get('sala');
  await join('Hugo', code3);
  assert.ok(await gabi.locator('.dock [data-action="start"]').isDisabled(), 'com duas pessoas, dois times não começa');
  await join('Iara', code3);
  await until(async () => (await gabi.locator('.tripulacao li').count()) === 3, 'três na sala');
  await gabi.click('[data-action="start"]');
  await everyone(trio, (p) => has(p, '.placar'), 'partida de três');
  const r3 = await roles(trio);
  assert.equal(r3.caps.length, 2);
  assert.equal(r3.diggers.length, 1);
  let turnOf;
  for (let turn = 0; turn < 2; turn++) {
    const c = await speaker(r3.caps);
    turnOf = r3.caps.find((n) => n !== c); // a vez de quem vem depois
    const m = await openMap(c);
    const who = await digger(trio);
    assert.equal(who, r3.diggers[0], 'a mesma pessoa cava nas duas vezes');
    if (turn) await fits(who, '12-tres');
    await dig(who, m.find((x) => x.kind === 'N' && !x.open).i);
  }

  step('três pessoas: o capitão que ia abrir uma ilha vai embora, e a partida não trava');
  const [who] = r3.diggers;
  const judge = r3.caps.find((n) => n !== turnOf);
  await tap(P(judge), '[data-action="invalid"]');
  await until(async () => (await text(P(who))).includes(`Esperando ${judge}`), 'esperam o capitão');
  await P(judge).goto('about:blank');
  await see(P(who), '[data-action="skipMark"]', 'dá para seguir sem ele');
  await fits(who, '12-tres-sem-capitao');
  await tap(P(who), '[data-action="skipMark"]');
  await see(P(who), '.dock button[disabled]', 'cava de novo');
  const left = trio.filter((n) => n !== judge);
  let host;
  await until(async () => { for (const n of left) if (await has(P(n), '[data-action="finish"]')) host = n; return !!host; }, 'quem organiza pode encerrar');
  await everyone(left, async (p) => /não tem quem assuma o mapa/.test(await text(p)), 'todos sabem por que parou');
  await fits(host, '12-tres-encerrar');
  await fits(who, '12-tres-parada');
  await tap(P(host), '[data-action="finish"]');
  await everyone(left, (p) => has(p, '.final'), 'a partida acaba');
}

async function together() {
  step('todo mundo junto: uma pessoa com o mapa contra o rival de mentira');
  const pair = ['Joca', 'Kika'];
  const joca = await join('Joca');
  await join('Kika', new URL(joca.url()).searchParams.get('sala'));
  await until(async () => (await joca.locator('.tripulacao li').count()) === 2, 'duas na sala');
  await joca.click('[data-action="setMode"][data-mode="coop"]');
  await see(joca, '.tripulacoes.uma', 'todo mundo num navio só');
  await tap(P('Kika'), '[data-action="captain"]'); // quem organiza é quem cava
  await until(async () => /mapa/.test(await joca.locator('.tripulacao li', { hasText: 'Kika' }).innerText()), 'Kika fica com o mapa');
  await shot('Joca', '13-junto-espera');
  await joca.click('[data-action="start"]');
  const guide = await speaker(pair);
  const mate = pair.find((n) => n !== guide);
  const chart2 = await openMap(guide);
  const ours = chart2.filter((x) => x.kind === 'A');
  assert.equal(ours.length, 9);
  const theirs = chart2.filter((x) => x.kind === 'B');
  /** Depois de cada cavada, o capitão entrega um tesouro ao rival. */
  const give = async (i) => {
    await see(P(guide), '.dock button[disabled]', 'escolhe o tesouro que o rival leva');
    await touch(guide, i);
  };
  await see(P(mate), 'button.ilha', 'cava');
  await dig(mate, ours[0].i);
  await give(theirs[0].i);
  await fits(guide, '14-junto-rival');
  await fits(mate, '14-junto-esperando');
  await P(guide).click('[data-action="mark"]');
  await everyone(pair, async (p) => (await isles(p))[theirs[0].i].open, 'o tesouro do rival aparece');
  await see(P(mate), 'button.ilha', 'cava de novo');
  await P(mate).setViewportSize({ width: 1280, height: 800 });
  await sleep(300);
  await shot(mate, '15-computador');
  assert.deepEqual(await layout(P(mate)), [], 'tela grande');
  await P(mate).setViewportSize(USUAL);
  await dig(mate, ...ours.slice(1, 4).map((x) => x.i));
  await give(theirs[1].i);
  await tap(P(guide), '[data-action="mark"]');
  await see(P(mate), 'button.ilha', 'cava de novo');
  assert.equal(mate, 'Joca');
  await dig(mate, ...ours.slice(4).map((x) => x.i));
  // o toque que chega junto com o fim da partida: quem dá é a própria página, porque o teste chegaria atrasado
  await joca.evaluate(() => new Promise((done) => {
    const look = () => {
      if (!document.querySelector('.vencedor')) return setTimeout(look, 10);
      document.querySelector('[data-action="start"]').click();
      done();
    };
    look();
  }));
  await sleep(600);
  await everyone(pair, (p) => has(p, '.vencedor'), 'toque de antes não começa outra partida');
  assert.match(await text(P(mate)), /O tesouro é de vocês!/);
  await shot(mate, '16-junto-vitoria');
}

// Salas diferentes não se misturam: as três mesas jogam ao mesmo tempo.
await run(() => Promise.all([six(), three(), together()]));
