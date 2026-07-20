import type { BoardView, GameOverReason, GameResult, LobbyInfo, Role, ViewPayload } from '../protocol';

export interface ClientState {
  name: string;
  role: Role;
  lobby: LobbyInfo | null;
  view: ViewPayload | null;
  gameOver: { result: GameResult; reason: GameOverReason; finalBoard: BoardView } | null;
  drawOfferFrom: Role | null;
  messages: string[];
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
  };
}

export function pushMessage(state: ClientState, text: string): void {
  state.messages.push(text);
  if (state.messages.length > 20) state.messages.shift();
}
