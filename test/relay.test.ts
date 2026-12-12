import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AddressInfo } from 'net';
import mqtt, { MqttClient } from 'mqtt';
import { createRelay, isAllowedTopic } from '../src/server';

async function start(options: Parameters<typeof createRelay>[0] = {}) {
  const relay = createRelay(options);
  await new Promise<void>((r) => relay.server.listen(0, r));
  const port = (relay.server.address() as AddressInfo).port;
  const clients: MqttClient[] = [];
  const connect = async () => {
    const c = await mqtt.connectAsync(`ws://localhost:${port}/mqtt`, { reconnectPeriod: 0 });
    clients.push(c);
    return c;
  };
  const stop = async () => {
    await Promise.all(clients.map((c) => c.endAsync(true)));
    await relay.close();
  };
  return { connect, stop, port };
}

function nextMessage(client: MqttClient) {
  return new Promise<{ topic: string; payload: string; retain: boolean }>((resolve) =>
    client.once('message', (topic, payload, packet) =>
      resolve({ topic, payload: payload.toString(), retain: packet.retain }),
    ),
  );
}

test('repassa mensagens entre clientes da mesma sala', async () => {
  const { connect, stop } = await start();
  try {
    const a = await connect();
    const b = await connect();
    await b.subscribeAsync('academia-bg/v2/sala1/m', { qos: 1 });
    const got = nextMessage(b);
    await a.publishAsync('academia-bg/v2/sala1/m', 'oi', { qos: 1 });
    assert.equal((await got).payload, 'oi');
  } finally {
    await stop();
  }
});

test('entrega o snapshot retido para quem entra depois', async () => {
  const { connect, stop } = await start();
  try {
    const a = await connect();
    await a.publishAsync('academia-bg/v2/sala2/s', 'estado', { qos: 1, retain: true });
    const late = await connect();
    const got = nextMessage(late);
    await late.subscribeAsync('academia-bg/v2/sala2/s', { qos: 1 });
    const msg = await got;
    assert.equal(msg.payload, 'estado');
    assert.equal(msg.retain, true);
  } finally {
    await stop();
  }
});

test('recusa curingas e tópicos fora do prefixo', async () => {
  const { connect, stop } = await start();
  try {
    const c = await connect();
    await assert.rejects(c.subscribeAsync('academia-bg/#', { qos: 1 }));
    await assert.rejects(c.subscribeAsync('outro/topico', { qos: 1 }));
    // A conexão continua de pé para tópicos válidos.
    const ok = await c.subscribeAsync('academia-bg/v2/sala3/m', { qos: 1 });
    assert.equal(ok[0].qos, 1);
  } finally {
    await stop();
  }
});

test('responde ao health check HTTP', async () => {
  const { stop, port } = await start();
  try {
    const res = await fetch(`http://localhost:${port}/`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /igoteca salas ok/);
  } finally {
    await stop();
  }
});

test('tópicos da Igoteca precisam ter o formato exato de uma sala', () => {
  const room = 'igoteca/v1/sem-eco/' + 'a'.repeat(32);
  assert.equal(isAllowedTopic(room + '/m'), true);
  assert.equal(isAllowedTopic(room + '/s'), true);
  assert.equal(isAllowedTopic(room + '/x'), false);
  assert.equal(isAllowedTopic('igoteca/v1/sem-eco/abc/m'), false);
  assert.equal(isAllowedTopic('igoteca/v1/sem-eco/' + 'a'.repeat(32) + '/m/extra'), false);
  assert.equal(isAllowedTopic('igoteca/#'), false);
});

test('com memória cheia, descarta o snapshot da sala parada há mais tempo', async () => {
  const { connect, stop, port } = await start({ maxRetainedTopics: 2 });
  const topic = (n: number) => `igoteca/v1/teste/${String(n).repeat(32)}/s`;
  try {
    const a = await connect();
    for (const n of [1, 2, 3]) {
      await a.publishAsync(topic(n), 'estado' + n, { qos: 1, retain: true });
      await new Promise((r) => setTimeout(r, 15));
    }
    const status = await (await fetch(`http://localhost:${port}/status`)).json();
    assert.equal(status.rooms.teste, 2);
    const late = await connect();
    const got = nextMessage(late);
    await late.subscribeAsync([topic(1), topic(3)], { qos: 1 });
    assert.equal((await got).payload, 'estado3', 'a sala 1 (mais antiga) saiu');
  } finally {
    await stop();
  }
});

test('conexão que publica demais cai', async () => {
  const { connect, stop } = await start({ maxPublishesPer10s: 5 });
  try {
    const c = await connect();
    const closed = new Promise<void>((r) => c.once('close', () => r()));
    for (let i = 0; i < 8; i++) c.publish('igoteca/v1/teste/' + 'b'.repeat(32) + '/m', 'x');
    await closed;
  } finally {
    await stop();
  }
});
