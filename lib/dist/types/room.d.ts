import { GameDefinition, Goto, HostPass, Player, Roster, SalaEvent } from './log';
import { KeyValue } from './storage';
/**
 * Brokers MQTT usados como retransmissores "burros". A sala conecta em TODOS ao mesmo tempo e
 * publica em todos: se um cair (ou estiver acordando, como o Render gratuito), os outros seguram.
 */
export declare const DEFAULT_BROKERS: string[];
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
/**
 * Uma sala de jogo sincronizada entre aparelhos, sem servidor com estado e sem "dono":
 *
 * - o log de eventos fica salvo neste aparelho (fechar a aba ou o navegador não perde nada);
 * - quem eu sou na sala também fica salvo: ao voltar, continuo como o mesmo jogador;
 * - cada broker guarda um snapshot retido do log, para quem entra depois;
 * - presença: quem fecha o app some da lista de online e, depois de um tempo, é marcado como
 *   ausente, para o jogo não ficar esperando por ele. Ao voltar, deixa de ser ausente.
 */
export declare class Room<S = any> {
    readonly game: GameDefinition<S>;
    readonly code: string;
    private readonly events;
    private derived;
    private readonly listeners;
    private readonly clientId;
    private readonly store;
    private readonly brokers;
    private readonly awayAfterMs;
    private missingAfterMs;
    private readonly timing;
    private links;
    private key?;
    private topicMsg;
    private topicSnap;
    private maxTs;
    private me;
    private lastSeen;
    private onlineIds;
    private readonly heard;
    private lastHere;
    private lastHelloAt;
    private tickTimer?;
    private saveTimer?;
    private snapTimer?;
    private startedAt;
    /** Desde quando este aparelho está de fato escutando a sala (reinicia ao acordar do bloqueio). */
    private listeningSince;
    private lastTickAt;
    private starting;
    private foundTimer?;
    private closed;
    private view;
    private statusValue;
    private foundValue;
    private backPending;
    private removed;
    private isScreen;
    constructor(game: GameDefinition<S>, code: string, options?: RoomOptions);
    /** Estado atual (referência estável até a próxima mudança: serve para useSyncExternalStore). */
    get current(): RoomView<S>;
    get state(): S | null;
    get roster(): Roster;
    get playerId(): string | null;
    get status(): SyncStatus;
    get found(): FoundStatus;
    isOnline(playerId: string): boolean;
    /**
     * Quando este aparelho ouviu esse jogador na sala pela última vez (hora daqui), ou null. Diferente de
     * `online`, não conta quem só não deu tempo de sumir (ex.: logo depois de a tela ser desbloqueada).
     */
    heardFrom(playerId: string): number | null;
    /** Há quanto tempo não temos sinal desse jogador (ms), ou null se está online. */
    silentFor(playerId: string): number | null;
    /** Tem uma tela do meio da mesa ligada nesta sala (ou este aparelho é ela). */
    get hasScreen(): boolean;
    subscribe: (listener: () => void) => (() => void);
    getSnapshot: () => RoomView<S>;
    /** Cria a sala (com as opções do jogo) e entra nela. */
    create(name: string, options?: unknown): string;
    /** Cria a sala sem entrar nela (a tela do meio da mesa). Quem organiza é a primeira pessoa que entrar. */
    createEmpty(options?: unknown): void;
    private createBy;
    /**
     * Este aparelho é a tela do meio da mesa: mostra a sala para todo mundo e não é de ninguém. Não entra na lista de
     * jogadores, mas os outros aparelhos sabem que ela está ligada (`hasScreen`).
     */
    asScreen(): void;
    /**
     * Entra na sala com um nome. Se o nome já é de alguém, lança SalaError com code 'name_taken'
     * e `player`: provavelmente é a mesma pessoa em outro aparelho — ofereça `claim(player.id)`.
     */
    join(name: string, playerId?: string): string;
    /** "Sou eu": continua como um jogador que já está na sala (outro aparelho, aba anônima...). */
    claim(playerId: string): string;
    rename(name: string): void;
    /** Ação do jogo. Lança SalaError (com a mensagem do jogo) se as regras recusarem. */
    act(type: string, data?: unknown): SalaEvent;
    /**
     * Ação do jogo feita num aparelho dividido, em nome de quem está na mesa: na tela do meio, quem toca é a pessoa da
     * vez. As regras conferem como se fosse o celular dela.
     */
    actFor(playerId: string, type: string, data?: unknown): SalaEvent;
    /** Marca alguém como ausente agora (ex.: botão "pular Fulano"). */
    markAway(playerId: string): void;
    /**
     * Voto para tirar alguém da mesa (ou desfazer o voto com `yes = false`). A pessoa sai quando
     * metade de quem está na mesa vota (pelo menos duas pessoas; ver `kickVotesNeeded`).
     * Devolve true se esse voto tirou a pessoa.
     */
    voteKick(playerId: string, yes?: boolean): boolean;
    /** Quantos votos alguém tem para sair, quantos precisa e se eu já votei. */
    kickStatus(playerId: string): {
        votes: number;
        needed: number;
        mine: boolean;
    };
    /**
     * Passa a organização da sala para outra pessoa (só quem organiza, e só com conexão: guardada para
     * depois, ela entraria no log antes do que os outros fizeram nesse meio tempo, e desfaria).
     */
    passHost(playerId: string): void;
    /**
     * Leva a mesa para outro jogo (só quem organiza). Todos os aparelhos recebem `RoomView.goto`; quem
     * estava com a tela bloqueada recebe ao voltar. `code` é a sala nova, vazio se for num celular só.
     */
    goTo(game: string, code?: string): Goto;
    /** Espera pelo menos `ms` antes de dizer que a sala não existe (ex.: quem vai criá-la está chegando). */
    waitAtLeast(ms: number): void;
    /** Desiste da troca de jogo. */
    cancelGoTo(): void;
    /** Sai da sala: os outros deixam de esperar por mim e este aparelho esquece quem eu era. */
    leave(): void;
    /**
     * Conecta. Rejeita se o navegador não tem criptografia (página fora de https/localhost): a sala
     * nunca seria encontrada, então avise a pessoa em vez de ficar "procurando" para sempre.
     */
    start(): Promise<void>;
    /** Desconecta (a sala continua existindo; dá para abrir de novo depois). */
    close(): void;
    private requireMe;
    private setMe;
    private makeEvent;
    /** Aplica um evento meu: se as regras recusarem, não vai para o log nem para a rede. */
    private commit;
    private addLocal;
    private merge;
    private setDerived;
    private refreshView;
    private emit;
    private changed;
    private handleLinkStatus;
    private handleOnline;
    private handleMessage;
    private scheduleSnapshot;
    private publishSnapshots;
    /** Manda eventos em mensagens de tamanho limitado. */
    private sendEvents;
    private broadcast;
    private sendTo;
    private myPlayerActive;
    /** Com que id este aparelho avisa que está aqui: o do jogador, ou o da tela do meio da mesa. */
    private presenceId;
    private hereNow;
    private byeNow;
    /** Recalcula quem está online; avisa se mudou. */
    private refreshPresence;
    private tick;
    /**
     * Ninguém tem essa sala? Só conclui quando dá para confiar na resposta: dois brokers
     * conectados há um tempo, ou todos já responderam (conectados ou falharam), ou um só há muito
     * tempo. Não é definitivo: se a sala aparecer depois, `found` vira 'found'.
     */
    private checkMissing;
    /** Há quanto tempo este aparelho está conectado sem interrupção (0 se não está). */
    private connectedFor;
    /**
     * Marca como ausente quem sumiu há muito tempo. Só um aparelho faz isso (o do jogador
     * participante mais antigo entre os online), e mesmo se dois fizerem, o segundo é ignorado.
     */
    private autoAway;
    /**
     * Eu estava marcado como ausente e estou de volta: aviso. Só com a tela à vista: uma aba em
     * segundo plano ainda conectada ficaria indo e voltando (e trocando quem organiza) sem parar.
     */
    private maybeComeBack;
    private handleWake;
    /** Voltou a escutar: recomeça a contagem de presença e pergunta quem está e o que perdeu. */
    private wokeUp;
    private handleHide;
    private scheduleSave;
    private flush;
}
/** Abre (e conecta) uma sala. */
export declare function openRoom<S>(game: GameDefinition<S>, code: string, options?: RoomOptions): Room<S>;
export {};
