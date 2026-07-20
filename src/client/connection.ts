import WebSocket from 'ws';
import type { ClientMessage, ServerMessage } from '../protocol';

// Mirrors server/transport.ts's shape so the wire format is the only thing
// shared between the two sides -- neither has to know how the other is built.
export interface ServerConnection {
  send(message: ClientMessage): void;
  onOpen(handler: () => void): void;
  onMessage(handler: (message: ServerMessage) => void): void;
  onClose(handler: () => void): void;
  onError(handler: (err: Error) => void): void;
  close(): void;
}

export function connectToServer(url: string): ServerConnection {
  const ws = new WebSocket(url);
  // The user can type (and submit) a command before the handshake finishes
  // -- typed ahead, or just a slower connection than usual. Queue rather
  // than silently drop it, and send everything in order once open.
  const queue: ClientMessage[] = [];
  ws.on('open', () => {
    for (const message of queue.splice(0)) ws.send(JSON.stringify(message));
  });

  return {
    send(message) {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(message));
      } else if (ws.readyState === ws.CONNECTING) {
        queue.push(message);
      }
    },
    onOpen(handler) {
      ws.on('open', handler);
    },
    onMessage(handler) {
      ws.on('message', (data) => {
        try {
          handler(JSON.parse(data.toString('utf8')) as ServerMessage);
        } catch {
          // ignore malformed frames from the server
        }
      });
    },
    onClose(handler) {
      ws.on('close', handler);
    },
    onError(handler) {
      ws.on('error', handler);
    },
    close() {
      ws.close();
    },
  };
}
