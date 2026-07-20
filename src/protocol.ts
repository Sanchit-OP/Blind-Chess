// Shared message + view types used by both the server and every client
// (including the host's own embedded client). Keeping these in one file
// means server and client can never silently drift out of sync on shape.

export type Role = 'white' | 'black' | 'spectator';
export type Color = 'w' | 'b';
export type GameMode = 'normal' | 'blindfold' | 'fog';
export type PieceSymbol = 'p' | 'n' | 'b' | 'r' | 'q' | 'k';

export type Cell =
  | { kind: 'piece'; type: PieceSymbol; color: Color }
  | { kind: 'empty' }
  | { kind: 'fog' };

// 8x8, row 0 = rank 8 ... row 7 = rank 1, col 0 = file a ... col 7 = file h
// (matches chess.js's own .board() layout so no re-indexing is needed).
export type BoardView = Cell[][];

export type GameResult = 'white' | 'black' | 'draw';
export type GameOverReason =
  | 'checkmate'
  | 'stalemate'
  | 'draw-fifty-move'
  | 'draw-repetition'
  | 'draw-insufficient-material'
  | 'resignation'
  | 'draw-agreement';

export function roleColor(role: Role): Color | null {
  if (role === 'white') return 'w';
  if (role === 'black') return 'b';
  return null;
}

export interface LobbyInfo {
  mode: GameMode | null;
  white: string | null;
  black: string | null;
  spectators: string[];
}

export interface ViewPayload {
  board: BoardView | null; // null => you are a blindfolded player; rely on history
  turn: Color;
  moveNumber: number;
  history: string[]; // SAN
  inCheck: boolean;
  yourRole: Role;
  mode: GameMode;
}

export type ClientMessage =
  | { type: 'hello'; name: string }
  | { type: 'sit'; role: 'white' | 'black' }
  | { type: 'spectate' }
  | { type: 'startGame'; mode: GameMode }
  | { type: 'move'; text: string }
  | { type: 'resign' }
  | { type: 'offerDraw' }
  | { type: 'respondDraw'; accept: boolean }
  | { type: 'rematch' };

export type ServerMessage =
  | { type: 'welcome'; role: Role }
  | { type: 'lobby'; lobby: LobbyInfo }
  | { type: 'gameStarted'; mode: GameMode }
  | { type: 'view'; view: ViewPayload }
  | { type: 'illegalMove'; text: string; reason: string }
  | { type: 'gameOver'; result: GameResult; reason: GameOverReason; finalBoard: BoardView }
  | { type: 'info'; text: string }
  | { type: 'drawOffered'; by: Role }
  | { type: 'error'; message: string }
  // Distinct from 'lobby' (which is also broadcast while a game is still
  // in progress, e.g. a new spectator joining): this specifically means the
  // table just transitioned back to the lobby from an active or finished
  // game, so every client should drop its now-stale view/gameOver state.
  | { type: 'returnedToLobby' };

export const DEFAULT_PORT = 4444;
