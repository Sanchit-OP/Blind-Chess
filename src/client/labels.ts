import type { GameOverReason, GameResult, Role } from '../protocol';

// Neutral on-screen wording. The screen is meant to look like a generic grid
// tool at a glance, so the client never prints "White", "Black", "check",
// "checkmate" and the like -- players know what W, B and (!) mean.

export function sideLabel(role: Role): string {
  if (role === 'white') return 'W';
  if (role === 'black') return 'B';
  return 'Watching';
}

export function resultLabel(result: GameResult): string {
  return result === 'draw' ? 'Tie' : `${sideLabel(result)} wins`;
}

const REASONS: Record<GameOverReason, string> = {
  checkmate: 'no way out',
  stalemate: 'stuck',
  'draw-fifty-move': 'step limit',
  'draw-repetition': 'repetition',
  'draw-insufficient-material': 'not enough left',
  resignation: 'forfeit',
  'draw-agreement': 'agreed',
};

export function reasonLabel(reason: GameOverReason): string {
  return REASONS[reason] ?? reason;
}
