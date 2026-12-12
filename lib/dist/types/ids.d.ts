/** Id aleatório curto (16 caracteres ≈ 93 bits). */
export declare function newId(): string;
export declare const CODE_LENGTH = 4;
export declare function newCode(length?: number): string;
/** Normaliza o que a pessoa digitou: maiúsculas, sem espaços nem acentos. */
export declare function normalizeCode(input: string): string;
/**
 * Sorteio determinístico: todos os aparelhos aplicam o mesmo evento e precisam sortear o mesmo
 * resultado. A semente é o id do evento (aleatório, mas igual em todos os aparelhos).
 */
export declare function seededRandom(seed: string): () => number;
