# Lakhbata (لخبطة)

An Arabic party trivia game for 2 to 16 players. Everyone answers on their own phone while a shared screen shows the game. The twist: the game draws its own Arabic keyboard and scrambles it.

![Game screens](docs/screens.jpg)

## How it works

- The host opens a room, and players join from the phone browser with a room code. Nothing to install.
- Everyone gets the same question at the same moment. The fastest correct *typed* answer scores most.
- The keyboard changes between rounds (normal, shuffled rows, fully shuffled, moving), and players hold cards to attack or protect.
- 600 questions in 20 categories. Matching ignores tashkeel, hamza forms and the leading "ال".

## Tech stack

Plain JavaScript modules with no framework, Cloudflare Workers, one SQLite-backed Durable Object per room, WebSockets, Node test runner.

| Folder | Content |
|---|---|
| `src/` | Worker, room object and pure game logic |
| `public/` | Host screen, phone screen, guide, shared modules |
| `questions/` | Question bank, one JSON file per category |
| `test/`, `scripts/` | 90 tests and a bot simulation over real WebSockets |

## Run

Needs Node 22 or later.

```
npm install
npm test
npm run dev
```

Open http://localhost:8787. Phones on the same Wi-Fi can join through your computer's IP address.

Some code comments cite sections (§) of an internal design document that is not published here.

## Author

Saleh Khaled, 2026. Built with AI coding assistance.
