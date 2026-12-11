import * as readline from 'node:readline';
import type { ClientMessage, GameMode } from '../protocol';

// Node's built-in readline (not terminal-kit) handles line input: it ships
// inside Node itself, so it has no bundling story to worry about, and it
// already gives line editing (arrows, backspace, history) for free. One
// Interface is kept alive for the whole process so it can be asked
// repeatedly; it also owns Ctrl+C handling via its own 'SIGINT' event,
// which fires instead of a raw process signal while it holds the tty.
// `terminal` is left unset so readline auto-detects from stdin.isTTY: real
// interactive coworkers get full line editing, while piped/non-TTY input
// (used for automated smoke-testing the actual CLI) degrades to plain
// line-buffered reads instead of crashing on a missing setRawMode.
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

// Deliberately not rl.question() per call: readline parses and emits every
// complete line already sitting in the input buffer synchronously, in one
// burst, regardless of whether anything is listening for each one yet.
// question()'s one-shot `once('line', ...)` only ever catches the first
// line of such a burst -- every line after it fires with nobody listening
// and is silently dropped. That burst is normal whenever multiple lines
// arrive before we've had a chance to ask for each in turn: piped input,
// but also a real user pasting more than one line, or a laggy connection
// coalescing keystrokes. Queueing lines as they arrive and pulling from the
// queue (or waiting, if it's empty) means none of them are ever lost.
const lineQueue: string[] = [];
let waitingResolve: ((line: string) => void) | null = null;

rl.on('line', (line) => {
  if (waitingResolve) {
    const resolve = waitingResolve;
    waitingResolve = null;
    resolve(line);
  } else {
    lineQueue.push(line);
  }
});

function nextLine(): Promise<string> {
  if (lineQueue.length > 0) return Promise.resolve(lineQueue.shift() as string);
  return new Promise((resolve) => {
    waitingResolve = resolve;
  });
}

export function ask(promptText: string): Promise<string> {
  if (promptText) process.stdout.write(promptText);
  return nextLine();
}

// x/y are written to directly (rather than passing a prompt string to
// readline) because renderPrompt() already painted the prompt label -- this
// just starts reading right after it, at the exact spot it left the cursor.
export function promptLine(x: number, y: number): Promise<string> {
  process.stdout.write(`\x1b[${y};${x}H`);
  return ask('');
}

export function onSigint(handler: () => void): void {
  rl.on('SIGINT', handler);
}

export function shutdownPrompt(code = 0): void {
  rl.close();
  process.exit(code);
}

export type ParsedInput =
  | { kind: 'message'; message: ClientMessage }
  | { kind: 'help' }
  | { kind: 'quit' }
  | { kind: 'setBoardVisible'; visible: boolean }
  | { kind: 'unknown'; raw: string }
  | { kind: 'empty' };

const MODES: GameMode[] = ['normal', 'blindfold', 'fog'];

export function parseInput(raw: string): ParsedInput {
  const line = raw.trim();
  if (!line) return { kind: 'empty' };
  if (!line.startsWith('/')) {
    return { kind: 'message', message: { type: 'move', text: line } };
  }

  const [cmd, ...rest] = line.slice(1).split(/\s+/);
  switch (cmd.toLowerCase()) {
    case 'sit': {
      const arg = rest[0]?.toLowerCase();
      // Short aliases (w / b) keep the lobby text discreet; the long forms still work.
      const role = arg === 'w' ? 'white' : arg === 'b' ? 'black' : arg;
      if (role === 'white' || role === 'black') return { kind: 'message', message: { type: 'sit', role } };
      return { kind: 'unknown', raw: line };
    }
    case 'spectate':
      return { kind: 'message', message: { type: 'spectate' } };
    case 'start': {
      const mode = rest[0]?.toLowerCase();
      if (MODES.includes(mode as GameMode)) {
        return { kind: 'message', message: { type: 'startGame', mode: mode as GameMode } };
      }
      return { kind: 'unknown', raw: line };
    }
    case 'resign':
    case 'forfeit':
      return { kind: 'message', message: { type: 'resign' } };
    case 'draw':
    case 'tie':
      return { kind: 'message', message: { type: 'offerDraw' } };
    case 'accept':
      return { kind: 'message', message: { type: 'respondDraw', accept: true } };
    case 'decline':
      return { kind: 'message', message: { type: 'respondDraw', accept: false } };
    case 'rematch':
      return { kind: 'message', message: { type: 'rematch' } };
    case 'on':
      return { kind: 'setBoardVisible', visible: true };
    case 'off':
      return { kind: 'setBoardVisible', visible: false };
    case 'help':
      return { kind: 'help' };
    case 'quit':
    case 'exit':
      return { kind: 'quit' };
    default:
      return { kind: 'unknown', raw: line };
  }
}
