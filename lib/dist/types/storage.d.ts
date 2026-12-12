import { SalaEvent } from './log';
/** Onde a sala guarda as coisas no aparelho. Por padrão, o localStorage. */
export interface KeyValue {
    get(key: string): string | null;
    set(key: string, value: string): void;
    remove(key: string): void;
}
export declare function memoryStore(): KeyValue;
export declare function defaultStore(): KeyValue;
export interface RecentRoom {
    code: string;
    /** Jogador deste aparelho na sala (se entrou). */
    playerId: string | null;
    name: string | null;
    at: number;
}
export declare class RoomStore {
    readonly store: KeyValue;
    private readonly game;
    private readonly code;
    constructor(store: KeyValue, game: string, code: string);
    private key;
    loadEvents(): SalaEvent[];
    saveEvents(events: SalaEvent[]): void;
    getMe(): string | null;
    setMe(playerId: string | null, name: string | null): void;
    /** Marca a sala como usada agora e esquece logs de salas antigas deste jogo. */
    touch(playerId: string | null, name: string | null): void;
}
/** Salas recentes deste jogo neste aparelho, da mais nova para a mais antiga. */
export declare function recentRooms(game: string, store?: KeyValue): RecentRoom[];
/** Esquece uma sala neste aparelho (log e identidade). */
export declare function forgetRoom(game: string, code: string, store?: KeyValue): void;
/** Último nome usado (em qualquer jogo), para já vir preenchido. */
export declare function lastName(store?: KeyValue): string;
export declare function rememberName(name: string, store?: KeyValue): void;
