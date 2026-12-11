# Guandan (掼蛋) Online — with Monte Carlo AI

A browser version of **Guandan**, the popular four-player team card game from China.
Play online with friends, or against AI bots at four difficulty levels. The hardest level, **Master**,
uses **Monte Carlo lookahead** to plan its moves.

- 🎮 **Play online:** https://game.520guandan.com (the server is set up for players in mainland China)
- 📖 **Game rules (English):** [RULES.md](RULES.md)

---

## Features

- **4-player online play.** Create a room and share the room number. The server runs each game, so it keeps going
  if the host disconnects, and players are reconnected automatically after a page refresh.
- **AI bots** at four levels: Easy, Normal, Hard and Master. Bots can fill any empty seat.
- **Complete rules:** wild cards (逢人配), all bomb types, tribute / return (进贡 / 还贡), going up levels
  and passing A. See [RULES.md](RULES.md).
- **Playable on phones and desktops:** responsive layout for phones in landscape mode, and it can be added to the home screen (PWA).
- **Extras:** spectator seats, an optional card counter, sorting and locking groups of cards in your hand,
  play hints, animated effects for bombs and straight flushes, avatars, and three table themes.

## How the AI works

All bots see **only public information** (what a real player could see). They never look at other players' cards.

| Level | Approach |
|---|---|
| Easy | Plays its smallest valid cards. |
| Normal | Splits its hand into the fewest possible plays with a depth-first search, then follows a set of strategy rules. |
| Hard | Normal + card memory. Its strategy parameters were **tuned automatically with CMA-ES** (see below). |
| **Master** | Hard + **Monte Carlo lookahead** before each play. |

### Monte Carlo lookahead (Master)

When any player has 13 or fewer cards left, Master:

1. **Samples 24 possible deals** of the hidden cards that are consistent with everything played so far.
2. For up to **8 candidate plays**, **simulates the rest of the game** on every sampled deal, with all four seats
   played by the Hard bot.
3. Chooses the play with the best **average result** (levels gained). If no play is clearly better than Hard's
   own choice, it plays like Hard.

**Result:** in duplicate matches (the same deals are played twice with the teams swapped, which cancels out luck),
Master × 2 vs Hard × 2 gains **+0.195 ± 0.019 levels per game** over 4,000 deals.
The lookahead runs in a worker thread on the server, so it does not slow down other rooms.

### Training pipeline (`training/`)

| Stage | What it does |
|---|---|
| **Rust engine** (`training/engine`) | A Rust port of the TypeScript rule engine for fast simulation (≈3,000 duplicate games per second with the Hard bot), with a Python interface (PyO3). Parity tests check it against TypeScript: 0 mismatches in 2 million pattern checks and 500,000 move lists. |
| **Parameter evolution** (`training/evolve`, `training/cma`) | CMA-ES tunes 15 strategy thresholds of the rule-based bot (e.g. when to bomb, when to help the partner) through thousands of duplicate games. The evolved parameters became the Hard bot: about **+0.37 levels per game** over Normal. |
| **Imitation learning** (`training/imitate`) | A neural network (PyTorch, ~720k parameters) learns to imitate the Hard bot. This gives self-play a good starting point. |
| **Deep Monte-Carlo self-play** (`training/selfplay`) | Based on DanZero (arXiv 2210.17087): a Q-network learns the final outcome of each move from self-play. The best network reached −0.113 levels per game against Hard. It did not beat Hard, so the Monte Carlo lookahead above was used for the Master level instead. |

The full plan and results are documented in [`training/PLAN.md`](training/PLAN.md) (in Chinese).

## Tech stack

- **Rule engine:** pure TypeScript (`src/`), with configurable rules (`src/rules.ts`)
- **Frontend:** Preact + Vite (`web/`)
- **Game server:** Node.js + WebSocket (`server/`)
- **Training:** Rust (rayon, PyO3) + Python (PyTorch, `cma`)
- **Tests:** Vitest unit tests and browser end-to-end tests (`e2e/`)

## Running locally

Requires Node.js 18+.

```bash
npm install
npm run dev        # web page + game server at http://localhost:5173
npm test           # unit tests
npm run simulate   # bots play against each other and print statistics
```

Production build:

```bash
npm run build          # web page → dist/
npm run build:server   # game server → dist-server/server.cjs
npm run serve          # run the bundled server (PORT, HOST, DATA_DIR environment variables)
```

## Project structure

```
src/         rule engine, rooms, and the AI bots (src/game/ai/)
server/      WebSocket game server
web/         Preact user interface
tests/       unit tests
e2e/         browser tests
training/    Rust engine, parameter evolution, imitation learning, self-play
deploy/      server setup and upload scripts
RULES.md     game rules in English
```
