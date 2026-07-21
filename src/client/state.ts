import type { BoardView, GameOverReason, GameResult, LobbyInfo, Role, ViewPayload } from '../protocol';

export interface ClientState {
  name: string;
  role: Role;
  lobby: LobbyInfo | null;
  view: ViewPayload | null;
  gameOver: { result: GameResult; reason: GameOverReason; finalBoard: BoardView } | null;
  drawOfferFrom: Role | null;
  messages: string[];
  // Purely local to this client -- the server always sends the board data a
  // role/mode entitles it to; this just controls whether *this* screen
  // chooses to render it. /off and /on toggle it; it never leaves this process.
  boardHidden: boolean;
}

export function createInitialState(name: string): ClientState {
  return {
    name,
    role: 'spectator',
    lobby: null,
    view: null,
    gameOver: null,
    drawOfferFrom: null,
    messages: [],
    boardHidden: false,
  };
}

export function pushMessage(state: ClientState, text: string): void {
  state.messages.push(text);
  if (state.messages.length > 20) state.messages.shift();
}
