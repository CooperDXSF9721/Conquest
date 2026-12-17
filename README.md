# ⚔️ Conquest: Age of Ideologies

A real-time territory conquest game for the browser. Lead a nation, pick an ideology
(**Communism**, **Capitalism** or **Empire**), and take over the world, alone against AI
rivals or in **real-time co-op** with friends.

No build step, no dependencies: plain HTML, CSS and JavaScript modules.

## Features

* **Procedural world**: every game generates new continents, islands and sea lanes from a seed.
* **Real-time armies**: drag from your regions to send troops; they march along roads and sea lanes and fight on arrival.
* **Three governments that play differently**
  * ☭ **Communism**: +35% troops, −30% gold. Five-Year Plan, Mass Mobilization, Revolutionary Propaganda (flips weak regions), Party Purge.
  * $ **Capitalism**: +80% gold. Hire Mercenaries, Buy Region outright, Stimulus Package, Trade Deals. Elections every 3 minutes.
  * ♛ **Empire**: +25% attack, +30% speed, fortress capital. Conscription, Grand March, Royal Guard, Provincial Tax, Demand Tribute. Overextension hurts stability.
  * Switch government mid-game with a revolution (costs gold and stability).
* **Stability**: drives production. Low stability causes uprisings; capitalist elections reward or punish it.
* **Diplomacy**: offer peace or alliances to AI nations, or betray them. AIs make deals and break them.
* **Region upgrades**: fortify borders, develop cities.
* **World events**: harvests, plagues, gold rushes, strikes, patriotic waves.
* **AI rivals** with three difficulty levels.
* **Co-op multiplayer** (real time)
  * **Share one nation**: split the government into roles. 👑 Head of State (diplomacy, state powers, armies), 🎖️ General (armies, military powers), 💰 Minister of Economy (treasury, upgrades, economic powers). Unfilled roles fall to the leader.
  * **Allied nations**: each friend leads their own country, permanently allied, and you win together.
  * **Versus** mode if you'd rather fight each other.
  * Team chat, map pings (`G`), invite links, rejoin after a refresh.
  * Works **online via Firebase** or **across tabs on one device** with zero setup.

## Play locally

ES modules need a web server (opening `index.html` from disk won't work):

```bash
npm start            # runs: npx serve .
# or
python3 -m http.server 8080
```

Open the printed address. To try co-op without Firebase, choose **Co-op on this device**,
create a room, then open the same address in a second tab and join with the code.

## Put it online (GitHub Pages)

Repo **Settings → Pages → Deploy from a branch → `main` / root**. The game appears at
`https://<github-name>.github.io/Conquest/`.

## Online co-op setup

Online play uses a free Firebase Realtime Database as a relay. Step-by-step guide:
**[docs/FIREBASE_SETUP.md](docs/FIREBASE_SETUP.md)**. Paste your config into
[`js/firebase-config.js`](js/firebase-config.js) and you're done.

## Controls

| Action | Input |
| --- | --- |
| Send troops | Drag from your region to a target, or click to select then click a target |
| Add to selection | Shift-click |
| Troops per order | `1` `2` `3` `4` = 25 / 50 / 75 / 100% |
| Select all your regions | `A` |
| Clear / cancel | `Esc` or right-click |
| Pan | Drag the sea, right-drag, or arrow keys |
| Zoom | Mouse wheel, `+` / `-` |
| Jump to capital | `F` |
| Ping for teammates | `G` |
| Team chat | `Enter` |
| Pause (single player) | `P` |

**Win** by controlling 70% of the world with your team, or by eliminating every rival.

## Code layout

```
index.html              screens, HUD and modals
css/style.css           styling
js/main.js              menus, lobby, game loop, input, HUD
js/game.js              authoritative simulation and commands
js/governments.js       ideologies, abilities, roles
js/ai.js                computer nations
js/map.js               procedural Voronoi world generator
js/render.js            canvas renderer
js/net.js               co-op transports (Firebase, BroadcastChannel tabs)
js/firebase-config.js   your Firebase project settings
database.rules.json     Firebase security rules
```

The host's browser runs the simulation (`step()` at 10 ticks/s) and streams compact
snapshots about four times a second; other players send commands. Single player uses the
same code path without a network.
