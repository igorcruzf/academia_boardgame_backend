# Academia — retransmissor (broker MQTT)

Broker MQTT sobre WebSocket usado como **retransmissor opcional** pelo
[auxiliar do jogo Academia](https://github.com/igorcruzf/academia_boardgame).

Desde a versão 2 o estado do jogo vive nos aparelhos dos jogadores (log de eventos cifrado com o
código da sala, salvo no `localStorage` de cada um). Este servidor só:

- repassa mensagens entre os aparelhos de uma sala;
- guarda em memória o último snapshot retido de cada sala, para quem entra depois.

Não há banco de dados: se o servidor reiniciar (ou o Render gratuito dormir) e perder tudo, os
aparelhos reenviam o estado ao reconectar. O front também usa brokers públicos ao mesmo tempo,
então o jogo continua mesmo com este servidor fora do ar ou acordando.

Regras de proteção:

- só aceita tópicos com prefixo `academia-bg/` e **sem curingas** (ninguém escuta todas as salas);
- payload máximo de 256 KB;
- snapshots de salas sem atividade há 3 dias são descartados.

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
`ws://localhost:3001/mqtt`. `GET /` responde `ok` (health check).

### Testes

```bash
npm test
```

## Deploy no Render

- Build command: `npm install && npm run build`
- Start command: `npm run start:prod` (equivale a `node dist/main.js`)

O Render define `PORT` automaticamente e suporta WebSocket no plano gratuito. O front já aponta
para `wss://academia-4oto.onrender.com/mqtt`.
