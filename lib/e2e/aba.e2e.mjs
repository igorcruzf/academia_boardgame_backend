// A aba "Mesa" aparece em todos os jogos, na sala de espera e com a partida rolando, sem cobrir botões.
// Uso e preparo: ver mesa.e2e.mjs.
import assert from 'node:assert/strict';
import { ORIGIN, Q, sleep, until, step, phone, phones, shot, at, together, openTab, openShelf, run } from './mesa-util.mjs';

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
  const games = ['sem-eco', 'notas', 'noite-feliz', 'termometro', 'cifra', 'impostor', 'ponteiro', 'efeito-manada', 'oraculo', 'academia'];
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
    if (!i) await shot('Bruno', 'painel-convidado');
    await bruno.locator('.folha [data-faz="fecha"]').click();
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
});
