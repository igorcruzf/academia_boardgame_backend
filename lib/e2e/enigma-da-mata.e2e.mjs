// Ponta a ponta do Enigma da mata, com os "celulares" contra um retransmissor local. Uma partida com o mapa na tela do
// meio da mesa (três pessoas, a tela trocada no meio, uma marca antiga corrigida e o Saci achado) e uma com o mapa em
// cada celular (duas pessoas, uma aba fechada e reaberta, e a procura no lugar errado, em que o Saci escapa).
//
// O jogo não sabe de quem é a vez nem para quem é a pergunta: quem segue a roda aqui é o roteiro, como a mesa faria.
//
// Uso: node lib/e2e/enigma-da-mata.e2e.mjs .. [caminho do chrome]
import assert from 'node:assert/strict';
import { ORIGIN, Q, until, step, sleep, phone, phones, shot, run } from './mesa-util.mjs';

const GAME = `${ORIGIN}/enigma-da-mata/?${Q}`;
const P = (n) => phones.get(n);
const has = (n, sel) => P(n).locator(sel).first().isVisible();
const see = (n, sel, label = sel, timeout) => until(() => has(n, sel), `${n}: ${label}`, timeout);
const textOf = (n, sel = '#app') => P(n).locator(sel).first().innerText();
const yes = (n) => P(n).click('.ask-dialog [value="yes"]');

/** A sala guardada no aparelho, para o roteiro saber as dicas e o lugar do Saci. O jogo não mostra isso em tela nenhuma. */
async function truth(n) {
  return P(n).evaluate(() => JSON.parse(JSON.stringify({ state: window.enigmaSala.state, me: window.enigmaSala.playerId })));
}
/** Antes de a página abrir: guarda a sala numa variável, só para este teste. */
const spy = (page) => page.addInitScript(() => {
  let lib;
  Object.defineProperty(window, 'Salas', {
    configurable: true,
    get: () => lib,
    set(v) {
      lib = v;
      const { start } = v.Room.prototype;
      v.Room.prototype.start = function startAndTell() { window.enigmaSala = this; return start.call(this); };
    },
  });
});

async function enter(name, code, options = []) {
  const page = await phone(name);
  await spy(page);
  await page.goto(code ? `${GAME}&sala=${code}` : GAME);
  await page.fill('[data-draft="name"]', name);
  for (const o of options) await page.click(o);
  await page.click('form[data-form="home"] button[type="submit"]');
  await see(name, '.code-tiles', 'na sala');
  return new URL(page.url()).searchParams.get('sala');
}
/** Toca num lugar do mapa. */
async function touch(n, i) {
  if (!(await has(n, '.palco .lugar'))) await P(n).click('[data-action="mapOn"]');
  await P(n).click(`.lugar[data-i="${i}"]`, { force: true });
  await see(n, '.vez-dock button', 'os botões do lugar');
}
const marksAt = (st, i) => st.marks[i] || {};
const outAt = (st, i) => Object.values(marksAt(st, i)).includes(false);
const handOf = (t) => t.state.hands.findIndex((x) => x.who === t.me);
const free = (st) => [...Array(108).keys()].filter((i) => !outAt(st, i));

/** O que a dica desta pessoa diz de um lugar, pelas regras do próprio jogo. */
const fits = (n, k, i) => P(n).evaluate(([hand, hex]) => window.Mapa.fits(window.enigmaSala.state.map, window.enigmaSala.state.hands[hand].clue, hex), [k, i]);

async function markNo(n) {
  const t = await truth(n);
  const k = t.state.hands.map((x, j) => [x.who, j]).filter(([who]) => who === t.me).map(([, j]) => j)[0];
  for (const i of free(t.state).sort(() => Math.random() - 0.5)) {
    if (marksAt(t.state, i)[k] !== undefined || (await fits(n, k, i))) continue;
    await touch(n, i);
    await P(n).click('.vez-dock [data-action="put"][data-id="nao"]');
    await until(async () => marksAt((await truth(n)).state, i)[k] === false, `${n} marca`);
    return i;
  }
  throw new Error(`${n} não tem onde marcar`);
}
/** Responde com todas as marcas que ainda faltam no lugar apontado. */
async function answer(n, lie = null) {
  for (;;) {
    const t = await truth(n);
    const { hex } = t.state.spot;
    const hands = t.state.hands.map((x, j) => [x.who, j]).filter(([who, j]) => who === t.me && marksAt(t.state, hex)[j] === undefined).map(([, j]) => j);
    if (!hands.length || outAt(t.state, hex)) return;
    const say = lie || ((await fits(n, hands[0], hex)) ? 'sim' : 'nao');
    await see(n, '.respostas', 'a pergunta');
    await P(n).click(`[data-action="say"][data-id="${say}"]`);
    await P(n).click('[data-action="answer"]');
    await until(async () => marksAt((await truth(n)).state, hex)[hands[0]] !== undefined, `${n} responde`);
  }
}
async function openTable(url) {
  const page = await phone('Tela');
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.goto(url);
  return page;
}
async function finish(from, hex, others, lie) {
  await touch(from, hex);
  await P(from).click('[data-action="point"][data-id="search"]');
  await until(async () => ((await truth(from)).state.spot || {}).hex === hex, 'procura');
  for (const n of others) { await until(async () => ((await truth(n)).state.spot || {}).hex === hex, `${n} sabe`); await answer(n, lie); }
  await see(from, '[data-action="reveal"]', 'abrir as dicas');
  await P(from).click('[data-action="reveal"]');
}

await run(async () => {
  step('o mapa na tela do meio da mesa: a tela abre a sala, e três pessoas entram');
  const names = ['Ana', 'Bia', 'Caio'];
  const table = await openTable(`${GAME}&tela=1`);
  await table.click('[data-action="tableNew"]');
  await see('Tela', '.tm-convite .qr', 'o convite');
  const code = new URL(table.url()).searchParams.get('sala');
  for (const n of names) await enter(n, code);
  await until(async () => (await textOf('Tela', '.tm-gente')).includes('Caio'), 'a tela vê os três');
  await P('Ana').click('[data-action="setAssist"][data-id="true"]');
  await P('Ana').click('[data-action="start"]');
  for (const n of names) await see(n, '.painel', 'começou');
  await see('Tela', '.tm-mapa .mapa', 'o mapa na tela da mesa');
  await shot('Tela', '01-mesa');
  for (const n of ['Caio', 'Ana', 'Bia']) { await markNo(n); await markNo(n); }
  await until(async () => (await truth('Ana')).state.phase === 'play', 'todos marcaram');

  step('perguntar: chega a todos, quem não é dispensa, e a tela mostra');
  const old = await markNo('Bia');
  const st = (await truth('Ana')).state;
  const spot = free(st).find((i) => i !== st.target && !Object.keys(marksAt(st, i)).length);
  await touch('Ana', spot);
  await P('Ana').click('[data-action="point"][data-id="ask"]');
  await see('Bia', '.respostas');
  await see('Caio', '.respostas');
  await shot('Bia', '02-responder');
  await P('Caio').click('[data-action="pass"]');
  await until(async () => !(await has('Caio', '.respostas')), 'Caio dispensa');
  await answer('Bia');
  await until(async () => /Bia disse que/.test(await textOf('Tela', '.tm-texto')), 'a tela conta a resposta');

  step('trocar a tela por outra no meio da partida');
  await table.close();
  await until(async () => /desligada/.test(await textOf('Ana', '.avisos')), 'os celulares avisam', 60000);
  await openTable(`${GAME}&tela=1&sala=${code}`);
  await see('Tela', '.tm-mapa .mapa', 'a outra tela mostra a mesma partida');
  await until(async () => !(await has('Ana', '.avisos')), 'o aviso some');

  step('corrigir uma marca antiga: os outros são avisados');
  const k = handOf(await truth('Bia'));
  await P('Bia').click('[data-action="fixOn"]');
  await P('Bia').click(`.lugar[data-i="${old}"]`, { force: true });
  await P('Bia').click('[data-action="fixTo"][data-id="tira"]');
  await P('Bia').click('.dock [data-action="fix"]');
  await until(async () => marksAt((await truth('Ana')).state, old)[k] === undefined, 'tirou');
  await see('Ana', '[data-action="fixPeek"]', 'o aviso');
  await until(async () => (await textOf('Tela')).includes('Bia corrigiu'), 'na tela da mesa');
  await shot('Tela', '03-corrigida');

  step('procurar no lugar certo: Ana acha o Saci');
  await finish('Ana', st.target, ['Bia', 'Caio']);
  for (const n of names) await see(n, '.final', 'o fim');
  assert.match(await textOf('Ana', '.final'), /Você achou o Saci!/);
  await until(async () => (await textOf('Tela')).includes('Ana achou o Saci!'), 'na tela da mesa');
  await shot('Tela', '04-fim');
  await shot('Caio', '05-fim');

  step('cada um no seu, com duas pessoas: uma fecha e volta, e a procura errada deixa o Saci escapar');
  const duo = ['Lia', 'Rui'];
  const code2 = await enter('Lia', null, ['[data-action="createMode"][data-mode="cada"]']);
  await enter('Rui', code2);
  await P('Lia').click('[data-action="start"]:not([disabled])');
  for (const n of duo) await see(n, '.painel', 'começou');
  for (const n of duo) { await markNo(n); await markNo(n); }
  await until(async () => (await truth('Lia')).state.phase === 'play', 'os dois marcaram');
  const context = P('Rui').context();
  await P('Rui').close();
  const again = await context.newPage();
  await spy(again);
  phones.set('Rui', again);
  await again.goto(GAME);
  await sleep(1000);
  await again.click('[data-action="resume"]');
  await see('Rui', '.painel', 'voltou para a partida');
  const now = await truth('Lia');
  const mine = now.state.hands.map((x, j) => [x.who, j]).filter(([who]) => who === now.me).map(([, j]) => j);
  let wrong = null;
  for (const i of free(now.state)) if (i !== now.state.target && (await fits('Lia', mine[0], i)) && (await fits('Lia', mine[1], i))) { wrong = i; break; }
  await finish('Lia', wrong, ['Rui'], 'sim');
  for (const n of duo) await until(async () => /O Saci escapou/.test(await textOf(n, '.final')), `${n} vê que escapou`);
  assert.match(await textOf('Rui', '.final'), /não bat/);
  await P('Lia').click('[data-action="start"]');
  await see('Rui', '.painel', 'e dá para jogar de novo');
});
