// Ponta a ponta do Oráculo, com os "celulares" contra um retransmissor local. Uma partida inteira com a menor mesa
// (quatro pessoas, quatro rodadas), com o papel de cada um conferido no placar, alguém que volta e quem controla
// que some; depois uma com cinco, encerrada na aba "Mesa" no meio de uma rodada, e outra que começa limpa.
//
// Uso: node lib/e2e/oraculo.e2e.mjs .. [caminho do chrome]
import assert from 'node:assert/strict';
import { ORIGIN, Q, until, step, settled, phone, phones, openTab, closeSheet, run } from './mesa-util.mjs';

const URL_GAME = `${ORIGIN}/oraculo/?${Q}&away=4`;
const ROLE = { Deus: 'deus', 'Titã': 'tita', Moira: 'moira' };
const P = (n) => phones.get(n);
const has = (page, sel) => page.locator(sel).first().isVisible();
const see = (n, sel, label, timeout) => until(() => has(P(n), sel), `${n}: ${label}`, timeout);
const yes = (page) => page.click('.ask-dialog [value="yes"]');
const appText = (n) => P(n).locator('#app').innerText();

async function enter(name, code) {
  const page = await phone(name);
  await page.goto(code ? `${URL_GAME}&sala=${code}` : URL_GAME);
  await page.fill('[data-draft="name"]', name);
  await page.click('form[data-form="home"] button[type="submit"]');
  // no fim de uma partida a sala mostra o placar, não a sala de espera
  await see(name, '.code-tiles, .final', 'na sala');
  return new URL(page.url()).searchParams.get('sala');
}

/** Abre o site de novo no mesmo aparelho e toca em "Voltar para a sala". */
async function comeBack(name) {
  const page = await P(name).context().newPage();
  page.on('pageerror', (e) => errorsAfterReturn.push(`${name}: ${e.message}`));
  const click = page.click.bind(page);
  page.click = async (...args) => {
    await settled(page);
    return click(...args);
  };
  phones.set(name, page);
  await page.goto(URL_GAME);
  await page.click('[data-action="resume"]');
  return page;
}
const errorsAfterReturn = [];

/** Os pontos como o README descreve. */
function pointsFor(role, ok, bad) {
  if (role === 'deus') return ok;
  if (role === 'tita') return bad;
  const diff = Math.abs(ok - bad);
  return diff === 0 ? ok + 2 : diff === 1 ? Math.max(ok, bad) : Math.min(ok, bad);
}

/** O papel que está aberto neste celular. */
const myRole = async (n) => ROLE[(await P(n).locator('.role-card.open .role-text:not(.sizer) b').evaluate((b) => b.childNodes[1].textContent)).trim()];

/** Começa a rodada e devolve o papel de cada um que dá dicas, lido no próprio celular durante a contagem. */
async function begin(names, oracle, controller) {
  await see(controller, `[aria-label="${oracle}: Oráculo"]`, 'a preparação');
  const page = P(controller);
  await page.click(`[aria-label="${oracle}: Oráculo"]`);
  await see(controller, `[aria-label="${oracle}: Oráculo"][aria-pressed="true"]`, `${oracle} é o Oráculo`);
  await page.click(`[aria-label="${controller}: controla"]`);
  await page.click('[data-action="begin"]:not([disabled])');
  await yes(page);
  const roles = {};
  for (const n of names.filter((x) => x !== oracle)) {
    await see(n, '.role-card.open', 'o papel durante a contagem');
    roles[n] = await myRole(n);
    assert.equal(await P(n).locator('.role-tag, .reveal').count(), 0, `${n} não vê o papel dos outros`);
  }
  await see(oracle, '.tripod', 'a tela de olhos fechados');
  return roles;
}

/** De olhos fechados: nem palavra, nem marcas, e a tela não muda com o que se marca. */
async function eyesClosed(oracle, before) {
  assert.equal(await P(oracle).locator('.word-card, .tally, .cards, .tablets, .role-card, .role-tag, .timer').count(), 0, `${oracle}: o Oráculo não vê nada`);
  const still = (t) => t.replace(/Quem controla: .*/, ''); // o nome muda quando outra pessoa assume
  assert.equal(still(await appText(oracle)), still(before), `${oracle}: a tela do Oráculo não muda com as marcas`);
}

/** Antes do placar, nenhum celular mostra papel: só a carta lacrada de cada um. */
async function sealed(names) {
  for (const n of names) {
    if (P(n).isClosed()) continue;
    // a contagem de cada celular acaba num instante um pouco diferente
    await until(async () => (await P(n).locator('.role-card.open').count()) === 0, `${n}: a carta se fecha`);
    assert.equal(await P(n).locator('.role-tag, .reveal').count(), 0, `${n}: nenhum papel à mostra`);
  }
}

const word = (n) => P(n).locator('.ww').innerText();
async function judge(controller, result) {
  await see(controller, `[data-action="judge"][data-id="${result}"]`, 'os botões de marcar', 25000);
  const before = await word(controller);
  await P(controller).click(`[data-action="judge"][data-id="${result}"]`);
  await until(async () => (await word(controller)) !== before, `${controller}: outra palavra depois de ${result}`);
  return before;
}
async function foul(controller, giver) {
  const before = await word(controller);
  await P(controller).click('[data-action="foulOpen"]');
  await P(controller).click(`.foul-btn:has-text("${giver}")`);
  await yes(P(controller));
  await until(async () => (await word(controller)) !== before, `${controller}: outra palavra depois da dica proibida`);
}

/** Amanhece, quem controla marca as lembradas e revela. */
async function dawn(names, oracle, controller, remember) {
  await P(controller).click('[data-action="dawnEarly"]');
  await yes(P(controller));
  await see(controller, '[data-action="reveal"]', 'o amanhecer');
  await eyesClosed(oracle, await appText(oracle));
  assert.equal(await P(oracle).locator('.tripod').count(), 1, 'o Oráculo continua de olhos fechados');
  await sealed(names);
  const tablets = P(controller).locator('button.tablet');
  const total = await tablets.count();
  for (let i = 0; i < (remember ? total : 0); i++) {
    await P(controller).click(`button.tablet >> nth=${i}`);
    await until(async () => (await tablets.nth(i).getAttribute('aria-pressed')) === 'true', 'palavra lembrada');
  }
  await P(controller).click('[data-action="reveal"]');
  await yes(P(controller));
}

/** Confere o placar da noite em todos os celulares e soma nos totais. */
async function checkScore(names, { oracle, roles, ok, bad, remembered, fouled }, totals) {
  const gained = { [oracle]: ok + (remembered ? 2 : 0) };
  for (const [n, role] of Object.entries(roles)) gained[n] = pointsFor(role, ok, bad);
  for (const n of names) totals[n] = (totals[n] || 0) + gained[n] - (n === fouled ? 1 : 0);
  const want = names.map((n) => [n, n === oracle ? 'oraculo' : roles[n], `+${gained[n]}`, String(totals[n])]).sort();
  for (const viewer of names) {
    await see(viewer, '.reveal', 'o placar da noite');
    const got = await P(viewer).locator('.reveal li:not(.left-out)').evaluateAll((items) => items.map((li) => [
      li.querySelector('.pn').textContent,
      li.classList[0],
      li.querySelector('.gain').textContent,
      li.querySelector('.coin').textContent,
    ]));
    assert.deepEqual(got.sort(), want, `${viewer}: placar (${ok} acertos, ${bad} erros)`);
    assert.equal(await P(viewer).locator('.reveal .left-out .role-tag').count(), 1, 'um papel ficou de fora');
  }
}

/**
 * O fim da partida: os pontos de cada um e quem venceu (no empate, menos dicas proibidas). Encerrada antes da hora
 * (`early`), ninguém vence.
 */
async function checkEnd(names, totals, fouls, early = false) {
  const rank = [...names].sort((a, b) => totals[b] - totals[a] || (fouls[a] || 0) - (fouls[b] || 0) || a.localeCompare(b));
  const winners = early ? [] : rank.filter((n) => totals[n] === totals[rank[0]] && (fouls[n] || 0) === (fouls[rank[0]] || 0));
  for (const viewer of names) {
    await see(viewer, '.final .rank', 'o fim');
    const got = await P(viewer).locator('.rank li').evaluateAll((items) => items.map((li) => [
      li.querySelector('.pn').firstChild.textContent,
      Number(li.querySelector('.pc').textContent),
      li.classList.contains('win'),
    ]));
    assert.deepEqual(got, rank.map((n) => [n, totals[n], winners.includes(n)]), `${viewer}: pontos no fim`);
    const title = await P(viewer).locator('.final h2').innerText();
    assert.equal(/partida encerrada/i.test(title), early, `${viewer}: ${title}`);
    assert.equal(await P(viewer).locator('.trophy').count(), early ? 0 : 1, `${viewer}: louros`);
    assert.ok(winners.every((n) => title.toLowerCase().includes(n.toLowerCase())), `${viewer}: ${title}`);
  }
}

await run(async () => {
  const four = ['Ana', 'Bia', 'Caio', 'Duda'];
  const code = await enter('Ana');
  for (const n of four.slice(1)) await enter(n, code);
  await see('Ana', '[data-action="start"]:not([disabled])', 'quatro na sala');
  await P('Ana').click('[data-action="start"]');

  const totals = {};
  const fouls = {};

  step('rodada 1: acertos, erro, passe, dica proibida e a profecia inteira');
  let roles = await begin(four, 'Ana', 'Bia');
  const closedText = await appText('Ana');
  await judge('Bia', 'ok');
  await eyesClosed('Ana', closedText);
  await judge('Bia', 'ok');
  await judge('Bia', 'bad');
  await judge('Bia', 'pass');
  await foul('Bia', 'Caio');
  fouls.Caio = 1;
  await eyesClosed('Ana', closedText);
  await sealed(four);
  await dawn(four, 'Ana', 'Bia', true);
  await checkScore(four, { oracle: 'Ana', roles, ok: 2, bad: 2, remembered: true, fouled: 'Caio' }, totals);
  await P('Caio').click('[data-action="next"]');

  step('rodada 2: quem dá dicas fecha a aba, abre de novo e volta com o mesmo papel');
  roles = await begin(four, 'Bia', 'Caio');
  await see('Caio', '[data-action="judge"]', 'a palavra', 25000);
  await P('Duda').close();
  await comeBack('Duda');
  await see('Duda', '[data-action="peek"]', 'a mesma noite');
  assert.match(await appText('Duda'), /Rodada\s+2/i);
  await P('Duda').click('[data-action="peek"]');
  assert.equal(await myRole('Duda'), roles.Duda, 'Duda volta com o mesmo papel');
  await P('Duda').click('[data-action="peek"]');
  const second = await appText('Bia');
  await judge('Caio', 'ok');
  await judge('Caio', 'bad');
  await judge('Caio', 'bad');
  await eyesClosed('Bia', second);
  await dawn(four, 'Bia', 'Caio', false);
  await checkScore(four, { oracle: 'Bia', roles, ok: 1, bad: 2, remembered: false }, totals);
  await P('Ana').click('[data-action="next"]');

  step('rodada 3: quem controla some e outra pessoa assume');
  roles = await begin(four, 'Caio', 'Duda');
  await P('Duda').close();
  const third = await appText('Caio');
  await see('Ana', '[data-action="control"]', 'o botão de assumir', 25000);
  await sealed(four);
  await P('Ana').click('[data-action="control"]');
  await yes(P('Ana'));
  await judge('Ana', 'ok');
  await eyesClosed('Caio', third);
  await comeBack('Duda');
  await see('Duda', '.word-card', 'a noite de novo');
  // o aparelho dela ainda lembra de quando controlava, até a sala contar o que houve depois
  await until(async () => (await P('Duda').locator('[data-action="judge"]').count()) === 0, 'o controle agora é de Ana');
  await dawn(four, 'Caio', 'Ana', true);
  await checkScore(four, { oracle: 'Caio', roles, ok: 1, bad: 0, remembered: true }, totals);
  await P('Bia').click('[data-action="next"]');

  step('rodada 4: nenhuma marca, e a partida acaba');
  roles = await begin(four, 'Duda', 'Ana');
  await see('Ana', '[data-action="dawnEarly"]', 'a palavra', 25000);
  await dawn(four, 'Duda', 'Ana', false);
  await checkScore(four, { oracle: 'Duda', roles, ok: 0, bad: 0, remembered: false }, totals);
  await P('Ana').click('[data-action="next"]');
  await checkEnd(four, totals, fouls);

  step('com cinco: os papéis giram, e a partida é encerrada no meio de uma rodada');
  const five = [...four, 'Eva'];
  await enter('Eva', code);
  // quem chega depois do fim não entra na classificação: a Ana vê a Eva na aba "Mesa"
  await openTab(P('Ana'));
  await until(async () => (await P('Ana').locator('.folha .turma').innerText()).includes('Eva'), 'Eva entra');
  await closeSheet(P('Ana'));
  await checkEnd(four, totals, fouls);
  await P('Ana').click('[data-action="restart"]');
  const again = {};
  roles = await begin(five, 'Eva', 'Ana');
  await judge('Ana', 'ok');
  await judge('Ana', 'pass');
  await dawn(five, 'Eva', 'Ana', true);
  await checkScore(five, { oracle: 'Eva', roles, ok: 1, bad: 1, remembered: true }, again);
  await P('Eva').click('[data-action="next"]');
  await begin(five, 'Ana', 'Bia');
  await judge('Bia', 'ok');
  await openTab(P('Ana'));
  await P('Ana').click('.folha [data-faz="opcao"]:has-text("Encerrar a partida")');
  await yes(P('Ana'));
  await checkEnd(five, again, {}, true);

  step('a partida seguinte começa limpa');
  await P('Ana').click('[data-action="restart"]');
  for (const n of five) {
    await see(n, '.picks', 'a preparação');
    const text = await appText(n);
    assert.match(text, /Rodada\s+1/i, `${n}: rodada 1`);
    assert.match(text, /0 de 5 já foram Oráculo/i, `${n}: ninguém foi Oráculo`);
    assert.deepEqual(await P(n).locator('.picks .coin').allInnerTexts(), ['0', '0', '0', '0', '0'], `${n}: zero pontos`);
    assert.equal(await P(n).locator('[data-action="controller"][aria-pressed="true"]').count(), 0, `${n}: ninguém controla ainda`);
  }
  await openTab(P('Ana'));
  await closeSheet(P('Ana'));
  assert.deepEqual(errorsAfterReturn, []);
});
