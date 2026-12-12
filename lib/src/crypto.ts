/**
 * As mensagens passam por brokers públicos, então são cifradas (AES-GCM) com uma chave derivada
 * do código da sala, e o tópico é um hash: o código não aparece em claro.
 *
 * Isso afasta curiosos, não um atacante: o código tem 4 letras (~330 mil possibilidades), então
 * quem escuta os tópicos `igoteca/v1/#` num broker público consegue descobrir o código de uma
 * sala testando todos e, com ele, ler e mandar eventos. Serve para jogos entre amigos; não
 * coloque nada sigiloso numa sala.
 */
const enc = new TextEncoder();
const dec = new TextDecoder();

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

export function cryptoAvailable(): boolean {
  return typeof crypto !== 'undefined' && !!crypto.subtle;
}

export async function roomTopic(game: string, code: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(`igoteca-topic:${game}:${code}`));
  return `igoteca/v1/${game}/${hex(digest).slice(0, 32)}`;
}

export async function roomKey(game: string, code: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode(`igoteca-salas-v1:${game}`), iterations: 50_000, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function seal(key: CryptoKey, data: unknown): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(data)));
  const out = new Uint8Array(12 + cipher.byteLength);
  out.set(iv, 0);
  out.set(new Uint8Array(cipher), 12);
  return out;
}

export async function unseal(key: CryptoKey, bytes: Uint8Array): Promise<unknown | undefined> {
  if (bytes.byteLength < 13) return undefined;
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12));
    return JSON.parse(dec.decode(plain));
  } catch {
    return undefined;
  }
}
