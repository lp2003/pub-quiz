// Game rules. Pure logic, no page code, so it can be tested on its own.
// Rounds by category, levels, no repeats across games, steals, two modes, undo.
//
// Each question goes through steps:
//   "answer" -> reveal() -> "judge" -> mark(true)  -> next question (+1 answering team)
//                                   -> mark(false) -> "steal" -> mark(true)  -> next (+1 other team)
//                                                             -> mark(false) -> next (no points)
(function (root) {
  var RANDOM = "Random";
  var MODES = { QUIZMASTER: "quizmaster", PASS: "pass" };

  function cleanName(name, fallback) {
    var n = (name || "").trim();
    return n || fallback;
  }

  function shuffle(list, rng) {
    var a = list.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  // Builds one category's queue: never-asked questions first (shuffled),
  // then previously asked ones, longest-ago first (that's the recycling).
  function queueFor(list, asked, rng) {
    var fresh = [], old = [];
    list.forEach(function (q) { (asked[q.id] ? old : fresh).push(q); });
    old.sort(function (a, b) { return asked[a.id] - asked[b.id]; });
    return { queue: shuffle(fresh, rng).concat(old), fresh: fresh.length };
  }

  // Picks the questions for every round. No question is used twice in a game, and
  // questions asked in earlier games are only reused once a category runs out.
  //   choices: one category name (or "Random") per round
  //   opts.level: "mixed" (default) | "easy" | "medium" | "hard"
  //   opts.asked: { questionId: timestamp last asked }
  // Returns { rounds: [{category, questions}], recycled: n } or { error: "message" }.
  function planRounds(bank, choices, perRound, opts) {
    opts = opts || {};
    var rng = opts.rng || Math.random;
    var asked = opts.asked || {};
    var level = opts.level && opts.level !== "mixed" ? opts.level : null;
    var levelWord = level ? level + " " : "";

    var pools = {}, freshLeft = {};
    Object.keys(bank).forEach(function (cat) {
      var list = level ? bank[cat].filter(function (q) { return q.level === level; }) : bank[cat];
      var built = queueFor(list, asked, rng);
      pools[cat] = built.queue;
      freshLeft[cat] = built.fresh;
    });

    // Chosen categories first, so Random rounds can't use up their questions.
    var needed = {};
    choices.forEach(function (c) { if (c !== RANDOM) needed[c] = (needed[c] || 0) + 1; });
    for (var cat in needed) {
      if (!pools[cat]) return { error: "Unknown category: " + cat };
      if (pools[cat].length < needed[cat] * perRound) {
        return {
          error: "There are only " + pools[cat].length + " " + levelWord + cat + " questions, not enough for " +
            (needed[cat] > 1 ? needed[cat] + " rounds" : "a round") + " of " + perRound +
            ". Choose another category" + (level ? ", another level" : "") + " or fewer questions per round.",
        };
      }
    }

    var rounds = [], used = {}, recycled = 0;
    function take(c, i) {
      var qs = pools[c].splice(0, perRound);
      var freshUsed = Math.min(freshLeft[c], qs.length);
      freshLeft[c] -= freshUsed;
      recycled += qs.length - freshUsed;
      rounds[i] = { category: c, questions: qs };
      used[c] = true;
    }
    choices.forEach(function (c, i) { if (c !== RANDOM) take(c, i); });

    for (var i = 0; i < choices.length; i++) {
      if (choices[i] !== RANDOM) continue;
      var ok = Object.keys(pools).filter(function (k) { return pools[k].length >= perRound; });
      if (!ok.length) {
        return { error: "Not enough " + levelWord + "questions left for every Random round. Choose fewer rounds or fewer questions per round." };
      }
      // Prefer, in order: a new category with enough unasked questions, any category with
      // enough unasked questions (avoiding repeats beats variety), any new category, then anything.
      var tiers = [
        ok.filter(function (k) { return !used[k] && freshLeft[k] >= perRound; }),
        ok.filter(function (k) { return freshLeft[k] >= perRound; }),
        ok.filter(function (k) { return !used[k]; }),
        ok,
      ];
      var from = tiers.filter(function (t) { return t.length; })[0];
      // If repeats can't be avoided, use the category with the most unasked questions left.
      var most = Math.max.apply(null, from.map(function (k) { return freshLeft[k]; }));
      if (most < perRound) from = from.filter(function (k) { return freshLeft[k] === most; });
      take(from[Math.floor(rng() * from.length)], i);
    }
    return { rounds: rounds, recycled: recycled };
  }

  function createGame(teamA, teamB, rounds, mode, level) {
    return {
      teams: [cleanName(teamA, "Team 1"), cleanName(teamB, "Team 2")],
      mode: mode === MODES.PASS ? MODES.PASS : MODES.QUIZMASTER,
      level: level || "mixed",
      rounds: rounds,
      roundScores: rounds.map(function () { return [0, 0]; }),
      scores: [0, 0],
      roundIndex: 0,
      qIndex: 0,
      step: "answer",    // "answer" | "judge" | "steal"
      phase: "question", // "question" | "summary" (between rounds) | "finished"
      history: [],       // snapshots for Undo, cleared when a new round starts
    };
  }

  function currentRound(g) { return g.rounds[g.roundIndex]; }
  // The team that starts alternates each round, so odd-length rounds stay fair.
  function currentTeam(g) { return (g.roundIndex + g.qIndex) % 2; }
  function stealingTeam(g) { return 1 - currentTeam(g); }
  function isFinished(g) { return g.phase === "finished"; }
  function currentQuestion(g) {
    return g.phase === "question" ? currentRound(g).questions[g.qIndex] : null;
  }
  // The team the scoreboard should highlight right now (null between rounds).
  function activeTeam(g) {
    if (g.phase !== "question") return null;
    return g.step === "steal" ? stealingTeam(g) : currentTeam(g);
  }

  function reveal(g) {
    if (g.phase === "question" && g.step === "answer") g.step = "judge";
  }

  function snapshot(g) {
    return {
      scores: g.scores.slice(),
      roundScores: g.roundScores.map(function (r) { return r.slice(); }),
      qIndex: g.qIndex, step: g.step, phase: g.phase,
    };
  }

  function award(g, team) {
    g.scores[team] += 1;
    g.roundScores[g.roundIndex][team] += 1;
  }

  function nextQuestion(g) {
    g.qIndex += 1;
    g.step = "answer";
    if (g.qIndex >= currentRound(g).questions.length) {
      g.phase = g.roundIndex === g.rounds.length - 1 ? "finished" : "summary";
    }
  }

  // Marks the answer being judged: the answering team's in "judge", the steal in "steal".
  function mark(g, correct) {
    if (g.phase !== "question" || (g.step !== "judge" && g.step !== "steal")) return;
    g.history.push(snapshot(g));
    if (g.step === "judge") {
      if (correct) { award(g, currentTeam(g)); nextQuestion(g); }
      else g.step = "steal";
    } else {
      if (correct) award(g, stealingTeam(g));
      nextQuestion(g);
    }
  }

  function canUndo(g) { return g.history.length > 0; }

  // Reverts the last mark, back to the screen where it was made.
  function undo(g) {
    var s = g.history.pop();
    if (!s) return;
    g.scores = s.scores; g.roundScores = s.roundScores;
    g.qIndex = s.qIndex; g.step = s.step; g.phase = s.phase;
  }

  function nextRound(g) {
    if (g.phase !== "summary") return;
    g.roundIndex += 1;
    g.qIndex = 0;
    g.step = "answer";
    g.phase = "question";
    g.history = [];
  }

  // Index of the leading/winning team, or null when level.
  function winner(g) {
    if (g.scores[0] === g.scores[1]) return null;
    return g.scores[0] > g.scores[1] ? 0 : 1;
  }

  // A saved game is trusted only if it has the shape this version expects.
  function isValidSaved(g) {
    return !!g && Array.isArray(g.teams) && g.teams.length === 2 &&
      Array.isArray(g.rounds) && g.rounds.length > 0 &&
      g.rounds.every(function (r) { return r && Array.isArray(r.questions) && r.questions.length > 0; }) &&
      Array.isArray(g.scores) && Array.isArray(g.roundScores) && Array.isArray(g.history) &&
      g.roundIndex >= 0 && g.roundIndex < g.rounds.length &&
      g.qIndex >= 0 && g.qIndex <= g.rounds[g.roundIndex].questions.length &&
      ["question", "summary", "finished"].indexOf(g.phase) >= 0 &&
      ["answer", "judge", "steal"].indexOf(g.step) >= 0;
  }

  var api = {
    RANDOM: RANDOM, MODES: MODES, planRounds: planRounds, createGame: createGame, isValidSaved: isValidSaved,
    currentRound: currentRound, currentTeam: currentTeam, stealingTeam: stealingTeam,
    activeTeam: activeTeam, isFinished: isFinished, currentQuestion: currentQuestion,
    reveal: reveal, mark: mark, canUndo: canUndo, undo: undo,
    nextRound: nextRound, winner: winner,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Game = api;
})(this);
