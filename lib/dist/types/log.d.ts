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
export declare const SYSTEM: {
    readonly create: "$create";
    readonly join: "$join";
    readonly rename: "$rename";
    readonly away: "$away";
    readonly back: "$back";
    readonly leave: "$leave";
    /** Voto para tirar alguém da mesa: data = { player, vote: true | false }. */
    readonly kick: "$kick";
    /** A mesa vai para outro jogo: data = { game, code }. Sem `game`, cancela a troca. */
    readonly goto: "$goto";
    /** Quem organiza passa o papel para outra pessoa: data = { player }. */
    readonly host: "$host";
};
/** Troca de jogo combinada na sala: para onde a mesa vai. */
export interface Goto {
    /** id do evento (cada troca é uma; o aparelho lembra quais já viu). */
    id: string;
    ts: number;
    /** Quem trocou. */
    by: string;
    /** Jogo de destino (id do catálogo da Igoteca). */
    game: string;
    /** Código da sala nova; vazio quando o destino é jogado num celular só. */
    code: string;
}
/** A última vez que alguém passou a organização da sala. */
export interface HostPass {
    /** id do evento (cada passagem é uma). */
    id: string;
    ts: number;
    by: string;
    to: string;
}
/**
 * Votos para tirar alguém: metade de quem está na mesa (sem contar a pessoa), e pelo menos duas
 * pessoas quando dá — assim ninguém tira outro sozinho numa mesa de três ou mais.
 */
export declare function kickVotesNeeded(eligible: number): number;
export declare class SalaError extends Error {
    readonly code?: string | undefined;
    readonly player?: Player | undefined;
    constructor(message: string, code?: string | undefined, player?: Player | undefined);
}
/** Quem está na sala, na ordem em que chegou. */
export declare class Roster {
    readonly list: Player[];
    /** Quem recebeu a organização ($host), se alguém passou. */
    chosenHost: string | null;
    get(id: string | null | undefined): Player | undefined;
    /** Na sala (inclui ausentes). */
    active(): Player[];
    /** Na sala e participando (não ausentes). */
    present(): Player[];
    isPresent(id: string | null | undefined): boolean;
    /**
     * Quem "manda" na sala (começar partida, mudar opções): o primeiro a chegar que ainda está
     * participando. Se essa pessoa sair ou ficar ausente, a vez passa sozinha para a próxima. Quem
     * organiza também pode passar o papel: aí é quem recebeu, enquanto estiver participando.
     */
    host(): Player | undefined;
    byName(name: string): Player | undefined;
    snapshot(): Player[];
    restore(snap: Player[]): void;
}
export declare const cleanName: (name: unknown) => string;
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
    /** Última troca de jogo combinada (null se não houve ou foi cancelada). */
    goto: Goto | null;
    /** Última vez que a organização foi passada (null se nunca foi). */
    hostPass: HostPass | null;
}
export declare function compareEvents(a: SalaEvent, b: SalaEvent): number;
export declare function isValidEvent(x: unknown): x is SalaEvent;
/** Reconstrói o estado da sala aplicando todos os eventos em ordem. */
export declare function derive<S>(game: GameDefinition<S>, events: Iterable<SalaEvent>): Derived<S>;
