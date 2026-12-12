import { test } from 'node:test';
import assert from 'node:assert/strict';
import { derive, GameDefinition, SalaEvent, seededRandom, PacketReaderForTest, isValidEvent, kickVotesNeeded } from './helpers';

/** Jogo de teste: cada um soma pontos; só quem tem a vez joga; a vez pula ausentes. */
interface Turns {
  score: Record<string, number>;
  turn: string | null;
  deck: number[];
  log: string[];
}

const turns: GameDefinition<Turns, { size?: number }> = {
  id: 'turns',
  maxPlayers: 3,
  setup(options, ctx) {
    return { score: {}, turn: null, deck: ctx.shuffle(Array.from({ length: options.size ?? 5 }, (_, i) => i)), log: [] };
  },
  apply(state, ev, ctx) {
    const present = ctx.roster.present().map((p) => p.id);
    const passTurn = () => {
      const all = ctx.roster.active().map((p) => p.id);
      const start = state.turn ? all.indexOf(state.turn) : -1;
      for (let i = 1; i <= all.length; i++) {
        const id = all[(start + i) % all.length];
        if (present.includes(id)) return (state.turn = id);
      }
      state.turn = null;
    };
    state.log.push(ev.type);
    switch (ev.type) {
      case '$join':
        state.score[ev.by] ??= 0;
        if (!state.turn) state.turn = ev.by;
        break;
      case '$away':
      case '$leave':
        if (state.turn === ev.data.player) passTurn();
        break;
      case 'chat':
        break;
      case 'play':
        if (state.turn !== ev.by) throw new Error('Não é sua vez.');
        state.score[ev.by] += ev.data.points;
        passTurn();
        break;
    }
  },
};

let seq = 0;
const ev = (type: string, by: string, data?: unknown, ts = ++seq * 10): SalaEvent => ({ id: `e${seq}-${type}`, ts, by, type, data });

test('a ordem de chegada dos eventos não muda o resultado', () => {
  const events = [
    ev('$create', 'a', { options: { size: 8 } }),
    ev('$join', 'a', { name: 'Ana' }),
    ev('$join', 'b', { name: 'Bia' }),
    ev('play', 'a', { points: 3 }),
    ev('play', 'b', { points: 5 }),
  ];
  const one = derive(turns, events);
  const two = derive(turns, [...events].reverse());
  assert.deepEqual(one.state, two.state);
  assert.deepEqual(one.state!.score, { a: 3, b: 5 });
  assert.equal(one.rejected.size, 0);
  // o embaralhamento usa a semente do evento: igual nos dois aparelhos
  assert.deepEqual(one.state!.deck, two.state!.deck);
  assert.notDeepEqual(one.state!.deck, [0, 1, 2, 3, 4, 5, 6, 7]);
});

test('recusa eventos inválidos sem quebrar os seguintes', () => {
  const start = [ev('$create', 'a'), ev('$join', 'a', { name: 'Ana' }), ev('$join', 'b', { name: 'Bia' })];
  const bad = ev('play', 'b', { points: 9 }); // não é a vez da Bia
  const d = derive(turns, [
    ...start,
    bad,
    ev('play', 'a', { points: 1 }),
    ev('play', 'x', { points: 1 }), // não está na sala
  ]);
  assert.equal(d.rejected.get(bad.id), 'Não é sua vez.');
  assert.equal(d.rejected.size, 2);
  assert.deepEqual(d.state!.score, { a: 1, b: 0 });
});

test('nome repetido é recusado e aponta quem já tem o nome', () => {
  const d = derive(turns, [ev('$create', 'a'), ev('$join', 'a', { name: 'Ana' }), ev('$join', 'z', { name: '  ána ' })]);
  assert.match(d.rejected.values().next().value!, /nome/);
  assert.equal(d.roster.active().length, 1);
});

test('eventos antes de a sala existir e segunda criação são ignorados', () => {
  const d = derive(turns, [ev('$join', 'a', { name: 'Ana' }), ev('$create', 'a'), ev('$create', 'b')]);
  assert.equal(d.created, true);
  assert.equal(d.createdBy, 'a');
  assert.equal(d.rejected.size, 2);
});

test('limite de jogadores', () => {
  const d = derive(turns, [
    ev('$create', 'a'),
    ev('$join', 'a', { name: 'A' }),
    ev('$join', 'b', { name: 'B' }),
    ev('$join', 'c', { name: 'C' }),
    ev('$join', 'd', { name: 'D' }),
  ]);
  assert.equal(d.roster.active().length, 3);
  assert.equal([...d.rejected.values()][0], 'Essa sala está cheia.');
});

test('ausente perde a vez, o dono passa adiante, e quem volta jogando deixa de ser ausente', () => {
  const base = [
    ev('$create', 'a'),
    ev('$join', 'a', { name: 'Ana' }),
    ev('$join', 'b', { name: 'Bia' }),
    ev('$join', 'c', { name: 'Caio' }),
  ];
  let d = derive(turns, base);
  assert.equal(d.roster.host()!.id, 'a');
  assert.equal(d.state!.turn, 'a');

  const away = ev('$away', 'b', { player: 'a' });
  d = derive(turns, [...base, away]);
  assert.equal(d.roster.get('a')!.away, true);
  assert.equal(d.roster.host()!.id, 'b', 'quem manda passa para o próximo presente');
  assert.equal(d.state!.turn, 'b', 'a vez pula quem está ausente');

  // Ana volta jogando quando chega a vez dela de novo: o evento já a traz de volta
  const more = [ev('play', 'b', { points: 1 }), ev('play', 'c', { points: 1 })];
  d = derive(turns, [...base, away, ...more]);
  assert.equal(d.state!.turn, 'b', 'Ana ausente continua sendo pulada');
  const back = ev('$back', 'a');
  d = derive(turns, [...base, away, ...more, back]);
  assert.equal(d.roster.get('a')!.away, false);
  assert.equal(d.roster.host()!.id, 'a');

  // ação de um ausente: volta automaticamente (e o jogo recebe um $back antes)
  const away2 = ev('$away', 'a', { player: 'c' });
  d = derive(turns, [...base, away2]);
  assert.equal(d.roster.get('c')!.away, true);
  d = derive(turns, [...base, away2, ev('chat', 'c')]);
  assert.equal(d.roster.get('c')!.away, false);
  assert.deepEqual(d.state!.log.slice(-2), ['$back', 'chat']);
  // se o jogo recusa a ação, ela não conta como volta
  d = derive(turns, [...base, away2, ev('play', 'c', { points: 4 })]);
  assert.equal(d.roster.get('c')!.away, true);
});

test('quem sai pode voltar com o mesmo id e o nome fica livre', () => {
  const d = derive(turns, [
    ev('$create', 'a'),
    ev('$join', 'a', { name: 'Ana' }),
    ev('$join', 'b', { name: 'Bia' }),
    ev('$leave', 'b'),
    ev('$join', 'b', { name: 'Bia' }),
  ]);
  assert.equal(d.rejected.size, 0);
  assert.equal(d.roster.get('b')!.left, false);
  assert.equal(d.roster.get('b')!.order, 1, 'mantém o lugar na ordem');
});

test('sorteio com semente é determinístico', () => {
  const a = seededRandom('abc');
  const b = seededRandom('abc');
  const c = seededRandom('abd');
  const xs = [a(), a(), a()];
  assert.deepEqual(xs, [b(), b(), b()]);
  assert.notDeepEqual(xs, [c(), c(), c()]);
  assert.ok(xs.every((x) => x >= 0 && x < 1));
});

test('leitor de pacotes MQTT junta pedaços e separa vários', () => {
  const r = new PacketReaderForTest();
  // dois PINGRESP e um PUBLISH com corpo de 200 bytes (tamanho em 2 bytes)
  const pub = new Uint8Array(3 + 200);
  pub[0] = 0x30;
  pub[1] = 200 % 128 | 0x80;
  pub[2] = 1;
  const all = new Uint8Array([0xd0, 0, 0xd0, 0, ...pub]);
  const got = [...r.push(all.slice(0, 5)), ...r.push(all.slice(5, 50)), ...r.push(all.slice(50))];
  assert.deepEqual(got.map((p) => p.type), [13, 13, 3]);
  assert.equal(got[2].body.length, 200);
});

test('evento recusado não deixa marca no estado do jogo', () => {
  // o jogo de teste anota o tipo em state.log ANTES de recusar a jogada fora de vez
  const d = derive(turns, [ev('$create', 'a', {}), ev('$join', 'a', { name: 'A' }), ev('$join', 'b', { name: 'B' }), ev('play', 'b', { points: 1 })]);
  assert.equal(d.rejected.size, 1);
  assert.deepEqual(d.state!.log, ['$join', '$join']);
  assert.equal(d.state!.score.b, 0);
});

test('recusa guarda o código do erro', () => {
  const evs = [ev('$create', 'a', {}), ...['a', 'b', 'c', 'd'].map((id) => ev('$join', id, { name: id.toUpperCase() }))];
  const d = derive(turns, evs);
  assert.equal(d.rejectedCodes.get(evs[4].id), 'full');
});

test('evento com horário absurdo é inválido (quebraria a ordem)', () => {
  const base = { id: 'x1', by: 'a', type: 'chat' };
  assert.equal(isValidEvent({ ...base, ts: 1e300 }), false);
  assert.equal(isValidEvent({ ...base, ts: 1.5 }), false);
  assert.equal(isValidEvent({ ...base, ts: -1 }), false);
  assert.equal(isValidEvent({ ...base, ts: Date.now() }), true);
});

test('leitor de pacotes MQTT recusa tamanho corrompido', () => {
  const r = new PacketReaderForTest();
  assert.throws(() => r.push(Uint8Array.of(0x30, 0xff, 0xff, 0xff, 0xff, 0x01)), /malformado/);
});

test('votos necessários para tirar alguém: metade da mesa, pelo menos dois', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 11].map(kickVotesNeeded), [1, 2, 2, 2, 3, 3, 6]);
});

test('tirar alguém da mesa por votação', () => {
  const big: GameDefinition<Turns> = { ...turns, maxPlayers: 10 };
  const base = [ev('$create', 'a', {}), ...['a', 'b', 'c', 'd', 'e'].map((id) => ev('$join', id, { name: id.toUpperCase() }))];
  // ninguém tira outra pessoa sozinho, nem com $leave direto
  let d = derive(big, [...base, ev('$leave', 'a', { player: 'e' })]);
  assert.equal(d.roster.get('e')!.left, false);
  // 4 pessoas na mesa sem contar a Eva: precisa de 2 votos
  const v1 = ev('$kick', 'a', { player: 'e', vote: true });
  const v1again = ev('$kick', 'a', { player: 'e', vote: true }); // tocar duas vezes não desfaz
  d = derive(big, [...base, v1, v1again]);
  assert.equal(d.roster.get('e')!.left, false);
  assert.deepEqual(d.kickVotes.get('e'), ['a']);
  const v2 = ev('$kick', 'b', { player: 'e', vote: true });
  d = derive(big, [...base, v1, v1again, v2]);
  assert.equal(d.roster.get('e')!.left, true);
  assert.equal(d.roster.get('e')!.kicked, true);
  assert.equal(d.kickVotes.has('e'), false);
  assert.equal(d.state!.log.at(-1), '$leave', 'o jogo recebe a saída como $leave');
  // quem foi tirado não volta com o mesmo id; o nome fica livre para outra pessoa
  const back = ev('$join', 'e', { name: 'E' });
  const other = ev('$join', 'f', { name: 'E' });
  d = derive(big, [...base, v1, v2, back, other]);
  assert.match(d.rejected.get(back.id)!, /tirado/);
  assert.equal(d.roster.get('f')!.name, 'E');
});

test('voto desfeito e votos de quem está ausente não contam', () => {
  const big: GameDefinition<Turns> = { ...turns, maxPlayers: 10 };
  const base = [ev('$create', 'a', {}), ...['a', 'b', 'c', 'd', 'e'].map((id) => ev('$join', id, { name: id.toUpperCase() }))];
  const evs = [
    ...base,
    ev('$kick', 'a', { player: 'e', vote: true }),
    ev('$kick', 'a', { player: 'e', vote: false }), // mudou de ideia
    ev('$kick', 'c', { player: 'e', vote: true }),
    ev('$away', 'a', { player: 'c' }), // o voto da Clara deixa de contar
    ev('$kick', 'b', { player: 'e', vote: true }),
  ];
  let d = derive(big, evs);
  assert.equal(d.roster.get('e')!.left, false);
  assert.deepEqual(d.kickVotes.get('e')!.sort(), ['b', 'c']);
  // ninguém vota em si mesmo
  const self = ev('$kick', 'e', { player: 'e', vote: true });
  d = derive(big, [...evs, self]);
  assert.ok(d.rejected.has(self.id));
});
