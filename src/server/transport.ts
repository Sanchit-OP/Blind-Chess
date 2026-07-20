import { randomUUID } from 'node:crypto';
import type WebSocket from 'ws';
import type { ClientMessage, ServerMessage } from '../protocol';

// Thin wrapper so gameServer.ts never touches a raw `ws` socket directly --
// the host's own embedded client and every remote coworker's connection look
// identical from the server's point of view.
export interface ClientConnection {
  id: string;
  send(message: ServerMessage): void;
  onMessage(handler: (message: ClientMessage) => void): void;
  onClose(handler: () => void): void;
}

export function wrapWebSocket(ws: WebSocket): ClientConnection {
  const id = randomUUID();
  return {
    id,
    send(message) {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
    },
    onMessage(handler) {
      ws.on('message', (data) => {
        try {
          handler(JSON.parse(data.toString('utf8')) as ClientMessage);
        } catch {
          // Malformed input from a client is not worth crashing the server over.
        }
      });
    },
    onClose(handler) {
      ws.on('close', handler);
    },
  };
}
