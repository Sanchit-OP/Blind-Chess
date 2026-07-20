import os from 'node:os';
import { WebSocketServer } from 'ws';
import { GameServer } from './gameServer';
import { wrapWebSocket } from './transport';

// Resolves only once the port is actually bound, so callers that print a
// "ready" gate (cli.ts's "press enter to continue") can't race ahead of the
// "listening on port N" printout below.
export function startServer(port: number): Promise<GameServer> {
  return new Promise((resolve, reject) => {
    const gameServer = new GameServer();
    const wss = new WebSocketServer({ port });

    wss.on('connection', (ws) => {
      gameServer.addClient(wrapWebSocket(ws));
    });

    wss.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        reject(new Error(`Port ${port} is already in use -- try a different --port.`));
      } else {
        reject(err);
      }
    });

    wss.on('listening', () => {
      const addresses = lanAddresses();
      console.log(`Blind Chess server listening on port ${port}.`);
      if (addresses.length > 0) {
        console.log('Have coworkers on your network join at:');
        for (const addr of addresses) console.log(`  ${addr}:${port}`);
      } else {
        console.log("Couldn't detect a LAN address automatically -- share this machine's IP manually.");
      }
      resolve(gameServer);
    });
  });
}

function lanAddresses(): string[] {
  const addresses: string[] = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) addresses.push(entry.address);
    }
  }
  return addresses;
}
