import type { GameResult, ServerMessage } from '../protocol';
import { connectToServer } from './connection';
import { onSigint, parseInput, promptLine, shutdownPrompt } from './inputLoop';
import { renderDisplay, renderPrompt } from './renderer';
import { createInitialState, pushMessage } from './state';
import type { ClientState } from './state';

export async function runClient(url: string, name: string): Promise<void> {
  const state = createInitialState(name);
  pushMessage(state, `Connecting to ${url}...`);

  const connection = connectToServer(url);
  let everConnected = false;

  const shutdown = () => {
    connection.close();
    shutdownPrompt(0);
  };
  onSigint(shutdown);

  // Sent synchronously, right away, rather than from inside onOpen: the
  // connection queues sends made before the socket is actually open and
  // flushes them in order once it is (see connection.ts), so queuing hello
  // here guarantees it's the *first* thing flushed -- ahead of any command
  // the player might type (or a script might send) before the handshake
  // finishes. The server only registers a connection on hello, so anything
  // that beat it there would otherwise be silently ignored as unknown.
  connection.send({ type: 'hello', name });

  connection.onOpen(() => {
    everConnected = true;
  });

  connection.onError((err) => {
    if (!everConnected) {
      console.error(`\nCould not connect to ${url}: ${err.message}`);
      process.exit(1);
    }
  });

  connection.onClose(() => {
    if (everConnected) {
      console.log('\nDisconnected from server.');
      process.exit(0);
    }
  });

  // Server pushes can arrive at any time, including mid-keystroke on the
  // current prompt -- renderDisplay() never touches the input row, so this
  // is always safe (see the comment atop renderer.ts).
  connection.onMessage((msg) => {
    applyServerMessage(state, msg);
    renderDisplay(state);
  });

  for (;;) {
    const { inputRow } = renderDisplay(state);
    const { x, y } = renderPrompt(state, inputRow);
    const raw = await promptLine(x, y);
    const parsed = parseInput(raw);
    if (parsed.kind === 'message') {
      connection.send(parsed.message);
    } else if (parsed.kind === 'help') {
      pushMessage(
        state,
        'Commands: /sit white|black, /spectate, /start normal|blindfold|fog, /resign, /draw, /accept, /decline, /rematch, /on, /off, /quit.'
      );
    } else if (parsed.kind === 'setBoardVisible') {
      setBoardVisible(state, parsed.visible);
    } else if (parsed.kind === 'unknown') {
      pushMessage(state, `Unknown command: ${parsed.raw}`);
    } else if (parsed.kind === 'quit') {
      shutdown();
      return;
    }
  }
}

function applyServerMessage(state: ClientState, msg: ServerMessage): void {
  switch (msg.type) {
    case 'welcome':
      state.role = msg.role;
      break;
    case 'lobby':
      state.lobby = msg.lobby;
      break;
    case 'gameStarted':
      state.gameOver = null;
      state.drawOfferFrom = null;
      state.boardHidden = false; // each new game starts with your own board showing by default
      pushMessage(state, `Game started: ${msg.mode} mode.`);
      break;
    case 'view':
      state.view = msg.view;
      state.role = msg.view.yourRole;
      break;
    case 'illegalMove':
      pushMessage(state, `Illegal move "${msg.text}": ${msg.reason}`);
      break;
    case 'gameOver':
      state.gameOver = { result: msg.result, reason: msg.reason, finalBoard: msg.finalBoard };
      state.drawOfferFrom = null;
      pushMessage(state, `Game over: ${describeResult(msg.result)} (${msg.reason}).`);
      break;
    case 'info':
      pushMessage(state, msg.text);
      break;
    case 'drawOffered':
      state.drawOfferFrom = msg.by;
      pushMessage(state, `${msg.by} offered a draw. Type /accept or /decline.`);
      break;
    case 'returnedToLobby':
      state.view = null;
      state.gameOver = null;
      state.drawOfferFrom = null;
      break;
    case 'error':
      pushMessage(state, `Error: ${msg.message}`);
      break;
  }
}

function describeResult(result: GameResult): string {
  return result === 'draw' ? 'Draw' : `${result === 'white' ? 'White' : 'Black'} wins`;
}

function setBoardVisible(state: ClientState, visible: boolean): void {
  if (!state.view) {
    pushMessage(state, 'No game in progress.');
  } else if (!state.view.board) {
    pushMessage(state, "This game is blindfold -- there's no board to show or hide.");
  } else if (visible) {
    state.boardHidden = false;
    pushMessage(state, 'Board shown.');
  } else {
    state.boardHidden = true;
    pushMessage(state, 'Board hidden. Type /on to show it again.');
  }
}
