/**
 * O coração das salas: um log de eventos que todos os aparelhos têm (e trocam entre si), e uma
 * função que reconstrói o estado aplicando os eventos em ordem. Como a ordem e as regras são as
 * mesmas em todo aparelho, todos chegam ao mesmo estado — sem "dono da sala" que precise ficar
 * com a página aberta.
 *
 * Eventos de sistema (começam com `$`) cuidam de quem está na sala; o resto é do jogo.
 */
import { seededRandom } from './ids';

export interface SalaEvent<D = any> {
  /** Único (aleatório). Também é a semente dos sorteios deste evento. */
  id: string;
  /** Ordem: maior que qualquer evento que o aparelho já tinha visto (relógio de Lamport + hora). */
  ts: number;
  /** Quem fez (id do jogador). */
  by: string;
  type: string;
  data?: D;
}

export interface Player {
  id: string;
  name: string;
  /** Ordem de chegada na sala (a primeira entrada; voltar não muda). */
  order: number;
  joinedAt: number;
  /** Marcado como ausente (fechou o app, perdeu a conexão). O jogo deixa de esperar por ele. */
  away: boolean;
  /** Saiu (ou foi tirado) da sala. */
  left: boolean;
  /** Foi tirado da sala por votação: não volta com o mesmo id. */
  kicked?: boolean;
}

export const SYSTEM = {
  create: '$create',
  join: '$join',
  rename: '$rename',
  away: '$away',
  back: '$back',
  leave: '$leave',
  /** Voto para tirar alguém da mesa: data = { player, vote: true | false }. */
  kick: '$kick',
} as const;

/**
 * Votos para tirar alguém: metade de quem está na mesa (sem contar a pessoa), e pelo menos duas
 * pessoas quando dá — assim ninguém tira outro sozinho numa mesa de três ou mais.
 */
export function kickVotesNeeded(eligible: number): number {
  if (eligible <= 1) return 1;
  return Math.max(2, Math.ceil(eligible / 2));
}

export class SalaError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly player?: Player,
  ) {
    super(message);
    this.name = 'SalaError';
  }
}

/** Quem está na sala, na ordem em que chegou. */
export class Roster {
  readonly list: Player[] = [];

  get(id: string | null | undefined): Player | undefined {
    return id ? this.list.find((p) => p.id === id) : undefined;
  }
  /** Na sala (inclui ausentes). */
  active(): Player[] {
    return this.list.filter((p) => !p.left);
  }
  /** Na sala e participando (não ausentes). */
  present(): Player[] {
    return this.list.filter((p) => !p.left && !p.away);
  }
  isPresent(id: string | null | undefined): boolean {
    const p = this.get(id);
    return !!p && !p.left && !p.away;
  }
  /**
   * Quem "manda" na sala (começar partida, mudar opções): o primeiro a chegar que ainda está
   * participando. Se essa pessoa sair ou ficar ausente, a vez passa sozinha para a próxima.
   */
  host(): Player | undefined {
    return this.present()[0] ?? this.active()[0];
  }
  byName(name: string): Player | undefined {
    const key = nameKey(name);
    return this.list.find((p) => !p.left && nameKey(p.name) === key);
  }
  snapshot(): Player[] {
    return this.list.map((p) => ({ ...p }));
  }
  restore(snap: Player[]) {
    this.list.length = 0;
    this.list.push(...snap);
  }
}

export const cleanName = (name: unknown) => String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 24);
const nameKey = (name: string) =>
  cleanName(name)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

export interface ApplyContext {
  event: SalaEvent;
  roster: Roster;
  /** Número em [0, 1), igual em todos os aparelhos para este evento. */
  random(): number;
  /** Inteiro em [0, n). */
  randomInt(n: number): number;
  shuffle<T>(items: readonly T[]): T[];
}

export interface GameDefinition<S = any, O = any> {
  /** Identificador curto e estável (vira parte do tópico e da chave). Ex.: 'sem-eco'. */
  id: string;
  /** Limite de pessoas na sala (contando ausentes). */
  maxPlayers?: number;
  /**
   * Versão das regras. Suba quando uma mudança fizer o mesmo evento dar resultado diferente:
   * aparelhos com versões diferentes chegariam a estados diferentes, então a sala avisa
   * (`RoomView.outdated`) para quem está com a versão errada recarregar a página.
   */
  version?: number;
  /** Estado inicial, a partir das opções escolhidas por quem criou a sala. */
  setup(options: O, ctx: ApplyContext): S;
  /**
   * Aplica um evento ao estado (pode mudar `state` no lugar). Recebe também os eventos de sistema
   * (`$join`, `$away`, `$back`, `$leave`, `$rename`), depois de o `roster` já estar atualizado.
   * Lance um erro para recusar o evento — mas valide ANTES de mudar o estado.
   */
  apply?(state: S, event: SalaEvent, ctx: ApplyContext): void;
}

export interface Derived<S> {
  created: boolean;
  createdBy: string | null;
  options: unknown;
  /** Versão das regras de quem criou a sala (null se não informou). */
  version: number | null;
  state: S | null;
  roster: Roster;
  /** id do evento recusado → motivo. */
  rejected: Map<string, string>;
  /** id do evento recusado → código do erro (quando a regra deu um: 'full', 'name_taken'...). */
  rejectedCodes: Map<string, string>;
  /** Votos em andamento para tirar alguém: alvo → quem votou (só quem está na mesa conta). */
  kickVotes: Map<string, string[]>;
}

export function compareEvents(a: SalaEvent, b: SalaEvent): number {
  return a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

const isShortString = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max;

export function isValidEvent(x: unknown): x is SalaEvent {
  if (!x || typeof x !== 'object') return false;
  const e = x as SalaEvent;
  return (
    isShortString(e.id, 40) &&
    isShortString(e.by, 40) &&
    isShortString(e.type, 40) &&
    // inteiro seguro: com valores enormes, maxTs + 1 === maxTs e a ordem dos eventos se perde
    Number.isSafeInteger(e.ts) &&
    e.ts > 0
  );
}

function contextFor(event: SalaEvent, roster: Roster): ApplyContext {
  const random = seededRandom(event.id);
  const randomInt = (n: number) => Math.floor(random() * n);
  return {
    event,
    roster,
    random,
    randomInt,
    shuffle<T>(items: readonly T[]) {
      const a = items.slice();
      for (let i = a.length - 1; i > 0; i--) {
        const j = randomInt(i + 1);
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    },
  };
}

/** Cópia do estado do jogo (precisa ser dados simples: objetos, listas, números, textos). */
function cloneState<S>(state: S): S {
  if (state === null || typeof state !== 'object') return state;
  return typeof structuredClone === 'function' ? structuredClone(state) : JSON.parse(JSON.stringify(state));
}

const messageOf = (e: unknown) => (e instanceof Error && e.message) || 'Não deu certo.';

/** Reconstrói o estado da sala aplicando todos os eventos em ordem. */
export function derive<S>(game: GameDefinition<S>, events: Iterable<SalaEvent>): Derived<S> {
  const sorted = [...events].sort(compareEvents);
  const out: Derived<S> = {
    created: false,
    createdBy: null,
    options: undefined,
    version: null,
    state: null,
    roster: new Roster(),
    rejected: new Map(),
    rejectedCodes: new Map(),
    kickVotes: new Map(),
  };
  const { roster } = out;
  let order = 0;

  for (const ev of sorted) {
    const ctx = contextFor(ev, roster);
    const snap = roster.snapshot();
    // Evento recusado não pode deixar marca: o jogo pode ter mexido no estado antes de lançar.
    const before = out.state;
    if (out.created) out.state = cloneState(before as S);
    const votesBefore = out.kickVotes;
    if (ev.type === SYSTEM.kick || ev.type === SYSTEM.leave) out.kickVotes = new Map(votesBefore);
    try {
      if (ev.type === SYSTEM.create) {
        if (out.created) throw new SalaError('Essa sala já existe.', 'exists');
        const options = (ev.data as { options?: unknown } | undefined)?.options ?? {};
        out.state = game.setup(options, ctx);
        out.created = true;
        out.createdBy = ev.by;
        const version = (ev.data as { version?: unknown } | undefined)?.version;
        out.version = typeof version === 'number' ? version : null;
        out.options = options;
        continue;
      }
      if (!out.created) throw new SalaError('Sala não encontrada.', 'missing');
      const apply = (event: SalaEvent) => game.apply?.(out.state as S, event, event === ev ? ctx : { ...ctx, event });

      switch (ev.type) {
        case SYSTEM.join: {
          const name = cleanName(ev.data?.name);
          if (!name) throw new SalaError('Escreva seu nome.', 'name');
          const existing = roster.get(ev.by);
          if (existing && !existing.left) throw new SalaError('Você já está na sala.', 'joined');
          if (existing?.kicked) throw new SalaError('Você foi tirado desta sala pela mesa.', 'kicked');
          const clash = roster.byName(name);
          if (clash && clash.id !== ev.by) throw new SalaError('Já tem alguém com esse nome na sala.', 'name_taken', clash);
          if (game.maxPlayers && roster.active().length >= game.maxPlayers) throw new SalaError('Essa sala está cheia.', 'full');
          if (existing) Object.assign(existing, { name, left: false, away: false });
          else roster.list.push({ id: ev.by, name, order: order++, joinedAt: ev.ts, away: false, left: false });
          apply(ev);
          break;
        }
        case SYSTEM.rename: {
          const me = roster.get(ev.by);
          if (!me || me.left) throw new SalaError('Você não está nesta sala.', 'not_joined');
          const name = cleanName(ev.data?.name);
          if (!name) throw new SalaError('Escreva seu nome.', 'name');
          const clash = roster.byName(name);
          if (clash && clash.id !== ev.by) throw new SalaError('Já tem alguém com esse nome na sala.', 'name_taken', clash);
          me.name = name;
          apply(ev);
          break;
        }
        case SYSTEM.away: {
          const target = roster.get(ev.data?.player);
          if (!target || target.left || target.away) throw new SalaError('Nada a fazer.', 'noop');
          target.away = true;
          apply({ ...ev, data: { player: target.id } });
          break;
        }
        case SYSTEM.back: {
          const me = roster.get(ev.by);
          if (!me || me.left || !me.away) throw new SalaError('Nada a fazer.', 'noop');
          me.away = false;
          apply(ev);
          break;
        }
        case SYSTEM.leave: {
          const target = roster.get(ev.data?.player ?? ev.by);
          if (!target || target.left) throw new SalaError('Essa pessoa já saiu.', 'noop');
          // Tirar outra pessoa só por votação ($kick).
          if (target.id !== ev.by) throw new SalaError('Para tirar alguém, a mesa vota.', 'not_allowed');
          target.left = true;
          target.away = false;
          // o jogo sempre recebe quem saiu em data.player (mesmo quando a pessoa saiu sozinha)
          apply({ ...ev, data: { player: target.id } });
          out.kickVotes.delete(target.id);
          break;
        }
        case SYSTEM.kick: {
          const voter = roster.get(ev.by);
          if (!voter || voter.left) throw new SalaError('Você não está nesta sala.', 'not_joined');
          const target = roster.get(ev.data?.player);
          if (!target || target.left) throw new SalaError('Essa pessoa já saiu.', 'noop');
          if (target.id === voter.id) throw new SalaError('Para sair, use o botão Sair.', 'not_allowed');
          if (voter.away) {
            voter.away = false;
            apply({ ...ev, type: SYSTEM.back, data: {} });
          }
          // Voto com o estado desejado (não alterna): dois toques ao mesmo tempo não se anulam.
          const votes = new Set(out.kickVotes.get(target.id) ?? []);
          if (ev.data?.vote === false) votes.delete(voter.id);
          else votes.add(voter.id);
          const eligible = roster.present().filter((p) => p.id !== target.id);
          const count = eligible.filter((p) => votes.has(p.id)).length;
          if (votes.has(voter.id) && count >= kickVotesNeeded(eligible.length)) {
            target.left = true;
            target.away = false;
            target.kicked = true;
            apply({ ...ev, type: SYSTEM.leave, data: { player: target.id, kicked: true } });
            out.kickVotes.delete(target.id);
          } else if (votes.size) out.kickVotes.set(target.id, [...votes]);
          else out.kickVotes.delete(target.id);
          break;
        }
        default: {
          if (ev.type.startsWith('$')) throw new SalaError('Evento desconhecido.', 'unknown');
          const me = roster.get(ev.by);
          if (!me || me.left) throw new SalaError('Você não está nesta sala.', 'not_joined');
          if (me.away) {
            // Quem estava ausente e fez algo, voltou.
            me.away = false;
            apply({ ...ev, type: SYSTEM.back, data: {} });
          }
          apply(ev);
        }
      }
    } catch (e) {
      roster.restore(snap);
      out.state = before;
      out.kickVotes = votesBefore;
      out.rejected.set(ev.id, messageOf(e));
      if (e instanceof SalaError && e.code) out.rejectedCodes.set(ev.id, e.code);
    }
  }
  return out;
}
