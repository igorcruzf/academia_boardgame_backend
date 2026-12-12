/**
 * Cliente MQTT 3.1.1 mínimo sobre WebSocket: só o que as salas usam (conectar, assinar com
 * QoS 0, publicar com QoS 0 e retido, ping). O mqtt.js completo pesa ~340 KB; isto, poucos KB.
 *
 * QoS 0 basta: as salas se recuperam de qualquer perda trocando "o que eu tenho" ao reconectar.
 */

export type LinkStatus = 'connecting' | 'online' | 'offline';

export interface MqttHandlers {
  onOnline(): void;
  onMessage(topic: string, payload: Uint8Array): void;
  onStatus(status: LinkStatus): void;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function str(s: string): Uint8Array {
  const b = enc.encode(s);
  const out = new Uint8Array(2 + b.length);
  out[0] = b.length >> 8;
  out[1] = b.length & 0xff;
  out.set(b, 2);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function remainingLength(n: number): Uint8Array {
  const out: number[] = [];
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    out.push(byte);
  } while (n > 0);
  return Uint8Array.from(out);
}

function packet(first: number, body: Uint8Array[]): Uint8Array {
  const payload = concat(body);
  return concat([Uint8Array.of(first), remainingLength(payload.length), payload]);
}

export const encodeConnect = (clientId: string, keepalive: number) =>
  packet(0x10, [str('MQTT'), Uint8Array.of(4, 0x02, keepalive >> 8, keepalive & 0xff), str(clientId)]);

export const encodeSubscribe = (id: number, topics: string[]) =>
  packet(0x82, [Uint8Array.of(id >> 8, id & 0xff), ...topics.flatMap((t) => [str(t), Uint8Array.of(0)])]);

export const encodePublish = (topic: string, payload: Uint8Array, retain: boolean) =>
  packet(0x30 | (retain ? 1 : 0), [str(topic), payload]);

export interface Packet {
  type: number;
  flags: number;
  body: Uint8Array;
}

/** Separa pacotes MQTT de um fluxo de bytes (um frame WebSocket pode trazer meio pacote ou vários). */
export class PacketReader {
  private buf: Uint8Array = new Uint8Array(0);

  push(chunk: Uint8Array): Packet[] {
    this.buf = this.buf.length ? concat([this.buf, chunk]) : chunk;
    const out: Packet[] = [];
    for (;;) {
      if (this.buf.length < 2) break;
      let len = 0;
      let mult = 1;
      let i = 1;
      let complete = false;
      for (; i < Math.min(this.buf.length, 5); i++) {
        len += (this.buf[i] & 0x7f) * mult;
        mult *= 128;
        if (!(this.buf[i] & 0x80)) {
          complete = true;
          break;
        }
      }
      if (!complete) {
        // 4 bytes de tamanho sem terminar: fluxo corrompido (não adianta esperar mais bytes).
        if (this.buf.length >= 5) throw new Error('pacote MQTT malformado');
        break;
      }
      const start = i + 1;
      if (this.buf.length < start + len) break;
      out.push({ type: this.buf[0] >> 4, flags: this.buf[0] & 0x0f, body: this.buf.slice(start, start + len) });
      this.buf = this.buf.slice(start + len);
    }
    return out;
  }
}

export function decodePublish(p: Packet): { topic: string; payload: Uint8Array; packetId?: number } {
  const tlen = (p.body[0] << 8) | p.body[1];
  const topic = dec.decode(p.body.subarray(2, 2 + tlen));
  let at = 2 + tlen;
  let packetId: number | undefined;
  if ((p.flags >> 1) & 0x3) {
    packetId = (p.body[at] << 8) | p.body[at + 1];
    at += 2;
  }
  return { topic, payload: p.body.slice(at), packetId };
}

const KEEPALIVE_S = 30;

/** Uma conexão com um broker, que se reconecta sozinha com espera crescente (1s, 2s, 4s… até 30s). */
export class MqttLink {
  status: LinkStatus = 'connecting';
  private ws?: WebSocket;
  private reader = new PacketReader();
  private retryDelay = 1000;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private pingTimer?: ReturnType<typeof setInterval>;
  private connectTimer?: ReturnType<typeof setTimeout>;
  private stableTimer?: ReturnType<typeof setTimeout>;
  private lastHeard = 0;
  private stopped = false;
  private packetId = 1;

  constructor(
    readonly url: string,
    private readonly topics: string[],
    private readonly handlers: MqttHandlers,
  ) {}

  start() {
    this.stopped = false;
    this.open();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.teardown();
    this.setStatus('offline');
  }

  /** Reconecta já (o celular saiu do bloqueio, a rede voltou…). */
  nudge() {
    if (this.stopped) return;
    if (this.status === 'online') {
      // A conexão pode estar morta sem ninguém ter percebido: um ping tira a dúvida.
      this.send(Uint8Array.of(0xc0, 0));
      return;
    }
    clearTimeout(this.retryTimer);
    this.retryDelay = 1000;
    this.open();
  }

  publish(topic: string, payload: Uint8Array, retain = false): boolean {
    if (this.status !== 'online') return false;
    return this.send(encodePublish(topic, payload, retain));
  }

  private send(bytes: Uint8Array): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.ws.send(bytes);
      return true;
    } catch {
      return false;
    }
  }

  private open() {
    this.teardown();
    this.setStatus('connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url, 'mqtt');
    } catch {
      this.scheduleRetry();
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.reader = new PacketReader();
    this.connectTimer = setTimeout(() => {
      if (this.ws === ws && this.status !== 'online') this.fail();
    }, 10_000);

    ws.onopen = () => {
      if (this.ws !== ws) return;
      const clientId = 'igo_' + Math.random().toString(36).slice(2, 14);
      this.send(encodeConnect(clientId, KEEPALIVE_S));
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws || !(e.data instanceof ArrayBuffer)) return;
      this.lastHeard = Date.now();
      let packets: Packet[];
      try {
        packets = this.reader.push(new Uint8Array(e.data));
      } catch {
        return this.fail();
      }
      for (const p of packets) this.handle(p);
    };
    ws.onclose = () => {
      if (this.ws === ws) this.fail();
    };
    ws.onerror = () => {
      /* sempre vem seguido de onclose */
    };
  }

  private handle(p: Packet) {
    switch (p.type) {
      case 2: {
        // CONNACK
        if (p.body[1] !== 0) return this.fail();
        const id = this.packetId++ & 0xffff || 1;
        this.send(encodeSubscribe(id, this.topics));
        return;
      }
      case 9: {
        // SUBACK
        clearTimeout(this.connectTimer);
        if ([...p.body.subarray(2)].some((rc) => rc === 0x80)) return this.fail();
        // Só volta a tentar rápido depois de a conexão se mostrar estável: um broker que aceita
        // e derruba logo em seguida (ex.: recusa uma mensagem grande) não vira um loop de 1 s.
        clearTimeout(this.stableTimer);
        this.stableTimer = setTimeout(() => (this.retryDelay = 1000), 10_000);
        this.lastHeard = Date.now();
        clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => {
          if (Date.now() - this.lastHeard > KEEPALIVE_S * 1500) return this.fail();
          this.send(Uint8Array.of(0xc0, 0));
        }, (KEEPALIVE_S * 1000) / 2);
        this.setStatus('online');
        this.handlers.onOnline();
        return;
      }
      case 3: {
        // PUBLISH
        const { topic, payload, packetId } = decodePublish(p);
        if (packetId !== undefined) this.send(Uint8Array.of(0x40, 2, packetId >> 8, packetId & 0xff));
        this.handlers.onMessage(topic, payload);
        return;
      }
      default:
        // PINGRESP e o resto: só servem para saber que a conexão está viva.
        return;
    }
  }

  private fail() {
    this.teardown();
    if (this.stopped) return;
    this.setStatus('offline');
    this.scheduleRetry();
  }

  private scheduleRetry() {
    clearTimeout(this.retryTimer);
    const delay = this.retryDelay;
    this.retryDelay = Math.min(this.retryDelay * 2, 30_000);
    this.retryTimer = setTimeout(() => this.open(), delay);
  }

  private teardown() {
    clearTimeout(this.connectTimer);
    clearTimeout(this.stableTimer);
    clearInterval(this.pingTimer);
    const ws = this.ws;
    this.ws = undefined;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try {
        if (ws.readyState === 1) ws.send(Uint8Array.of(0xe0, 0));
        ws.close();
      } catch {
        /* já fechado */
      }
    }
  }

  private setStatus(status: LinkStatus) {
    if (status === this.status) return;
    this.status = status;
    this.handlers.onStatus(status);
  }
}
