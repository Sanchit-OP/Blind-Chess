import { Chess } from 'chess.js';
import { roleColor } from '../protocol';
import type {
  GameMode,
  GameOverReason,
  GameResult,
  LobbyInfo,
  Role,
  ServerMessage,
  ViewPayload,
} from '../protocol';
import { computeBoardForRecipient, computeHistoryForRecipient, fullBoardView } from '../chess/visibility';
import type { ClientConnection } from './transport';

type Phase = 'lobby' | 'in-game' | 'game-over';

interface Seat {
  connectionId: string | null;
  name: string | null;
}

interface ConnectedClient {
  conn: ClientConnection;
  name: string;
  role: Role;
}

// The authoritative table: one server process, one game at a time. Every
// move is validated here via chess.js -- clients never decide legality --
// and every client only ever receives the view computeBoardForRecipient()
// says it's entitled to, which is what actually makes blindfold/fog modes
// meaningful rather than a UI suggestion a client could ignore.
export class GameServer {
  private clients = new Map<string, ConnectedClient>();
  private seats: { white: Seat; black: Seat } = {
    white: { connectionId: null, name: null },
    black: { connectionId: null, name: null },
  };
  private phase: Phase = 'lobby';
  private mode: GameMode | null = null;
  private chess: Chess | null = null;
  private drawOffer: { by: Role } | null = null;

  addClient(conn: ClientConnection): void {
    conn.onMessage((msg) => {
      switch (msg.type) {
        case 'hello': return this.handleHello(conn, msg.name);
        case 'sit': return this.handleSit(conn.id, msg.role);
        case 'spectate': return this.handleSpectate(conn.id);
        case 'startGame': return this.handleStartGame(conn.id, msg.mode);
        case 'move': return this.handleMove(conn.id, msg.text);
        case 'resign': return this.handleResign(conn.id);
        case 'offerDraw': return this.handleOfferDraw(conn.id);
        case 'respondDraw': return this.handleRespondDraw(conn.id, msg.accept);
        case 'rematch': return this.handleRematch(conn.id);
      }
    });
    conn.onClose(() => this.handleDisconnect(conn.id));
  }

  private handleHello(conn: ClientConnection, name: string) {
    const trimmed = name.trim().slice(0, 24) || 'Anonymous';
    this.clients.set(conn.id, { conn, name: trimmed, role: 'spectator' });
    this.send(conn.id, { type: 'welcome', role: 'spectator' });
    this.broadcastInfo(`${trimmed} connected as spectator.`);
    this.broadcastLobby();
    this.sendViewTo(conn.id);
  }

  private handleSit(id: string, role: 'white' | 'black') {
    const client = this.clients.get(id);
    if (!client) return;
    if (this.phase !== 'lobby') {
      this.sendError(id, 'Seats can only change in the lobby -- use /rematch after this game ends.');
      return;
    }
    const seat = this.seats[role];
    if (seat.connectionId && seat.connectionId !== id) {
      this.sendError(id, `${role} is already taken.`);
      return;
    }
    this.vacateSeat(id);
    seat.connectionId = id;
    seat.name = client.name;
    client.role = role;
    this.broadcastInfo(`${client.name} sat down as ${role}.`);
    this.broadcastLobby();
  }

  private handleSpectate(id: string) {
    const client = this.clients.get(id);
    if (!client) return;
    if (this.phase === 'in-game' && client.role !== 'spectator') {
      this.sendError(id, 'You cannot leave your seat mid-game -- /resign if you want to stop.');
      return;
    }
    this.vacateSeat(id);
    client.role = 'spectator';
    this.broadcastInfo(`${client.name} is now spectating.`);
    this.broadcastLobby();
  }

  private handleStartGame(id: string, mode: GameMode) {
    const client = this.clients.get(id);
    if (!client) return;
    if (client.role !== 'white' && client.role !== 'black') {
      this.sendError(id, 'Only a seated player can start the game.');
      return;
    }
    if (this.phase === 'in-game') {
      this.sendError(id, 'A game is already in progress.');
      return;
    }
    if (!this.seats.white.connectionId || !this.seats.black.connectionId) {
      this.sendError(id, 'Need both a white and a black player seated to start.');
      return;
    }
    this.mode = mode;
    this.chess = new Chess();
    this.phase = 'in-game';
    this.drawOffer = null;
    this.broadcastAll({ type: 'gameStarted', mode });
    this.broadcastViews();
  }

  private handleMove(id: string, text: string) {
    const client = this.clients.get(id);
    const chess = this.chess;
    if (!client || !chess || this.phase !== 'in-game') {
      this.sendError(id, 'No game in progress.');
      return;
    }
    const color = roleColor(client.role);
    if (!color) {
      this.sendError(id, 'Spectators cannot move.');
      return;
    }
    if (chess.turn() !== color) {
      this.sendError(id, "It's not your move.");
      return;
    }
    try {
      chess.move(text.trim());
    } catch {
      // Deliberately generic: explaining *why* a move fails (blocked by
      // which piece, square already occupied, etc.) would hand a blindfolded
      // player information about the position beyond what they're supposed
      // to know. Real blindfold chess arbiters do the same -- "illegal,
      // try again" and nothing more.
      this.send(id, { type: 'illegalMove', text, reason: 'Not a legal move in the current position.' });
      return;
    }
    this.drawOffer = null;
    this.broadcastViews();
    this.checkForGameOver();
  }

  private handleResign(id: string) {
    const client = this.clients.get(id);
    if (!client || this.phase !== 'in-game') return;
    const color = roleColor(client.role);
    if (!color) {
      this.sendError(id, 'Only a seated player can resign.');
      return;
    }
    this.endGame(color === 'w' ? 'black' : 'white', 'resignation');
  }

  private handleOfferDraw(id: string) {
    const client = this.clients.get(id);
    if (!client || this.phase !== 'in-game') return;
    if (client.role !== 'white' && client.role !== 'black') {
      this.sendError(id, 'Only a seated player can offer a draw.');
      return;
    }
    this.drawOffer = { by: client.role };
    this.broadcastAll({ type: 'drawOffered', by: client.role });
  }

  private handleRespondDraw(id: string, accept: boolean) {
    const client = this.clients.get(id);
    if (!client || !this.drawOffer || this.phase !== 'in-game') return;
    if (client.role !== 'white' && client.role !== 'black') return;
    if (client.role === this.drawOffer.by) return;
    if (accept) {
      this.endGame('draw', 'draw-agreement');
    } else {
      this.broadcastInfo(`${client.name} declined the draw offer.`);
      this.drawOffer = null;
    }
  }

  private handleRematch(id: string) {
    const client = this.clients.get(id);
    if (!client) return;
    if (this.phase === 'in-game') {
      this.sendError(id, 'Game is still in progress.');
      return;
    }
    this.phase = 'lobby';
    this.mode = null;
    this.chess = null;
    this.drawOffer = null;
    this.broadcastInfo(`${client.name} reset the table -- /sit white or /sit black, then /start.`);
    this.broadcastAll({ type: 'returnedToLobby' });
    this.broadcastLobby();
  }

  private handleDisconnect(id: string) {
    const client = this.clients.get(id);
    if (!client) return;
    this.clients.delete(id);
    this.vacateSeat(id);
    const wasPlaying = this.phase === 'in-game' && client.role !== 'spectator';
    if (wasPlaying) {
      this.phase = 'lobby';
      this.chess = null;
      this.mode = null;
    }
    this.broadcastInfo(`${client.name} disconnected.${wasPlaying ? ' Game abandoned -- back to the lobby.' : ''}`);
    if (wasPlaying) this.broadcastAll({ type: 'returnedToLobby' });
    this.broadcastLobby();
  }

  private checkForGameOver() {
    const chess = this.chess;
    if (!chess) return;
    if (chess.isCheckmate()) {
      this.endGame(chess.turn() === 'w' ? 'black' : 'white', 'checkmate');
    } else if (chess.isStalemate()) {
      this.endGame('draw', 'stalemate');
    } else if (chess.isThreefoldRepetition()) {
      this.endGame('draw', 'draw-repetition');
    } else if (chess.isDrawByFiftyMoves()) {
      this.endGame('draw', 'draw-fifty-move');
    } else if (chess.isInsufficientMaterial()) {
      this.endGame('draw', 'draw-insufficient-material');
    }
  }

  private endGame(result: GameResult, reason: GameOverReason) {
    const chess = this.chess;
    if (!chess) return;
    this.phase = 'game-over';
    this.drawOffer = null;
    // The final position is always revealed to everyone, blindfolded players
    // included -- the result of a real chess game is never secret, only the
    // position while play is ongoing is.
    this.broadcastAll({ type: 'gameOver', result, reason, finalBoard: fullBoardView(chess) });
  }

  private vacateSeat(id: string) {
    if (this.seats.white.connectionId === id) this.seats.white = { connectionId: null, name: null };
    if (this.seats.black.connectionId === id) this.seats.black = { connectionId: null, name: null };
  }

  private send(id: string, message: ServerMessage) {
    this.clients.get(id)?.conn.send(message);
  }

  private sendError(id: string, message: string) {
    this.send(id, { type: 'error', message });
  }

  private broadcastAll(message: ServerMessage) {
    for (const client of this.clients.values()) client.conn.send(message);
  }

  private broadcastInfo(text: string) {
    this.broadcastAll({ type: 'info', text });
  }

  private broadcastLobby() {
    const lobby: LobbyInfo = {
      mode: this.mode,
      white: this.seats.white.name,
      black: this.seats.black.name,
      spectators: [...this.clients.values()].filter((c) => c.role === 'spectator').map((c) => c.name),
    };
    this.broadcastAll({ type: 'lobby', lobby });
  }

  private viewFor(chess: Chess, mode: GameMode, client: ConnectedClient): ViewPayload {
    return {
      board: computeBoardForRecipient(chess, client.role, mode),
      turn: chess.turn(),
      moveNumber: chess.moveNumber(),
      history: computeHistoryForRecipient(chess.history(), client.role, mode),
      inCheck: chess.inCheck(),
      yourRole: client.role,
      mode,
    };
  }

  private broadcastViews() {
    const { chess, mode } = this;
    if (!chess || !mode) return;
    for (const [id, client] of this.clients) {
      this.send(id, { type: 'view', view: this.viewFor(chess, mode, client) });
    }
  }

  private sendViewTo(id: string) {
    const { chess, mode } = this;
    if (!chess || !mode) return;
    const client = this.clients.get(id);
    if (!client) return;
    this.send(id, { type: 'view', view: this.viewFor(chess, mode, client) });
  }
}
