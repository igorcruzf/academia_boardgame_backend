/**
 * Integração: vários "celulares" (Room) conversando por retransmissores reais (o servidor deste
 * repositório, rodando aqui mesmo), com armazenamento separado por aparelho.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { GameDefinition, KeyValue, memoryStore, Room, SalaError, sleep, startRelay, until } from './helpers';

interface Counter {
  total: number;
  by: Record<string, number>;
}

const counter: GameDefinition<Counter> = {
  id: 'contador',
  setup: () => ({ total: 0, by: {} }),
  apply(state, ev) {
    if (ev.type === 'add') {
      if (typeof ev.data !== 'number' || ev.data < 1) throw new Error('Número inválido.');
      state.total += ev.data;
      state.by[ev.by] = (state.by[ev.by] ?? 0) + ev.data;
    }
  },
};

let relays: Awaited<ReturnType<typeof startRelay>>[] = [];
const rooms: Room[] = [];
let codeSeq = 0;
const newCode = () => 'T' + Date.now().toString(36).toUpperCase().slice(-5) + codeSeq++;

before(async () => {
  relays = [await startRelay(), await startRelay()];
});
after(async () => {
  rooms.forEach((r) => r.close());
  await sleep(300);
  await Promise.all(relays.map((r) => r.close().catch(() => undefined)));
});

interface Phone {
  store: KeyValue;
  open(code: string, brokers?: string[]): Room<Counter>;
}

function phone(): Phone {
  const store = memoryStore();
  return {
    store,
    open(code, brokers = relays.map((r) => r.url)) {
      const room = new Room(counter, code, {
        brokers,
        storage: store,
        awayAfterMs: 1500,
        missingAfterMs: 800,
        timing: { hereEveryMs: 300, hereTtlMs: 900, tickMs: 150 },
      });
      rooms.push(room);
      void room.start();
      return room;
    },
  };
}

const online = (r: Room) => r.status === 'online';

test('criar, entrar pelo código e jogar juntos', async () => {
  const code = newCode();
  const ana = phone().open(code);
  await until(() => online(ana), 'Ana conectada');
  ana.create('Ana');
  assert.equal(ana.current.player?.name, 'Ana', 'a visão já mostra quem eu sou logo após criar');
  assert.equal(ana.current.me, ana.playerId);
  const bia = phone().open(code);
  await until(() => bia.found === 'found', 'Bia acha a sala');
  // quem escuta a sala já me vê na sala no próprio aviso do join (sem estado intermediário)
  const seen: (string | undefined)[] = [];
  const off = bia.subscribe(() => seen.push(bia.current.player?.name));
  bia.join('Bia');
  off();
  assert.ok(seen.length > 0 && seen.every((n) => n === 'Bia'), `avisos durante o join: ${JSON.stringify(seen)}`);
  ana.act('add', 2);
  bia.act('add', 5);
  await until(() => ana.state!.total === 7 && bia.state!.total === 7, 'placar sincronizado');
  assert.deepEqual(ana.current.players.map((p) => p.name), ['Ana', 'Bia']);
  await until(() => ana.isOnline(bia.playerId!) && bia.isOnline(ana.playerId!), 'presença');
  assert.throws(() => bia.act('add', -1), /Número inválido/);
  assert.equal(ana.state!.total, 7, 'ação recusada não sai do aparelho');
  ana.close();
  bia.close();
});

test('fechar a aba e abrir de novo: continua como o mesmo jogador', async () => {
  const code = newCode();
  const ana = phone().open(code);
  await until(() => online(ana), 'Ana conectada');
  ana.create('Ana');
  const biaPhone = phone();
  let bia = biaPhone.open(code);
  await until(() => bia.found === 'found', 'Bia acha a sala');
  const biaId = bia.join('Bia');
  bia.act('add', 1);
  bia.close(); // fechou a aba

  await until(() => !ana.isOnline(biaId), 'Ana vê Bia offline (bye)', 3000);
  ana.act('add', 10); // enquanto Bia estava fora

  bia = biaPhone.open(code); // abriu o site de novo
  assert.equal(bia.playerId, biaId, 'lembra quem era');
  assert.equal(bia.current.player?.name, 'Bia', 'já sabe o próprio nome antes de conectar');
  await until(() => bia.state!.total === 11, 'recebe o que perdeu');
  await until(() => ana.isOnline(biaId), 'volta a aparecer online');
  ana.close();
  bia.close();
});

test('quem criou a sala sai: a sala continua, e quem chega depois entra', async () => {
  const code = newCode();
  const ana = phone().open(code);
  await until(() => online(ana), 'Ana conectada');
  ana.create('Ana');
  ana.act('add', 3);
  const bia = phone().open(code);
  await until(() => bia.found === 'found', 'Bia acha a sala');
  bia.join('Bia');
  await sleep(600); // tempo do snapshot ser publicado
  ana.leave();
  ana.close();
  await until(() => bia.current.players.length === 1, 'Ana saiu');
  assert.equal(bia.current.host?.name, 'Bia', 'Bia passa a mandar');
  bia.act('add', 4);
  bia.close();
  await sleep(2500); // snapshot com a jogada da Bia

  // ninguém com a sala aberta: Caio entra só pelo snapshot retido
  const caio = phone().open(code);
  await until(() => caio.found === 'found', 'Caio acha a sala sem ninguém online');
  await until(() => caio.state!.total === 7, 'estado completo pelo snapshot');
  caio.join('Caio');
  caio.close();
});

test('quem some vira ausente sozinho e volta ao reabrir', async () => {
  const code = newCode();
  const ana = phone().open(code);
  await until(() => online(ana), 'Ana conectada');
  ana.create('Ana');
  const biaPhone = phone();
  let bia = biaPhone.open(code);
  await until(() => bia.found === 'found', 'Bia acha a sala');
  const biaId = bia.join('Bia');
  await until(() => ana.isOnline(biaId), 'Bia online');
  // "fechou o navegador" sem avisar: sem bye, só para de responder
  (bia as any).links.forEach((l: any) => l.mqtt.stop());
  (bia as any).closed = true;
  clearInterval((bia as any).tickTimer);
  await until(() => ana.roster.get(biaId)!.away, 'Bia marcada como ausente', 6000);
  assert.equal(ana.roster.host()!.name, 'Ana');

  bia = biaPhone.open(code);
  await until(() => !ana.roster.get(biaId)!.away, 'Bia volta e deixa de ser ausente', 6000);
  ana.close();
  bia.close();
});

test('outro aparelho com o mesmo nome: oferece continuar como a pessoa', async () => {
  const code = newCode();
  const ana = phone().open(code);
  await until(() => online(ana), 'Ana conectada');
  const anaId = ana.create('Ana');
  ana.act('add', 2);
  const outro = phone().open(code);
  await until(() => outro.found === 'found', 'acha a sala');
  let err: unknown;
  try {
    outro.join('ana');
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof SalaError);
  assert.equal((err as SalaError).code, 'name_taken');
  assert.equal((err as SalaError).player?.id, anaId);
  outro.claim(anaId);
  outro.act('add', 1);
  await until(() => ana.state!.by[anaId] === 3, 'mesmo jogador nos dois aparelhos');
  ana.close();
  outro.close();
});

test('sala que não existe', async () => {
  const ghost = phone().open(newCode());
  await until(() => ghost.found === 'missing', 'avisa que não achou');
  assert.throws(() => ghost.join('Zé'), /não encontrada/);
  ghost.close();
});

test('um retransmissor cai no meio da partida: o outro segura', async () => {
  const extra = await startRelay();
  const brokers = [extra.url, relays[0].url];
  const code = newCode();
  const ana = phone().open(code, brokers);
  const bia = phone().open(code, brokers);
  await until(() => online(ana) && online(bia), 'conectados');
  ana.create('Ana');
  await until(() => bia.found === 'found', 'Bia acha a sala');
  bia.join('Bia');
  await extra.close(); // caiu
  ana.act('add', 1);
  bia.act('add', 1);
  await until(() => ana.state!.total === 2 && bia.state!.total === 2, 'seguem sincronizados');
  ana.close();
  bia.close();
});

test('aparelho sem internet joga e sincroniza ao voltar', async () => {
  const code = newCode();
  const ana = phone().open(code);
  await until(() => online(ana), 'Ana conectada');
  ana.create('Ana');
  const bia = phone().open(code);
  await until(() => bia.found === 'found', 'Bia acha a sala');
  bia.join('Bia');
  // Bia perde a rede (as conexões caem), mas continua jogando no aparelho
  const links = (bia as any).links as { mqtt: { stop(): void; start(): void } }[];
  links.forEach((l) => l.mqtt.stop());
  bia.act('add', 5);
  ana.act('add', 1);
  await sleep(300);
  assert.equal(ana.state!.total, 1);
  links.forEach((l) => l.mqtt.start()); // rede voltou
  await until(() => ana.state!.total === 6 && bia.state!.total === 6, 'convergem');
  ana.close();
  bia.close();
});

test('aparelho que dormiu (tela bloqueada) não marca os outros como ausentes ao acordar', async () => {
  const code = newCode();
  const ana = phone().open(code);
  await until(() => online(ana), 'Ana conectada');
  ana.create('Ana');
  const bia = phone().open(code);
  await until(() => bia.found === 'found', 'Bia acha a sala');
  const biaId = bia.join('Bia');
  await until(() => ana.isOnline(biaId), 'Ana vê a Bia');
  await sleep(1800); // passa do tempo de ausência, com todo mundo presente
  // Ana "dormiu" um minuto: nenhum tick rodou e ela não ouviu ninguém nesse tempo
  const a = ana as any;
  const old = Date.now() - 60_000;
  a.lastTickAt = old;
  a.startedAt = old;
  a.listeningSince = old;
  a.lastSeen.set(biaId, old);
  a.tick();
  const aways = () => [...(a.events as Map<string, { type: string }>).values()].filter((e) => e.type === '$away');
  assert.equal(aways().length, 0, 'Bia não pode ter sido marcada como ausente');
  await sleep(1000);
  assert.equal(aways().length, 0, 'nem depois de acordar');
  assert.equal(bia.roster.get(biaId)!.away, false);
  ana.close();
  bia.close();
});

test('retransmissor reinicia e perde o retido: o snapshot é publicado de novo', async (t) => {
  const first = await startRelay();
  const port = first.port;
  const code = newCode();
  const ana = phone().open(code, [first.url]);
  await until(() => online(ana), 'Ana conectada');
  ana.create('Ana');
  ana.act('add', 4);
  await until(() => first.relay.sweepNow !== undefined && (ana as any).links[0].snapshotIds.size > 0, 'snapshot publicado', 6000);
  await first.close();
  await until(() => ana.status !== 'online', 'Ana percebe a queda');
  const again = await startRelay(port); // voltou vazio
  t.after(() => again.close().catch(() => undefined));
  await until(() => online(ana), 'Ana reconecta', 15000);
  await sleep(5000); // espera o retido (que não existe mais) e republica
  // A Ana fecha o app: quem chega agora só tem o snapshot retido para achar a sala.
  (ana as any).links.forEach((l: { mqtt: { stop(): void } }) => l.mqtt.stop());
  ana.close();
  const late = phone().open(code, [again.url]);
  await until(() => late.found === 'found', 'quem chega acha a sala pelo snapshot', 10000);
  assert.equal(late.state!.total, 4);
  late.close();
});

test('duas pessoas entram com o mesmo nome sem rede: a recusada esquece a identidade', async () => {
  const code = newCode();
  const ana = phone().open(code);
  await until(() => online(ana), 'Ana conectada');
  ana.create('Ana');
  const bia = phone().open(code);
  const caio = phone().open(code);
  await until(() => bia.found === 'found' && caio.found === 'found', 'acham a sala');
  const linksOf = (r: Room) => (r as any).links as { mqtt: { stop(): void; start(): void } }[];
  linksOf(bia).forEach((l) => l.mqtt.stop());
  linksOf(caio).forEach((l) => l.mqtt.stop());
  bia.join('Zé');
  await sleep(5);
  caio.join('Zé'); // cada um acha que entrou
  assert.ok(caio.playerId);
  linksOf(bia).forEach((l) => l.mqtt.start());
  linksOf(caio).forEach((l) => l.mqtt.start());
  await until(() => caio.playerId === null, 'o Zé que chegou depois perde a vaga');
  assert.equal(caio.current.player, null);
  assert.equal(bia.current.player?.name, 'Zé');
  ana.close();
  bia.close();
  caio.close();
});

test('a mesa vota e tira alguém: o aparelho dessa pessoa fica sabendo', async () => {
  const code = newCode();
  const ana = phone().open(code);
  await until(() => online(ana), 'Ana conectada');
  ana.create('Ana');
  const others = ['Bia', 'Caio', 'Duda'].map(() => phone().open(code));
  await until(() => others.every((r) => r.found === 'found'), 'acham a sala');
  const [bia, caio, duda] = others;
  bia.join('Bia');
  caio.join('Caio');
  const dudaId = duda.join('Duda');
  await until(() => ana.roster.active().length === 4, 'quatro na mesa');
  assert.equal(ana.voteKick(dudaId), false);
  assert.deepEqual(ana.kickStatus(dudaId), { votes: 1, needed: 2, mine: true });
  await until(() => bia.kickStatus(dudaId).votes === 1, 'Bia vê o voto');
  assert.equal(bia.voteKick(dudaId), true);
  await until(() => duda.current.removed === 'kicked', 'Duda fica sabendo');
  assert.equal(duda.playerId, null);
  assert.equal(duda.current.player, null);
  assert.throws(() => duda.act('add', 1), /Entre na sala/);
  await until(() => caio.roster.get(dudaId)!.kicked === true, 'todos veem');
  for (const r of [ana, ...others]) r.close();
});

test('troca de jogo chega a todos, até a quem estava com a tela bloqueada', async () => {
  const code = newCode();
  const ana = phone();
  const bia = phone();
  const a = ana.open(code);
  a.create('Ana');
  const b = bia.open(code);
  await until(() => b.found === 'found', 'bia acha a sala');
  b.join('Bia');
  await until(() => a.current.players.length === 2, 'ana vê a bia');
  assert.throws(() => b.goTo('cifra', 'ABCD'), /organiza/);
  b.close(); // tela bloqueada

  a.goTo('cifra', 'ABCD');
  assert.equal(a.current.goto?.code, 'ABCD');
  await sleep(900);
  a.close(); // a Ana já foi para o jogo novo: não há mais ninguém na sala velha
  await sleep(500);

  const back = bia.open(code);
  await until(() => back.current.goto?.game === 'cifra', 'bia fica sabendo da troca ao voltar');
});

test('a organização passa para outra pessoa, mas só com conexão', async () => {
  const code = newCode();
  const a = phone().open(code);
  a.create('Ana');
  // sem conexão, a passagem ficaria guardada e desfaria o que os outros fizessem nesse meio tempo
  assert.notEqual(a.current.status, 'online');
  assert.throws(() => a.passHost('alguém'), /Sem conexão/);

  const b = phone().open(code);
  await until(() => b.found === 'found', 'bia acha a sala');
  b.join('Bia');
  await until(() => a.current.players.length === 2 && a.current.status === 'online', 'ana vê a bia');
  assert.throws(() => b.passHost(a.current.me!), /organiza/);
  a.passHost(b.current.me!);
  await until(() => b.current.host?.name === 'Bia', 'bia organiza');
  assert.equal(b.current.hostPass?.to, b.current.me);
  await until(() => typeof a.heardFrom(b.current.me!) === 'number', 'ana ouve a bia');
  const id = b.current.me!;
  b.close();
  await until(() => a.heardFrom(id) === null, 'bia se despede');
  a.close();
});

test('a tela do meio da mesa: cria a sala sem jogar, aparece ligada e age por quem está na mesa', async () => {
  const code = newCode();
  const screen = phone().open(code);
  screen.asScreen();
  screen.createEmpty();
  assert.equal(screen.current.players.length, 0);
  assert.throws(() => screen.createEmpty(), /já existe/);
  const ana = phone().open(code);
  await until(() => ana.found === 'found', 'ana acha a sala');
  const id = ana.join('Ana');
  assert.equal(ana.current.host?.id, id, 'quem entra primeiro organiza');
  await until(() => ana.hasScreen && screen.current.players.length === 1, 'uma sabe da outra');
  assert.throws(() => screen.act('add', 1), /Entre na sala/);
  screen.actFor(id, 'add', 2);
  await until(() => ana.state!.total === 2, 'a ação chega');
  assert.deepEqual(ana.state!.by, { [id]: 2 });
  assert.throws(() => screen.actFor(id, 'add', 0), /inválido/);
  assert.throws(() => screen.actFor('ninguém', 'add', 1), /não está/);
  assert.throws(() => screen.actFor(id, '$leave'), /reservado/);
  screen.close();
  await until(() => !ana.hasScreen, 'a tela desligou');
  assert.equal(ana.roster.list.length, 1);
  ana.close();
});
