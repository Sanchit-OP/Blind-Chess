import type { BoardView, Cell, Color, PieceSymbol, Role } from '../protocol';
import { roleColor } from '../protocol';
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

// Board squares are wider than a single character is tall regardless, so a
// width bump is essentially free on any terminal (even 80 columns leaves
// plenty of room). Row count is the scarce resource -- doubling every
// rank's height only happens in computeLayout() when there's actually
// enough vertical space left over for the status/log/input chrome below it,
// so a small terminal window still gets the original, guaranteed-to-fit
// single-row-per-rank board.
const CELL_WIDTH = 5;
const BOARD_X = 4;
const BOARD_Y = 4;

const LIGHT_BG: Rgb = { r: 240, g: 217, b: 181 };
const DARK_BG: Rgb = { r: 181, g: 136, b: 99 };
const FOG_BG: Rgb = { r: 55, g: 55, b: 55 };
const WHITE_FG: Rgb = { r: 255, g: 255, b: 255 };
const BLACK_FG: Rgb = { r: 10, g: 10, b: 10 };
const FOG_FG: Rgb = { r: 90, g: 90, b: 90 };
const TITLE_FG: Rgb = { r: 250, g: 220, b: 120 };
const LABEL_FG: Rgb = { r: 195, g: 195, b: 195 };
const WARN_FG: Rgb = { r: 255, g: 100, b: 100 };
const MESSAGE_FG: Rgb = { r: 130, g: 190, b: 255 };
const PROMPT_FG: Rgb = { r: 120, g: 255, b: 150 };

const GLYPHS: Record<Color, Record<PieceSymbol, string>> = {
  w: { p: '♙', n: '♘', b: '♗', r: '♖', q: '♕', k: '♔' },
  b: { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' },
};

interface Layout {
  cellHeight: number;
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

  const build = (cellHeight: number): Layout => {
    const filesRow = BOARD_Y + 8 * cellHeight;
    const statusRow = filesRow + 2;
    const offerRow = statusRow + 1;
    const logHeaderRow = offerRow + 2;
    return { cellHeight, filesRow, statusRow, offerRow, logHeaderRow, messagesRow, inputRow };
  };

  const roomy = build(2);
  // Only take the taller board if there's still real room for a handful of
  // move-log lines afterward -- otherwise fall back to the guaranteed-fit
  // single-row layout rather than let the board crowd out everything below it.
  return roomy.logHeaderRow + 4 <= messagesRow ? roomy : build(1);
}

function writeAt(x: number, y: number, text: string, fg?: Rgb, bg?: Rgb): void {
  const bgCode = bg ? `\x1b[48;2;${bg.r};${bg.g};${bg.b}m` : '';
  const fgCode = fg ? `\x1b[38;2;${fg.r};${fg.g};${fg.b}m` : '';
  const reset = fg || bg ? '\x1b[0m' : '';
  process.stdout.write(`\x1b[${y};${x}H${bgCode}${fgCode}${text}${reset}`);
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

function roleLabel(role: Role): string {
  if (role === 'white') return 'White';
  if (role === 'black') return 'Black';
  return 'Spectator';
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

function cellFg(cell: Cell): Rgb {
  if (cell.kind === 'piece') return cell.color === 'w' ? WHITE_FG : BLACK_FG;
  if (cell.kind === 'fog') return FOG_FG;
  return LABEL_FG;
}

function drawBoard(board: BoardView, viewerColor: Color | null, cellHeight: number): void {
  const flip = viewerColor === 'b';
  const glyphRow = cellHeight - 1; // piece "sits" on the bottom row of its square

  for (let row = 0; row < 8; row++) {
    const displayRow = flip ? 7 - row : row;
    const rank = 8 - displayRow;
    const baseY = BOARD_Y + row * cellHeight;

    for (let sub = 0; sub < cellHeight; sub++) {
      const y = baseY + sub;
      const onGlyphRow = sub === glyphRow;
      if (onGlyphRow) writeAt(1, y, String(rank).padStart(2), LABEL_FG);

      for (let col = 0; col < 8; col++) {
        const displayCol = flip ? 7 - col : col;
        const cell = board[displayRow][displayCol];
        const isLight = (displayRow + displayCol) % 2 === 0;
        const bg = cell.kind === 'fog' ? FOG_BG : isLight ? LIGHT_BG : DARK_BG;
        const text = onGlyphRow ? centered(cellGlyph(cell), CELL_WIDTH) : ' '.repeat(CELL_WIDTH);
        writeAt(BOARD_X + col * CELL_WIDTH, y, text, cellFg(cell), bg);
      }
    }
  }

  let fileLabel = '';
  for (let col = 0; col < 8; col++) {
    const displayCol = flip ? 7 - col : col;
    fileLabel += centered('abcdefgh'[displayCol], CELL_WIDTH);
  }
  writeAt(BOARD_X, BOARD_Y + 8 * cellHeight, fileLabel, LABEL_FG);
}

function drawBlindfoldPanel(): void {
  writeAt(BOARD_X, BOARD_Y + 1, 'BLINDFOLD MODE', TITLE_FG);
  writeAt(BOARD_X, BOARD_Y + 3, 'No board is shown to you.', LABEL_FG);
  writeAt(BOARD_X, BOARD_Y + 4, 'Track the position yourself from the move log below.', LABEL_FG);
}

function drawHiddenPanel(): void {
  writeAt(BOARD_X, BOARD_Y + 1, 'BOARD HIDDEN', TITLE_FG);
  writeAt(BOARD_X, BOARD_Y + 3, "You've turned your own board off.", LABEL_FG);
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
  writeAt(1, 1, `Blind Chess -- ${state.name} (${roleLabel(state.role)})`, TITLE_FG);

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
      ? 'Your move> '
      : '> ';
  clearRows(inputRow, inputRow);
  writeAt(1, inputRow, promptText, PROMPT_FG);
  return { x: promptText.length + 1, y: inputRow };
}

function renderLobby(state: ClientState): void {
  const lobby = state.lobby;
  writeAt(1, 3, 'LOBBY', TITLE_FG);
  writeAt(1, 5, `White: ${lobby?.white ?? '(open)'}`, LABEL_FG);
  writeAt(1, 6, `Black: ${lobby?.black ?? '(open)'}`, LABEL_FG);
  writeAt(1, 7, `Spectators: ${lobby?.spectators.join(', ') || '(none)'}`, LABEL_FG);
  const instructions = [
    'Commands:',
    '  /sit white | /sit black      claim a seat',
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
  writeAt(1, 2, `Mode: ${view.mode}   You are: ${roleLabel(view.yourRole)}`, LABEL_FG);

  if (view.board && !state.boardHidden) {
    drawBoard(view.board, roleColor(view.yourRole), layout.cellHeight);
    if (view.mode === 'fog' && view.yourRole !== 'spectator') {
      writeAt(BOARD_X, layout.filesRow + 1, '· = unknown (could be empty or an enemy piece)', LABEL_FG);
    }
  } else if (view.board) {
    drawHiddenPanel();
  } else {
    drawBlindfoldPanel();
  }

  const turnLine = `Turn: ${view.turn === 'w' ? 'White' : 'Black'}${view.inCheck ? '   ** CHECK **' : ''}`;
  writeAt(1, layout.statusRow, turnLine, view.inCheck ? WARN_FG : LABEL_FG);

  if (state.drawOfferFrom) {
    writeAt(1, layout.offerRow, `${roleLabel(state.drawOfferFrom)} offered a draw -- /accept or /decline`, WARN_FG);
  }

  writeAt(1, layout.logHeaderRow, 'Moves:', LABEL_FG);
  const maxLines = Math.max(1, layout.messagesRow - layout.logHeaderRow - 2);
  const pairs = formatHistoryPairs(view.history);
  const shown = pairs.slice(-maxLines);
  const lines = pairs.length > shown.length ? ['(earlier moves omitted)', ...shown.slice(1)] : shown;
  lines.forEach((line, i) => writeAt(1, layout.logHeaderRow + 1 + i, line, LABEL_FG));
}

function renderGameOver(state: ClientState, layout: Layout): void {
  const go = state.gameOver;
  if (!go) return;
  drawBoard(go.finalBoard, null, layout.cellHeight);
  const resultText = go.result === 'draw' ? 'Draw' : `${go.result === 'white' ? 'White' : 'Black'} wins`;
  writeAt(1, layout.statusRow, `GAME OVER -- ${resultText} (${go.reason})`, TITLE_FG);

  if (state.view) {
    writeAt(1, layout.logHeaderRow, 'Moves:', LABEL_FG);
    const maxLines = Math.max(1, layout.messagesRow - layout.logHeaderRow - 2);
    const pairs = formatHistoryPairs(state.view.history);
    const shown = pairs.slice(-maxLines);
    shown.forEach((line, i) => writeAt(1, layout.logHeaderRow + 1 + i, line, LABEL_FG));
  }
}
