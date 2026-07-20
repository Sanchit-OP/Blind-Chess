import { Chess } from 'chess.js';
import type { BoardView, Cell, Color, GameMode, Role } from '../protocol';
import { roleColor } from '../protocol';

export function fullBoardView(chess: Chess): BoardView {
  return chess.board().map((row) =>
    row.map((sq): Cell => (sq ? { kind: 'piece', type: sq.type, color: sq.color } : { kind: 'empty' }))
  );
}

/**
 * Squares a player of `color` can currently see: their own pieces, plus every
 * square any of their pieces could legally move to right now. Recomputed from
 * scratch on every state change -- nothing is "remembered" once out of sight,
 * and an unseen square gives no hint whether it's actually empty or holds an
 * enemy piece (both render as the same opaque `fog` cell).
 */
export function fogBoardView(chess: Chess, color: Color): BoardView {
  const board = chess.board();
  const visible = new Set<string>();

  for (const row of board) {
    for (const sq of row) {
      if (sq && sq.color === color) visible.add(sq.square);
    }
  }

  // chess.js only generates moves for whichever side's turn it actually is.
  // To see what `color` could reach even when it isn't their turn, load a
  // clone with just the active-color field of the FEN swapped to `color`.
  // Deliberately not using chess.js's own setTurn(): it flips turn via a
  // null move, which chess.js refuses whenever the side being flipped away
  // from is currently in check -- exactly the common moment right after
  // someone gives check. skipValidation avoids that because it never runs
  // the null-move path at all, it just re-parses the FEN as-is.
  try {
    const parts = chess.fen().split(' ');
    parts[1] = color;
    const probe = new Chess();
    probe.load(parts.join(' '), { skipValidation: true });
    for (const move of probe.moves({ verbose: true })) {
      visible.add(move.to);
    }
  } catch {
    // Fall back to "own pieces only" for this recompute -- a visibility
    // hint is never worth crashing the server over.
  }

  return board.map((row, rankIdx) =>
    row.map((sq, fileIdx): Cell => {
      const square = toSquareName(fileIdx, rankIdx);
      if (!visible.has(square)) return { kind: 'fog' };
      return sq ? { kind: 'piece', type: sq.type, color: sq.color } : { kind: 'empty' };
    })
  );
}

function toSquareName(fileIdx: number, rankIdx: number): string {
  return `${'abcdefgh'[fileIdx]}${8 - rankIdx}`;
}

export function computeBoardForRecipient(chess: Chess, role: Role, mode: GameMode): BoardView | null {
  if (role === 'spectator' || mode === 'normal') return fullBoardView(chess);
  if (mode === 'blindfold') return null;
  const color = roleColor(role);
  return color ? fogBoardView(chess, color) : fullBoardView(chess);
}

const REDACTED_MOVE = '···';

/**
 * The SAN move log is full public information in normal and blindfold modes
 * (blindfold hides the board, never the notation -- same as real blindfold
 * chess, where moves are announced in full). In fog mode it can't be: SAN
 * pins down the exact piece and destination for every move, so handing a fog
 * player the opponent's SAN would let them replay it and reconstruct the
 * entire true board, defeating fog mode outright. Each fog player only gets
 * their own moves in the clear; the opponent's are redacted to an opaque
 * placeholder that still marks a ply happened, without saying what it was.
 */
export function computeHistoryForRecipient(history: readonly string[], role: Role, mode: GameMode): string[] {
  if (role === 'spectator' || mode !== 'fog') return [...history];
  const color = roleColor(role);
  if (!color) return [...history];
  return history.map((san, i) => {
    const moverIsWhite = i % 2 === 0;
    const isMine = moverIsWhite ? color === 'w' : color === 'b';
    return isMine ? san : REDACTED_MOVE;
  });
}
