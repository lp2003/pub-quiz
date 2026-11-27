# Pub Quiz — Spec

_Source of truth. Updated whenever a requirement changes._

## Idea
A native iPhone pub quiz app for two teams or players on one phone. It has categories of open-answer questions, a live scoreboard with steals, and a question bank that refills itself, so a regular quiz night doesn't keep repeating the same questions.

## User & use
Lucas and friends, at the pub or at home, playing on one iPhone. Either a quizmaster runs the game (Quizmaster mode), or the teams pass the phone between them (Pass mode). At any moment it answers "who's winning?", and at the end it says who won.

## Done means
- **Setup:** given two team names, a mode (Quizmaster or Pass), a **level** (Mixed, Easy, Medium or Hard), a number of rounds and a category per round (or "Random"), it starts a game. Defaults: Mixed, 4 rounds × 10 questions.
- **Levels:** every question is tagged Easy, Medium or Hard. Choosing a level means only questions of that level are used, while Mixed uses all three. Each question shows its level tag during play. _Added by Lucas on 2026-11-27._
- **Turns:** questions alternate between Team A and Team B within a round, and the team whose turn it is shows clearly on screen. The team that starts alternates each round.
- **No repeats within a game:** a question is never asked twice in the same game. Setup blocks Start, with a plain message, when the choices need more questions than a category has.
- **Open answers:** the question shows first and the answer stays hidden until someone taps **Reveal**.
- **Judging, Quizmaster mode:** the host reveals the answer (only the host sees it) and marks Correct or Wrong. If it's wrong, the host gives the other team the steal and marks that too.
- **Judging, Pass mode:**
  1. The answering team says their answer out loud and passes the phone to the other team.
  2. Before revealing, the other team says their steal answer out loud if they think the first answer is wrong.
  3. They reveal the answer and mark the first team's answer.
  4. If it was wrong, the phone goes back to the first team, who judge the steal.

  _Changed 2026-11-27: in the original example the stealing team saw the answer before stealing._
- **Scoring:** a correct answer gets +1 for the answering team. If it's wrong, the other team gets one **Steal** attempt: correct is +1 for them, and wrong or no attempt scores nothing. No negative points. The scoreboard highlights the stealing team during a steal.
- **Undo:** reverts the last mark (several in a row are allowed) and goes back to the screen where it was made. It works from the round summary and the final screen, but not into a previous round once the next round has started.
- **Live scoreboard:** both scores are always visible during play. A round summary shows after each round, and a final screen names the winner (or says "Draw" when the scores are equal).
- **No repeats:** a question isn't asked again until its category has been refreshed. A question counts as asked once its answer has been revealed. When a category runs out of unasked questions at the chosen level, the questions that have gone longest without being asked are reused, and as few as possible. Random rounds go to categories that still have unasked questions first.
  - In practice, Mixed gives 10 games of 4×10 with no repeats. A single level gives only about 2 games, because each category has about 16 questions per level.
- **End game:** an "End game" button during play, which needs a second tap to confirm, abandons the current game.
- **Refresh:** when 80% or more of a category's questions at any level have been asked, the app adds 10 new questions for each depleted level. It checks when the app opens and after each game. Sources, in order:
  1. **Claude** (if an API key is saved): `claude-opus-5-5` with web search writes new questions. It gets the category's existing questions as examples of style and difficulty, checks each fact, and gives a source URL for each question.
  2. **Open Trivia DB** (free): questions that only work as multiple choice are filtered out. It has no Food & Drink category.
  3. **Reuse:** the questions that have gone longest without being asked.

  Every new question is checked for complete fields, a valid level and a sensible length, and duplicates of existing questions are dropped. A category isn't retried more often than every 30 minutes. _Claude generation added by Lucas on 2026-11-27._
- **After an answer is revealed:** the question's source link shows (if it has one), with a **Flag** button that removes the question from future games. Flagging can be undone, and Settings can restore all flagged questions.
- **Settings:** save or remove the API key, see each category's total, unasked and added questions, a **Refill** button for each category, and a log of recent refills.
- **Must handle:**
  - Closing the app mid-game: it resumes exactly where it left off.
  - Being offline: the whole game works offline, and only the refresh needs internet.
  - A category with fewer questions left than the round needs: it refreshes or recycles before the round starts.
  - An accidental mark: there's an Undo for the last scoring action.
  - Blank team names: they default to "Team 1" / "Team 2".
- **Example of a good result:** Round 2 is "Geography" in Pass mode, and the score is A 5 – B 4.
  1. Team A gets "What is the capital of Australia?", says "Sydney" and passes the phone to Team B.
  2. Team B says their steal answer, "Canberra", then taps Reveal, which shows "Canberra". They mark Team A Wrong.
  3. The phone goes back to Team A, who mark Team B's steal Correct.
  4. The scoreboard updates to A 5 – B 5, and the next question is Team B's.

## Constraints
- **Stack:** installable web app (PWA) in plain HTML/CSS/JavaScript, with no frameworks and no build step. It lives in `web/`.
  - The native Swift/Xcode build was dropped on 2026-11-27. The Mac's disk was nearly full, the simulator was very slow on 8 GB of RAM, and free signing would have meant re-installing the app every 7 days.
- **Distribution:** hosted at a free link (e.g. GitHub Pages). On the iPhone it's opened in Safari and added with Share → "Add to Home Screen", after which it runs full-screen and offline. Nothing expires.
- **Storage:** everything is stored on the phone in the browser's local storage (question bank, history of asked questions, any game in progress). No accounts and no servers of our own.
- **Game logic** is kept separate from the page code (`web/game.js`) so it can be tested on its own.
- **Built-in bank:** 8 categories × 50 questions = 400 questions, written for open answers (no "which of these…" phrasing).
  - Categories: General Knowledge, Geography, History, Science, Sport, Music, Film & TV, Food & Drink.
- **Refresh sources:** the Claude API, then Open Trivia DB.
  - **Claude:** called straight from the phone using the official Anthropic JavaScript library (`@anthropic-ai/sdk` 1.8.0, loaded from jsDelivr only when a refill runs).
  - **API key:** Lucas's own Anthropic API key, entered in Settings and stored only on the phone, never in the code. He should set a monthly spend limit in the Anthropic Console.
  - **Request settings:** effort `high`, server-side fallback switched on (`fallbacks: "default"`), at most 10 web searches per refill.
  - **Cost:** a few pence per refill. API pricing is $4 / $20 per million input/output tokens, plus a small charge per web search.

## v1 scope
**In:** two teams, both modes, rounds by category, levels (Easy/Medium/Hard/Mixed), open answers, scoring with steals, live scoreboard, round summaries and a final result, Undo, End game, resuming a game, the built-in bank, and fetch-else-recycle refresh.

**Out (later):** 3+ teams, a timer per question, adding your own questions in the app, difficulty-based points, picture and music rounds, game history and stats, sharing results, and a native App Store version.

## Context attached
None yet. Lucas will give feedback on layout and questions after the first build has been tested.

## Unknowns
**Ask Lucas about:** feedback on layout and questions after testing on his iPhone; creating an Anthropic API key and spend limit (needed before Claude refills can be tested for real).
**Decide myself:** visual design, the exact refresh threshold, how the API is filtered and mapped to categories, and the round-summary layout.

## Assumptions
- Defaults of 4 rounds × 10 questions. Rounds can be set from 1 to 8, and questions per round to 5, 8 or 10.
- "Random" rounds prefer a category not already used in the game.
- There's no separate summary after the last round. The final screen shows a round-by-round table instead.
- "New Game" keeps the team names and round choices from the last game.
- Questions alternate between teams, and each wrong answer allows one steal.
- Refresh starts at 80% of a category used.
- 50 built-in questions per category, split about 17 easy, 17 medium and 16 hard. Questions are written with UK pub-quiz flavour (e.g. 50p coin, Monopoly's Mayfair, Only Fools and Horses).
- The level applies to the whole game, not to each round.
- A question's id comes from its category and wording, so rewording a question makes it count as never asked.
- Open Trivia DB as the online source. Its questions are mostly written as multiple choice, so the filtering will drop a fair share of them.
- Look: dark "pub" theme (deep green, cream text, brass accents), built portrait-first for iPhone.
- Hosting on GitHub Pages in a public repo, approved by Lucas on 2026-11-27. Commits use his GitHub noreply address, not his personal email.

## Build plan
1. **Thinnest working game:** Quizmaster mode with one category of 20 hard-coded questions, Reveal, Correct/Wrong, and a scoreboard for two teams. _Built as a web app, 2026-11-27._
2. **Rounds and categories:** game setup (team names, number of rounds, a category per round), round summaries and a winner screen. _Built 2026-11-27. A starter bank was added (10 questions per category, 20 for General Knowledge) so rounds have categories to choose from._
3. **Steals and Pass mode:** the steal flow, the "pass to judge" screens and Undo. _Built 2026-11-27._
4. **Full bank and no repeats:** 400 written questions, tracking of asked questions, and resuming a game. _Built 2026-11-27, plus levels, End game, and recycling (reusing the oldest questions), which was brought forward from stage 5._
5. **Refresh:** when a category reaches 80% asked, Claude writes new questions (with Open Trivia DB as a fallback), plus source links, Flag, and Settings. _Built 2026-11-27._
   - **Tested:** the Claude path against fake API responses (continuing a long web-search turn, asking Claude once more when it finishes without saving, a bad key, a refusal), plus real Open Trivia DB refills.
   - **Not yet tested:** a real Claude call, which needs Lucas's API key.
6. **Install on iPhone:** offline support (service worker + manifest), Home Screen icon, hosting at a free link, and a layout pass. _Built 2026-11-27._
   - **Live at:** https://lp2003.github.io/pub-quiz/ (public repo `lp2003/pub-quiz`, served by GitHub Pages from the `gh-pages` branch, which holds only the `web/` folder).
   - **Offline:** after one online visit, the phone keeps a copy of the app and opens it with no signal. Tested by stopping the server and reloading. Only refills need the internet.
   - **Layout pass:** fixed long team names making the page wider than the screen, and shrank the question text on short phones (iPhone SE).

## Publishing an update
1. Change `VERSION` in `web/sw.js` (e.g. `pubquiz-v2`). Otherwise phones keep using the copy they already have.
2. Commit, then push `main` and republish the app folder:
   ```
   git push origin main
   git subtree split --prefix web -b gh-pages && git push origin gh-pages
   ```
   If `gh-pages` already exists locally, delete it first with `git branch -D gh-pages`. Git on this Mac signs in through the GitHub CLI: add `-c credential.helper='!gh auth git-credential'` to each push, or run `gh auth setup-git` once.
3. Phones pick up the new version in the background and use it from the next time the app is opened.
