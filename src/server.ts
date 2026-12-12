import http from 'http';
import { createBroker } from 'aedes';
import { WebSocketServer, createWebSocketStream } from 'ws';

/**
 * Retransmissor de salas da Igoteca (broker MQTT sobre WebSocket).
 *
 * O estado de cada partida vive nos aparelhos dos jogadores: um log de eventos cifrado com o
 * código da sala (biblioteca `salas`, em lib/). Este servidor só repassa mensagens entre os
 * aparelhos de uma sala e guarda o último "snapshot" retido de cada uma, para quem entra depois
 * ou volta. Se ele reiniciar e perder tudo, os aparelhos reenviam o estado ao reconectar — por
 * isso não há banco de dados. Os jogos também usam brokers públicos ao mesmo tempo, então este
 * servidor é redundância, não ponto único de falha.
 */

/** `igoteca/` é o espaço dos jogos; `academia-bg/` mantém versões antigas do Academia no ar. */
export const TOPIC_PREFIXES = ['igoteca/', 'academia-bg/'];
const MAX_PAYLOAD = 512 * 1024;
const RETAIN_TTL_MS = 3 * 24 * 60 * 60 * 1000;
/** Tópico das salas: `igoteca/v1/<jogo>/<hash da sala>/<m|s>` (m = mensagens, s = snapshot). */
const IGOTECA_TOPIC = /^igoteca\/v1\/[a-z0-9-]{1,40}\/[0-9a-f]{32}\/[ms]$/;

export interface RelayOptions {
  /** Intervalo da limpeza de snapshots antigos (ms). */
  sweepIntervalMs?: number;
  /** Quanto tempo o snapshot de uma sala parada sobrevive (ms). */
  retainTtlMs?: number;
  /** Teto de memória dos snapshots retidos (bytes). Passou: descarta as salas paradas há mais tempo. */
  maxRetainedBytes?: number;
  /** Teto de snapshots retidos. */
  maxRetainedTopics?: number;
  /** Publicações por conexão a cada 10 s (acima disso a conexão cai). */
  maxPublishesPer10s?: number;
}

export function isAllowedTopic(topic: string): boolean {
  // Sem curingas: ninguém consegue "escutar todas as salas".
  if (topic.startsWith('igoteca/')) return IGOTECA_TOPIC.test(topic);
  return (
    TOPIC_PREFIXES.some((p) => topic.startsWith(p)) &&
    !topic.includes('#') &&
    !topic.includes('+') &&
    topic.length <= 160
  );
}

/** A sala de um tópico: tudo menos o último pedaço (`.../m` mensagens, `.../s` snapshot). */
const roomOf = (topic: string) => topic.replace(/\/[^/]*$/, '');

/** Nome do jogo no tópico (`igoteca/v1/<jogo>/<sala>/...`), só para as estatísticas. */
function gameOf(topic: string): string {
  if (topic.startsWith('academia-bg/')) return 'academia (antigo)';
  return topic.split('/')[2] || '?';
}

export function createRelay(options: RelayOptions = {}) {
  const ttl = options.retainTtlMs ?? RETAIN_TTL_MS;
  const maxBytes = options.maxRetainedBytes ?? 96 * 1024 * 1024;
  const maxTopics = options.maxRetainedTopics ?? 5000;
  const maxPublishes = options.maxPublishesPer10s ?? 200;
  /** Tópicos com snapshot retido → tamanho. */
  const retained = new Map<string, number>();
  let retainedBytes = 0;
  /** Última mensagem vista em cada sala (qualquer tópico dela). */
  const activity = new Map<string, number>();
  /** Publicações recentes por conexão (limite de ritmo). */
  const rate = new Map<string, { start: number; count: number }>();

  const dropRetained = (topic: string) => {
    const size = retained.get(topic);
    if (size === undefined) return;
    retained.delete(topic);
    retainedBytes -= size;
    broker.publish({ cmd: 'publish', topic, payload: Buffer.alloc(0), qos: 0, retain: true, dup: false }, () => undefined);
  };

  /** Abre espaço descartando os snapshots das salas paradas há mais tempo. */
  const evictFor = (keep: string) => {
    if (retainedBytes <= maxBytes && retained.size <= maxTopics) return;
    const byAge = [...retained.keys()]
      .filter((t) => t !== keep)
      .sort((a, b) => (activity.get(roomOf(a)) ?? 0) - (activity.get(roomOf(b)) ?? 0));
    for (const topic of byAge) {
      if (retainedBytes <= maxBytes && retained.size <= maxTopics) break;
      dropRetained(topic);
    }
  };

  const broker = createBroker({
    authorizePublish(client, packet, callback) {
      if (!isAllowedTopic(packet.topic)) return callback(new Error('topic not allowed'));
      const size = packet.payload ? packet.payload.length : 0;
      if (size > MAX_PAYLOAD) return callback(new Error('payload too large'));
      const now = Date.now();
      if (client) {
        const r = rate.get(client.id);
        if (!r || now - r.start > 10_000) rate.set(client.id, { start: now, count: 1 });
        else if (++r.count > maxPublishes) return callback(new Error('too many messages'));
      }
      activity.set(roomOf(packet.topic), now);
      if (packet.retain) {
        retainedBytes -= retained.get(packet.topic) ?? 0;
        if (size) {
          retained.set(packet.topic, size);
          retainedBytes += size;
          evictFor(packet.topic);
        } else retained.delete(packet.topic);
      }
      callback(null);
    },
    authorizeSubscribe(_client, subscription, callback) {
      // null = assinatura negada (SUBACK 0x80) sem derrubar a conexão.
      if (!isAllowedTopic(subscription.topic)) return callback(null, null);
      callback(null, subscription);
    },
  });

  // Apaga snapshots de salas sem atividade há dias (publicar retido vazio remove o retido).
  const sweepNow = () => {
    const now = Date.now();
    for (const topic of [...retained.keys()]) {
      const room = roomOf(topic);
      if (now - (activity.get(room) ?? 0) > ttl) {
        dropRetained(topic);
        activity.delete(room);
      }
    }
    for (const [room, at] of activity) if (now - at > ttl) activity.delete(room);
    for (const [id, r] of rate) if (now - r.start > 10_000) rate.delete(id);
  };
  const sweep = setInterval(sweepNow, options.sweepIntervalMs ?? 60 * 60 * 1000);
  sweep.unref();

  const server = http.createServer((req, res) => {
    // Health check do Render e "acordar" o serviço.
    if (req.url === '/status') {
      const rooms: Record<string, number> = {};
      for (const t of retained.keys()) rooms[gameOf(t)] = (rooms[gameOf(t)] || 0) + 1;
      res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
      res.end(JSON.stringify({ ok: true, connected: broker.connectedClients, rooms, retainedKB: Math.round(retainedBytes / 1024) }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' });
    res.end(`igoteca salas ok — ${broker.connectedClients} conectados\n`);
  });

  const wss = new WebSocketServer({
    server,
    handleProtocols: (protocols) => (protocols.has('mqtt') ? 'mqtt' : false),
  });
  wss.on('connection', (socket, request) => {
    const stream = createWebSocketStream(socket);
    stream.on('error', () => socket.terminate());
    broker.handle(stream as any, request);
  });

  const close = () =>
    new Promise<void>((resolve) => {
      clearInterval(sweep);
      for (const client of wss.clients) client.terminate();
      wss.close();
      broker.close(() => server.close(() => resolve()));
    });

  return { server, broker, close, sweepNow };
}
