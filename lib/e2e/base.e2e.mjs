// O que todo jogo recebe de /base.js, testado num deles: toque duplo, toque logo depois de mudar de fase, pergunta
// que envelhece, "Encerrar a partida" na aba "Mesa", o nome que vai de um jogo para o outro e a volta para a sala.
// Uso e preparo: ver mesa.e2e.mjs.
import assert from 'node:assert/strict';
import { ORIGIN, Q, sleep, until, step, settled, phone, phones, shot, codeOf, openTab, closeSheet, run, gameIds } from './mesa-util.mjs';

const has = (page, sel) => page.locator(sel).first().isVisible();

await run(async () => {
  const names = ['Ana', 'Bia', 'Caio', 'Duda'];
  let code = '';
  for (const n of names) {
    const p = await phone(n);
    await p.goto(`${ORIGIN}/sem-eco/?${code ? `sala=${code}&` : ''}${Q}`);
    await p.fill('[data-draft="name"]', n);
    await p.press('[data-draft="name"]', 'Enter');
    await until(() => has(p, '.code-tiles'), `${n} na sala`);
    code = codeOf(p.url());
  }
  const [ana, bia] = names.map((n) => phones.get(n));
  await until(() => ana.locator('[data-action="start"]').isEnabled(), 'dá para começar');

  step('na espera ninguém encerra; com a partida rolando, só quem organiza');
  await openTab(ana);
  assert.equal(await ana.locator('[data-faz="opcao"]').count(), 0);
  await closeSheet(ana);
  await ana.click('[data-action="start"]');

  step('a tela acabou de mudar: o toque não vale, e o texto que a pessoa digita não se perde');
  let guesser;
  await until(async () => {
    for (const n of names) if (await has(phones.get(n), '[data-action="sel"]')) guesser = n;
    return !!guesser;
  }, 'alguém adivinha');
  const g = phones.get(guesser);
  await until(async () => {
    const early = await g.evaluate(() => {
      if (!document.documentElement.dataset.busy) return null;
      document.querySelector('[data-action="sel"][data-n="1"]').click();
      return document.querySelector('[data-action="sel"][data-n="1"]').getAttribute('aria-pressed');
    });
    assert.notEqual(early, 'true', 'toque cedo demais não escolhe');
    return early === null;
  }, 'a tela assenta');
  await g.click('[data-action="sel"][data-n="2"]');
  assert.equal(await g.locator('[data-action="sel"][data-n="2"]').getAttribute('aria-pressed'), 'true');
  await g.click('[data-action="pick"]');
  const givers = names.filter((n) => n !== guesser);
  const [first, ...later] = givers.map((n) => phones.get(n));
  for (const p of [first, ...later]) await p.locator('form[data-form="clue"]').waitFor();
  await later[0].locator('[data-draft="clue0"]').pressSequentially('jan');
  await settled(first);
  await first.fill('[data-draft="clue0"]', 'panela');
  await first.press('[data-draft="clue0"]', 'Enter'); // a tela dos outros é redesenhada enquanto a pessoa digita
  await until(() => has(later[0], '.mini [title], .mini:has-text("✓")'), 'a dica chega aos outros');
  await later[0].locator('[data-draft="clue0"]').pressSequentially('gada');
  assert.equal(await later[0].inputValue('[data-draft="clue0"]'), 'jangada');
  await later[0].press('[data-draft="clue0"]', 'Enter');
  await later[1].fill('[data-draft="clue0"]', 'sino');
  await later[1].press('[data-draft="clue0"]', 'Enter');

  step('toque duplo no "Pronto": o segundo não desfaz nem corta a dica');
  for (const p of [first, ...later]) await p.locator('[data-action="ready"]').waitFor();
  await settled(first);
  await first.locator('[data-action="ready"]').dblclick();
  await sleep(600);
  assert.ok(await has(first, '[data-action="unready"]'), 'continua pronto');
  assert.equal(await first.locator('.pw.cut').count(), 0, 'a dica continua valendo');
  await shot(givers[0], '01-pronto');

  step('toque duplo na dica: corta uma vez só');
  await later[0].locator('.pw').dblclick();
  await sleep(600);
  assert.equal(await later[0].locator('.pw.cut').count(), 1);
  await sleep(300);
  await later[0].click('.pw');
  for (const p of [first, ...later]) {
    await p.locator('[data-action="ready"]').waitFor();
    await p.click('[data-action="ready"]');
  }

  step('uma pergunta aberta fecha quando a partida anda');
  await g.locator('[data-action="judge"][data-outcome="skip"]').waitFor();
  await g.click('[data-action="judge"][data-outcome="skip"]');
  await g.locator('.ask-dialog').waitFor();
  const guest = names.find((n) => n !== 'Ana' && n !== guesser);
  await openTab(phones.get(guest));
  assert.equal(await phones.get(guest).locator('[data-faz="opcao"]').count(), 0, 'convidado não encerra');
  await closeSheet(phones.get(guest));
  if (guesser !== 'Ana') {
    await openTab(ana);
    await ana.locator('[data-faz="opcao"]', { hasText: 'Encerrar a partida' }).click();
    await ana.locator('.ask-dialog [value="yes"]').click();
    await until(async () => (await g.locator('.ask-dialog').count()) === 0, 'a pergunta velha some');
  } else {
    await g.locator('.ask-dialog [value="no"]').click();
    await openTab(ana);
    await ana.locator('[data-faz="opcao"]', { hasText: 'Encerrar a partida' }).click();
    await ana.locator('.ask-dialog [value="yes"]').click();
  }
  await until(() => has(bia, '.final'), 'a partida acaba para todo mundo');
  await openTab(ana);
  assert.equal(await ana.locator('[data-faz="opcao"]').count(), 0, 'no fim não tem o que encerrar');
  await closeSheet(ana);

  step('recarregar volta direto para a sala; pelo endereço do jogo, aparece "Voltar para a sala"');
  await bia.reload();
  await until(() => has(bia, '.final'), 'Bia de volta');
  await bia.goto(`${ORIGIN}/sem-eco/?${Q}`);
  await bia.click('[data-action="resume"]');
  await until(() => has(bia, '.final'), 'Bia de volta pelo botão');

  step('o nome já vem escrito nos outros jogos');
  for (const id of gameIds) {
    await bia.goto(`${ORIGIN}/${id}/?${Q}`);
    assert.equal(await bia.inputValue('[data-draft="name"]'), 'Bia', id);
  }
});
