import type { BoardView, Cell, Color, PieceSymbol, Role } from '../protocol';
import { roleColor } from '../protocol';
import { reasonLabel, resultLabel, sideLabel } from './labels';
import type { ClientState } from './state';

// The board is painted with raw ANSI truecolor/cursor-position escapes
// rather than terminal-kit's own chainable style API: every cell is written
// via an absolute cursor move, so nothing here depends on how wide the
// previous glyph rendered, and truecolor + cursor-positioning are simple
// enough to get right without an extra abstraction layer. terminal-kit is
// still doing the genuinely hard part (line-edited input) in inputLoop.ts.
//
// renderDisplay() and renderPrompt() are deliberately split rather than one
// combined "draw everything" function: server pushes (an opponent's move
// arriving, a spectator joining) can land at any time, including while
// terminal-kit's inputField is mid-keystroke on the input row. inputField
// fixes its own start (x, y) once and does all further editing as absolute
// moves relative to that point -- it never re-queries the real cursor -- so
// as long as nothing else ever writes to that exact row, an async redraw
// underneath an in-progress keystroke is safe. renderDisplay() therefore
// only ever touches rows *above* the input row; renderPrompt() is the only
// thing allowed to touch the input row, and it's only called right before
// starting a brand new inputField, never from an async message handler.

interface Rgb {
  r: number;
  g: number;
  b: number;
}

// The board is deliberately low-key: a plain monochrome grid of boxes with
// letters in it, no checkerboard colours and no chess-piece glyphs, so a
// glance at the screen just looks like a table of characters. Pieces use
// the usual FEN letters -- uppercase for White, lowercase for Black.
//
// Row count is the scarce resource. When computeLayout() finds enough
// vertical space it draws a full grid (horizontal rules between ranks, 17
// rows); otherwise it falls back to a compact 8-row board with only the
// vertical separators, which is guaranteed to fit a small terminal.
const CELL_INNER = 3; // characters inside each box
const CELL_STRIDE = CELL_INNER + 1; // plus the box's left border
const BOARD_X = 4;
const BOARD_Y = 4;

const GRID_FG: Rgb = { r: 110, g: 110, b: 110 };
const FOG_FG: Rgb = { r: 90, g: 90, b: 90 };
const TITLE_FG: Rgb = { r: 250, g: 220, b: 120 };
const LABEL_FG: Rgb = { r: 195, g: 195, b: 195 };
const WARN_FG: Rgb = { r: 255, g: 100, b: 100 };
const MESSAGE_FG: Rgb = { r: 130, g: 190, b: 255 };
const PROMPT_FG: Rgb = { r: 120, g: 255, b: 150 };

const GLYPHS: Record<Color, Record<PieceSymbol, string>> = {
  w: { p: 'P', n: 'N', b: 'B', r: 'R', q: 'Q', k: 'K' },
  b: { p: 'p', n: 'n', b: 'b', r: 'r', q: 'q', k: 'k' },
};

interface Layout {
  /** Full grid with horizontal rules between ranks, or compact 8-row board. */
  fullGrid: boolean;
  filesRow: number;
  statusRow: number;
  offerRow: number;
  logHeaderRow: number;
  messagesRow: number;
  inputRow: number;
}

function computeLayout(): Layout {
  const totalRows = terminalRows();
  const inputRow = totalRows - 1;
  const messagesRow = inputRow - 4;

  const build = (fullGrid: boolean): Layout => {
    const filesRow = BOARD_Y + (fullGrid ? 17 : 8);
    const statusRow = filesRow + 2;
    const offerRow = statusRow + 1;
    const logHeaderRow = offerRow + 2;
    return { fullGrid, filesRow, statusRow, offerRow, logHeaderRow, messagesRow, inputRow };
  };

  const roomy = build(true);
  // Only take the taller board if there's still real room for a handful of
  // move-log lines afterward -- otherwise fall back to the guaranteed-fit
  // single-row layout rather than let the board crowd out everything below it.
  return roomy.logHeaderRow + 4 <= messagesRow ? roomy : build(false);
}

function fgCode(fg: Rgb): string {
  return `\x1b[38;2;${fg.r};${fg.g};${fg.b}m`;
}

function writeAt(x: number, y: number, text: string, fg?: Rgb): void {
  const color = fg ? fgCode(fg) : '';
  const reset = fg ? '\x1b[0m' : '';
  process.stdout.write(`\x1b[${y};${x}H${color}${text}${reset}`);
}

// Erases each row's current line without ever touching stdin/cursor
// tracking belonging to an active inputField elsewhere on screen.
function clearRows(fromRow: number, toRow: number): void {
  let out = '';
  for (let row = fromRow; row <= toRow; row++) out += `\x1b[${row};1H\x1b[2K`;
  process.stdout.write(out);
}

function terminalRows(): number {
  return process.stdout.rows && process.stdout.rows > 20 ? process.stdout.rows : 24;
}

function centered(text: string, width: number): string {
  const pad = Math.max(0, width - text.length);
  const left = Math.ceil(pad / 2);
  return ' '.repeat(left) + text + ' '.repeat(pad - left);
}

function cellGlyph(cell: Cell): string {
  if (cell.kind === 'piece') return GLYPHS[cell.color][cell.type];
  if (cell.kind === 'fog') return '·';
  return '';
}

function gridRule(left: string, mid: string, right: string): string {
  const seg = '─'.repeat(CELL_INNER);
  return left + Array(8).fill(seg).join(mid) + right;
}

function drawBoard(board: BoardView, viewerColor: Color | null, fullGrid: boolean): void {
  const flip = viewerColor === 'b';
  const grid = fgCode(GRID_FG);
  const fog = fgCode(FOG_FG);
  const reset = '\x1b[0m';
  let y = BOARD_Y;

  if (fullGrid) writeAt(BOARD_X, y++, gridRule('┌', '┬', '┐'), GRID_FG);

  for (let row = 0; row < 8; row++) {
    const displayRow = flip ? 7 - row : row;
    writeAt(1, y, String(8 - displayRow).padStart(2), LABEL_FG);

    // Borders dim, pieces in the terminal's own default colour.
    let line = `${grid}│${reset}`;
    for (let col = 0; col < 8; col++) {
      const cell = board[displayRow][flip ? 7 - col : col];
      const text = centered(cellGlyph(cell), CELL_INNER);
      line += cell.kind === 'fog' ? `${fog}${text}${reset}` : text;
      line += `${grid}│${reset}`;
    }
    writeAt(BOARD_X, y++, line);

    if (fullGrid) {
      writeAt(BOARD_X, y++, row < 7 ? gridRule('├', '┼', '┤') : gridRule('└', '┴', '┘'), GRID_FG);
    }
  }

  let fileLabel = '';
  for (let col = 0; col < 8; col++) {
    fileLabel += ' ' + centered('abcdefgh'[flip ? 7 - col : col], CELL_INNER);
  }
  writeAt(BOARD_X, y, fileLabel, LABEL_FG);
}

function drawBlindfoldPanel(): void {
  writeAt(BOARD_X, BOARD_Y + 1, 'NO GRID', TITLE_FG);
  writeAt(BOARD_X, BOARD_Y + 3, 'No grid is shown to you in this mode.', LABEL_FG);
  writeAt(BOARD_X, BOARD_Y + 4, 'Keep track yourself from the log below.', LABEL_FG);
}

function drawHiddenPanel(): void {
  writeAt(BOARD_X, BOARD_Y + 1, 'GRID HIDDEN', TITLE_FG);
  writeAt(BOARD_X, BOARD_Y + 3, "You've turned your own grid off.", LABEL_FG);
  writeAt(BOARD_X, BOARD_Y + 4, 'Type /on to show it again.', LABEL_FG);
}

function formatHistoryPairs(history: string[]): string[] {
  const pairs: string[] = [];
  for (let i = 0; i < history.length; i += 2) {
    const num = i / 2 + 1;
    const white = history[i];
    const black = history[i + 1];
    pairs.push(black ? `${num}. ${white} ${black}` : `${num}. ${white}`);
  }
  return pairs;
}

function isYourTurn(state: ClientState): boolean {
  if (!state.view) return false;
  const color = roleColor(state.view.yourRole);
  return color !== null && color === state.view.turn;
}

/** Repaints every row above the input row. Safe to call at any time, even
 * while the user is mid-keystroke on the input line below. */
export function renderDisplay(state: ClientState): { inputRow: number; messagesRow: number } {
  const layout = computeLayout();

  clearRows(1, layout.messagesRow + 2);
  writeAt(1, 1, `${state.name} (${sideLabel(state.role)})`, TITLE_FG);

  if (state.gameOver) {
    renderGameOver(state, layout);
  } else if (state.view) {
    renderInGame(state, layout);
  } else {
    renderLobby(state);
  }

  const recentMessages = state.messages.slice(-3);
  recentMessages.forEach((msg, i) => writeAt(1, layout.messagesRow + i, msg.slice(0, 100), MESSAGE_FG));

  return { inputRow: layout.inputRow, messagesRow: layout.messagesRow };
}

/** Writes the prompt label on the input row and returns where terminal-kit's
 * inputField should start echoing typed characters. Only call this right
 * before starting a brand new inputField -- never from an async handler. */
export function renderPrompt(state: ClientState, inputRow: number): { x: number; y: number } {
  const promptText = state.gameOver
    ? '/rematch or /quit> '
    : state.view && isYourTurn(state)
      ? 'Your turn> '
      : '> ';
  clearRows(inputRow, inputRow);
  writeAt(1, inputRow, promptText, PROMPT_FG);
  return { x: promptText.length + 1, y: inputRow };
}

function renderLobby(state: ClientState): void {
  const lobby = state.lobby;
  writeAt(1, 3, 'LOBBY', TITLE_FG);
  writeAt(1, 5, `W: ${lobby?.white ?? '(open)'}`, LABEL_FG);
  writeAt(1, 6, `B: ${lobby?.black ?? '(open)'}`, LABEL_FG);
  writeAt(1, 7, `Watching: ${lobby?.spectators.join(', ') || '(none)'}`, LABEL_FG);
  const instructions = [
    'Commands:',
    '  /sit w | /sit b              claim a seat',
    '  /spectate                    watch instead of playing',
    '  /start normal|blindfold|fog  begin once both seats are filled',
    '  /help                        show all commands',
    '  /quit                        disconnect',
  ];
  instructions.forEach((line, i) => writeAt(1, 9 + i, line, LABEL_FG));
}

function renderInGame(state: ClientState, layout: Layout): void {
  const view = state.view;
  if (!view) return;
  writeAt(1, 2, `Mode: ${view.mode}   You are: ${sideLabel(view.yourRole)}`, LABEL_FG);

  if (view.board && !state.boardHidden) {
    drawBoard(view.board, roleColor(view.yourRole), layout.fullGrid);
    if (view.mode === 'fog' && view.yourRole !== 'spectator') {
      writeAt(BOARD_X, layout.filesRow + 1, '· = unknown', LABEL_FG);
    }
  } else if (view.board) {
    drawHiddenPanel();
  } else {
    drawBlindfoldPanel();
  }

  const turnLine = `Turn: ${view.turn === 'w' ? 'W' : 'B'}${view.inCheck ? '   (!)' : ''}`;
  writeAt(1, layout.statusRow, turnLine, view.inCheck ? WARN_FG : LABEL_FG);

  if (state.drawOfferFrom) {
    writeAt(1, layout.offerRow, `${sideLabel(state.drawOfferFrom)} proposes a tie -- /accept or /decline`, WARN_FG);
  }

  writeAt(1, layout.logHeaderRow, 'Log:', LABEL_FG);
  const maxLines = Math.max(1, layout.messagesRow - layout.logHeaderRow - 2);
  const pairs = formatHistoryPairs(view.history);
  const shown = pairs.slice(-maxLines);
  const lines = pairs.length > shown.length ? ['(earlier moves omitted)', ...shown.slice(1)] : shown;
  lines.forEach((line, i) => writeAt(1, layout.logHeaderRow + 1 + i, line, LABEL_FG));
}

function renderGameOver(state: ClientState, layout: Layout): void {
  const go = state.gameOver;
  if (!go) return;
  drawBoard(go.finalBoard, null, layout.fullGrid);
  writeAt(1, layout.statusRow, `DONE -- ${resultLabel(go.result)} (${reasonLabel(go.reason)})`, TITLE_FG);

  if (state.view) {
    writeAt(1, layout.logHeaderRow, 'Log:', LABEL_FG);
    const maxLines = Math.max(1, layout.messagesRow - layout.logHeaderRow - 2);
    const pairs = formatHistoryPairs(state.view.history);
    const shown = pairs.slice(-maxLines);
    shown.forEach((line, i) => writeAt(1, layout.logHeaderRow + 1 + i, line, LABEL_FG));
  }
}
