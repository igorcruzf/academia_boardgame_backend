import { cryptoAvailable, roomKey, roomTopic, seal, unseal } from './crypto';
import { newId, normalizeCode } from './ids';
import { cleanName, derive, Derived, GameDefinition, Goto, HostPass, isValidEvent, kickVotesNeeded, Player, Roster, SalaError, SalaEvent, SYSTEM } from './log';
import { LinkStatus, MqttLink } from './mqtt';
import { defaultStore, KeyValue, rememberName, RoomStore } from './storage';

/**
 * Brokers MQTT usados como retransmissores "burros". A sala conecta em TODOS ao mesmo tempo e
 * publica em todos: se um cair (ou estiver acordando, como o Render gratuito), os outros seguram.
 */
export const DEFAULT_BROKERS = [
  // Retransmissor próprio (este repositório). Opcional.
  'wss://academia-4oto.onrender.com/mqtt',
  // Brokers públicos gratuitos: as salas funcionam só com eles.
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];

export type SyncStatus = 'connecting' | 'online' | 'offline';
/** searching: ainda procurando a sala · found: achou · missing: ninguém tem essa sala. */
export type FoundStatus = 'searching' | 'found' | 'missing';

export interface RoomOptions {
  brokers?: string[];
  storage?: KeyValue;
  /**
   * Depois de quanto tempo sem sinal alguém é marcado como ausente automaticamente (ms).
   * 0 desliga. Padrão: 60 s.
   */
  awayAfterMs?: number;
  /** Quanto tempo esperar sem achar a sala antes de dizer que ela não existe (ms). Padrão: 6 s. */
  missingAfterMs?: number;
  /** Ritmo dos sinais de presença (para testes). */
  timing?: Partial<Timing>;
}

interface Timing {
  /** De quanto em quanto tempo avisar "estou aqui". */
  hereEveryMs: number;
  /** Sem aviso há mais que isso = offline. */
  hereTtlMs: number;
  /** De quanto em quanto tempo conferir presença e ausentes. */
  tickMs: number;
}

const DEFAULT_TIMING: Timing = { hereEveryMs: 12_000, hereTtlMs: 35_000, tickMs: 3_000 };

export interface RoomView<S> {
  code: string;
  state: S | null;
  roster: Roster;
  /** Players na ordem de chegada, só quem não saiu. */
  players: Player[];
  /** Meu id neste aparelho (pode existir mesmo antes de o log chegar). */
  me: string | null;
  /** Eu, se estou na sala. */
  player: Player | null;
  host: Player | null;
  status: SyncStatus;
  found: FoundStatus;
  /** Ids de quem está com o app aberto agora. */
  online: ReadonlySet<string>;
  /** A sala foi criada com outra versão das regras: este aparelho deve recarregar a página. */
  outdated: boolean;
  /** Este aparelho deixou de estar na sala: saí por outro aparelho ('left') ou a mesa me tirou ('kicked'). */
  removed: 'left' | 'kicked' | null;
  /** A mesa combinou de ir para outro jogo (null se não). */
  goto: Goto | null;
  /** Última vez que a organização foi passada para alguém (passHost). */
  hostPass: HostPass | null;
}

type Wire =
  | { t: 'ev'; from: string; events: SalaEvent[] }
  | { t: 'hello'; from: string; have: string[] }
  | { t: 'here'; from: string; pid: string }
  | { t: 'who'; from: string }
  | { t: 'bye'; from: string; pid: string };


interface Link {
  mqtt: MqttLink;
  /** Ids no snapshot retido deste broker (para não republicar à toa). */
  snapshotIds: Set<string>;
  /** Já chegou o snapshot retido deste broker desde que conectou. */
  snapshotSeen: boolean;
  onlineSince: number;
  /** Eventos que passaram por este broker há pouco (id → quando), para não reenviar à toa. */
  recent: Map<string, number>;
}

/** Presença da tela do meio da mesa (ver `asScreen`). Não é um jogador: nenhum id de jogador começa com "$". */
const SCREEN = '$tela';
/** Uma tela da mesa se despediu: quanto esperar por outra que já esteja ligada. */
const SCREEN_SWAP_MS = 1500;

/** Eventos por mensagem: o log inteiro numa mensagem só pode passar do limite dos brokers. */
const EVENTS_PER_MESSAGE = 250;
/** Snapshot maior que isso não é publicado (os brokers públicos recusam e derrubam a conexão). */
const MAX_SNAPSHOT_BYTES = 400 * 1024;
/** Depois de achar a sala pela rede, espera um pouco os outros brokers antes de dizer "achei". */
const FOUND_SETTLE_MS = 1200;
/** Depois de conectar, quanto esperar o snapshot retido do broker antes de publicar o meu. */
const SNAPSHOT_SETTLE_MS = 2500;

const hasWindow = typeof window !== 'undefined' && typeof document !== 'undefined';

/**
 * Uma sala de jogo sincronizada entre aparelhos, sem servidor com estado e sem "dono":
 *
 * - o log de eventos fica salvo neste aparelho (fechar a aba ou o navegador não perde nada);
 * - quem eu sou na sala também fica salvo: ao voltar, continuo como o mesmo jogador;
 * - cada broker guarda um snapshot retido do log, para quem entra depois;
 * - presença: quem fecha o app some da lista de online e, depois de um tempo, é marcado como
 *   ausente, para o jogo não ficar esperando por ele. Ao voltar, deixa de ser ausente.
 */
export class Room<S = any> {
  readonly code: string;
  private readonly events = new Map<string, SalaEvent>();
  private derived: Derived<S>;
  private readonly listeners = new Set<() => void>();
  private readonly clientId = newId();
  private readonly store: RoomStore;
  private readonly brokers: string[];
  private readonly awayAfterMs: number;
  private missingAfterMs: number;
  private readonly timing: Timing;
  private links: Link[] = [];
  private key?: CryptoKey;
  private topicMsg = '';
  private topicSnap = '';
  private maxTs = 0;
  private me: string | null;
  private lastSeen = new Map<string, number>();
  private onlineIds: Set<string> = new Set();
  private readonly heard = new Map<string, number>();
  private lastHere = 0;
  private lastHelloAt = 0;
  private tickTimer?: ReturnType<typeof setInterval>;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private snapTimer?: ReturnType<typeof setTimeout>;
  private startedAt = 0;
  /** Desde quando este aparelho está de fato escutando a sala (reinicia ao acordar do bloqueio). */
  private listeningSince = 0;
  private lastTickAt = 0;
  private starting = false;
  private foundTimer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private view!: RoomView<S>;
  private statusValue: SyncStatus = 'connecting';
  private foundValue: FoundStatus = 'searching';
  private backPending = false;
  private removed: 'left' | 'kicked' | null = null;
  private isScreen = false;

  constructor(
    readonly game: GameDefinition<S>,
    code: string,
    options: RoomOptions = {},
  ) {
    this.code = normalizeCode(code);
    if (!this.code) throw new SalaError('Código de sala inválido.', 'code');
    this.brokers = options.brokers?.length ? options.brokers : DEFAULT_BROKERS;
    this.awayAfterMs = options.awayAfterMs ?? 60_000;
    this.missingAfterMs = options.missingAfterMs ?? 6_000;
    this.timing = { ...DEFAULT_TIMING, ...options.timing };
    this.store = new RoomStore(options.storage ?? defaultStore(), game.id, this.code);
    for (const ev of this.store.loadEvents()) this.addLocal(ev);
    this.me = this.store.getMe();
    this.derived = derive(game, this.events.values());
    if (this.derived.created) this.foundValue = 'found';
    this.refreshView();
  }

  // ---------------------------------------------------------------- leitura

  /** Estado atual (referência estável até a próxima mudança: serve para useSyncExternalStore). */
  get current(): RoomView<S> {
    return this.view;
  }
  get state(): S | null {
    return this.derived.state;
  }
  get roster(): Roster {
    return this.derived.roster;
  }
  get playerId(): string | null {
    return this.me;
  }
  get status(): SyncStatus {
    return this.statusValue;
  }
  get found(): FoundStatus {
    return this.foundValue;
  }
  isOnline(playerId: string): boolean {
    return this.onlineIds.has(playerId);
  }
  /**
   * Quando este aparelho ouviu esse jogador na sala pela última vez (hora daqui), ou null. Diferente de
   * `online`, não conta quem só não deu tempo de sumir (ex.: logo depois de a tela ser desbloqueada).
   */
  heardFrom(playerId: string): number | null {
    return this.heard.get(playerId) ?? null;
  }
  /** Há quanto tempo não temos sinal desse jogador (ms), ou null se está online. */
  silentFor(playerId: string): number | null {
    if (this.onlineIds.has(playerId)) return null;
    const seen = this.lastSeen.get(playerId) ?? this.startedAt;
    return Date.now() - seen;
  }

  /** Tem uma tela do meio da mesa ligada nesta sala (ou este aparelho é ela). */
  get hasScreen(): boolean {
    return this.isScreen || this.onlineIds.has(SCREEN);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  getSnapshot = () => this.view;

  // ---------------------------------------------------------------- ações

  /** Cria a sala (com as opções do jogo) e entra nela. */
  create(name: string, options: unknown = {}): string {
    const pid = this.me ?? newId();
    this.createBy(pid, options);
    return this.join(name, pid);
  }

  /** Cria a sala sem entrar nela (a tela do meio da mesa). Quem organiza é a primeira pessoa que entrar. */
  createEmpty(options: unknown = {}) {
    this.createBy(newId(), options);
  }

  private createBy(pid: string, options: unknown) {
    if (this.derived.created) throw new SalaError('Essa sala já existe.', 'exists');
    const data: { options: unknown; version?: number } = { options };
    if (typeof this.game.version === 'number') data.version = this.game.version;
    this.commit(this.makeEvent(SYSTEM.create, data, pid));
  }

  /**
   * Este aparelho é a tela do meio da mesa: mostra a sala para todo mundo e não é de ninguém. Não entra na lista de
   * jogadores, mas os outros aparelhos sabem que ela está ligada (`hasScreen`).
   */
  asScreen() {
    this.isScreen = true;
    this.me = null; // só nesta visita: quem este aparelho é continua guardado, para quando ele voltar a ser celular
    this.changed();
    this.hereNow();
  }

  /**
   * Entra na sala com um nome. Se o nome já é de alguém, lança SalaError com code 'name_taken'
   * e `player`: provavelmente é a mesma pessoa em outro aparelho — ofereça `claim(player.id)`.
   */
  join(name: string, playerId?: string): string {
    if (!this.derived.created) throw new SalaError('Sala não encontrada. Confira o código.', 'missing');
    const clean = cleanName(name);
    if (!clean) throw new SalaError('Escreva seu nome.', 'name');
    const pid = playerId ?? this.me ?? newId();
    const current = this.roster.get(pid);
    if (current && !current.left) {
      this.setMe(pid);
      return pid;
    }
    const clash = this.roster.byName(clean);
    if (clash && clash.id !== pid) throw new SalaError(`Já tem alguém chamado ${clash.name} na sala.`, 'name_taken', clash);
    // "Quem sou eu" já vale durante o commit: quem escuta a sala vê o jogador entrando como eu.
    const previous = this.me;
    this.me = pid;
    try {
      this.commit(this.makeEvent(SYSTEM.join, { name: clean }, pid));
    } catch (e) {
      this.me = previous;
      this.refreshView();
      throw e;
    }
    rememberName(clean, this.store.store);
    this.setMe(pid);
    this.hereNow();
    return pid;
  }

  /** "Sou eu": continua como um jogador que já está na sala (outro aparelho, aba anônima...). */
  claim(playerId: string): string {
    const p = this.roster.get(playerId);
    if (!p) throw new SalaError('Jogador não encontrado.', 'missing_player');
    // "Quem sou eu" vale já durante o commit (mesmo motivo de join()), mas só fica salvo se der certo.
    const previous = this.me;
    this.me = playerId;
    try {
      if (p.left) {
        this.commit(this.makeEvent(SYSTEM.join, { name: p.name }, playerId));
      } else if (p.away) {
        this.commit(this.makeEvent(SYSTEM.back, {}, playerId));
      }
    } catch (e) {
      this.me = previous;
      this.refreshView();
      throw e;
    }
    this.setMe(playerId);
    this.hereNow();
    return playerId;
  }

  rename(name: string) {
    this.commit(this.makeEvent(SYSTEM.rename, { name }, this.requireMe()));
  }

  /** Ação do jogo. Lança SalaError (com a mensagem do jogo) se as regras recusarem. */
  act(type: string, data?: unknown): SalaEvent {
    if (type.startsWith('$')) throw new SalaError('Tipo de evento reservado.', 'reserved');
    return this.commit(this.makeEvent(type, data, this.requireMe()));
  }

  /**
   * Ação do jogo feita num aparelho dividido, em nome de quem está na mesa. As regras conferem como se fosse o
   * celular dessa pessoa.
   */
  actFor(playerId: string, type: string, data?: unknown): SalaEvent {
    if (type.startsWith('$')) throw new SalaError('Tipo de evento reservado.', 'reserved');
    if (!this.roster.isPresent(playerId)) throw new SalaError('Essa pessoa não está na sala agora.', 'noop');
    return this.commit(this.makeEvent(type, data, playerId));
  }

  /** Marca alguém como ausente agora (ex.: botão "pular Fulano"). */
  markAway(playerId: string) {
    this.commit(this.makeEvent(SYSTEM.away, { player: playerId }, this.requireMe()));
  }

  /**
   * Voto para tirar alguém da mesa (ou desfazer o voto com `yes = false`). A pessoa sai quando
   * metade de quem está na mesa vota (pelo menos duas pessoas; ver `kickVotesNeeded`).
   * Devolve true se esse voto tirou a pessoa.
   */
  voteKick(playerId: string, yes = true): boolean {
    this.commit(this.makeEvent(SYSTEM.kick, { player: playerId, vote: yes }, this.requireMe()));
    return !!this.roster.get(playerId)?.kicked;
  }

  /** Quantos votos alguém tem para sair, quantos precisa e se eu já votei. */
  kickStatus(playerId: string): { votes: number; needed: number; mine: boolean } {
    const voters = this.derived.kickVotes.get(playerId) ?? [];
    const eligible = this.roster.present().filter((p) => p.id !== playerId);
    return {
      votes: eligible.filter((p) => voters.includes(p.id)).length,
      needed: kickVotesNeeded(eligible.length),
      mine: !!this.me && voters.includes(this.me),
    };
  }

  /**
   * Passa a organização da sala para outra pessoa (só quem organiza, e só com conexão: guardada para
   * depois, ela entraria no log antes do que os outros fizeram nesse meio tempo, e desfaria).
   */
  passHost(playerId: string) {
    if (this.statusValue !== 'online') throw new SalaError('Sem conexão. Tente de novo quando voltar.', 'offline');
    this.commit(this.makeEvent(SYSTEM.host, { player: playerId }, this.requireMe()));
  }

  /**
   * Leva a mesa para outro jogo (só quem organiza). Todos os aparelhos recebem `RoomView.goto`; quem
   * estava com a tela bloqueada recebe ao voltar. `code` é a sala nova, vazio se for num celular só.
   */
  goTo(game: string, code = ''): Goto {
    this.commit(this.makeEvent(SYSTEM.goto, { game, code }, this.requireMe()));
    return this.derived.goto!;
  }

  /** Espera pelo menos `ms` antes de dizer que a sala não existe (ex.: quem vai criá-la está chegando). */
  waitAtLeast(ms: number) {
    this.missingAfterMs = Math.max(this.missingAfterMs, ms);
  }

  /** Desiste da troca de jogo. */
  cancelGoTo() {
    if (this.derived.goto) this.commit(this.makeEvent(SYSTEM.goto, {}, this.requireMe()));
  }

  /** Sai da sala: os outros deixam de esperar por mim e este aparelho esquece quem eu era. */
  leave() {
    const me = this.me;
    if (me && this.roster.get(me) && !this.roster.get(me)!.left) {
      this.commit(this.makeEvent(SYSTEM.leave, { player: me }, me));
    }
    if (me) void this.broadcast({ t: 'bye', from: this.clientId, pid: me });
    this.setMe(null);
  }

  // ---------------------------------------------------------------- ciclo de vida

  /**
   * Conecta. Rejeita se o navegador não tem criptografia (página fora de https/localhost): a sala
   * nunca seria encontrada, então avise a pessoa em vez de ficar "procurando" para sempre.
   */
  async start(): Promise<void> {
    if (this.closed || this.links.length || this.starting) return;
    if (!cryptoAvailable()) {
      throw new SalaError('Este navegador não consegue abrir salas aqui (a página precisa estar em https).', 'no_crypto');
    }
    this.starting = true;
    this.startedAt = this.listeningSince = this.lastTickAt = Date.now();
    try {
      this.key = await roomKey(this.game.id, this.code);
      const base = await roomTopic(this.game.id, this.code);
      if (this.closed) return;
      this.topicMsg = base + '/m';
      this.topicSnap = base + '/s';
    } finally {
      this.starting = false;
    }
    this.links = this.brokers.map((url) => {
      const link: Link = {
        snapshotIds: new Set(),
        snapshotSeen: false,
        onlineSince: 0,
        recent: new Map(),
        mqtt: undefined as unknown as MqttLink,
      };
      link.mqtt = new MqttLink(url, [this.topicMsg, this.topicSnap], {
        onOnline: () => this.handleOnline(link),
        onMessage: (topic, payload) => void this.handleMessage(link, topic, payload),
        onStatus: (s) => this.handleLinkStatus(link, s),
      });
      return link;
    });
    this.links.forEach((l) => l.mqtt.start());
    this.tickTimer = setInterval(() => this.tick(), this.timing.tickMs);
    if (hasWindow) {
      document.addEventListener('visibilitychange', this.handleWake);
      window.addEventListener('online', this.handleWake);
      window.addEventListener('focus', this.handleWake);
      window.addEventListener('pageshow', this.handleWake);
      window.addEventListener('pagehide', this.handleHide);
    }
  }

  /** Desconecta (a sala continua existindo; dá para abrir de novo depois). */
  close() {
    if (this.closed) return;
    this.closed = true;
    this.byeNow();
    this.flush();
    clearInterval(this.tickTimer);
    clearTimeout(this.snapTimer);
    clearTimeout(this.saveTimer);
    clearTimeout(this.foundTimer);
    // o snapshot pode estar desatualizado (última jogada há instantes): publica antes de sair,
    // e dá tempo do "bye" e do snapshot saírem antes de fechar as conexões
    const links = this.links;
    this.links = [];
    void this.publishSnapshots(links, true);
    setTimeout(() => links.forEach((l) => l.mqtt.stop()), 300);
    if (hasWindow) {
      document.removeEventListener('visibilitychange', this.handleWake);
      window.removeEventListener('online', this.handleWake);
      window.removeEventListener('focus', this.handleWake);
      window.removeEventListener('pageshow', this.handleWake);
      window.removeEventListener('pagehide', this.handleHide);
    }
    this.listeners.clear();
  }

  // ---------------------------------------------------------------- internos: log

  private requireMe(): string {
    const p = this.roster.get(this.me);
    if (!this.me || !p || p.left) throw new SalaError('Entre na sala primeiro.', 'not_joined');
    return this.me;
  }

  private setMe(pid: string | null) {
    this.me = pid;
    if (pid) this.removed = null;
    this.store.setMe(pid, pid ? this.roster.get(pid)?.name ?? null : null);
    this.refreshPresence(false);
    this.changed();
  }

  private makeEvent(type: string, data: unknown, by: string): SalaEvent {
    const ts = Math.max(Date.now(), this.maxTs + 1);
    const ev: SalaEvent = { id: newId(), ts, by, type };
    if (data !== undefined) ev.data = data;
    return ev;
  }

  /** Aplica um evento meu: se as regras recusarem, não vai para o log nem para a rede. */
  private commit(ev: SalaEvent): SalaEvent {
    const trial = derive(this.game, [...this.events.values(), ev]);
    const why = trial.rejected.get(ev.id);
    if (why !== undefined) {
      const clash = ev.type === SYSTEM.join ? this.roster.byName(cleanName((ev.data as { name?: string })?.name)) : undefined;
      throw new SalaError(why, trial.rejectedCodes.get(ev.id), clash);
    }
    this.addLocal(ev);
    this.setDerived(trial, false);
    this.flush(); // ação de quem está jogando: grava na hora (sobrevive a fechar a aba já)
    void this.broadcast({ t: 'ev', from: this.clientId, events: [ev] });
    this.scheduleSnapshot(400);
    return ev;
  }

  private addLocal(ev: SalaEvent): boolean {
    if (this.events.has(ev.id)) return false;
    this.events.set(ev.id, ev);
    if (ev.ts > this.maxTs) this.maxTs = ev.ts;
    return true;
  }

  private merge(incoming: SalaEvent[]): boolean {
    let changed = false;
    for (const ev of incoming) changed = this.addLocal(ev) || changed;
    if (changed) {
      this.setDerived(derive(this.game, this.events.values()), true);
      this.scheduleSave();
    }
    return changed;
  }

  private setDerived(d: Derived<S>, fromNetwork: boolean) {
    this.derived = d;
    if (d.created && this.foundValue !== 'found') {
      // Pela rede: o primeiro snapshot que chega pode ser velho (de um broker atrasado). Espera os
      // outros um instante antes de dizer "achei", para quem vai entrar ver a lista certa.
      if (!fromNetwork) this.foundValue = 'found';
      else if (!this.foundTimer) {
        this.foundTimer = setTimeout(() => {
          if (this.closed) return;
          this.foundValue = 'found';
          this.changed();
        }, FOUND_SETTLE_MS);
      }
    }
    if (this.me) {
      const p = d.roster.get(this.me);
      // meu nome pode ter mudado, ou fui tirado da sala por alguém
      if (p && p.left) {
        // Saí por outro aparelho, ou a mesa votou para me tirar: este aparelho esquece quem eu era.
        this.removed = p.kicked ? 'kicked' : 'left';
        this.me = null;
        this.store.setMe(null, null);
      } else if (p) this.store.touch(this.me, p.name);
      // Minha entrada foi recusada quando chegou o log completo (nome repetido, sala cheia):
      // este aparelho esquece essa identidade, senão ficaria oferecendo "voltar" a uma sala onde
      // nunca entrou.
      else if ([...d.rejected.keys()].some((id) => this.events.get(id)?.by === this.me && this.events.get(id)?.type === SYSTEM.join)) {
        this.me = null;
        this.store.setMe(null, null);
      }
    }
    this.refreshPresence(false);
    this.refreshView();
    this.emit();
    this.maybeComeBack();
  }

  private refreshView() {
    const roster = this.derived.roster;
    const player = roster.get(this.me);
    this.view = {
      code: this.code,
      state: this.derived.state,
      roster,
      players: roster.active(),
      me: this.me,
      player: player && !player.left ? player : null,
      host: roster.host() ?? null,
      status: this.statusValue,
      found: this.foundValue,
      online: this.onlineIds,
      removed: this.removed,
      goto: this.derived.goto,
      hostPass: this.derived.hostPass,
      outdated:
        typeof this.game.version === 'number' && this.derived.version !== null && this.derived.version !== this.game.version,
    };
  }

  private emit() {
    for (const l of [...this.listeners]) {
      try {
        l();
      } catch (e) {
        console.error(e);
      }
    }
  }

  private changed() {
    this.refreshView();
    this.emit();
  }

  // ---------------------------------------------------------------- internos: rede

  private handleLinkStatus(link: Link, s: LinkStatus) {
    if (s !== 'online') link.onlineSince = 0;
    const statuses = this.links.map((l) => l.mqtt.status);
    const offlineHint = hasWindow && typeof navigator !== 'undefined' && navigator.onLine === false;
    const next: SyncStatus = statuses.includes('online')
      ? 'online'
      : statuses.includes('connecting') && !offlineHint
        ? 'connecting'
        : 'offline';
    if (next !== this.statusValue) {
      this.statusValue = next;
      this.refreshPresence(true);
      this.changed();
      this.maybeComeBack();
    }
  }

  private handleOnline(link: Link) {
    link.onlineSince = Date.now();
    // O broker pode ter reiniciado e perdido o retido: só o que chegar agora conta.
    link.snapshotIds = new Set();
    link.snapshotSeen = false;
    this.handleLinkStatus(link, 'online');
    void this.sendTo(link, { t: 'hello', from: this.clientId, have: [...this.events.keys()] });
    void this.sendTo(link, { t: 'who', from: this.clientId });
    this.hereNow();
    // meus eventos podem não estar no snapshot deste broker (ele reiniciou, eu estava offline…)
    this.scheduleSnapshot(3000 + Math.random() * 1500);
  }

  private async handleMessage(link: Link, topic: string, payload: Uint8Array) {
    if (!this.key || payload.byteLength === 0) return;
    const msg = (await unseal(this.key, payload)) as Wire | undefined;
    if (!msg || typeof msg !== 'object' || this.closed) return;

    if (msg.t === 'ev' && Array.isArray(msg.events)) {
      const valid = msg.events.filter(isValidEvent);
      if (topic === this.topicSnap) {
        link.snapshotIds = new Set(valid.map((e) => e.id));
        link.snapshotSeen = true;
      } else {
        const now = Date.now();
        for (const e of valid) link.recent.set(e.id, now);
      }
      if (msg.from === this.clientId) return;
      const changed = this.merge(valid);
      // Novidade ou snapshot velho: atualiza (com atraso aleatório, para vários aparelhos não
      // republicarem ao mesmo tempo).
      if (changed || topic === this.topicSnap) this.scheduleSnapshot(1500 + Math.random() * 2500);
      return;
    }
    if (msg.from === this.clientId) return;

    if (msg.t === 'here' && typeof msg.pid === 'string') {
      this.lastSeen.set(msg.pid, Date.now());
      this.heard.set(msg.pid, Date.now());
      this.refreshPresence(true);
      return;
    }
    if (msg.t === 'bye' && msg.pid === SCREEN) {
      // Trocaram a tela do meio da mesa por outra: a que ficou avisa na hora, e os celulares esperam um pouco por ela
      // antes de dizer que a mesa ficou sem tela.
      if (this.isScreen) this.hereNow();
      else if (this.lastSeen.has(SCREEN)) {
        this.lastSeen.set(SCREEN, Date.now() - this.timing.hereTtlMs + Math.min(SCREEN_SWAP_MS, this.timing.hereTtlMs));
        setTimeout(() => !this.closed && this.refreshPresence(true), SCREEN_SWAP_MS + 50);
      }
      return;
    }
    if (msg.t === 'bye' && typeof msg.pid === 'string') {
      this.lastSeen.set(msg.pid, Date.now() - this.timing.hereTtlMs - 1);
      this.heard.delete(msg.pid);
      this.refreshPresence(true);
      return;
    }
    if (msg.t === 'who') {
      if (this.presenceId()) setTimeout(() => !this.closed && this.hereNow(), Math.random() * 600);
      return;
    }
    if (msg.t === 'hello' && Array.isArray(msg.have)) {
      const theirs = new Set(msg.have);
      const askedAt = Date.now();
      if ([...this.events.keys()].some((id) => !theirs.has(id))) {
        // Vários aparelhos ouvem o mesmo pedido: cada um espera um tempo aleatório e não reenvia
        // o que outro já mandou nesse meio-tempo.
        setTimeout(() => {
          if (this.closed) return;
          const missing = [...this.events.values()].filter(
            (e) => !theirs.has(e.id) && !((link.recent.get(e.id) ?? 0) >= askedAt),
          );
          this.sendEvents(link, missing);
        }, 150 + Math.random() * 1200);
      }
      // Eles têm algo que eu não tenho: peço também (com limite de frequência).
      if (msg.have.some((id) => typeof id === 'string' && !this.events.has(id)) && Date.now() - this.lastHelloAt > 3000) {
        this.lastHelloAt = Date.now();
        void this.sendTo(link, { t: 'hello', from: this.clientId, have: [...this.events.keys()] });
      }
    }
  }

  private scheduleSnapshot(delay: number) {
    clearTimeout(this.snapTimer);
    this.snapTimer = setTimeout(() => void this.publishSnapshots(), delay);
  }

  private async publishSnapshots(links = this.links, force = false) {
    if (!this.key || !this.events.size) return;
    const ids = [...this.events.keys()];
    const now = Date.now();
    const stale = links.filter((l) => l.mqtt.status === 'online' && ids.some((id) => !l.snapshotIds.has(id)));
    // Acabou de conectar: espera o retido deste broker chegar antes de sobrescrevê-lo (um
    // aparelho com log velho não pode apagar o snapshot bom). Tenta de novo quando der.
    const ready = (l: Link) => force || l.snapshotSeen || now - l.onlineSince > SNAPSHOT_SETTLE_MS;
    const waiting = stale.filter((l) => !ready(l));
    if (waiting.length && links === this.links) {
      const wait = Math.max(...waiting.map((l) => SNAPSHOT_SETTLE_MS - (now - l.onlineSince)));
      this.scheduleSnapshot(wait + 100);
    }
    const outdated = stale.filter(ready);
    if (!outdated.length) return;
    const payload = await seal(this.key, { t: 'ev', from: this.clientId, events: [...this.events.values()] });
    if (payload.byteLength > MAX_SNAPSHOT_BYTES) {
      console.warn(`salas: snapshot de ${Math.round(payload.byteLength / 1024)} KB grande demais; não publicado.`);
      return;
    }
    for (const link of outdated) {
      if (link.mqtt.publish(this.topicSnap, payload, true)) link.snapshotIds = new Set(ids);
    }
  }

  /** Manda eventos em mensagens de tamanho limitado. */
  private sendEvents(link: Link, events: SalaEvent[]) {
    for (let i = 0; i < events.length; i += EVENTS_PER_MESSAGE) {
      void this.sendTo(link, { t: 'ev', from: this.clientId, events: events.slice(i, i + EVENTS_PER_MESSAGE) });
    }
  }

  private async broadcast(msg: Wire) {
    if (!this.key) return;
    const links = this.links; // close() troca a lista; o que já foi pedido ainda sai
    const payload = await seal(this.key, msg);
    links.forEach((l) => l.mqtt.publish(this.topicMsg, payload));
  }

  private async sendTo(link: Link, msg: Wire) {
    if (!this.key) return;
    link.mqtt.publish(this.topicMsg, await seal(this.key, msg));
  }

  // ---------------------------------------------------------------- internos: presença

  private myPlayerActive(): boolean {
    const p = this.roster.get(this.me);
    return !!p && !p.left;
  }

  /** Com que id este aparelho avisa que está aqui: o do jogador, ou o da tela do meio da mesa. */
  private presenceId(): string | null {
    if (this.isScreen) return SCREEN;
    return this.myPlayerActive() ? this.me : null;
  }

  private hereNow() {
    const pid = this.presenceId();
    if (!pid) return;
    this.lastHere = Date.now();
    void this.broadcast({ t: 'here', from: this.clientId, pid });
  }

  private byeNow() {
    const pid = this.presenceId();
    if (pid) void this.broadcast({ t: 'bye', from: this.clientId, pid });
  }

  /** Recalcula quem está online; avisa se mudou. */
  private refreshPresence(notify: boolean) {
    const now = Date.now();
    const ids = new Set<string>();
    for (const [pid, at] of this.lastSeen) if (now - at < this.timing.hereTtlMs) ids.add(pid);
    if (this.me && this.myPlayerActive() && this.statusValue === 'online') ids.add(this.me);
    else if (this.me) ids.delete(this.me);
    const same = ids.size === this.onlineIds.size && [...ids].every((id) => this.onlineIds.has(id));
    if (same) return;
    this.onlineIds = ids;
    if (notify) this.changed();
  }

  private tick() {
    if (this.closed) return;
    const now = Date.now();
    // Intervalo muito maior que o normal: o aparelho dormiu (tela bloqueada, aba congelada).
    // Enquanto dormia não ouviu ninguém, então o "visto por último" de todos está velho: recomeça
    // a contar daqui, senão marcaria todo mundo como ausente ao acordar.
    if (now - this.lastTickAt > this.timing.tickMs * 2 + 1000) this.wokeUp();
    this.lastTickAt = now;
    if (now - this.lastHere >= this.timing.hereEveryMs) this.hereNow();
    this.refreshPresence(true);
    this.checkMissing();
    this.autoAway();
    this.maybeComeBack();
  }

  /**
   * Ninguém tem essa sala? Só conclui quando dá para confiar na resposta: dois brokers
   * conectados há um tempo, ou todos já responderam (conectados ou falharam), ou um só há muito
   * tempo. Não é definitivo: se a sala aparecer depois, `found` vira 'found'.
   */
  private checkMissing() {
    if (this.foundValue !== 'searching' || this.foundTimer) return;
    const now = Date.now();
    const ages = this.links.filter((l) => l.onlineSince).map((l) => now - l.onlineSince).sort((a, b) => b - a);
    if (!ages.length) return;
    const settled = this.links.every((l) => l.mqtt.status !== 'connecting');
    const enough =
      (ages.length >= 2 && ages[1] > this.missingAfterMs) ||
      (settled && ages[0] > this.missingAfterMs) ||
      ages[0] > this.missingAfterMs * 3;
    if (enough) {
      this.foundValue = 'missing';
      this.changed();
    }
  }

  /** Há quanto tempo este aparelho está conectado sem interrupção (0 se não está). */
  private connectedFor(): number {
    const since = Math.min(...this.links.map((l) => (l.onlineSince ? l.onlineSince : Infinity)));
    return Number.isFinite(since) ? Date.now() - since : 0;
  }

  /**
   * Marca como ausente quem sumiu há muito tempo. Só um aparelho faz isso (o do jogador
   * participante mais antigo entre os online), e mesmo se dois fizerem, o segundo é ignorado.
   */
  private autoAway() {
    if (!this.awayAfterMs || !this.me || this.statusValue !== 'online') return;
    if (this.connectedFor() < Math.min(this.awayAfterMs, this.timing.hereEveryMs + 3000)) return;
    const present = this.roster.present();
    if (!present.some((p) => p.id === this.me)) return;
    const leader = present.find((p) => this.onlineIds.has(p.id));
    if (!leader || leader.id !== this.me) return;
    const now = Date.now();
    for (const p of present) {
      if (p.id === this.me || this.onlineIds.has(p.id)) continue;
      // Conta a partir de quando passei a escutar (ao acordar, ninguém está "sumido há horas").
      // joinedAt vem do relógio de quem entrou (pode estar adiantado): não conta além de agora.
      const seen = Math.max(this.lastSeen.get(p.id) ?? 0, this.listeningSince, Math.min(p.joinedAt, now));
      if (now - seen > this.awayAfterMs) {
        try {
          this.markAway(p.id);
        } catch {
          /* outro aparelho já marcou */
        }
      }
    }
  }

  /**
   * Eu estava marcado como ausente e estou de volta: aviso. Só com a tela à vista: uma aba em
   * segundo plano ainda conectada ficaria indo e voltando (e trocando quem organiza) sem parar.
   */
  private maybeComeBack() {
    if (this.backPending || this.closed || !this.me || this.statusValue !== 'online') return;
    if (hasWindow && document.visibilityState !== 'visible') return;
    const p = this.roster.get(this.me);
    if (!p || p.left || !p.away) return;
    this.backPending = true;
    setTimeout(() => {
      this.backPending = false;
      if (this.closed) return;
      const still = this.roster.get(this.me);
      if (still && still.away && !still.left && this.statusValue === 'online') {
        try {
          this.commit(this.makeEvent(SYSTEM.back, {}, still.id));
        } catch {
          /* já voltou */
        }
      }
    }, 300);
  }

  private handleWake = () => {
    if (this.closed) return;
    if (hasWindow && document.visibilityState === 'hidden') {
      this.flush();
      return;
    }
    // Celular voltou do bloqueio: reconecta já, avisa que está aqui e pede o que perdeu.
    this.wokeUp();
    this.maybeComeBack();
  };

  /** Voltou a escutar: recomeça a contagem de presença e pergunta quem está e o que perdeu. */
  private wokeUp() {
    this.listeningSince = Date.now();
    for (const l of this.links) {
      l.mqtt.nudge();
      if (l.mqtt.status === 'online') {
        void this.sendTo(l, { t: 'hello', from: this.clientId, have: [...this.events.keys()] });
        void this.sendTo(l, { t: 'who', from: this.clientId });
      }
    }
    this.hereNow();
  }

  private handleHide = () => {
    this.flush();
    void this.publishSnapshots(this.links, true);
    // Fechou a aba (ou foi para outro app): avisa já, para ninguém ficar esperando à toa.
    // Se só trocou de app, o próximo "here" o traz de volta.
    this.byeNow();
  };

  private scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(this.flush, 250);
  }

  private flush = () => {
    clearTimeout(this.saveTimer);
    this.store.saveEvents([...this.events.values()]);
  };
}

/** Abre (e conecta) uma sala. */
export function openRoom<S>(game: GameDefinition<S>, code: string, options?: RoomOptions): Room<S> {
  const room = new Room(game, code, options);
  void room.start();
  return room;
}
