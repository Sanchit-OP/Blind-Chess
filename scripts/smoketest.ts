// Exercises the game/visibility logic directly -- no sockets, no terminal --
// since that's the part that actually has to be correct and is fully
// testable without a real TTY. Not a test framework on purpose: this is a
// handful of scripted scenarios run straight through, kept lightweight.

import { randomUUID } from 'node:crypto';
import { GameServer } from '../src/server/gameServer';
import type { ClientConnection } from '../src/server/transport';
import type { BoardView, Cell, ClientMessage, GameMode, ServerMessage } from '../src/protocol';

let passed = 0;
let failed = 0;

function check(condition: boolean, description: string): void {
  if (condition) {
    passed++;
    console.log(`  ok - ${description}`);
  } else {
    failed++;
    console.error(`  FAIL - ${description}`);
  }
}

interface FakeConnection extends ClientConnection {
  received: ServerMessage[];
  simulate(msg: ClientMessage): void;
  simulateClose(): void;
}

function createFakeConnection(): FakeConnection {
  const received: ServerMessage[] = [];
  let messageHandler: ((msg: ClientMessage) => void) | null = null;
  let closeHandler: (() => void) | null = null;
  return {
    id: randomUUID(),
    received,
    send(message) {
      received.push(message);
    },
    onMessage(h) {
      messageHandler = h;
    },
    onClose(h) {
      closeHandler = h;
    },
    simulate(msg) {
      if (!messageHandler) throw new Error('connection has no message handler registered yet');
      messageHandler(msg);
    },
    simulateClose() {
      if (!closeHandler) throw new Error('connection has no close handler registered yet');
      closeHandler();
    },
  };
}

function latestView(conn: FakeConnection) {
  const msg = [...conn.received].reverse().find((m) => m.type === 'view');
  if (!msg || msg.type !== 'view') throw new Error('no view message received yet');
  return msg.view;
}

function latestOfType<T extends ServerMessage['type']>(
  conn: FakeConnection,
  type: T
): Extract<ServerMessage, { type: T }> | undefined {
  return [...conn.received].reverse().find((m) => m.type === type) as Extract<ServerMessage, { type: T }> | undefined;
}

function cellAt(board: BoardView, square: string): Cell {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]);
  return board[8 - rank][file];
}

function seatAndStart(
  server: GameServer,
  white: FakeConnection,
  black: FakeConnection,
  spectator: FakeConnection,
  mode: GameMode
): void {
  server.addClient(white);
  server.addClient(black);
  server.addClient(spectator);
  white.simulate({ type: 'hello', name: 'White' });
  black.simulate({ type: 'hello', name: 'Black' });
  spectator.simulate({ type: 'hello', name: 'Spectator' });
  white.simulate({ type: 'sit', role: 'white' });
  black.simulate({ type: 'sit', role: 'black' });
  white.simulate({ type: 'startGame', mode });
}

console.log('Fog mode visibility');
{
  const server = new GameServer();
  const white = createFakeConnection();
  const black = createFakeConnection();
  const spectator = createFakeConnection();
  seatAndStart(server, white, black, spectator, 'fog');

  white.simulate({ type: 'move', text: 'e4' });

  const whiteView = latestView(white);
  const blackView = latestView(black);
  const specView = latestView(spectator);
  const whiteBoard = whiteView.board as BoardView;
  const blackBoard = blackView.board as BoardView;
  const specBoard = specView.board as BoardView;

  check(whiteView.board !== null, 'white has a board in fog mode');
  check(cellAt(whiteBoard, 'e4').kind === 'piece', 'white sees own pawn on e4');
  check(cellAt(whiteBoard, 'e2').kind === 'empty', 'white sees e2 as empty (king could step there)');
  check(cellAt(whiteBoard, 'e7').kind === 'fog', "white can't see black's untouched e7 pawn");

  check(cellAt(blackBoard, 'e4').kind === 'fog', "black can't see white's e4 pawn yet (out of reach)");
  check(cellAt(blackBoard, 'e7').kind === 'piece', 'black still sees own e7 pawn');

  check(specBoard.every((row) => row.every((cell) => cell.kind !== 'fog')), 'spectator board has no fog cells');
  check(specView.history[0] === 'e4', 'spectator sees the real move in full');
  check(whiteView.history[0] === 'e4', 'white sees their own move in full');
  check(blackView.history[0] === '···', "black's log redacts white's move");
}

console.log('Blindfold mode');
{
  const server = new GameServer();
  const white = createFakeConnection();
  const black = createFakeConnection();
  const spectator = createFakeConnection();
  seatAndStart(server, white, black, spectator, 'blindfold');

  check(latestView(white).board === null, 'white has no board in blindfold mode');
  check(latestView(black).board === null, 'black has no board in blindfold mode');
  check(latestView(spectator).board !== null, 'spectator still has a full board in blindfold mode');

  white.simulate({ type: 'move', text: 'e4' });
  check(latestView(white).history[0] === 'e4', 'blindfold white sees full SAN of their own move');
  check(latestView(black).history[0] === 'e4', "blindfold black sees full SAN of white's move too");
  check(latestView(spectator).history[0] === 'e4', 'spectator sees full SAN');
}

console.log('Illegal move + turn enforcement');
{
  const server = new GameServer();
  const white = createFakeConnection();
  const black = createFakeConnection();
  const spectator = createFakeConnection();
  seatAndStart(server, white, black, spectator, 'normal');

  black.simulate({ type: 'move', text: 'e5' }); // black moving on white's turn
  const turnError = latestOfType(black, 'error');
  check(!!turnError && /not your move/i.test(turnError.message), 'moving out of turn is rejected with a clear error');

  white.simulate({ type: 'move', text: 'e5' }); // pawn cannot jump three ranks from e2
  const illegal = latestOfType(white, 'illegalMove');
  check(!!illegal && illegal.text === 'e5', 'an illegal move is rejected and echoes the attempted text');

  white.simulate({ type: 'move', text: 'e4' }); // legal -- confirms the rejected attempt never mutated the position
  check(latestView(white).turn === 'b', 'the position still advances correctly after a rejected attempt');
}

console.log('Checkmate detection (blindfold, reveals final board to everyone)');
{
  const server = new GameServer();
  const white = createFakeConnection();
  const black = createFakeConnection();
  const spectator = createFakeConnection();
  seatAndStart(server, white, black, spectator, 'blindfold');

  white.simulate({ type: 'move', text: 'f3' });
  black.simulate({ type: 'move', text: 'e5' });
  white.simulate({ type: 'move', text: 'g4' });
  black.simulate({ type: 'move', text: 'Qh4#' }); // Fool's Mate

  const whiteOver = latestOfType(white, 'gameOver');
  const blackOver = latestOfType(black, 'gameOver');
  check(
    !!whiteOver && whiteOver.result === 'black' && whiteOver.reason === 'checkmate',
    "Fool's Mate is detected as a black win by checkmate"
  );
  check(
    !!whiteOver && cellAt(whiteOver.finalBoard, 'h4').kind === 'piece',
    'game-over reveals the true final board even to a player who was blindfolded all game'
  );
  check(!!blackOver, 'both players receive the game-over message');
}

console.log('Resignation');
{
  const server = new GameServer();
  const white = createFakeConnection();
  const black = createFakeConnection();
  const spectator = createFakeConnection();
  seatAndStart(server, white, black, spectator, 'normal');

  black.simulate({ type: 'resign' });
  const over = latestOfType(white, 'gameOver');
  check(!!over && over.result === 'white' && over.reason === 'resignation', 'resignation ends the game with the correct winner and reason');
}

console.log('Disconnect mid-game notifies remaining clients to drop their stale view');
{
  const server = new GameServer();
  const white = createFakeConnection();
  const black = createFakeConnection();
  const spectator = createFakeConnection();
  seatAndStart(server, white, black, spectator, 'normal');
  white.simulate({ type: 'move', text: 'e4' });
  check(latestView(spectator).board !== null, 'sanity check: spectator has an in-game view before the disconnect');

  black.simulateClose(); // black vanishes without warning, mid-game

  check(
    !!latestOfType(spectator, 'returnedToLobby'),
    'remaining spectator is told the table returned to the lobby after a player disconnects mid-game'
  );
  const lobbyAfter = latestOfType(spectator, 'lobby');
  check(lobbyAfter?.lobby.white === 'White', "the disconnected player's seat is freed, not the survivor's");
  check(lobbyAfter?.lobby.black === null, "black's own seat is actually freed");
}

console.log('Rematch also notifies clients to drop their stale view');
{
  const server = new GameServer();
  const white = createFakeConnection();
  const black = createFakeConnection();
  const spectator = createFakeConnection();
  seatAndStart(server, white, black, spectator, 'normal');
  black.simulate({ type: 'resign' });
  white.simulate({ type: 'rematch' });

  check(!!latestOfType(spectator, 'returnedToLobby'), 'rematch tells every client to drop its stale view/game-over state');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed > 0 ? 1 : 0;
