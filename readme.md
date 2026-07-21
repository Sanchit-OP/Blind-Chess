# Blind Chess

LAN multiplayer chess for the terminal -- play coworkers on the same office
network, no accounts, nothing to install beyond Node.js. One person hosts, a
board is always visible to spectators, and each game can be played in one of
three modes:

- **normal** -- everyone, players included, sees the full board.
- **blindfold** -- the two players see no board at all, only the move log;
  you track the position mentally and type your move blind, same as real
  blindfold chess. Spectators still see everything.
- **fog** -- each player sees a board, but only their own pieces plus
  whatever squares their pieces currently threaten -- everything else is
  fog, not "empty" (an unseen square could easily hold an enemy piece).
  Spectators still see everything.

The server is always the authority on the position and on who's allowed to
see what; a mode only hides information a client was never sent in the first
place.

## How it works

- **One host, one server.** Whoever runs `host` starts a small WebSocket
  server bound to their machine, and immediately connects their own
  terminal to it as the first client -- the host plays from the same
  process that's serving everyone else. Everyone else runs `join <host-ip>`
  from their own terminal, pointed at that address.
- **The server is the only source of truth.** It holds the real position
  (using the `chess.js` rules engine) and is the only thing that decides
  whether a move is legal, whose turn it is, and when the game has ended.
  No client, including the host's own, is trusted to enforce rules locally.
- **Each client gets its own view of the same position.** After every move,
  the server recomputes a view for every connected client individually,
  based on their role (white / black / spectator) and the game's mode:
  spectators always get the true board and move list, in every mode;
  normal mode gives players the true board too; blindfold mode gives
  players no board at all, only the move list; fog mode gives players a
  board with every square blanked out except their own pieces and squares
  they currently threaten, recomputed from scratch after every move so
  nothing "remembered" lingers once it's out of view. A player's screen
  never receives information it isn't entitled to -- the mode isn't a
  display setting layered on top of the full truth, there's nothing to peek
  at even if a client were modified to try.
- **The board is just a terminal repaint.** No browser, no image -- each
  client redraws its own board, move log, and status line as plain text and
  color in place, every time new information arrives, then waits for you to
  type a move or a `/command`.
- **One table per server.** A running server hosts exactly one game at a
  time, with a lobby in between games where people claim the white/black
  seats or spectate, and a new game (in any mode) can start as soon as both
  seats are filled.

## Requirements

Node.js 18 or newer. Nothing else to install on a coworker's machine if you
hand them the built bundle (see below).

## Quick start (running from source)

```
npm install
npm run host                       # starts a server and opens your own seat
```

This prints the machine's LAN IP and the port it's listening on. From
another terminal (or another machine on the same network):

```
npm run join -- <host-ip>
```

Override the port on either side with `-- --port <number>` (default 4444),
e.g. `npm run host -- --port 5050` and `npm run join -- <host-ip> --port 5050`.

## Distributing to coworkers without `npm install`

```
npm run build
```

This produces a single self-contained `dist/bundle.js`. Copy that one file
to a coworker's machine (or a shared drive) -- they just need Node
installed, nothing else:

```
node bundle.js host                 # whoever is hosting
node bundle.js join <host-ip>       # everyone else
```

## Playing a game

### Walkthrough

Say Alice is hosting, and Bob and Priya are joining over the office network.

1. **Alice hosts:**
   ```
   npm run host
   ```
   This prints something like:
   ```
   Blind Chess server listening on port 4444.
   Have coworkers on your network join at:
     192.168.1.23:4444
   ```
   She enters her name, presses Enter to open her own seat, and lands in the
   lobby.

2. **Bob and Priya join** from their own machines, each pointed at the IP
   Alice's terminal printed:
   ```
   npm run join -- 192.168.1.23
   ```
   Each types a name and also lands in the lobby, where everyone can see
   who else is connected.

3. **Claiming seats.** Alice and Bob each pick a side:
   ```
   /sit white
   /sit black
   ```
   Priya doesn't type anything -- spectators are the default, and she'll
   see the real board regardless of which mode gets picked.

4. **Starting the game.** Either Alice or Bob starts it and chooses a mode:
   ```
   /start blindfold
   ```
   Alice and Bob's screens now show no board at all, just an empty move
   log. Priya's screen shows a full, normal starting position.

5. **Playing.** Alice, to move, types:
   ```
   e4
   ```
   Both players' move logs now show `1. e4`, but neither sees a board --
   from here they're tracking the position mentally. Priya's board updates
   live, showing White's pawn on e4. Bob replies:
   ```
   e5
   ```
   and so on. If either of them types something illegal in the position,
   the server rejects it with a plain "not a legal move" and nothing more
   -- deliberately no explanation of *why*, so a blindfolded player is
   never handed information about the position beyond what they already
   worked out themselves.

6. **Ending the game.** However it ends -- checkmate, a draw, or someone
   typing `/resign` -- the result is announced to everyone, and unlike
   during play, the final position is revealed to Alice and Bob too, so
   they can see how it actually finished.

7. **Playing again.** From the game-over screen, either player types:
   ```
   /rematch
   ```
   which returns everyone to the lobby with Alice and Bob still in their
   seats. They can `/start` again right away (same or different mode), or
   `/sit` / `/spectate` first to swap seats around -- Priya could take over
   for either of them before the next game starts.

### Commands

- `/sit white` / `/sit black` -- claim a seat (only while in the lobby).
- `/spectate` -- give up your seat and watch instead.
- `/start normal` / `/start blindfold` / `/start fog` -- begin a game once
  both seats are filled.
- A bare move, on your turn. Easiest is plain coordinates -- where the piece
  is, then where it's going, no symbols needed:
  - move: `e2e4`
  - capture: `e4d5`
  - castle: `e1g1` (kingside) or `e1c1` (queenside)
  - promote a pawn: `e7e8q`

  Standard chess notation (`e4`, `Nf3`, `exd5`, `O-O`, `e8=Q`) also works if
  you already know it -- both are accepted, whichever you type is parsed.
- `/resign`, `/draw` (offer a draw), `/accept` / `/decline` (respond to a
  draw offer).
- `/off` / `/on` -- hide or bring back the board on *your own* screen,
  any time during normal or fog mode. This is purely personal: the server
  doesn't change what it sends you, it's just whether you choose to look at
  it -- handy if you want to challenge yourself with a self-imposed
  blindfold in a normal game, or stop peeking at your fog view for a bit.
  Doesn't apply in blindfold mode, since there's already no board to toggle.
- `/rematch` -- after a game ends, clear back to the lobby with both seats
  still held.
- `/help`, `/quit`.
- If a seated player disconnects mid-game, that game is abandoned and
  everyone returns to the lobby.

## Notes

- One table per running server -- no multi-room lobby. Coworkers rotate
  in and out of the two seats across games with `/sit`, `/spectate`, and
  `/rematch`.
- Trusted-LAN design: no accounts, no auth beyond a typed display name.
- `npm run smoketest` exercises the rules/visibility engine directly
  (fog and blindfold filtering, illegal-move rejection, checkmate
  detection, disconnect/rematch handling) without needing a real terminal.
