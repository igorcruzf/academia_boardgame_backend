/**
 * salas — salas de jogo para a Igoteca.
 *
 * Cada jogo descreve suas regras (`GameDefinition`) e a biblioteca cuida do resto: código da
 * sala, entrar/voltar/sair, quem está online, ausentes, e sincronizar tudo entre os celulares por
 * vários brokers MQTT ao mesmo tempo (o próprio e públicos), com as mensagens cifradas.
 */
export { Room, openRoom, DEFAULT_BROKERS } from './room';
export type { RoomOptions, RoomView, SyncStatus, FoundStatus } from './room';
export { derive, Roster, SalaError, SYSTEM, cleanName, compareEvents, isValidEvent, kickVotesNeeded } from './log';
export type { SalaEvent, Player, ApplyContext, GameDefinition, Derived, Goto, HostPass } from './log';
export { newCode, normalizeCode, newId, seededRandom, CODE_LENGTH } from './ids';
export { recentRooms, forgetRoom, lastName, rememberName, memoryStore, defaultStore } from './storage';
export type { KeyValue, RecentRoom } from './storage';
export { cryptoAvailable } from './crypto';
export declare const VERSION = "1.2.0";
