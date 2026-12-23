// A aba "Mesa" aparece em todos os jogos, na sala de espera e com a partida rolando, sem cobrir botões, e
// nela dá para votar, desfazer o voto e (onde o jogo oferece) encerrar a partida. No fim, uma sala de três:
// toque duplo, aviso dispensado que volta, e votos que passam a bastar porque alguém foi embora.
// Uso e preparo: ver mesa.e2e.mjs.
import assert from 'node:assert/strict';
import { ORIGIN, Q, sleep, until, step, phone, phones, shot, at, codeOf, together, openTab, openShelf, openPerson, closeSheet, notice, run } from './mesa-util.mjs';

/** Botões e campos do jogo que a aba cobre no meio (tocar no centro deles acertaria a aba). */
const covered = (page) => page.evaluate(() => {
  const aba = document.querySelector('#igoteca-mesa').shadowRoot.querySelector('.aba').getBoundingClientRect();
  return [...document.querySelectorAll('button, a, input, summary, [role="button"], [role="slider"]')].filter((b) => {
    const r = b.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    return r.width && x > aba.left && x < aba.right && y > aba.top && y < aba.bottom;
  }).map((b) => (b.innerText || b.getAttribute('aria-label') || b.tagName).slice(0, 40));
});

await run(async () => {
  const names = ['Ana', 'Bruno', 'Carla', 'Davi', 'Edu'];
  const ana = await phone('Ana');
  await ana.goto(`${ORIGIN}/?${Q}`);
  await ana.locator('[data-mesa="abrir"]').click();
  await ana.locator('#mesa [name="nome"]').fill('Ana');
  await ana.locator('#mesa button[type="submit"]').click();
  await ana.locator('.mesa-gente').waitFor();
  const home = ana.url();
  for (const n of names.slice(1)) {
    const p = await phone(n);
    await p.goto(home);
    await p.locator('#mesa [name="nome"]').fill(n);
    await p.locator('#mesa button[type="submit"]').click();
  }
  await together('', names);
  await ana.locator('.tile-acoes [data-jogar="sem-eco"]').click();
  await ana.locator('[data-faz="leva"]').click();
  const games = ['sem-eco', 'notas', 'noite-feliz', 'termometro', 'cifra', 'impostor', 'ponteiro', 'efeito-manada', 'oraculo', 'kraken', 'academia'];
  for (const [i, id] of games.entries()) {
    const dir = id === 'academia' ? 'academia_boardgame' : id;
    await together(dir, names);
    step(`${id}: aba na espera e no meio da partida`);
    for (const n of names) await phones.get(n).locator('.aba').waitFor();
    assert.deepEqual(await covered(ana), [], `${id}: a aba cobre botões na espera`);
    if (id !== 'academia') {
      const before = await ana.locator('#app').innerText();
      await ana.locator('[data-action="start"]:not([disabled])').first().click();
      await until(async () => (await ana.locator('#app').innerText()) !== before, `${id} começa`);
      await sleep(900);
    }
    for (const n of ['Ana', 'Bruno', 'Carla']) {
      const p = phones.get(n);
      assert.ok(await p.locator('.aba').isVisible(), `${id}: ${n} tem a aba com a partida rolando`);
      assert.deepEqual(await covered(p), [], `${id}: a aba cobre botões de ${n}`);
      await shot(n, `${id}-${n}`);
    }
    const bruno = phones.get('Bruno');
    await openTab(bruno);
    assert.match(await bruno.locator('.folha').innerText(), /Ana/);
    assert.equal(await bruno.locator('[data-faz="casa"]').count(), 0, 'só quem organiza traz todo mundo');
    assert.equal(await bruno.locator('[data-faz="opcao"]').count(), 0, 'só quem organiza encerra');
    if (!i) { await sleep(400); await shot('Bruno', 'painel-convidado'); }
    if (id === 'cifra') assert.match(await bruno.locator('.turma').innerText(), /time /);
    if (id === 'kraken') assert.match(await bruno.locator('.turma').innerText(), /Barba (Ruiva|Azul), capitão/);
    await closeSheet(bruno);
    if (id !== 'academia') {
      await openPerson(ana, 'Edu');
      await ana.locator('[data-faz="voto"]').click();
      await until(async () => /Falta 1 voto/.test(await ana.locator('.folha').innerText()), `${id}: voto contado`);
      await until(async () => /Edu foi embora\? 1 de 2 votos/.test(await notice(bruno)), `${id}: Bruno é chamado para votar`);
      assert.equal(await notice(phones.get('Edu')), '');
      if (!i) await shot('Bruno', 'aviso-de-voto');
      await sleep(500); // antes disso, no mesmo lugar, é toque duplo
      await ana.locator('[data-faz="voto"]').click();
      await until(async () => (await notice(bruno)) === '', `${id}: desfez o voto, o aviso some`);
      await closeSheet(ana);
    }
    if (id === 'academia') {
      const edu = phones.get('Edu');
      await ana.getByRole('button', { name: /^Rodada/ }).click();
      await ana.getByRole('button', { name: 'Eu vou moderar' }).click();
      await openPerson(bruno, 'Edu'); // ele não conta votos: basta uma pessoa, e quem saiu por engano volta
      assert.match(await bruno.locator('.folha').innerText(), /Basta o seu voto/);
      await openTab(edu);
      await bruno.locator('[data-faz="voto"]').click();
      await until(async () => /Edu saiu da mesa/.test(await notice(bruno)), 'Edu sai');
      await edu.getByText('Você foi removido da sala').waitFor();
      assert.ok(!(await edu.locator('.folha').isVisible()), 'a aba que o Edu tinha aberto fecha');
      await openTab(bruno);
      await until(async () => /Ana[^A-Z]*moderando/.test(await bruno.locator('.turma').innerText()), 'quem modera aparece na aba');
      assert.doesNotMatch(await bruno.locator('.turma').innerText(), /Edu/);
      await sleep(400);
      await shot('Bruno', 'academia-painel');
      await edu.getByRole('button', { name: 'Entrar de novo' }).click();
      await until(async () => /Edu/.test(await bruno.locator('.turma').innerText()), 'Edu volta');
      await closeSheet(bruno);
    }
    if (['efeito-manada', 'oraculo', 'kraken'].includes(id)) {
      await openTab(ana);
      await sleep(400);
      await shot('Ana', `${id}-painel`);
      await ana.locator('[data-faz="opcao"]', { hasText: 'Encerrar a partida' }).click();
      await ana.locator('.ask-dialog [value="yes"]').click();
      await until(async () => {
        await openTab(ana);
        const over = !(await ana.locator('[data-faz="opcao"]').count());
        await closeSheet(ana);
        return over;
      }, `${id}: a partida acaba`);
    }
    if (games[i + 1]) {
      await openShelf(ana);
      await ana.locator(`.jogo[data-id="${games[i + 1]}"]`).click();
      await ana.locator('[data-faz="leva"]').click();
    }
  }
  step('do meio do último jogo, todo mundo volta');
  await openTab(ana);
  await ana.locator('[data-faz="casa"]').click();
  await together('', names);
  assert.ok(at(ana, ''));

  step('toque duplo não abre e fecha a aba, nem vota e desfaz');
  const trio = ['Rui', 'Sol', 'Teo'];
  for (const n of trio) {
    const p = await phone(n);
    await p.goto(`${ORIGIN}/sem-eco/?${n === 'Rui' ? '' : `sala=${codeOf(phones.get('Rui').url())}&`}${Q}`);
    await p.locator('[data-draft="name"]').fill(n);
    await p.locator('[data-draft="name"]').press('Enter');
    await until(() => codeOf(p.url()), `${n} entra`);
  }
  await together('sem-eco', trio);
  const [rui, sol, teo] = trio.map((n) => phones.get(n));
  await rui.locator('.aba').dblclick();
  await sleep(400);
  assert.equal(await rui.locator('.folha #titulo').innerText(), 'Mesa');
  await closeSheet(rui);
  await openPerson(rui, 'Teo');
  const vote = rui.locator('[data-faz="voto"]').first();
  await vote.dblclick();
  await sleep(600);
  assert.match(await rui.locator('.folha').innerText(), /Falta 1 voto/);
  const called = () => until(async () => /Teo foi embora\? 1 de 2 votos/.test(await notice(sol)), 'Sol é chamada para votar');
  await called();

  step('Sol fecha o aviso; o voto é desfeito e volta, e ela é chamada de novo');
  await sol.locator('[data-faz="dispensa"]').click();
  assert.equal(await notice(sol), '');
  await vote.click();
  await rui.getByText('Votar para tirar da mesa').waitFor();
  await sleep(500);
  await vote.click();
  await called();

  step('quem faltava votar vai embora: os votos que já tem passam a bastar');
  await sol.locator('[data-faz="dispensa"]').dblclick();
  await sleep(600);
  assert.equal(await sol.locator('.ask-dialog').count(), 0, 'o × do aviso fica em cima do Sair: o segundo toque não vale');
  await sol.locator('[data-action="leave"]').click();
  await sol.locator('.ask-dialog [value="yes"]').click();
  await rui.getByText('Já tem votos para isso').waitFor();
  assert.ok(!/removid|tirou|saiu/i.test(await teo.innerText('#app')), 'ninguém sai sozinho');
  await rui.locator('[data-faz="voto"]', { hasText: 'Tirar da mesa' }).click();
  await until(async () => /Teo saiu da mesa/.test(await notice(rui)), 'Teo sai');
});
