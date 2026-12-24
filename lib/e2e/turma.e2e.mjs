// Ponta a ponta da mesa na página da Igoteca: a turma se junta lá, vai para os jogos e volta para a
// mesma mesa, com todo mundo na lista. Uso e preparo: ver mesa.e2e.mjs.
import assert from 'node:assert/strict';
import { ORIGIN, Q, catalog, sleep, until, step, phone, phones, shot, scene, at, codeOf, together, openTab, openShelf, run } from './mesa-util.mjs';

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
/** Todos na Igoteca, na mesa `code`, e cada um vê todo mundo presente. */
async function home(code, names) {
  assert.equal(await together('', names), code, 'a mesma mesa de antes');
  for (const n of names) await until(async () => (await here(phones.get(n))) === names.length, `${n} vê ${names.length} presentes`);
  for (const n of names) assert.ok(!/A mesa está no/.test(await table(phones.get(n))), `${n}: a mesa voltou`);
}

await run(async () => {
  step('sem mesa, a Igoteca segue igual: Jogar abre o jogo');
  const ana = await phone('Ana');
  await ana.goto(`${ORIGIN}/?${Q}`);
  await ana.locator('[data-mesa="abrir"]').waitFor();
  await shot('Ana', '01-sem-mesa');
  assert.equal(await ana.locator('.tile').count(), catalog.window.IGOTECA_JOGOS.length);

  step('Ana abre a mesa e os outros entram pelo link ou pelo código');
  await ana.locator('[data-mesa="abrir"]').click();
  await ana.locator('#mesa button[type="submit"]').click();
  assert.match(await table(ana), /Escreva seu nome/);
  await ana.locator('#mesa [name="nome"]').fill('Ana');
  await shot('Ana', '02-abrir');
  await ana.locator('#mesa button[type="submit"]').click();
  await ana.locator('[data-mesa="convida"]').click();
  await ana.locator('.qr').waitFor();
  const code = codeOf(ana.url());
  assert.equal(await ana.locator('.codigo').innerText(), code);
  assert.equal(await ana.locator('.folha [data-faz="estante"]').count(), 0);
  await ana.locator('[data-faz="fecha"]').click();
  for (const n of ['Bruno', 'Carla', 'Davi']) {
    const p = await phone(n);
    await p.goto(`${ORIGIN}/?sala=${code}&${Q}`);
    await p.locator('#mesa [name="nome"]').fill(n);
    if (n === 'Bruno') await shot('Bruno', '03-entrar');
    await p.locator('#mesa button[type="submit"]').click();
  }
  const edu = await phone('Edu');
  await edu.goto(`${ORIGIN}/?${Q}`);
  await edu.locator('[data-mesa="entrar"]').click();
  await edu.locator('#mesa [name="code"]').fill(code.toLowerCase());
  await edu.locator('#mesa [name="nome"]').fill('Edu');
  await edu.locator('#mesa button[type="submit"]').click();
  const names = ['Ana', 'Bruno', 'Carla', 'Davi', 'Edu'];
  await home(code, names);
  const bruno = phones.get('Bruno');
  assert.match(await ana.locator('#gente').innerText(), /5 pessoas/, 'a estante filtra pela mesa');
  await sleep(400);
  await shot('Ana', '04-mesa');
  await shot('Bruno', '05-mesa-convidado');

  step('convidado vê o jogo, mas quem leva é a Ana');
  await bruno.locator('.tile-acoes [data-jogar="cifra"]').click();
  await until(async () => (await bruno.locator('.folha').innerText()).includes('Quem troca de jogo é Ana'), 'aviso');
  await bruno.locator('[data-faz="fecha"]').click();

  step('vai para o Cifra, depois Academia, e volta para a mesma mesa');
  await pick(ana, 'cifra');
  await together('cifra', names);
  await openShelf(ana);
  await ana.locator('.jogo[data-id="academia"]').click();
  await ana.locator('[data-faz="leva"]').click();
  await together('academia_boardgame', names);
  await openShelf(ana);
  await ana.locator('[data-faz="fecha"]').click();
  await openTab(ana);
  await sleep(500);
  await shot('Ana', '06-aba');
  await ana.locator('[data-faz="casa"]').click();
  await until(async () => (await scene(bruno)).includes('Igoteca'), 'cena da volta');
  await sleep(700);
  await shot('Bruno', '07-cena-volta');
  await home(code, names);
  await shot('Carla', '08-de-volta');

  step('quem passa na Igoteca no meio do jogo vê onde a turma está e pode ir para lá');
  await pick(ana, 'notas');
  await together('notas', names);
  await bruno.goto(`${ORIGIN}/?${Q}`);
  await until(async () => /A mesa está no Notas/.test(await table(bruno)), 'Bruno vê onde a mesa está');
  await until(async () => (await here(bruno)) === 1, 'os outros aparecem no jogo');
  assert.match(await table(bruno), /no Notas/);
  await shot('Bruno', '09-no-jogo');
  await bruno.locator('[data-mesa="vai"]').click();
  await together('notas', names);

  step('um celular dorme no jogo; a mesa volta e já sai de novo: ele alcança');
  const davi = phones.get('Davi');
  const asleep = davi.url();
  await davi.goto('about:blank');
  const awake = names.filter((n) => n !== 'Davi');
  await goHome(ana);
  await together('', awake);
  await pick(ana, 'impostor');
  await together('impostor', awake);
  await davi.goto(asleep);
  await together('impostor', names);

  step('gente nova entra pelo QR code da Igoteca no meio do jogo e cai no jogo');
  const fabi = await phone('Fabi');
  await fabi.goto(`${ORIGIN}/?sala=${code}&${Q}`);
  await fabi.locator('#mesa [name="nome"]').fill('Fabi');
  await fabi.locator('#mesa button[type="submit"]').click();
  const six = [...names, 'Fabi'];
  await together('impostor', six);
  await goHome(ana);
  await home(code, six);

  step('jogo de um celular só: a volta da Ana libera a mesa');
  await pick(ana, 'duvido');
  await until(() => at(ana, 'duvido'), 'Ana no Duvido!');
  await bruno.locator('[data-faz="entendi"]').click();
  await until(async () => /no celular de Ana/.test(await table(bruno)), 'Bruno sabe com quem está');
  // fechar o aviso não fecha o caminho: a aba continua, mesmo recarregando
  await ana.locator('.lembrete [data-faz="dispensa"]').click();
  await ana.reload();
  await sleep(1000);
  assert.ok(!(await ana.locator('.lembrete').isVisible()));
  await shot('Ana', '12-aba-um-celular');
  await sleep(2000);
  await openTab(ana);
  await ana.locator('.folha a.botao').click();
  await home(code, six);

  step('quem chama de volta some: outra pessoa segura a mesa');
  await pick(ana, 'termometro');
  await together('termometro', six);
  await goHome(ana);
  await until(async () => (await scene(bruno)).includes('Igoteca'), 'cena');
  const lost = ana.url();
  await ana.goto('about:blank');
  const five = six.filter((n) => n !== 'Ana');
  await together('', five);
  for (const n of five) await until(async () => (await here(phones.get(n))) === 5, `${n} vê os cinco`);
  await ana.goto(lost);
  await home(code, six);

  step('tirar alguém, sair, e a mesa continua depois de recarregar');
  for (const n of ['Ana', 'Bruno', 'Carla']) {
    const p = phones.get(n);
    if (!(await p.locator('.pessoa', { hasText: 'Edu' }).count())) break;
    await p.locator('.pessoa', { hasText: 'Edu' }).click();
    // quem organiza também pode passar a organização: o voto é o segundo botão
    await p.locator(n === 'Ana' ? '[data-mesa="outro"]' : '[data-mesa="sim"]').click();
    if (n === 'Ana') { await until(async () => /Querem tirar Edu/.test(await table(bruno)), 'aviso da votação'); await shot('Bruno', '10-votacao'); }
    await sleep(500);
  }
  await until(async () => /votou para tirar você/.test(await table(edu)), 'Edu fica sabendo');
  const carla = phones.get('Carla');
  await carla.locator('[data-mesa="sai"]').click();
  await carla.locator('[data-mesa="sim"]').click();
  await carla.locator('[data-mesa="abrir"]').waitFor();
  await carla.reload();
  await carla.locator('[data-mesa="abrir"]').waitFor();
  await ana.goto(`${ORIGIN}/?${Q}`);
  await home(code, ['Ana', 'Bruno', 'Davi', 'Fabi']);

  step('código errado explica o que fazer');
  await carla.locator('[data-mesa="entrar"]').click();
  await carla.locator('#mesa [name="code"]').fill('ZZZZ');
  await carla.locator('#mesa [name="nome"]').fill('Carla');
  await carla.locator('#mesa button[type="submit"]').click();
  await until(async () => /Mesa não encontrada/.test(await table(carla)), 'mesa não encontrada', 30000);
  await shot('Carla', '11-nao-achou');
});
