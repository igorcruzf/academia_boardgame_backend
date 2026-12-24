// Desenha a prévia do link (og.png) de um jogo: a capa da estante em 1200 × 630.
//
//   node lib/e2e/og.mjs <pasta com todos os repositórios> <chrome> <jogo> <saída.png>
import { ORIGIN, phone, run } from './mesa-util.mjs';

await run(async () => {
  const page = await phone('previa');
  await page.setViewportSize({ width: 1200, height: 630 });
  await page.goto(`${ORIGIN}/`, { waitUntil: 'networkidle' });
  await page.evaluate(async (id) => {
    const cover = Mesa.capa(IGOTECA_JOGOS.find((j) => j.id === id));
    document.body.innerHTML = `<style>.capa { width: 1200px; height: 630px; aspect-ratio: auto; border-radius: 0; }</style>
      <div class="tile-capa" style="position: fixed; inset: 0">${cover}</div>`;
    await document.fonts.ready;
  }, process.argv[4]);
  await page.screenshot({ path: process.argv[5] });
});
