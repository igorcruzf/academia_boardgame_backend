// Gera lib/dist/salas.js (navegador via <script>, e require no Node) e lib/dist/salas.mjs (import).
import { build } from 'esbuild';

const common = { entryPoints: ['lib/src/index.ts'], bundle: true, target: 'es2019', legalComments: 'none' };
const banner = '/* salas.js — salas de jogo da Igoteca. Gerado por lib/build.mjs; não edite à mão. */';

await build({
  ...common,
  format: 'iife',
  globalName: 'Salas',
  outfile: 'lib/dist/salas.js',
  banner: { js: banner },
  footer: { js: 'if (typeof module !== "undefined" && module.exports) module.exports = Salas;' },
});
await build({ ...common, format: 'esm', outfile: 'lib/dist/salas.mjs', banner: { js: banner } });
console.log('lib/dist/salas.js e lib/dist/salas.mjs gerados');
