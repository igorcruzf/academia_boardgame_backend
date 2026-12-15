// Passar a organização: na mesa da Igoteca e em cada jogo com sala. Quem recebe passa a levar a mesa, e
// continua organizando na sala seguinte e na volta. Uso e preparo: ver mesa.e2e.mjs.
import assert from 'node:assert/strict';
import { ORIGIN, Q, sleep, until, step, phone, phones, shot, codeOf, together, openTab, openShelf, run } from './mesa-util.mjs';

const names = ['Ana', 'Bia', 'Caio', 'Duda', 'Eva'];
const table = (page) => page.locator('#mesa').innerText();
const notice = (page) => page.evaluate(() => {
  const l = document.querySelector('#igoteca-mesa')?.shadowRoot.querySelector('.lembrete');
  return l && !l.hidden ? l.innerText : '';
});
/** Quem a Mesa deste celular diz que organiza: só ele vê "Voltar todo mundo". */
async function leads(page) {
  await openTab(page);
  const yes = await page.locator('.folha [data-faz="casa"]').count();
  await page.locator('.folha [data-faz="fecha"]').click();
  return !!yes;
}
async function onlyLeader(name, where) {
  for (const n of names) await until(async () => (await leads(phones.get(n))) === (n === name), `${where}: ${n} ${n === name ? 'organiza' : 'não organiza'}`);
}
const homeLeader = async (name) => {
  for (const n of names) await until(async () => new RegExp(`${name}\\n(você, )?organiza`).test(await table(phones.get(n))), `${n} vê que ${name} organiza a mesa`);
};

await run(async () => {
  const ana = await phone('Ana');
  await ana.goto(`${ORIGIN}/?${Q}`);
  await ana.locator('[data-mesa="abrir"]').click();
  await ana.locator('#mesa [name="nome"]').fill('Ana');
  await ana.locator('#mesa button[type="submit"]').click();
  await ana.locator('.mesa-gente').waitFor();
  const code = codeOf(ana.url());
  for (const n of names.slice(1)) {
    const p = await phone(n);
    await p.goto(`${ORIGIN}/?sala=${code}&${Q}`);
    await p.locator('#mesa [name="nome"]').fill(n);
    await p.locator('#mesa button[type="submit"]').click();
  }
  await together('', names);

  step('na Igoteca: a Ana toca no Caio e passa a organização');
  const caio = phones.get('Caio');
  await caio.locator('.pessoa', { hasText: 'Ana' }).click();
  assert.equal(await caio.locator('[data-mesa="outro"]').count(), 0, 'convidado só vota');
  await caio.locator('[data-mesa="nao"]').click();
  await ana.locator('.pessoa', { hasText: 'Caio' }).click();
  await shot('Ana', '01-opcoes');
  await ana.locator('[data-mesa="sim"]').click();
  await until(async () => /quem organiza é você/.test(await notice(caio)), 'Caio fica sabendo');
  await until(async () => /Caio agora organiza/.test(await notice(phones.get('Bia'))), 'Bia fica sabendo');
  await homeLeader('Caio');
  await shot('Caio', '02-recebeu');

  step('votar para tirar continua no mesmo lugar');
  await caio.locator('.pessoa', { hasText: 'Ana' }).click();
  await caio.locator('[data-mesa="outro"]').click();
  await until(async () => /Querem tirar Ana/.test(await table(phones.get('Bia'))), 'voto');
  await caio.locator('.pessoa', { hasText: 'Ana' }).click();
  await caio.locator('[data-mesa="outro"]').click();
  await until(async () => !/Querem tirar Ana/.test(await table(phones.get('Bia'))), 'voto desfeito');

  let host = 'Caio';
  await caio.locator('.tile-acoes [data-jogar="sem-eco"]').click();
  await caio.locator('[data-faz="leva"]').click();
  const games = ['sem-eco', 'notas', 'noite-feliz', 'termometro', 'cifra', 'impostor', 'ponteiro', 'efeito-manada', 'oraculo', 'academia'];
  for (const [i, id] of games.entries()) {
    const dir = id === 'academia' ? 'academia_boardgame' : id;
    await together(dir, names);
    const next = names[(names.indexOf(host) + (i ? 2 : 1)) % names.length];
    step(`${id}: ${host} trouxe a mesa e passa para ${next}`);
    await onlyLeader(host, id);
    const from = phones.get(host);
    const to = phones.get(next);
    if (id === 'academia') {
      assert.equal(await to.getByRole('button', { name: /^Passar a organização/ }).count(), 0);
      await shot(host, `${id}-pessoas`);
      await from.getByRole('button', { name: `Passar a organização para ${next}` }).click();
    } else {
      await to.locator('[data-action="people"]').first().click();
      assert.equal(await to.locator('[data-mesa-passa]').count(), 0, 'convidado não passa');
      await to.locator('button[data-action="peopleClose"]').click();
      await from.locator('[data-action="people"]').first().click();
      assert.equal(await from.locator('[data-mesa-passa]').count(), names.length - 1);
      await sleep(400);
      await shot(host, `${id}-pessoas`);
      await from.locator('li', { hasText: next }).locator('[data-mesa-passa]').click();
    }
    await sleep(400);
    if (!i) await shot(host, '03-confirma');
    await from.locator('.folha [data-faz="passaMesmo"]').click();
    if (id !== 'academia') await from.locator('button[data-action="peopleClose"]').click();
    await until(async () => /quem organiza é você/.test(await notice(to)), `${next} fica sabendo`);
    await onlyLeader(next, id);
    if (id !== 'academia') await until(async () => (await to.locator('[data-action="start"]').count()) && !(await from.locator('[data-action="start"]').count()), `${id}: só ${next} começa a partida`);
    host = next;
    if (games[i + 1]) {
      await openShelf(to);
      await to.locator(`.jogo[data-id="${games[i + 1]}"]`).click();
      await to.locator('[data-faz="leva"]').click();
    }
  }

  step(`${host} traz todo mundo de volta e continua organizando a mesa`);
  assert.notEqual(host, 'Caio', 'o teste precisa que a organização tenha mudado no caminho');
  await openTab(phones.get(host));
  await phones.get(host).locator('[data-faz="casa"]').click();
  assert.equal(await together('', names), code);
  await homeLeader(host);
  await shot(host, '04-volta');
  for (const n of names) await phones.get(n).reload();
  await together('', names);
  await homeLeader(host);

  step('quem recebeu a organização espia a Igoteca, volta para o jogo e continua organizando');
  await phones.get(host).locator('.tile-acoes [data-jogar="impostor"]').click();
  await phones.get(host).locator('[data-faz="leva"]').click();
  const room = await together('impostor', names);
  const pass = async (from, name) => {
    await from.locator('[data-action="people"]').first().click();
    await from.locator('li', { hasText: name }).locator('[data-mesa-passa]').click();
    await from.locator('.folha [data-faz="passaMesmo"]').click();
    await from.locator('button[data-action="peopleClose"]').click();
  };
  const other = names.find((n) => n !== host && n !== 'Ana');
  await pass(phones.get(host), other);
  await onlyLeader(other, 'impostor');
  const peek = phones.get(other);
  await peek.goto(`${ORIGIN}/?sala=${code}&${Q}`);
  await peek.locator('[data-mesa="vai"]').click();
  await together('impostor', names);
  await sleep(3000);
  await onlyLeader(other, 'impostor depois de espiar');

  step('Impostor: quem entrou no meio da rodada e recebeu a organização consegue abrir a votação');
  await peek.locator('[data-action="start"]').first().click();
  await ana.locator('.order').waitFor();
  const zoe = await phone('Zoe');
  await zoe.goto(`${ORIGIN}/impostor/?sala=${room}&${Q}`);
  await zoe.locator('[data-draft="name"]').fill('Zoe');
  await zoe.locator('[data-draft="name"]').press('Enter');
  await zoe.locator('.order').waitFor();
  assert.equal(await zoe.locator('[data-action="openVote"]').count(), 0);
  await pass(peek, 'Zoe');
  await zoe.locator('[data-action="openVote"]').click();
  await ana.locator('.target').first().waitFor();
  await ana.locator('.target').first().click();
  await zoe.locator('[data-action="closeVote"]:not([disabled])').waitFor();
});
