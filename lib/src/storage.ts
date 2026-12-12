import { isValidEvent, SalaEvent } from './log';

/** Onde a sala guarda as coisas no aparelho. Por padrão, o localStorage. */
export interface KeyValue {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export function memoryStore(): KeyValue {
  const map = new Map<string, string>();
  return {
    get: (k) => map.get(k) ?? null,
    set: (k, v) => void map.set(k, v),
    remove: (k) => void map.delete(k),
  };
}

let fallback: KeyValue | undefined;

export function defaultStore(): KeyValue {
  try {
    const ls = globalThis.localStorage;
    if (ls) {
      const probe = '__salas_probe__';
      ls.setItem(probe, '1');
      ls.removeItem(probe);
      return {
        get: (k) => ls.getItem(k),
        set: (k, v) => {
          try {
            ls.setItem(k, v);
          } catch {
            /* cheio: segue em memória */
          }
        },
        remove: (k) => ls.removeItem(k),
      };
    }
  } catch {
    /* aba anônima com armazenamento bloqueado */
  }
  return (fallback ??= memoryStore());
}

const PREFIX = 'salas:v1:';
const MAX_RECENT = 6;

export interface RecentRoom {
  code: string;
  /** Jogador deste aparelho na sala (se entrou). */
  playerId: string | null;
  name: string | null;
  at: number;
}

function readJson<T>(store: KeyValue, key: string): T | undefined {
  try {
    const raw = store.get(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}

export class RoomStore {
  constructor(
    readonly store: KeyValue,
    private readonly game: string,
    private readonly code: string,
  ) {}

  private key(what: string) {
    return `${PREFIX}${this.game}:${this.code}:${what}`;
  }

  loadEvents(): SalaEvent[] {
    const list = readJson<unknown[]>(this.store, this.key('log'));
    return Array.isArray(list) ? list.filter(isValidEvent) : [];
  }

  saveEvents(events: SalaEvent[]) {
    this.store.set(this.key('log'), JSON.stringify(events));
  }

  getMe(): string | null {
    return this.store.get(this.key('me'));
  }

  setMe(playerId: string | null, name: string | null) {
    if (playerId) this.store.set(this.key('me'), playerId);
    else this.store.remove(this.key('me'));
    this.touch(playerId, name);
  }

  /** Marca a sala como usada agora e esquece logs de salas antigas deste jogo. */
  touch(playerId: string | null, name: string | null) {
    const listKey = `${PREFIX}${this.game}:recent`;
    const list = (readJson<RecentRoom[]>(this.store, listKey) ?? []).filter((r) => r && r.code !== this.code);
    list.unshift({ code: this.code, playerId, name, at: Date.now() });
    for (const old of list.slice(MAX_RECENT)) {
      for (const what of ['log', 'me']) this.store.remove(`${PREFIX}${this.game}:${old.code}:${what}`);
    }
    this.store.set(listKey, JSON.stringify(list.slice(0, MAX_RECENT)));
  }
}

/** Salas recentes deste jogo neste aparelho, da mais nova para a mais antiga. */
export function recentRooms(game: string, store: KeyValue = defaultStore()): RecentRoom[] {
  const list = readJson<RecentRoom[]>(store, `${PREFIX}${game}:recent`) ?? [];
  return list.filter((r) => r && typeof r.code === 'string');
}

/** Esquece uma sala neste aparelho (log e identidade). */
export function forgetRoom(game: string, code: string, store: KeyValue = defaultStore()) {
  for (const what of ['log', 'me']) store.remove(`${PREFIX}${game}:${code}:${what}`);
  const listKey = `${PREFIX}${game}:recent`;
  const list = (readJson<RecentRoom[]>(store, listKey) ?? []).filter((r) => r && r.code !== code);
  store.set(listKey, JSON.stringify(list));
}

/** Último nome usado (em qualquer jogo), para já vir preenchido. */
export function lastName(store: KeyValue = defaultStore()): string {
  return store.get(PREFIX + 'name') ?? '';
}

export function rememberName(name: string, store: KeyValue = defaultStore()) {
  if (name) store.set(PREFIX + 'name', name);
}
