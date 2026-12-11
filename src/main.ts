import { createRelay } from './server';

const port = Number(process.env.PORT) || 3001;
const { server, close } = createRelay();

server.listen(port, () => {
  console.log(`Academia relay ouvindo na porta ${port} (ws://localhost:${port}/mqtt)`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void close().then(() => process.exit(0));
  });
}
