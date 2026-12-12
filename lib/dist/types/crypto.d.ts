export declare function cryptoAvailable(): boolean;
export declare function roomTopic(game: string, code: string): Promise<string>;
export declare function roomKey(game: string, code: string): Promise<CryptoKey>;
export declare function seal(key: CryptoKey, data: unknown): Promise<Uint8Array>;
export declare function unseal(key: CryptoKey, bytes: Uint8Array): Promise<unknown | undefined>;
