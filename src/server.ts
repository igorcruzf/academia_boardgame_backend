import http from 'http';
import { createBroker } from 'aedes';
import { WebSocketServer, createWebSocketStream } from 'ws';

/**
 * Retransmissor MQTT para o Academia.
 *
 * O estado do jogo vive nos aparelhos dos jogadores (log de eventos cifrado com o código da
 * sala). Este servidor só repassa mensagens entre eles e guarda o último "snapshot" retido de
 * cada sala — se ele reiniciar e perder tudo, os aparelhos reenviam o estado ao reconectar.
 * Por isso não há banco de dados.
 */

export const TOPIC_PREFIX = 'academia-bg/';
const MAX_PAYLOAD = 256 * 1024;
const RETAIN_TTL_MS = 3 * 24 * 60 * 60 * 1000;

export interface RelayOptions {
  /** Intervalo da limpeza de snapshots antigos (ms). */
  sweepIntervalMs?: number;
}

function isAllowedTopic(topic: string): boolean {
  // Sem curingas: ninguém consegue "escutar todas as salas".
  return topic.startsWith(TOPIC_PREFIX) && !topic.includes('#') && !topic.includes('+') && topic.length <= 128;
}

export function createRelay(options: RelayOptions = {}) {
  const retainedAt = new Map<string, number>();

  const broker = createBroker({
    authorizePublish(_client, packet, callback) {
      if (!isAllowedTopic(packet.topic)) return callback(new Error('topic not allowed'));
      if (packet.payload && packet.payload.length > MAX_PAYLOAD) return callback(new Error('payload too large'));
      if (packet.retain) retainedAt.set(packet.topic, Date.now());
      callback(null);
    },
    authorizeSubscribe(_client, subscription, callback) {
      // null = assinatura negada (SUBACK 0x80) sem derrubar a conexão.
      if (!isAllowedTopic(subscription.topic)) return callback(null, null);
      callback(null, subscription);
    },
  });

  // Apaga snapshots de salas sem atividade há dias (publicar retido vazio remove o retido).
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [topic, at] of retainedAt) {
      if (now - at > RETAIN_TTL_MS) {
        retainedAt.delete(topic);
        broker.publish(
          { cmd: 'publish', topic, payload: Buffer.alloc(0), qos: 0, retain: true, dup: false },
          () => undefined,
        );
      }
    }
  }, options.sweepIntervalMs ?? 60 * 60 * 1000);
  sweep.unref();

  const server = http.createServer((req, res) => {
    // Health check do Render e "acordar" o serviço.
    res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' });
    res.end(`academia relay ok — ${broker.connectedClients} conectados\n`);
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

  return { server, broker, close };
}
