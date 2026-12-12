export { derive, seededRandom, Room, memoryStore, SalaError, isValidEvent, kickVotesNeeded } from '../src/index';
export type { GameDefinition, SalaEvent, KeyValue } from '../src/index';
export { PacketReader as PacketReaderForTest } from '../src/mqtt';
import { AddressInfo } from 'net';
import { createRelay } from '../../src/server';

export async function startRelay(port = 0) {
  const relay = createRelay();
  await new Promise<void>((r) => relay.server.listen(port, r));
  const actual = (relay.server.address() as AddressInfo).port;
  return { url: `ws://localhost:${actual}/mqtt`, port: actual, relay, close: () => relay.close() };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until(fn: () => boolean, label: string, timeout = 8000) {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeout) throw new Error('Timeout esperando: ' + label);
    await sleep(25);
  }
}
