THE 2 OF US (formerly Happy Family) – WEBAPP PLAYTEST v0.3 (2-4 players, humans and bots)

Open index.html in your browser (double click). Keep these files together in the same folder:
index.html, simulatore.html, verifica.html, logic-describe.js, style.css, theme.css, net.js, net.css, peerjs.min.js, i18n.js, i18n-en.js,
ui.js, engine.js, bot.js, bot-weights.js, sim-core.js, card-logic.js, board-data.js, effects-data.js, card-images.js
and the icons/, cards/ and fonts/ folders.

LANGUAGE
- On the home screen (and at the top of the Cards and Simulator pages) choose IT or EN. The choice is saved in the browser.
- In an online game everyone sees the game in their own language.

HOME SCREEN
- Continue game (if one is saved), New game, Import game, Cards, Simulator, High scores.
  During a game the "Menu" button at the top brings you back here (the game stays saved).
- High scores: at the end of a game every human player is recorded with points, family, board, children, animals,
  closing round and points by category. Filter by number of players, CSV export, "Clear" to reset.
  The data stays in the browser of the computer you play on.

NEW GAME
- Game type: Standard, or Introductory (everyone has the symmetric board S and The Heirs family, plus 2 random children). Also available for online games
  and in the Simulator. The Heirs never appears in a standard game.
- For each seat choose Human or Bot. Humans take turns on the same screen.
- After your action the turn does not pass on its own: "End turn" confirms, "Undo turn" takes you back to the start of the turn
  (also against bots, who wait for your confirmation). "Undo" at the top goes back one step at a time.
- The "Bot speed" button at the top changes how fast bots move (Slow, Normal, Fast, Instant).
- During your turn the box at the bottom shows the latest moves of the others; the full history is in the Log.

ONLINE GAME (players in different places)
- Everyone must have the same game folder (same version). If you publish it on a website (e.g. GitHub Pages),
  everyone simply opens the link and always has the same version. An internet connection is needed; no sign-up.
- The host: "Host a game", types their name, chooses the number of players and, for each seat, Online friend or Bot,
  then "Open the game" and sends the 5-letter code to the others. When everyone is connected: "Start the game".
- The others: "Join a game", type the code and their name, "Join".
- The game runs on the host's computer (bots too): it must stay open for the whole game.
- At the start everyone chooses Family and 4 cards at the same time; then the pairs of children in turn, then the families' starting effects.
- Everyone only sees their own hand. There is no Edit in online games.
- After your action the turn does not pass on its own: press "End turn". Until then "Undo turn" takes you back to the start
  of the turn, even in the middle of your choices. You cannot undo if during the turn you saw something hidden
  (a draw from the deck, a newly revealed park, a random outcome). "Pass" ends your round immediately.
- If a guest loses the connection the game waits: they rejoin with "Join a game", same code and same name.
  If the host closes or reloads the page: "Reopen the online game" on the home screen; the others rejoin automatically.
- The connection is direct between browsers (WebRTC). The free PeerJS service only helps the browsers find each other.
  On some very closed networks (offices, schools), and sometimes between two computers on the same home network,
  the connection may fail: in that case one of the two can use a phone hotspot.

HOW TO PLAY
- Your turn: click one of your workers in the panel on the right (or press 1 / 2).
  Each action space shows what you get now; with the +1 / +2 joker buttons you immediately see the next level.
  Then click the action space (or "Take 2 coins"). Esc cancels the selection.
- With no worker selected, hover a space (or click it) to see all the levels of the action,
  with each worker's row highlighted.
- Hobby: click the highlighted square on the Hobby track (it shows the cost).
- Other choices appear in a box at the top; "Look at the table" minimises it.
- Hover a card to enlarge it and read its effect.
- Placing a room: click a square, click again to rotate, ← → arrows to scroll, Enter to confirm.

TOOLS
- Undo goes back one step (same-screen games). Edit changes the shown player's resources and cards by hand.
- Log opens the history. The game saves itself in the browser; Export saves it to a file, Import (in the menu) reopens it.

CARD CHECK ("Cards" in the menu, or verifica.html)
- Every card (Professions, Rooms, Dreams, Parks, Families, Children) with image, transcribed text and
  "what the engine does". Mark Right/Wrong and write what is wrong; it is saved automatically in the browser.
- "Download reports" creates a .md file with the wrong cards.

END OF GAME
- Ranking, bars showing where the points come from, table by category, score over time round by round
  and the list of milestones (who, when, from where).

BOTS
- The bot plays with the full rules. For each choice it simulates every option with the game engine until the end
  of the turn (reshuffling future cards, so it does not cheat) and picks the state it rates best against the opponents.
- The evaluation uses weights (value of coins, income, cards in hand, icons, trees, etc.) that can be trained.

SIMULATOR (simulatore.html)
- Bot games: choose how many games and how many players. You get average rounds, points by category,
  wins by family and a card table (frequency, win %, average points), downloadable as CSV.
- Training: the challenger (slightly varied champion weights) plays against the champion; if it clearly wins it replaces it.
  "Use in game" activates the champion weights for the webapp bots. "Download bot-weights.js" makes them permanent:
  replace the bot-weights.js file in the folder.
- Optional, with Node.js installed: node bot-sim.js 50 2   (50 games with 2 players)   ·   node train.js 30 6   (30 training steps)

Note: card names, action names and family names are the original English names printed on the cards.
