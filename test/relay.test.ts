import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AddressInfo } from 'net';
import mqtt, { MqttClient } from 'mqtt';
import { createRelay } from '../src/server';

async function start() {
  const relay = createRelay();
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
    assert.match(await res.text(), /academia relay ok/);
  } finally {
    await stop();
  }
});
