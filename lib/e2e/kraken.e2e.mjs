// Ponta a ponta do Kraken: "celulares" (Chromium) contra um retransmissor local, com a aba "Mesa" da
// Igoteca de verdade. Uma partida de seis pessoas (mira, dica que não vale, aba fechada e reaberta,
// capitão que some), o Kraken acordando, uma partida de três que fica sem capitão e uma com todo mundo
// junto, que acaba num toque duplo. A dica é falada na mesa, então os capitães não digitam nem confirmam nada.
//
// Uso: node lib/e2e/kraken.e2e.mjs <pasta com os repositórios> [caminho do chrome]
import assert from 'node:assert/strict';
import { ORIGIN, Q, sleep, until, step, phone, phones, shot, run } from './mesa-util.mjs';

const URL_ = `${ORIGIN}/kraken/`;
const AWAY = `${Q}&away=4`;
const P = (n) => phones.get(n);
const has = (page, sel) => page.locator(sel).first().isVisible().catch(() => false);
const text = (page) => page.locator('#app').innerText();
const see = (page, sel, label) => until(() => has(page, sel), label || sel);
/** Toca num botão da partida: logo depois de mudar de fase, o jogo ignora toques. */
async function tap(page, sel) {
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
async function dig(name, i) {
  const p = P(name);
  await p.locator('.mar .ilha').nth(i).click();
  await tap(p, '[data-action="dig"]');
}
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

  step('a tripulação da vez cava');
  const d1 = await digger(diggers);
  const d2 = [];
  for (const n of diggers) if (n !== d1 && (await has(P(n), 'button.ilha'))) d2.push(n);
  assert.equal(d2.length, 1, 'os dois da tripulação cavam, os outros não');
  await fits(diggers.find((n) => n !== d1 && n !== d2[0]), '04-esperando');
  const mine = map.filter((x) => x.kind === team);
  await P(d2[0]).locator('.mar .ilha').nth(mine[0].i).click();
  await until(() => has(P(d1), '.miras'), 'a mira do colega aparece');
  await P(d1).locator('.mar .ilha').nth(mine[1].i).click();
  await fits(d1, '05-cavando');
  await dig(d1, mine[0].i);
  await everyone(names, async (p) => (await isles(p))[mine[0].i].open, 'a ilha abre para todos');
  await see(P(d1), '[data-action="stop"]', 'pode parar');
  await fits(d1, '06-achou');
  await fits(first, '06-achou-capitao');
  await fits(second, '06-achou-rival');

  step('uma aba fecha no meio e volta');
  await P(d2[0]).goto('about:blank');
  await P(d2[0]).goto(`${URL_}?${AWAY}`);
  await P(d2[0]).click('[data-action="resume"]');
  await see(P(d2[0]), 'button.ilha', 'voltou cavando');
  assert.ok((await isles(P(d2[0]))).filter((x) => !x.open).every((x) => x.kind === null));
  const desert = map.find((x) => x.kind === 'N');
  await dig(d2[0], desert.i);
  await until(async () => (await speaker(caps)) === second, 'ilha deserta passa a vez');

  step('a dica do rival não vale: ele perde a vez e o capitão abre uma ilha');
  await see(P(first), '[data-action="invalid"]', 'pode recusar');
  await tap(P(first), '[data-action="invalid"]');
  await see(P(first), '[data-action="skipMark"]', 'abre uma ilha');
  await P(first).locator('.mar .ilha').nth(mine[2].i).click();
  await fits(first, '07-abrir-ilha');
  await P(first).click('[data-action="mark"]');
  await everyone(names, async (p) => (await isles(p))[mine[2].i].open, 'a ilha aberta aparece');
  assert.equal(await speaker(caps), first, 'a vez volta');

  step('ampulheta');
  await tap(P(d1), '[data-action="sand"]');
  await everyone(names, (p) => has(p, '.areia.on'), 'a ampulheta vira para todos');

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

  step('alguém cava no Kraken');
  const last = await digger(diggers.filter((n) => n !== heir));
  const beast = map.find((x) => x.kind === 'K');
  await dig(last, beast.i);
  await everyone(names, (p) => has(p, '.final.acordou'), 'o Kraken acorda para todos');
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
  for (const x of chart.filter((c) => c.kind === us)) await dig(await digger(names), x.i);
  await everyone(names, (p) => has(p, '.vencedor'), 'vitória para todos ver');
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
  await joca.click('[data-action="gameMode"][data-mode="coop"]');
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
  await see(P(mate), 'button.ilha', 'cava');
  await dig(mate, ours[0].i);
  await see(P(mate), '[data-action="stop"]', 'pode parar');
  await tap(P(mate), '[data-action="stop"]');
  await see(P(guide), '[data-action="mark"], .dock button[disabled]', 'escolhe o tesouro que o rival leva');
  const theirs = chart2.find((x) => x.kind === 'B');
  await P(guide).locator('.mar .ilha').nth(theirs.i).click();
  await fits(guide, '14-junto-rival');
  await fits(mate, '14-junto-esperando');
  await P(guide).click('[data-action="mark"]');
  await everyone(pair, async (p) => (await isles(p))[theirs.i].open, 'o tesouro do rival aparece');
  await see(P(mate), 'button.ilha', 'cava de novo');
  await P(mate).setViewportSize({ width: 1280, height: 800 });
  await sleep(300);
  await shot(mate, '15-computador');
  assert.deepEqual(await layout(P(mate)), [], 'tela grande');
  await P(mate).setViewportSize(USUAL);
  for (const x of ours.slice(1, -1)) await dig(mate, x.i);
  assert.equal(mate, 'Joca');
  await joca.locator('.mar .ilha').nth(ours.at(-1).i).click();
  await sleep(750);
  const go = await joca.locator('[data-action="dig"]').boundingBox();
  const twice = [go.x + go.width / 2, go.y + go.height / 2];
  await joca.mouse.click(...twice);
  await see(joca, '.vencedor', 'vitória junto');
  assert.ok(await joca.evaluate(([x, y]) => !!document.elementFromPoint(x, y).closest('[data-action="start"], [data-action="lobby"]'), twice), 'o segundo toque cai num botão novo');
  await joca.mouse.click(...twice);
  await sleep(600);
  await everyone(pair, (p) => has(p, '.vencedor'), 'toque duplo não começa outra partida');
  assert.match(await text(P(mate)), /O tesouro é de vocês!/);
  await shot(mate, '16-junto-vitoria');
}

// Salas diferentes não se misturam: as três mesas jogam ao mesmo tempo.
await run(() => Promise.all([six(), three(), together()]));
