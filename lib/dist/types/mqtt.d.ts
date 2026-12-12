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
export declare const encodeConnect: (clientId: string, keepalive: number) => Uint8Array<ArrayBufferLike>;
export declare const encodeSubscribe: (id: number, topics: string[]) => Uint8Array<ArrayBufferLike>;
export declare const encodePublish: (topic: string, payload: Uint8Array, retain: boolean) => Uint8Array<ArrayBufferLike>;
export interface Packet {
    type: number;
    flags: number;
    body: Uint8Array;
}
/** Separa pacotes MQTT de um fluxo de bytes (um frame WebSocket pode trazer meio pacote ou vários). */
export declare class PacketReader {
    private buf;
    push(chunk: Uint8Array): Packet[];
}
export declare function decodePublish(p: Packet): {
    topic: string;
    payload: Uint8Array;
    packetId?: number;
};
/** Uma conexão com um broker, que se reconecta sozinha com espera crescente (1s, 2s, 4s… até 30s). */
export declare class MqttLink {
    readonly url: string;
    private readonly topics;
    private readonly handlers;
    status: LinkStatus;
    private ws?;
    private reader;
    private retryDelay;
    private retryTimer?;
    private pingTimer?;
    private connectTimer?;
    private stableTimer?;
    private lastHeard;
    private stopped;
    private packetId;
    constructor(url: string, topics: string[], handlers: MqttHandlers);
    start(): void;
    stop(): void;
    /** Reconecta já (o celular saiu do bloqueio, a rede voltou…). */
    nudge(): void;
    publish(topic: string, payload: Uint8Array, retain?: boolean): boolean;
    private send;
    private open;
    private handle;
    private fail;
    private scheduleRetry;
    private teardown;
    private setStatus;
}
