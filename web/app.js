// Screens: setup -> question (answer / judge / steal) -> round summary -> ... -> final result.
(function () {
  var app = document.getElementById("app");
  var MIN_ROUNDS = 1, MAX_ROUNDS = 8, PER_ROUND_OPTIONS = [5, 8, 10];
  var MODE_OPTIONS = [[Game.MODES.QUIZMASTER, "Quizmaster"], [Game.MODES.PASS, "Pass the phone"]];
  var LEVEL_OPTIONS = [["mixed", "Mixed"], ["easy", "Easy"], ["medium", "Medium"], ["hard", "Hard"]];
  var LEVEL_NAMES = { easy: "Easy", medium: "Medium", hard: "Hard" };

  // ---------- Saved on the phone (works without it, e.g. in private browsing) ----------
  var KEYS = {
    setup: "pubquiz.setup.v1", game: "pubquiz.game.v1", asked: "pubquiz.asked.v1",
    extra: "pubquiz.extra.v1",       // questions added by refills
    removed: "pubquiz.removed.v1",   // flagged questions: id -> true
    apiKey: "pubquiz.apikey.v1",     // Claude API key, only ever stored on this device
    refresh: "pubquiz.refresh.v1",   // refill log + last attempt per category
  };
  var store = {
    get: function (key) {
      try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : null; } catch (e) { return null; }
    },
    set: function (key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage full or blocked */ }
    },
    remove: function (key) {
      try { localStorage.removeItem(key); } catch (e) { /* ignore */ }
    },
  };

  var defaults = {
    teamA: "", teamB: "",
    mode: Game.MODES.QUIZMASTER,
    level: "mixed",
    perRound: 10,
    choices: [Game.RANDOM, Game.RANDOM, Game.RANDOM, Game.RANDOM],
  };
  var setup = loadSetup();
  var asked = store.get(KEYS.asked) || {}; // question id -> when it was last asked

  // ---------- Question bank: built-in + refilled, minus flagged ----------
  var BUILT_IN = {};
  CATEGORIES.forEach(function (c) { BUILT_IN[c] = QUESTION_BANK[c].slice(); });
  var extra = (store.get(KEYS.extra) || []).filter(function (q) {
    return q && q.id && CATEGORIES.indexOf(q.category) >= 0 && LEVEL_NAMES[q.level] && q.text && q.answer;
  });
  var removed = store.get(KEYS.removed) || {};

  function rebuildBank() {
    CATEGORIES.forEach(function (c) {
      QUESTION_BANK[c] = BUILT_IN[c]
        .concat(extra.filter(function (q) { return q.category === c; }))
        .filter(function (q) { return !removed[q.id]; });
    });
  }
  rebuildBank();

  // ---------- Refilling ----------
  var RETRY_AFTER = 30 * 60 * 1000; // don't retry a category more often than every 30 minutes
  var refreshState = store.get(KEYS.refresh) || {};
  if (!Array.isArray(refreshState.log)) refreshState.log = [];
  if (!refreshState.lastTry || typeof refreshState.lastTry !== "object") refreshState.lastTry = {};
  var refilling = null; // category being refilled right now

  function logRefill(entry) {
    refreshState.log.unshift(entry);
    refreshState.log = refreshState.log.slice(0, 15);
    store.set(KEYS.refresh, refreshState);
  }

  function refillCategory(cat, levels) {
    var existing = QUESTION_BANK[cat];
    var apiKey = store.get(KEYS.apiKey);
    var claudeNote = "";
    refilling = cat;
    refreshState.lastTry[cat] = Date.now();
    store.set(KEYS.refresh, refreshState);
    if (view === "settings") render();

    var viaClaude = apiKey
      ? Refresh.generateWithClaude(apiKey, cat, levels, existing).then(function (r) {
          if (!r.questions.length) { var e = new Error("Claude returned no usable questions."); e.kind = "empty"; throw e; }
          return { source: "Claude", questions: r.questions };
        })
      : Promise.reject({ kind: "nokey" });

    return viaClaude.catch(function (e) {
      if (e.kind !== "nokey") claudeNote = "Claude: " + e.message + " ";
      return Refresh.fetchOpenTdb(cat, levels, existing).then(function (r) {
        return { source: "Open Trivia DB", questions: r.questions };
      });
    }).then(function (res) {
      var stamp = Date.now();
      res.questions.forEach(function (q, i) { q.id = "g" + stamp.toString(36) + "-" + i; q.added = stamp; });
      extra = extra.concat(res.questions);
      store.set(KEYS.extra, extra);
      rebuildBank();
      logRefill({ at: stamp, category: cat, ok: true, count: res.questions.length, source: res.source, note: claudeNote });
    }, function (e) {
      logRefill({ at: Date.now(), category: cat, ok: false, message: claudeNote + (e && e.message ? e.message : "Failed.") });
    }).then(function () {
      refilling = null;
      if (view === "settings" && !game) render();
    });
  }

  // Refill the first category that has a level at least 80% asked (one at a time, in the background).
  function maybeRefill() {
    if (refilling || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
    var now = Date.now();
    var todo = Refresh.needs(QUESTION_BANK, asked).filter(function (n) {
      return !(refreshState.lastTry[n.category] > now - RETRY_AFTER);
    });
    if (todo.length) refillCategory(todo[0].category, todo[0].levels).then(maybeRefill);
  }

  // "Refill now" in Settings: the category's most-used level.
  function refillNow(cat) {
    if (refilling) return;
    var best = null, bestShare = -1;
    ["easy", "medium", "hard"].forEach(function (level) {
      var qs = QUESTION_BANK[cat].filter(function (q) { return q.level === level; });
      var share = qs.length ? qs.filter(function (q) { return asked[q.id]; }).length / qs.length : 1;
      if (share > bestShare) { best = level; bestShare = share; }
    });
    refillCategory(cat, [best]);
  }

  var view = "setup"; // "setup" | "settings" (only when no game is in progress)
  var keySaved = false;
  var saved = store.get(KEYS.game);
  var game = saved && Game.isValidSaved(saved.game) ? saved.game : null;
  var handedOver = !!(game && saved.handedOver); // Pass mode: phone passed to the judging team, answer still hidden
  var quitArmed = false; // "End game" needs a second tap

  function loadSetup() {
    var s = store.get(KEYS.setup) || {};
    var categoriesOk = Array.isArray(s.choices) && s.choices.length >= MIN_ROUNDS && s.choices.length <= MAX_ROUNDS &&
      s.choices.every(function (c) { return c === Game.RANDOM || CATEGORIES.indexOf(c) >= 0; });
    return {
      teamA: typeof s.teamA === "string" ? s.teamA : defaults.teamA,
      teamB: typeof s.teamB === "string" ? s.teamB : defaults.teamB,
      mode: s.mode === Game.MODES.PASS ? Game.MODES.PASS : defaults.mode,
      level: LEVEL_OPTIONS.some(function (o) { return o[0] === s.level; }) ? s.level : defaults.level,
      perRound: PER_ROUND_OPTIONS.indexOf(s.perRound) >= 0 ? s.perRound : defaults.perRound,
      choices: categoriesOk ? s.choices.slice() : defaults.choices.slice(),
    };
  }

  function saveAll() {
    store.set(KEYS.setup, setup);
    if (game) store.set(KEYS.game, { game: game, handedOver: handedOver });
    else store.remove(KEYS.game);
  }

  function markAsked(q) {
    asked[q.id] = Date.now();
    store.set(KEYS.asked, asked);
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function segmented(act, options, current) {
    return '<div class="segmented">' + options.map(function (o) {
      var on = o[0] === current;
      return '<button type="button" data-act="' + act + '" data-val="' + o[0] + '"' +
        (on ? ' class="on" aria-pressed="true"' : ' aria-pressed="false"') + ">" + o[1] + "</button>";
    }).join("") + "</div>";
  }

  // ---------- Setup ----------

  function renderSetup() {
    var n = setup.choices.length;
    var options = [Game.RANDOM].concat(CATEGORIES);

    var roundRows = setup.choices.map(function (choice, i) {
      return '<label class="round-row"><span>Round ' + (i + 1) + "</span>" +
        '<select data-round="' + i + '">' +
        options.map(function (o) {
          return "<option" + (o === choice ? " selected" : "") + ">" + esc(o) + "</option>";
        }).join("") +
        "</select></label>";
    }).join("");

    var modeHint = setup.mode === Game.MODES.PASS
      ? "Teams pass the phone. The other team reveals the answer and judges."
      : "One person holds the phone, reads the questions and marks answers.";

    app.innerHTML =
      '<main class="setup">' +
        '<div class="top-right"><button class="pill" data-act="settings">⚙ Settings</button></div>' +
        "<h1>Pub Quiz</h1>" +
        '<form id="setup-form">' +
          '<div class="field"><span class="label">Teams</span>' +
            '<input id="team-a" placeholder="Team 1" maxlength="24" autocomplete="off" value="' + esc(setup.teamA) + '">' +
            '<input id="team-b" placeholder="Team 2" maxlength="24" autocomplete="off" value="' + esc(setup.teamB) + '">' +
          "</div>" +
          '<div class="field"><span class="label">Mode</span>' +
            segmented("mode", MODE_OPTIONS, setup.mode).replace('class="segmented"', 'class="segmented wide"') +
            '<p class="hint">' + modeHint + "</p>" +
          "</div>" +
          '<div class="field"><span class="label">Level</span>' +
            segmented("level", LEVEL_OPTIONS, setup.level).replace('class="segmented"', 'class="segmented wide"') +
          "</div>" +
          '<div class="field inline"><span class="label">Rounds</span>' +
            '<div class="stepper">' +
              '<button type="button" data-act="rounds-dec" aria-label="Fewer rounds"' + (n <= MIN_ROUNDS ? " disabled" : "") + ">−</button>" +
              "<span>" + n + "</span>" +
              '<button type="button" data-act="rounds-inc" aria-label="More rounds"' + (n >= MAX_ROUNDS ? " disabled" : "") + ">+</button>" +
            "</div></div>" +
          '<div class="field inline"><span class="label">Questions per round</span>' +
            segmented("per", PER_ROUND_OPTIONS.map(function (v) { return [v, v]; }), setup.perRound) + "</div>" +
          '<div class="field"><span class="label">Categories</span>' + roundRows + "</div>" +
          '<p id="setup-error" class="error" hidden></p>' +
          '<button type="submit" class="btn primary" id="start-btn">Start Quiz</button>' +
        "</form>" +
      "</main>";

    var plan = Game.planRounds(QUESTION_BANK, setup.choices, setup.perRound, { level: setup.level, asked: asked });
    var err = document.getElementById("setup-error");
    err.textContent = plan.error || "";
    err.hidden = !plan.error;
    document.getElementById("start-btn").disabled = !!plan.error;
  }

  function startGame() {
    var plan = Game.planRounds(QUESTION_BANK, setup.choices, setup.perRound, { level: setup.level, asked: asked });
    if (plan.error) return;
    game = Game.createGame(setup.teamA, setup.teamB, plan.rounds, setup.mode, setup.level);
    handedOver = false;
    window.scrollTo(0, 0);
    render();
  }

  // ---------- In game ----------

  function scoreboard() {
    var active = Game.activeTeam(game);
    return '<div class="scoreboard">' + [0, 1].map(function (i) {
      return '<div class="team' + (i === active ? " active" : "") + '">' +
        '<div class="team-name">' + esc(game.teams[i]) + "</div>" +
        '<div class="team-score">' + game.scores[i] + "</div></div>";
    }).join("") + "</div>";
  }

  function barButtons() {
    var undo = Game.canUndo(game)
      ? '<button class="pill" data-act="undo" aria-label="Undo last mark">↶ Undo</button>'
      : "";
    var quit = '<button class="pill' + (quitArmed ? " armed" : "") + '" data-act="quit">' +
      (quitArmed ? "Tap again to end" : "End game") + "</button>";
    return '<div class="pills">' + undo + quit + "</div>";
  }

  function roundLabel(i) {
    return "Round " + (i + 1) + " of " + game.rounds.length + " · " + esc(game.rounds[i].category);
  }

  function markButtons() {
    return '<div class="row">' +
      '<button class="btn wrong" data-act="wrong">✕ Wrong</button>' +
      '<button class="btn right" data-act="right">✓ Correct</button>' +
      "</div>";
  }

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ""); } catch (e) { return ""; }
  }

  // Shown once the answer is revealed: where the fact came from, and a way to bin a bad question.
  function questionTools(q) {
    var host = q.source ? hostOf(q.source) : "";
    var source = host
      ? '<a class="source" href="' + esc(q.source) + '" target="_blank" rel="noopener noreferrer">Source: ' + esc(host) + " ↗</a>"
      : "";
    var flagged = !!removed[q.id];
    var flag = '<button class="flag' + (flagged ? " on" : "") + '" data-act="flag">' +
      (flagged ? "⚑ Flagged — won’t be asked again (undo)" : "⚐ Flag bad question") + "</button>";
    return '<div class="q-tools">' + source + flag + "</div>";
  }

  // What sits under the question: depends on the step and the mode.
  function questionControls(q) {
    var pass = game.mode === Game.MODES.PASS;
    var A = esc(game.teams[Game.currentTeam(game)]);
    var B = esc(game.teams[Game.stealingTeam(game)]);
    var answer = '<div class="answer"><span class="label">Answer</span>' + esc(q.answer) + "</div>" + questionTools(q);

    if (game.step === "answer") {
      if (!pass) return '<button class="btn primary" data-act="reveal">Reveal Answer</button>';
      if (!handedOver) {
        return '<p class="prompt">' + A + ": say your answer out loud, then pass the phone to " + B + ".</p>" +
          '<button class="btn primary" data-act="handover">Pass to ' + B + " →</button>";
      }
      return '<div class="handoff"><span class="phone">📱</span>' +
          "<strong>" + B + ", you’re judging</strong>" +
          "<p>Think " + A + " got it wrong? Say your steal answer out loud <em>now</em>, before you reveal.</p></div>" +
        '<button class="btn primary" data-act="reveal">Reveal Answer</button>';
    }

    if (game.step === "judge") {
      var who = pass ? B + ": was " + A + "’s answer right?" : "Was " + A + "’s answer right?";
      return answer + '<p class="prompt">' + who + "</p>" + markButtons();
    }

    // Steal: in Pass mode the answering team now judges the steal.
    var banner = pass
      ? '<div class="steal-banner">📱 Pass back to ' + A + "</div>" +
        '<p class="prompt">' + A + ": was " + B + "’s steal answer right?</p>"
      : '<div class="steal-banner">Steal! ' + B + ", can you answer?</div>" +
        '<p class="hint center">No answer counts as wrong.</p>';
    return answer + banner + markButtons();
  }

  function renderQuestion() {
    var q = Game.currentQuestion(game);
    var round = Game.currentRound(game);
    app.innerHTML =
      '<main class="game">' + scoreboard() +
        '<div class="bar"><span class="round-tag">' + roundLabel(game.roundIndex) + "</span>" + barButtons() + "</div>" +
        '<p class="meta">Question ' + (game.qIndex + 1) + " of " + round.questions.length +
          " · <strong>" + esc(game.teams[Game.currentTeam(game)]) + "’s turn</strong></p>" +
        '<div class="question">' +
          (q.level ? '<span class="level level-' + q.level + '">' + LEVEL_NAMES[q.level] + "</span>" : "") +
          "<span>" + esc(q.text) + "</span></div>" +
        '<div class="controls">' + questionControls(q) + "</div>" +
      "</main>";
  }

  function leaderLine() {
    var w = Game.winner(game);
    if (w === null) return "All square";
    var lead = Math.abs(game.scores[0] - game.scores[1]);
    return esc(game.teams[w]) + " lead by " + lead + (lead === 1 ? " point" : " points");
  }

  function bottomUndo() {
    return Game.canUndo(game)
      ? '<button class="btn ghost" data-act="undo">↶ Undo last mark</button>'
      : "";
  }

  function renderSummary() {
    var r = game.roundIndex, rs = game.roundScores[r], next = r + 1;
    app.innerHTML =
      '<main class="game">' + scoreboard() +
        '<div class="result">' +
          '<p class="eyebrow">Round ' + (r + 1) + " of " + game.rounds.length + " complete</p>" +
          "<h2>" + esc(game.rounds[r].category) + "</h2>" +
          '<div class="round-result">' +
            '<div><span class="team-name">' + esc(game.teams[0]) + '</span><span class="plus">+' + rs[0] + "</span></div>" +
            '<div><span class="team-name">' + esc(game.teams[1]) + '</span><span class="plus">+' + rs[1] + "</span></div>" +
          "</div>" +
          '<p class="sub">' + leaderLine() + "</p>" +
        "</div>" +
        '<div class="controls">' +
          '<p class="next-up">Next: ' + roundLabel(next) + "</p>" +
          '<button class="btn primary" data-act="next">Start Round ' + (next + 1) + "</button>" +
          bottomUndo() +
        "</div>" +
      "</main>";
  }

  function renderResult() {
    var w = Game.winner(game);
    var rows = game.rounds.map(function (round, i) {
      var rs = game.roundScores[i];
      return "<tr><td>" + (i + 1) + "</td><td>" + esc(round.category) + "</td>" +
        '<td class="num">' + rs[0] + '</td><td class="num">' + rs[1] + "</td></tr>";
    }).join("");

    app.innerHTML =
      '<main class="game">' + scoreboard() +
        '<div class="result">' +
          '<div class="trophy">' + (w === null ? "🤝" : "🏆") + "</div>" +
          "<h2>" + (w === null ? "It’s a draw!" : esc(game.teams[w]) + " wins!") + "</h2>" +
          '<p class="sub">' + game.scores[0] + " – " + game.scores[1] + "</p>" +
          '<table class="rounds-table"><thead><tr><th>#</th><th>Category</th>' +
            '<th class="num">' + esc(game.teams[0]) + '</th><th class="num">' + esc(game.teams[1]) + "</th></tr></thead>" +
            "<tbody>" + rows + "</tbody></table>" +
        "</div>" +
        '<div class="controls"><button class="btn primary" data-act="new">New Game</button>' + bottomUndo() + "</div>" +
      "</main>";
  }

  // ---------- Settings ----------

  function when(ts) {
    var d = new Date(ts);
    return d.toLocaleDateString(undefined, { day: "numeric", month: "short" }) + " " +
      d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  }

  function renderSettings() {
    var apiKey = store.get(KEYS.apiKey);
    var keyStatus = apiKey
      ? '<p class="ok">✓ Key saved on this phone (ends …' + esc(apiKey.slice(-4)) + ")</p>"
      : '<p class="hint">No key saved: refills use Open Trivia DB (no Food &amp; Drink), then reuse old questions.</p>';

    var rows = CATEGORIES.map(function (c) {
      var qs = QUESTION_BANK[c];
      var unasked = qs.filter(function (q) { return !asked[q.id]; }).length;
      var added = qs.filter(function (q) { return q.origin; }).length;
      var busy = refilling === c;
      return "<tr><td>" + esc(c) + '</td><td class="num">' + qs.length + '</td><td class="num">' + unasked +
        '</td><td class="num">' + added + "</td>" +
        '<td class="num"><button class="pill small" data-act="refill" data-val="' + esc(c) + '"' +
        (refilling ? " disabled" : "") + ">" + (busy ? "Refilling…" : "Refill") + "</button></td></tr>";
    }).join("");

    var log = refreshState.log.length
      ? refreshState.log.map(function (e) {
          return '<li class="' + (e.ok ? "ok" : "bad") + '"><span class="when">' + when(e.at) + "</span> " + esc(e.category) + ": " +
            (e.ok ? "+" + e.count + " from " + esc(e.source) + (e.note ? ' <span class="hint">(' + esc(e.note.trim()) + ")</span>" : "")
                  : esc(e.message)) + "</li>";
        }).join("")
      : '<li class="hint">Nothing yet. Refills happen automatically when a category’s level is 80% asked.</li>';

    var flaggedCount = Object.keys(removed).length;

    app.innerHTML =
      '<main class="setup settings">' +
        '<div class="settings-head"><button class="pill" data-act="back">← Back</button><h2>Settings</h2></div>' +

        '<section class="field"><span class="label">Claude API key</span>' +
          keyStatus +
          '<form id="key-form" class="key-row">' +
            '<input id="api-key" type="password" placeholder="sk-ant-…" autocomplete="off" autocapitalize="off" spellcheck="false">' +
            '<button type="submit" class="pill">Save</button>' +
          "</form>" +
          (apiKey ? '<button class="btn ghost" data-act="remove-key">Remove key</button>' : "") +
          '<p class="hint">Lets Claude (' + esc(Refresh.MODEL) + ") write new questions, fact-checked with web search. " +
          "Create a key at console.anthropic.com → API keys, and set a monthly spend limit there. " +
          "Each refill costs a few pence. The key is stored only on this phone.</p>" +
        "</section>" +

        '<section class="field"><span class="label">Question bank</span>' +
          '<div class="table-wrap"><table class="bank-table"><thead><tr><th>Category</th><th class="num">Total</th>' +
          '<th class="num">Left</th><th class="num">Added</th><th class="num"></th></tr></thead><tbody>' + rows + "</tbody></table></div>" +
          (refilling ? '<p class="hint">Refilling ' + esc(refilling) + "… this can take a minute or two.</p>" : "") +
        "</section>" +

        '<section class="field"><span class="label">Recent refills</span><ul class="log">' + log + "</ul></section>" +

        (flaggedCount
          ? '<section class="field"><span class="label">Flagged questions</span>' +
            '<p class="hint">' + flaggedCount + " question" + (flaggedCount === 1 ? " is" : "s are") + " flagged and won’t be asked.</p>" +
            '<button class="btn ghost" data-act="unflag-all">Restore flagged questions</button></section>'
          : "") +
      "</main>";

    if (keySaved) {
      keySaved = false;
      var el = document.getElementById("api-key");
      el.placeholder = "Saved ✓";
    }
  }

  function render() {
    if (!game && view === "settings") renderSettings();
    else if (!game) renderSetup();
    else if (game.phase === "finished") renderResult();
    else if (game.phase === "summary") renderSummary();
    else renderQuestion();
    saveAll(); // after every change, so closing the app never loses the game
  }

  // ---------- Events ----------

  app.addEventListener("click", function (e) {
    var btn = e.target.closest("[data-act]");
    if (!btn || btn.disabled) return;
    var act = btn.getAttribute("data-act");
    var val = btn.getAttribute("data-val");

    if (!game) {
      if (act === "settings") { view = "settings"; window.scrollTo(0, 0); render(); return; }
      if (act === "back") { view = "setup"; window.scrollTo(0, 0); render(); return; }
      if (act === "refill") { refillNow(val); return; }
      if (act === "remove-key") { store.remove(KEYS.apiKey); render(); return; }
      if (act === "unflag-all") { removed = {}; store.set(KEYS.removed, removed); rebuildBank(); render(); return; }
      if (act === "rounds-inc" && setup.choices.length < MAX_ROUNDS) setup.choices.push(Game.RANDOM);
      else if (act === "rounds-dec" && setup.choices.length > MIN_ROUNDS) setup.choices.pop();
      else if (act === "per") setup.perRound = Number(val);
      else if (act === "mode") setup.mode = val;
      else if (act === "level") setup.level = val;
      else return;
      var y = window.scrollY; render(); window.scrollTo(0, y);
      return;
    }

    if (act === "quit" && !quitArmed) {
      quitArmed = true;
      setTimeout(function () { if (quitArmed) { quitArmed = false; render(); } }, 3000);
      render();
      return;
    }
    quitArmed = false;

    var before = game.qIndex + ":" + game.phase;
    if (act === "handover") handedOver = true;
    else if (act === "reveal") {
      var q = Game.currentQuestion(game);
      Game.reveal(game);
      if (q) markAsked(q);
    }
    else if (act === "right") Game.mark(game, true);
    else if (act === "wrong") Game.mark(game, false);
    else if (act === "flag") {
      var fq = Game.currentQuestion(game);
      if (fq) {
        if (removed[fq.id]) delete removed[fq.id]; else removed[fq.id] = true;
        store.set(KEYS.removed, removed);
        rebuildBank(); // takes effect from the next game; this game carries on
      }
    }
    else if (act === "undo") Game.undo(game);
    else if (act === "next") Game.nextRound(game);
    else if (act === "new" || act === "quit") game = null; // team names and settings are kept
    else { render(); return; }

    if (game && game.step !== "answer") handedOver = false;
    if (!game || before !== game.qIndex + ":" + game.phase) window.scrollTo(0, 0);
    render();
    if (!game || game.phase === "finished") maybeRefill(); // a good moment to top up the bank
  });

  app.addEventListener("change", function (e) {
    var i = e.target.getAttribute("data-round");
    if (i === null) return;
    setup.choices[Number(i)] = e.target.value;
    var y = window.scrollY; render(); window.scrollTo(0, y);
  });

  app.addEventListener("input", function (e) {
    if (e.target.id === "team-a") setup.teamA = e.target.value;
    if (e.target.id === "team-b") setup.teamB = e.target.value;
    store.set(KEYS.setup, setup);
  });

  app.addEventListener("submit", function (e) {
    e.preventDefault();
    if (e.target.id === "key-form") {
      var k = document.getElementById("api-key").value.trim();
      if (k) {
        store.set(KEYS.apiKey, k);
        keySaved = true;
        render();
        maybeRefill();
      }
      return;
    }
    startGame();
  });

  render();
  setTimeout(maybeRefill, 1500); // check the bank shortly after opening
})();
