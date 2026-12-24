# Igoteca — salas dos jogos

Duas peças que todos os jogos da [Igoteca](https://igorcruzf.github.io/) usam para ter salas
online sem que cada jogo invente seu próprio login e controle de sessão:

1. **Retransmissor** (`src/`): broker MQTT sobre WebSocket, hospedado no Render.
2. **Biblioteca de salas** (`lib/`): o que cada jogo inclui no navegador (`salas.js`, ~40 KB,
   sem dependências).

## Como uma sala funciona

A partida não mora em nenhum aparelho nem no servidor. Cada sala é um **log de eventos** que todos
os celulares guardam (no `localStorage`) e trocam entre si. Cada celular aplica os mesmos eventos na
mesma ordem com as regras do jogo e chega ao mesmo estado.

- **Mensagens cifradas** (AES-GCM, chave derivada do código da sala) num tópico que é um hash do
  código: o retransmissor não lê nem descobre quais salas existem.
- **Três caminhos ao mesmo tempo**: o retransmissor da Igoteca, o EMQX público e o HiveMQ público.
  Basta um funcionando para o jogo continuar.
- **Quem chega depois** recebe o snapshot retido da sala e pede o que falta aos outros.
- **Ninguém precisa ficar com a página aberta**: fechou a aba, abre de novo e volta como o mesmo
  jogador. Em outro celular, entrar com o mesmo nome pergunta "é você?".
- **Quem organiza** é o primeiro a ter chegado que ainda está participando: se sair ou ficar
  ausente, o próximo assume sozinho.
- **Ausência**: quem passa de um minuto sem sinal fica "ausente" (o jogo deixa de esperar essa
  pessoa) e volta sozinho ao reabrir.
- **Sorteios** usam um gerador com semente do próprio evento, então dão o mesmo resultado em todos
  os aparelhos.

- **Tirar alguém da mesa**: qualquer pessoa vota (`room.voteKick(id)`); a pessoa sai quando
  metade de quem está na mesa vota, e pelo menos duas pessoas (numa mesa de três ou mais ninguém
  tira outro sozinho). Quem foi tirado não volta com a mesma identidade; o aparelho dela avisa.
- **Ações atrasadas**: cada jogo deve recusar ação de uma rodada que já passou (os jogos mandam o
  número da rodada em cada ação). Votos e cortes dizem o estado desejado ("cortar", não
  "inverter"), para dois toques ao mesmo tempo não se anularem.
- **Versão das regras**: `GameDefinition.version` vai para a sala; um celular com outra versão
  recebe `outdated` e mostra "Recarregar".

Limitações conhecidas:

- O que está escondido de um jogador está escondido pela tela, não pela rede: quem abrir as
  ferramentas do navegador consegue ver.
- A cifra afasta curiosos, não um atacante: o código tem 4 letras, então quem escuta um broker
  público consegue descobrir o código de uma sala por tentativa e, com ele, ler e mandar eventos.
  É feito para jogos entre amigos; não coloque nada sigiloso numa sala.
- O log não é compactado. Uma partida longa fica na casa de dezenas de KB; snapshots acima de
  400 KB não são publicados (quem entra pede o log aos outros).

## Usando a biblioteca num jogo

O jogo descreve só as regras:

```js
const GAME = {
  id: 'meu-jogo',
  maxPlayers: 12,
  setup(options, ctx) { return { placar: 0 }; },
  apply(state, ev, ctx) {
    // ev = { id, ts, by, type, data }. Lance um erro para recusar o evento.
    // Eventos da sala: $join, $leave, $away, $back, $rename (com data.player).
    // ctx.roster.host(), ctx.random(), ctx.randomInt(n), ctx.shuffle(lista)
    if (ev.type === 'ponto') state.placar += 1;
  },
};

const room = new Salas.Room(GAME, Salas.newCode());
room.subscribe(() => desenhar(room.current)); // { state, players, me, host, status, found, ... }
room.start();
room.create('Ana');          // ou room.join('Bia'), ou room.claim(idDoJogador)
room.act('ponto');
room.voteKick(idDeAlguem);   // room.kickStatus(id) → { votes, needed, mine }
```

`Salas.recentRooms(GAME.id)` lista as salas deste aparelho (para o botão "Voltar para a sala").
Veja `sem-eco` e `notas` como exemplos completos.

Para atualizar a biblioteca num jogo:

```bash
npm run build:lib
cp lib/dist/salas.js ../sem-eco/vendor/salas.js
cp lib/dist/salas.js ../notas/vendor/salas.js
cp lib/dist/salas.js ../igorcruzf.github.io/vendor/salas.js
```

Também sai `lib/dist/salas.mjs` (módulo ES) e os tipos em `lib/dist/types/`.

## O retransmissor

Não há banco de dados: se o servidor reiniciar (ou o Render gratuito dormir), os aparelhos
reenviam o estado ao reconectar. Ele só:

- repassa mensagens entre os aparelhos de uma sala;
- guarda em memória o último snapshot retido de cada sala, para quem entra depois;
- aceita só tópicos `igoteca/v1/<jogo>/<hash>/<m|s>` e `academia-bg/` (o Academia ainda usa o
  seu), **sem curingas**;
- limita o payload a 512 KB, a memória dos snapshots (96 MB; descarta as salas paradas há mais
  tempo) e o ritmo de cada conexão (200 mensagens a cada 10 s);
- descarta salas sem atividade há 3 dias;
- `GET /status` mostra quantas salas há por jogo.

## Por que a versão anterior (NestJS + SQLite) foi substituída

- O SQLite era **em memória**: cada restart/sleep do Render apagava salas, jogadores e placar.
- O WebSocket emitia as cartas de uma sala para **todos** os clientes conectados, de todas as salas.
- Entrar de novo na sala criava **jogador duplicado**; recarregar a página perdia a sessão.
- O papel de moderador não existia no servidor, então ninguém sabia se a rodada estava aberta.

## Executar

Requer Node 18+.

```bash
npm install
```

```bash
npm start
```

O servidor sobe na porta `PORT` (padrão `3001`) e aceita conexões MQTT em
`ws://localhost:3001/mqtt`. `GET /` responde `igoteca salas ok` (health check).

### Testes

```bash
npm test          # retransmissor
npm run test:lib  # biblioteca: regras do log e salas com dois retransmissores locais
```

Ponta a ponta, com vários Chromium jogando contra um retransmissor local (precisa do Chrome do
Playwright; passe o caminho do executável se a versão instalada for outra):

```bash
npm run build
node lib/e2e/sem-eco.e2e.mjs ../sem-eco [caminho do chrome]
node lib/e2e/notas.e2e.mjs ../notas [caminho do chrome]
node lib/e2e/kraken.e2e.mjs .. [caminho do chrome] # partidas inteiras, e o tamanho das palavras em várias telas
node lib/e2e/mesa.e2e.mjs .. [caminho do chrome]   # a mesa trocando de jogo; instruções no topo do arquivo
node lib/e2e/turma.e2e.mjs .. [caminho do chrome]  # a mesa na página da Igoteca
node lib/e2e/volta.e2e.mjs .. [caminho do chrome]  # casos difíceis da volta à mesa
node lib/e2e/aba.e2e.mjs .. [caminho do chrome]    # a aba "Mesa" em todos os jogos
node lib/e2e/lider.e2e.mjs .. [caminho do chrome]  # passar a organização
node lib/e2e/base.e2e.mjs .. [caminho do chrome]   # o que todo jogo recebe do base.js
node lib/e2e/telas.e2e.mjs .. [caminho do chrome]  # todas as telas de todos os jogos, em quatro tamanhos
node lib/e2e/oraculo.e2e.mjs .. [caminho do chrome] # partidas inteiras: os papéis, o placar e quem volta ou some
node lib/e2e/efeito-manada.e2e.mjs .. [caminho do chrome] # partidas inteiras na mesa e online, com os cercados
node lib/e2e/enigma-da-mata.e2e.mjs .. [caminho do chrome] # partidas inteiras, a tela do meio da mesa e a correção de uma marca
```

Os que recebem `..` sobem a Igoteca e todos os jogos na porta 4005, e leem a lista de jogos do catálogo. Para rodar
mais de um ao mesmo tempo, dê uma porta a cada um: `MESA_PORTA=4105 node lib/e2e/aba.e2e.mjs ..`

Os que passam por todos os jogos demoram, e aceitam uma parte depois do caminho do Chrome: `notas,cifra` só passa por
esses jogos (`aba`, `lider`, `mesa` e `telas`); `casos`, só pelos casos do fim (`aba`, `lider` e `mesa`).

Na mesma pasta, dois que não são testes: `ensaio.mjs` põe celulares simulados na sala de quem está experimentando um
jogo, e `og.mjs` desenha a prévia do link. O uso está no topo de cada um.

Para jogar localmente contra um retransmissor local, abra o jogo com
`?brokers=ws://localhost:3001/mqtt` (e `&away=5` para ficar ausente em 5 s). Esses parâmetros só
valem em `localhost`.

## Deploy no Render

- Build command: `npm install && npm run build`
- Start command: `npm run start:prod` (equivale a `node dist/main.js`)

O Render define `PORT` automaticamente e suporta WebSocket no plano gratuito. O front já aponta
para `wss://academia-4oto.onrender.com/mqtt`.
