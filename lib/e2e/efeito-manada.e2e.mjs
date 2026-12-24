// Ponta a ponta do Efeito manada, com os "celulares" contra um retransmissor local. Uma partida inteira "Na mesa"
// com a menor mesa (três pessoas, dez perguntas), com alguém que volta e alguém que some; depois "Tudo online" com
// quatro, juntando e separando respostas nos cercados, encerrada na aba "Mesa"; e outra que começa limpa.
//
// Uso: node lib/e2e/efeito-manada.e2e.mjs .. [caminho do chrome]
import assert from 'node:assert/strict';
import { ORIGIN, Q, sleep, until, step, settled, phone, phones, openTab, closeSheet, run } from './mesa-util.mjs';

const URL_GAME = `${ORIGIN}/efeito-manada/?${Q}&away=4`;
const COW = '🐄';
const P = (n) => phones.get(n);
const has = (page, sel) => page.locator(sel).first().isVisible();
const see = (n, sel, label, timeout) => until(() => has(P(n), sel), `${n}: ${label}`, timeout);
const yes = (page) => page.click('.ask-dialog [value="yes"]');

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

const onQuestion = (n, round) => until(async () => (await P(n).locator('.progress b').innerText()) === String(round), `${n}: pergunta ${round}`);

async function answer(name, round, text) {
  await onQuestion(name, round);
  await P(name).fill('#answerIn', text);
  await P(name).click('.write button[type="submit"]');
}

/** Duas pessoas dão a mesma vaquinha quase juntas: esta toca nela logo depois de ver a outra marcar. */
async function tapsToo(name, target) {
  await settled(P(name));
  await P(name).evaluate((who) => {
    const cow = () => [...document.querySelectorAll('[data-action="markCow"]')].find((b) => b.innerText.includes(who));
    new MutationObserver((_, watching) => {
      if (cow()?.getAttribute('aria-pressed') !== 'true') return;
      watching.disconnect();
      setTimeout(() => {
        cow().click();
        window.tappedToo = true;
      }, 150);
    }).observe(document.getElementById('app'), { childList: true, subtree: true, attributes: true });
  }, target);
}

/** Ninguém que esteja com a página aberta tem a resposta de outra pessoa. */
async function secret(names, given) {
  for (const n of names) {
    const html = await P(n).locator('body').innerHTML();
    for (const [other, text] of Object.entries(given)) {
      if (other !== n) assert.ok(!html.includes(text), `${n} não vê a resposta de ${other}`);
    }
  }
}

/** As vaquinhas de cada um, como o pasto mostra em todos os celulares. */
async function checkCows(names, cows) {
  for (const n of names) {
    await until(async () => {
      const labels = await P(n).locator('.pasto li').evaluateAll((items) => items.map((li) => li.title));
      const got = Object.fromEntries(labels.map((t) => [/^[^ ,]+/.exec(t)[0], Number((/(\d+) vaquinha/.exec(t) || [0, 0])[1])]));
      return names.every((x) => got[x] === (cows[x] || 0)) && labels.length === names.length;
    }, `${n}: vaquinhas ${JSON.stringify(cows)}`);
  }
}

/** O fim: as vaquinhas de cada um e quem venceu. Encerrada antes da hora (`early`), ninguém vence. */
async function checkEnd(names, cows, early = false) {
  const rank = [...names].sort((a, b) => (cows[a] || 0) - (cows[b] || 0) || a.localeCompare(b));
  const winners = early ? [] : rank.filter((n) => (cows[n] || 0) === (cows[rank[0]] || 0));
  for (const n of names) {
    await see(n, '.final .rank', 'o fim');
    const got = await P(n).locator('.rank li').evaluateAll((items) => items.map((li) => {
      const text = li.querySelector('.pc').textContent;
      const extra = li.querySelector('.pc b');
      return [li.querySelector('.pn').textContent, (text.match(/🐄/gu) || []).length + (extra ? Number(extra.textContent) : 0), li.classList.contains('win')];
    }));
    assert.deepEqual(got, rank.map((x) => [x, cows[x] || 0, winners.includes(x)]), `${n}: vaquinhas no fim`);
    const title = await P(n).locator('.final h2').innerText();
    assert.equal(/partida encerrada/i.test(title), early, `${n}: ${title}`);
    assert.equal(await P(n).locator('.trophy').count(), early ? 0 : 1, `${n}: troféu`);
    assert.ok(winners.every((x) => title.toLowerCase().includes(x.toLowerCase())), `${n}: ${title}`);
  }
}

/** Os cercados que este celular mostra, sem depender da ordem. */
const pens = async (n) => (await P(n).locator('.pens .pen').evaluateAll((list) => list.map((p) => [...p.querySelectorAll('.at')].map((a) => a.textContent).sort().join('+')))).sort();
async function allSee(names, expected) {
  for (const n of names) await until(async () => String(await pens(n)) === String([...expected].sort()), `${n}: cercados ${expected}`);
}
const chip = (n, text) => P(n).locator(`.pens .ans:has(.at:text-is("${text}"))`);

async function drag(name, from, to) {
  const page = P(name);
  await settled(page);
  await chip(name, from).scrollIntoViewIfNeeded();
  const a = await chip(name, from).boundingBox();
  const b = await chip(name, to).boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
}

await run(async () => {
  const three = ['Ana', 'Bia', 'Caio'];
  const code = await enter('Ana');
  for (const n of three.slice(1)) await enter(n, code);
  await see('Ana', '[data-action="start"]:not([disabled])', 'três na sala');
  await P('Ana').click('[data-action="setRounds"][data-n="10"]');
  await see('Ana', '[data-action="setRounds"][data-n="10"][aria-checked="true"]', 'dez perguntas');
  await P('Ana').click('[data-action="start"]');

  step('na mesa: dez perguntas, com vaquinhas dadas na mão');
  const cows = {};
  // quem leva vaquinha em cada pergunta, e em que celular se marca cada uma
  const plan = [['Caio'], ['Bia', 'Caio'], [], ['Ana'], ['Bia'], [], ['Ana'], [], [], ['Bia']];
  for (let round = 1; round <= 10; round++) {
    const given = Object.fromEntries(three.map((n) => [n, `zq${n.toLowerCase()}${round}`]));
    let here = three;
    if (round === 1) {
      await answer('Ana', round, given.Ana);
      await answer('Bia', round, given.Bia);
      await onQuestion('Caio', round);
      await secret(three, { Ana: given.Ana, Bia: given.Bia });
      await answer('Caio', round, given.Caio);
    } else if (round === 3) {
      step('quem fecha a aba depois de responder volta com a resposta');
      await answer('Caio', round, given.Caio);
      await see('Caio', '.my-answer', 'a resposta enviada');
      await P('Caio').close();
      await comeBack('Caio');
      await see('Caio', '.my-answer', 'a resposta guardada');
      assert.equal(await P('Caio').locator('.my-answer b').innerText(), given.Caio);
      await answer('Ana', round, given.Ana);
      await answer('Bia', round, given.Bia);
    } else if (round === 4) {
      step('quem some não segura a mesa, e leva vaquinha');
      await onQuestion('Caio', round);
      await P('Caio').close();
      here = ['Ana', 'Bia'];
      await answer('Ana', round, given.Ana);
      await answer('Bia', round, given.Bia);
    } else {
      for (const n of three) await answer(n, round, given[n]);
    }
    for (const n of here) {
      await see(n, '.placa .pa-txt', 'a placa', 25000);
      assert.equal(await P(n).locator('.placa .pa-txt').innerText(), given[n], `${n}: a própria resposta na placa`);
    }
    if (round === 1) await secret(here, given);

    for (const n of here) await P(n).click('[data-action="cowsTab"]');
    for (const [i, target] of plan[round - 1].entries()) {
      const by = here[i];
      if (round === 1) await tapsToo('Bia', target);
      await P(by).click(`[data-action="markCow"][data-id]:has-text("${target}")`);
      const marked = `[data-action="markCow"][aria-pressed="true"]:has-text("${target}")`;
      for (const n of here) await see(n, marked, `vaquinha de ${target} marcada`);
      if (round === 1) {
        await until(() => P('Bia').evaluate(() => window.tappedToo), 'Bia dá a mesma vaquinha');
        await sleep(600);
        for (const n of here) assert.ok(await has(P(n), marked), `${n}: a vaquinha dada por duas pessoas continua dada`);
      }
    }
    await P('Ana').click('[data-action="close"]');
    if (round === 4) assert.match(await P('Ana').locator('.ask-msg').innerText(), /Caio, que não respondeu/);
    await yes(P('Ana'));
    for (const n of plan[round - 1]) cows[n] = (cows[n] || 0) + 1;
    if (round === 4) {
      cows.Caio += 1;
      await comeBack('Caio');
    }
    if (round < 10) {
      for (const n of three) await onQuestion(n, round + 1);
      await checkCows(three, cows);
    }
  }
  await checkEnd(three, cows);

  step('tudo online, com quatro: juntar arrastando e tocando, tirar um e contar');
  const four = [...three, 'Dani'];
  await enter('Dani', code);
  // quem chega depois do fim não entra na classificação: a Ana vê Dani na aba "Mesa"
  await openTab(P('Ana'));
  await until(async () => (await P('Ana').locator('.folha .turma').innerText()).includes('Dani'), 'Dani entra');
  await closeSheet(P('Ana'));
  await checkEnd(three, cows);
  await P('Ana').click('[data-action="setMode"][data-mode="online"]');
  await see('Ana', '[data-action="setMode"][data-mode="online"][aria-checked="true"]', 'tudo online');
  await P('Ana').click('[data-action="restart"]');
  const online = {};

  const first = { Ana: 'girafa', Bia: 'tucano', Caio: 'polvo', Dani: 'lontra' };
  for (const n of four.slice(0, 3)) {
    await answer(n, 1, first[n]);
    await see(n, '.my-answer', 'a resposta enviada');
  }
  await onQuestion('Dani', 1);
  await secret(four, { Ana: first.Ana, Bia: first.Bia, Caio: first.Caio });
  await answer('Dani', 1, first.Dani);
  for (const n of four) await see(n, '.pens', 'os cercados');
  await allSee(four, ['girafa', 'tucano', 'polvo', 'lontra']);

  await drag('Ana', 'tucano', 'girafa');
  await allSee(four, ['girafa+tucano', 'polvo', 'lontra']);
  await chip('Bia', 'polvo').click();
  await see('Bia', '.pens .ans.sel', 'a resposta escolhida');
  await P('Bia').click('.pens .pen:has(.at:text-is("girafa")) .pen-tag');
  await allSee(four, ['girafa+polvo+tucano', 'lontra']);
  await sleep(500); // o toque seguinte, se cair no mesmo lugar, seria toque duplo
  await settled(P('Caio'));
  await chip('Caio', 'polvo').click();
  await see('Caio', '.pens .ans.sel', 'a resposta escolhida');
  await P('Caio').click('.pen-new');
  await allSee(four, ['girafa+tucano', 'polvo', 'lontra']);
  await P('Dani').click('[data-action="count"]');
  await yes(P('Dani'));
  online.Caio = 1;
  online.Dani = 1;
  for (const n of four) await see(n, '.verdict', 'o resultado');
  await checkCows(four, online);
  await P('Bia').click('[data-action="next"]');

  step('respostas iguais se juntam sozinhas, e a guardada volta depois de fechar a aba');
  await answer('Caio', 2, 'capivaras');
  await see('Caio', '.my-answer', 'a resposta enviada');
  await P('Caio').close();
  await comeBack('Caio');
  await see('Caio', '.my-answer', 'a resposta guardada');
  assert.equal(await P('Caio').locator('.my-answer b').innerText(), 'capivaras');
  await answer('Ana', 2, 'capivara');
  await answer('Bia', 2, 'A Capivara');
  await answer('Dani', 2, 'marmota');
  for (const n of four) await see(n, '.pens', 'os cercados');
  await allSee(four, ['A Capivara+capivara+capivaras', 'marmota']);
  await P('Ana').click('[data-action="count"]');
  await yes(P('Ana'));
  online.Dani += 1;
  for (const n of four) await see(n, '.verdict', 'o resultado');
  await checkCows(four, online);
  await P('Ana').click('[data-action="next"]');

  step('empate no topo: ninguém leva');
  for (const [i, n] of four.entries()) await answer(n, 3, ['sabia', 'sabia', 'arara', 'arara'][i]);
  for (const n of four) await see(n, '.pens', 'os cercados');
  await P('Caio').click('[data-action="count"]');
  await yes(P('Caio'));
  for (const n of four) await see(n, '.verdict', 'o resultado');
  await checkCows(four, online);
  await P('Caio').click('[data-action="next"]');

  step('encerrar no meio de uma pergunta');
  await answer('Bia', 4, 'preguica');
  await onQuestion('Caio', 4);
  await P('Caio').fill('#answerIn', 'rascunho');
  await openTab(P('Ana'));
  await P('Ana').click('.folha [data-faz="opcao"]:has-text("Encerrar a partida")');
  await yes(P('Ana'));
  await checkEnd(four, online, true);

  step('a partida seguinte começa limpa');
  await P('Ana').click('[data-action="restart"]');
  for (const n of four) {
    await onQuestion(n, 1);
    await see(n, '#answerIn', 'o campo da resposta');
    assert.equal(await P(n).locator('#answerIn').inputValue(), '', `${n}: sem o que estava escrito antes`);
    assert.equal(await P(n).locator('.my-answer').count(), 0, `${n}: sem resposta`);
  }
  await checkCows(four, {});
  await openTab(P('Ana'));
  await closeSheet(P('Ana'));
  assert.ok(!(await P('Ana').locator('#app').innerText()).includes(COW), 'ninguém começa com vaquinha');
  assert.deepEqual(errorsAfterReturn, []);
});
