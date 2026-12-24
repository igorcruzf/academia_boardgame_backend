// Mesa de ensaio: uma pessoa joga no navegador do computador, e as outras são celulares simulados que obedecem por
// linha de comando. Nada sai deste computador.
//
//   MESA_PORTA=4105 node lib/e2e/ensaio.mjs <pasta com todos os repositórios> <chrome> <jogo>
//
// Abra o endereço que aparece, com o `?brokers=…` junto, e crie a sala. Em outro terminal (no Windows, o Git Bash):
//
//   curl -d '{"sala":"ABCD","nomes":["Bia","Caio","Duda"]}' localhost:4103/entra
//   curl localhost:4103/telas
//   curl -d '{"nome":"Bia","onde":"[data-action=\"captain\"]"}' localhost:4103/toca
//   curl -d '{"nome":"Bia","onde":"[data-draft=\"clue0\"]","texto":"sino"}' localhost:4103/escreve
//   curl -d '{"nome":"Bia","arquivo":"bia.png"}' localhost:4103/foto
//
// A porta das ordens é a da mesa menos dois. Ctrl+C encerra tudo.
import http from 'node:http';
import { ORIGIN, Q, phone, phones, settled, codeOf } from './mesa-util.mjs';

const game = `${ORIGIN}/${process.argv[4]}/`;
const port = Number(new URL(ORIGIN).port) - 2;

function player(name) {
  if (!phones.has(name)) throw new Error(`Não tem celular simulado chamado ${name}.`);
  return phones.get(name);
}

const orders = {
  /** Entram na sala; sem `sala`, a primeira pessoa cria uma. */
  async entra({ sala: code, nomes: names }) {
    for (const name of names) {
      const p = await phone(name);
      await p.goto(`${game}?${code ? `sala=${code}&` : ''}${Q}`);
      await p.fill('[data-draft="name"]', name);
      await p.click('form[data-form="home"] button[type="submit"]');
      await p.waitForFunction(() => document.documentElement.dataset.screen !== 'home');
      code = code || codeOf(p.url());
    }
    return `sala ${code}`;
  },
  async toca({ nome: name, onde: where }) {
    await settled(player(name));
    await player(name).locator(where).first().click({ timeout: 4000 });
  },
  escreve: ({ nome: name, onde: where, texto: text }) => player(name).fill(where, text),
  foto: ({ nome: name, arquivo: file }) => player(name).screenshot({ path: file }),
  /** O que está escrito na tela de cada um. */
  async telas() {
    const texts = await Promise.all([...phones].map(async ([name, p]) => `== ${name}\n${await p.innerText('#app')}`));
    return texts.join('\n\n');
  },
};

http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  try {
    const answer = await orders[req.url.slice(1)](JSON.parse(body || '{}'));
    res.end(typeof answer === 'string' ? answer : 'ok');
  } catch (e) {
    res.writeHead(500).end(e.message);
  }
}).listen(port, '127.0.0.1', () => console.log(`Abra ${game}?${Q}`));
