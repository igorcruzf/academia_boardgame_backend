// Casos difíceis da volta à mesa da Igoteca: relógio adiantado, Voltar do navegador, cada um voltando
// por conta própria e celular que acorda tarde. Uso e preparo: ver mesa.e2e.mjs.
import assert from 'node:assert/strict';
import { ORIGIN, Q, sleep, until, step, phone, phones, scene, at, codeOf, together, openTab, run } from './mesa-util.mjs';

const table = (page) => page.locator('#mesa').innerText();
const here = (page) => page.locator('.mesa-gente li:not(.longe)').count();
const pick = async (page, id) => {
  await page.locator(`.tile-acoes [data-jogar="${id}"]`).click();
  await page.locator('[data-faz="leva"]').click();
};
const goHome = async (page) => {
  await openTab(page);
  await page.locator('[data-faz="casa"]').click();
};
const enter = async (page, code, name) => {
  await page.goto(`${ORIGIN}/?sala=${code}&${Q}`);
  await page.locator('#mesa [name="nome"]').fill(name);
  await page.locator('#mesa button[type="submit"]').click();
};

await run(async () => {
  const ana = await phone('Ana');
  await ana.goto(`${ORIGIN}/?${Q}`);
  await ana.locator('[data-mesa="abrir"]').click();
  await ana.locator('#mesa [name="nome"]').fill('Ana');
  await ana.locator('#mesa button[type="submit"]').click();
  await ana.locator('.mesa-gente').waitFor();
  const code = codeOf(ana.url());
  const bia = await phone('Bia');
  await bia.context().addInitScript(() => { const now = Date.now.bind(Date); Date.now = () => now() + 120000; });
  await enter(bia, code, 'Bia');
  await enter(await phone('Caio'), code, 'Caio');
  const caio = phones.get('Caio');
  const trio = ['Ana', 'Bia', 'Caio'];
  await together('', trio);

  step('a estante acompanha a mesa, mas respeita quem escolheu à mão; a pergunta devolve o foco');
  await until(async () => /3 pessoas/.test(await ana.locator('#gente').innerText()), 'três');
  await ana.locator('[data-acao="mais"]').click();
  await bia.goto('about:blank');
  await until(async () => (await here(ana)) === 2, 'Bia saiu da tela');
  assert.match(await ana.locator('#gente').innerText(), /4 pessoas/);
  await ana.locator('[data-mesa="sai"]').click();
  await ana.locator('[data-mesa="nao"]').click();
  assert.equal(await ana.evaluate(() => document.activeElement.dataset.mesa), 'sai');
  await bia.goto(`${ORIGIN}/?sala=${code}&${Q}`);
  await together('', trio);

  step('relógio adiantado de quem ficou no jogo não trava a próxima ida');
  await pick(ana, 'notas');
  await together('notas', trio);
  await bia.locator('#app button').first().waitFor();
  await goHome(ana);
  await bia.locator('[data-faz="fica"]').click();
  await together('', ['Ana', 'Caio']);
  await pick(ana, 'impostor');
  await together('impostor', ['Ana', 'Caio']);

  step('Voltar e Avançar no navegador não fazem a turma perder a mesa');
  await ana.goBack();
  await until(() => at(ana, ''), 'Ana espia a Igoteca');
  await ana.locator('.mesa-gente').waitFor();
  await until(async () => /A mesa está no Impostor/.test(await table(ana)), 'sabe onde a mesa está');
  await ana.goForward();
  await together('impostor', ['Ana', 'Caio']);

  step('quem entrou pelo QR code do jogo também sabe voltar');
  await ana.locator('[data-action="share"]').first().click();
  await ana.locator('.qr').waitFor();
  await ana.evaluate(() => { Object.defineProperty(navigator, 'share', { value: undefined }); navigator.clipboard.writeText = async (t) => { window.copied = t; }; });
  await ana.locator('[data-faz="enviaLink"]').click();
  const invite = await ana.evaluate(() => window.copied);
  await ana.locator('.folha [data-faz="fecha"]').click();
  assert.match(invite, new RegExp(`mesa=${code}[A-Z]{4}`));
  const duda = await phone('Duda');
  await duda.goto(`${invite}&${Q}`);
  await duda.locator('input:visible').first().fill('Duda');
  await duda.locator('input:visible').first().press('Enter');
  await together('impostor', ['Ana', 'Caio', 'Duda']);
  // um link com a mesa errada não troca a que o aparelho já sabe
  await duda.goto(`${invite.replace(/mesa=[A-Z]{8}/, 'mesa=QQQQZZZZ')}&${Q}`);
  await together('impostor', ['Ana', 'Caio', 'Duda']);
  await openTab(duda);
  assert.match(await duda.locator('.folha a.botao').getAttribute('href'), new RegExp(code));
  await duda.locator('[data-faz="fecha"]').click();
  await goHome(ana);
  assert.equal(await together('', ['Ana', 'Caio', 'Duda']), code);
  await bia.goto(`${ORIGIN}/?sala=${code}&${Q}`);
  const all = ['Ana', 'Bia', 'Caio', 'Duda'];
  await together('', all);
  for (const n of all) await until(async () => (await here(phones.get(n))) === 4 && !/A mesa está no/.test(await table(phones.get(n))), `${n} vê a mesa inteira`);

  step('um celular que acorda tarde não ressuscita uma ida que já acabou');
  await pick(ana, 'notas');
  await together('notas', all);
  const asleep = bia.url();
  await bia.goto('about:blank');
  const three = ['Ana', 'Caio', 'Duda'];
  await goHome(ana);
  await together('', three);
  await pick(ana, 'impostor');
  await together('impostor', three);
  await goHome(ana);
  await together('', three);
  for (const n of three) await phones.get(n).reload();
  await together('', three);
  await bia.goto(asleep);
  await together('', all);
  await sleep(7000);
  for (const n of all) {
    assert.ok(at(phones.get(n), ''), `${n} continua na Igoteca`);
    assert.equal(await scene(phones.get(n)), '');
    assert.ok(!/A mesa está no/.test(await table(phones.get(n))), `${n}: ninguém está no jogo`);
  }

  step('cada um voltou por conta própria: quem chega depois não é mandado para um jogo vazio');
  await pick(ana, 'impostor');
  await together('impostor', all);
  await sleep(15000); // a ida deixa de ser "agora"
  for (const n of three) await phones.get(n).goto(`${ORIGIN}/?${Q}`);
  await bia.goto('about:blank');
  await together('', three);
  const eva = await phone('Eva');
  await enter(eva, code, 'Eva');
  await eva.locator('.mesa-gente').waitFor();
  await sleep(9000);
  assert.ok(at(eva, ''), 'Eva fica na mesa');
  assert.equal(await scene(eva), '');
  assert.match(await table(eva), /A mesa está no Impostor/, 'mas pode ir, se quiser');
  await bia.goto(`${ORIGIN}/?${Q}`);
  await together('', [...all, 'Eva']);
  await until(async () => (await here(ana)) === 5, 'todos de volta');
  await sleep(43000);
  await bia.goto('about:blank');
  await until(async () => (await here(ana)) === 4, 'Bia saiu de novo');
  assert.ok(!/A mesa está no/.test(await table(ana)), 'com todos de volta, aquela ida acabou de vez');

  step('celular bloqueado na hora da saída vai junto ao acordar, mesmo com quem levou ainda parecendo estar aqui');
  // Tela bloqueada: a conexão cai sem avisar e os relógios da página param.
  const sleeper = await phone('Gil');
  await sleeper.addInitScript(() => {
    const Real = window.WebSocket;
    const open = new Set();
    window.WebSocket = class extends Real { constructor(...a) { if (window.asleep) a[0] = 'ws://localhost:1/'; super(...a); open.add(this); } };
    window.lock = () => { window.asleep = true; for (const s of open) { s.onmessage = null; s.close(); } };
    window.unlock = () => { window.asleep = false; window.dispatchEvent(new Event('online')); };
  });
  await enter(sleeper, code, 'Gil');
  await sleeper.locator('.mesa-gente').waitFor();
  await bia.goto(`${ORIGIN}/?${Q}`);
  await together('', [...all, 'Eva', 'Gil']);
  await sleep(1500);
  await sleeper.evaluate(() => window.lock());
  await sleep(3000);
  await pick(ana, 'impostor');
  await together('impostor', [...all, 'Eva']);
  await sleep(14000);
  assert.ok(at(sleeper, ''), 'Gil dormia');
  await sleeper.evaluate(() => window.unlock());
  await together('impostor', [...all, 'Eva', 'Gil']);
  await goHome(ana);
  await together('', [...all, 'Eva', 'Gil']);

  step('quem levou a turma foi embora e os outros voltaram sozinhos: quem chega não vai para o jogo vazio');
  const five = [...all, 'Eva', 'Gil'];
  await together('', five);
  await pick(ana, 'impostor');
  await together('impostor', five);
  await ana.goto('about:blank');
  await sleep(15000);
  await bia.goto(`${ORIGIN}/?${Q}`);
  await caio.goto(`${ORIGIN}/?${Q}`);
  await together('', ['Bia', 'Caio']);
  const fabi = await phone('Fabi');
  await enter(fabi, code, 'Fabi');
  await fabi.locator('.mesa-gente').waitFor();
  await sleep(9000);
  assert.ok(at(fabi, ''), 'Fabi fica na mesa');
  assert.equal(await scene(fabi), '');

  step('a turma se junta e sai na mesma hora, com o relógio de quem leva um pouco adiantado: vai todo mundo');
  const lia = await phone('Lia');
  await lia.context().addInitScript(() => { const now = Date.now.bind(Date); Date.now = () => now() + 1000; });
  await lia.goto(`${ORIGIN}/?${Q}`);
  await lia.locator('[data-mesa="abrir"]').click();
  await lia.locator('#mesa [name="nome"]').fill('Lia');
  await lia.locator('#mesa button[type="submit"]').click();
  await lia.locator('.mesa-gente').waitFor();
  const quick = ['Malu', 'Nina', 'Otto'];
  for (const n of quick) {
    const p = await phone(n);
    await p.goto(`${ORIGIN}/?sala=${codeOf(lia.url())}&${Q}`);
    await p.locator('#mesa [name="nome"]').fill(n);
  }
  await lia.locator('.tile-acoes [data-jogar="notas"]').click();
  await Promise.all(quick.map((n) => phones.get(n).locator('#mesa button[type="submit"]').click()));
  await until(async () => (await here(lia)) === 4, 'os quatro na mesa');
  await lia.locator('[data-faz="leva"]').click();
  await together('notas', ['Lia', ...quick]);
});
