// Ponta a ponta da Mesa da Igoteca (mesa.js): uma turma passa por todos os jogos da estante sem
// digitar código de novo. Serve a Igoteca na raiz e cada jogo na sua pasta, como no GitHub Pages.
//
// Uso: node lib/e2e/mesa.e2e.mjs <pasta com todos os repositórios> [caminho do chrome] [parte]
// A parte, neste e nos outros que passam por todos os jogos: `notas,cifra` só passa por esses jogos; `casos`, só pelos
// casos do fim. Sem ela, tudo. Partes diferentes rodam ao mesmo tempo, cada uma com a sua MESA_PORTA.
//
// O Academia precisa estar compilado para o retransmissor daqui:
//   VITE_MQTT_BROKERS=ws://localhost:4001/mqtt npx vite build --outDir <pasta> --emptyOutDir   (na pasta dele)
// e indicado em ACADEMIA_DIST=<pasta>. Sem isso, usa o dist dele.
import assert from 'node:assert/strict';
import { ORIGIN, Q, tour, cases, sleep, until, step, phone, phones, all, shot, scene, at, codeOf, together, openTab, openShelf, run } from './mesa-util.mjs';

await run(async () => {
  step('QR code e convite');
  const ana = await phone('Ana');
  await ana.goto(`${ORIGIN}/oraculo/?${Q}`);
  await ana.locator('[data-draft="name"]').fill('Ana');
  await ana.locator('[data-form="home"] button[type="submit"]').click();
  await ana.locator('[data-action="share"]').first().click();
  await ana.locator('.qr').waitFor();
  await sleep(500);
  await shot('Ana', '01-convite');
  const first = codeOf(ana.url());
  assert.equal(await ana.locator('.codigo').innerText(), first);
  await ana.locator('[data-faz="fecha"]').click();

  for (const n of ['Bruno', 'Carla', 'Davi', 'Edu']) {
    const p = await phone(n);
    await p.goto(`${ORIGIN}/oraculo/?sala=${first}&${Q}`);
    await p.locator('[data-draft="name"]').fill(n);
    await p.locator('[data-form="home"] button[type="submit"]').click();
  }
  const names = all().map(([n]) => n);
  await together('oraculo', names);

  step('quem não organiza vê a estante, mas não leva a mesa');
  const bruno = phones.get('Bruno');
  await openShelf(bruno);
  await bruno.locator('.jogo[data-id="cifra"]').click();
  await until(async () => (await bruno.locator('.folha').innerText()).includes('Quem troca de jogo é Ana'), 'aviso de quem organiza');
  assert.equal(await bruno.locator('[data-faz="leva"]').count(), 0);
  await bruno.locator('[data-faz="fecha"]').click();

  step('cancelar a troca solta todo mundo');
  await openShelf(ana);
  await sleep(700);
  await shot('Ana', '02-estante');
  await ana.locator('.jogo[data-id="cifra"]').click();
  await ana.locator('[data-faz="leva"]').waitFor();
  await sleep(300);
  await shot('Ana', '03-detalhe');
  await ana.locator('[data-faz="leva"]').click();
  await until(async () => (await scene(bruno)).includes('Cifra'), 'Bruno vê a cena');
  await ana.locator('[data-faz="desiste"]').click();
  await until(async () => (await scene(bruno)) === '' && (await scene(ana)) === '', 'a cena some');
  await until(async () => (await bruno.locator('.lembrete').innerText()).includes('desistiu'), 'Bruno fica sabendo');
  await sleep(5500);
  assert.ok(at(bruno, 'oraculo') && at(ana, 'oraculo'), 'ninguém foi embora');

  // sai do Oráculo e volta para ele
  const route = tour.filter((g) => g.id !== 'oraculo');
  if (route.length) route.push({ id: 'oraculo', dir: 'oraculo' });
  const codes = new Set([first]);
  for (const { id, dir } of route) {
    step(`a mesa vai para ${id}`);
    await openShelf(ana);
    await ana.locator(`.jogo[data-id="${id}"]`).click();
    await ana.locator('[data-faz="leva"]').click();
    if (id === 'cifra') {
      await sleep(1900);
      await shot('Carla', '04-cena');
      await until(async () => at(phones.get('Carla'), dir) && (await scene(phones.get('Carla'))).includes('Próximo jogo'), 'a mesma mesa do outro lado');
      await shot('Carla', '05-chegada');
    }
    const code = await together(dir, names);
    assert.ok(!codes.has(code), 'sala nova a cada jogo');
    codes.add(code);
    await shot('Bruno', `sala-${id}`);
  }

  if (!cases) return;

  step('quem fica pode ir depois; quem estava com a aba fechada é chamado ao voltar');
  const carla = phones.get('Carla');
  const davi = phones.get('Davi');
  const daviUrl = davi.url();
  await davi.goto('about:blank');
  await openShelf(ana);
  await ana.locator('.jogo[data-id="notas"]').click();
  await ana.locator('[data-faz="leva"]').click();
  await carla.locator('[data-faz="fica"]').click();
  await together('notas', ['Ana', 'Bruno', 'Edu']);
  assert.ok(at(carla, 'oraculo'));
  await carla.locator('[data-faz="irTambem"]').waitFor();
  await sleep(600);
  await shot('Carla', '06-lembrete');
  await carla.locator('[data-faz="dispensa"]').click();
  await openTab(carla);
  await sleep(400);
  await shot('Carla', '06-aba');
  await carla.locator('.folha [data-faz="irTambem"]').click();
  await together('notas', ['Ana', 'Bruno', 'Carla', 'Edu']);
  await davi.goto(daviUrl);
  await together('notas', names);

  step('voltar pelo navegador não puxa a pessoa de novo');
  await carla.goBack();
  await until(() => at(carla, 'oraculo'), 'Carla voltou');
  await sleep(6500);
  assert.ok(at(carla, 'oraculo'), 'Carla continua onde quis');
  assert.equal(await scene(carla), '');
  await carla.goForward();
  await together('notas', names);

  step('jogo de um celular só: abre para quem trocou, avisa os outros, e tem volta');
  await openShelf(ana);
  await ana.locator('.jogo[data-id="duvido"]').click();
  await ana.locator('[data-faz="leva"]').click();
  await until(() => at(ana, 'duvido'), 'Ana no Duvido!');
  await until(async () => (await scene(bruno)).includes('o de Ana'), 'Bruno avisado');
  await shot('Bruno', '07-um-celular');
  await bruno.locator('[data-faz="entendi"]').click();
  await ana.locator('.lembrete a').waitFor();
  await shot('Ana', '08-volta');
  await ana.locator('.lembrete a').click();
  await until(() => at(ana, 'notas'), 'Ana de volta');
  await sleep(1500);
  assert.equal(await scene(ana), '', 'a troca antiga não a puxa de novo');

  const move = async (id) => {
    await openShelf(ana);
    await ana.locator(`.jogo[data-id="${id}"]`).click();
    await ana.locator('[data-faz="leva"]').click();
  };

  step('quem trocou recarrega no meio da contagem: a mesa vai do mesmo jeito');
  await move('cifra');
  await until(async () => (await scene(bruno)).includes('Cifra'), 'Bruno vê a cena');
  await ana.reload();
  await together('cifra', names);

  step('duas trocas seguidas enquanto um celular dorme: ele alcança a mesa');
  const asleep = davi.url();
  await davi.goto('about:blank');
  const awake = names.filter((n) => n !== 'Davi');
  await move('impostor');
  await together('impostor', awake);
  await move('ponteiro');
  await together('ponteiro', awake);
  await davi.goto(asleep);
  await together('ponteiro', names);

  step('quem trocou some antes de ir: outra pessoa abre a sala, e ele alcança depois');
  const lost = ana.url();
  await move('termometro');
  await until(async () => (await scene(bruno)).includes('Termômetro'), 'Bruno vê a cena');
  await ana.goto('about:blank');
  const guests = names.filter((n) => n !== 'Ana');
  await until(() => guests.every((n) => at(phones.get(n), 'termometro')), 'os outros foram');
  await bruno.locator('[data-faz="entendi"]:not(.guardado)').waitFor({ timeout: 10000 }); // ninguém fica preso na cena
  await shot('Bruno', '12-esperando');
  await until(async () => (await Promise.all(guests.map((n) => phones.get(n).innerText('body')))).every((t) => guests.every((g) => t.includes(g))), 'os outros juntos na sala nova', 50000);
  const orphan = await together('termometro', guests);
  await ana.goto(lost);
  assert.equal(await together('termometro', names), orphan);
  // quem abriu a sala devolve a organização para quem trouxe a mesa
  const boss = 'Ana';
  for (const n of names) await until(async () => !!(await phones.get(n).locator('[data-action="start"]').count()) === (n === boss), `${n}: organiza a Ana`);

  step('sorteio');
  const host = phones.get(boss);
  await openShelf(host);
  await host.locator('[data-faz="sorteia"]').click();
  await sleep(900);
  await shot(boss, '09-sorteando');
  await host.locator('[data-faz="leva"]').waitFor();
  await sleep(500);
  await shot(boss, '10-sorteado');
  const drawn = await host.locator('[data-faz="leva"]').getAttribute('data-id');
  // a capa que parou na janela é a do jogo sorteado
  const [cover, title] = await host.evaluate(() => {
    const r = document.querySelector('#igoteca-mesa').shadowRoot;
    const box = r.querySelector('.janela').getBoundingClientRect();
    const hit = r.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2).closest('.capa');
    return [hit && hit.className, r.querySelector('.achado h3').innerText];
  });
  assert.ok(cover && cover.includes(`capa-${drawn}`), `a janela mostra ${cover}, o sorteado é ${drawn}`);
  assert.ok(title);
  await host.locator('[data-faz="deNovo"]').click();
  await host.locator('[data-faz="leva"]').waitFor();
  assert.notEqual(await host.locator('[data-faz="leva"]').getAttribute('data-id'), drawn, 'sortear outro traz outro');

  step('sorteio na página da Igoteca');
  const hub = await phone('Visita');
  await hub.goto(`${ORIGIN}/`);
  await sleep(600);
  await shot('Visita', '11-igoteca');
  await hub.locator('#sorteia').click();
  await hub.locator('.folha a.botao').waitFor();
  assert.match(await hub.locator('.folha a.botao').getAttribute('href'), /^\/[a-z_-]+\/$/);
});
