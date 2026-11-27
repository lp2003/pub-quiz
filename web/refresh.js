// Refilling the question bank when a category runs low.
// Order: Claude (if an API key is set) -> Open Trivia DB -> (nothing; the game reuses old questions).
// The decision/cleaning helpers are pure so they can be tested; the network calls are at the bottom.
(function (root) {
  var THRESHOLD = 0.8;    // refill a category+level once 80% of its questions have been asked
  var PER_LEVEL = 10;     // new questions requested per depleted level
  var LEVELS = ["easy", "medium", "hard"];

  var MODEL = "claude-opus-5-5";
  var SDK_URL = "https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.8.0/+esm";

  // Open Trivia DB category ids (it has no food & drink category).
  var OPENTDB = {
    "General Knowledge": [9], "Geography": [22], "History": [23], "Science": [17],
    "Sport": [21], "Music": [12], "Film & TV": [11, 14],
  };

  function norm(s) {
    return String(s).toLowerCase().replace(/[‘’“”"'`.,!?:;()\-]/g, "").replace(/\s+/g, " ").trim();
  }

  // Which category+levels need refilling. Returns [{ category, levels: ["hard", ...] }].
  function needs(bank, asked) {
    var out = [];
    Object.keys(bank).forEach(function (cat) {
      var levels = LEVELS.filter(function (level) {
        var qs = bank[cat].filter(function (q) { return q.level === level; });
        if (!qs.length) return true;
        var used = qs.filter(function (q) { return asked[q.id]; }).length;
        return used / qs.length >= THRESHOLD;
      });
      if (levels.length) out.push({ category: cat, levels: levels });
    });
    return out;
  }

  // Keeps only well-formed, new questions. `existing` is the category's current questions.
  function clean(items, category, existing, origin) {
    var seen = {};
    existing.forEach(function (q) { seen[norm(q.text)] = true; });
    var out = [];
    (Array.isArray(items) ? items : []).forEach(function (it) {
      if (!it || typeof it !== "object") return;
      var text = typeof it.question === "string" ? it.question.trim() : "";
      var answer = typeof it.answer === "string" ? it.answer.trim() : "";
      var level = LEVELS.indexOf(it.level) >= 0 ? it.level : null;
      var source = typeof it.source_url === "string" && /^https:\/\/\S+$/.test(it.source_url.trim()) ? it.source_url.trim() : "";
      if (!text || !answer || !level) return;
      if (text.length < 10 || text.length > 220 || answer.length > 80) return;
      if (/which of (these|the following)|true or false/i.test(text)) return;
      var key = norm(text);
      if (seen[key]) return;
      seen[key] = true;
      out.push({ category: category, level: level, text: text, answer: answer, source: source, origin: origin });
    });
    return out;
  }

  // Open Trivia DB questions are written for multiple choice; keep only ones that work read aloud.
  function fromOpenTdb(results, category, existing) {
    var mapped = (results || []).filter(function (r) {
      var q = r.question || "";
      return !/which (of|one)\b|of these|of the following|\bnot\b|all of|none of|true or false|following/i.test(q);
    }).map(function (r) {
      return { question: r.question, answer: r.correct_answer, level: r.difficulty, source_url: "https://opentdb.com/" };
    });
    return clean(mapped, category, existing, "opentdb");
  }

  // ---------- Claude ----------

  var SYSTEM = [
    "You write questions for a British pub quiz app. A quizmaster reads each question aloud and teams answer out loud, so:",
    "- Every question is open-answer with one short, clear, unambiguous answer. Never multiple choice, never \"which of these\", never true/false.",
    "- Only use stable, well-established facts. Avoid anything that changes or is disputed: current record holders, \"latest\", \"most recent\", populations, rankings that move.",
    "- Before including a question, check its answer with web search. For each question give the URL of a reliable page that confirms the answer (Wikipedia, Britannica, official or reputable sources). Drop any question you can't confirm.",
    "- Difficulty: easy = most adults would know; medium = a regular pub-quizzer would know; hard = a keen quizzer would know. Match the difficulty of the examples you are given.",
    "- Don't repeat or closely reword any existing question, and don't reuse an existing answer in the same category.",
    "- A British flavour where it fits naturally (British spelling, UK references), but not in every question.",
    "- Keep questions under 25 words and answers under 8 words. Where an answer has common alternatives, put them in brackets, e.g. \"The femur (thigh bone)\".",
    "When you have all the questions, call save_questions once with all of them.",
  ].join("\n");

  var SAVE_TOOL = {
    name: "save_questions",
    description: "Save the finished, fact-checked quiz questions. Call this once, at the end, with every question.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        questions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              question: { type: "string", description: "The question, as read aloud." },
              answer: { type: "string", description: "The short correct answer." },
              level: { type: "string", enum: LEVELS },
              source_url: { type: "string", description: "URL of a reliable page confirming the answer." },
            },
            required: ["question", "answer", "level", "source_url"],
            additionalProperties: false,
          },
        },
      },
      required: ["questions"],
      additionalProperties: false,
    },
  };

  function userPrompt(category, levels, existing) {
    var wanted = levels.map(function (l) { return PER_LEVEL + " " + l; }).join(", ");
    var lines = existing.map(function (q) { return "[" + q.level + "] " + q.text + " — " + q.answer; });
    return "Category: " + category + "\n" +
      "Write " + wanted + " new questions for this category.\n\n" +
      "Existing questions in this category, as examples of style and difficulty (don't repeat them):\n" +
      lines.join("\n");
  }

  var sdkPromise = null;
  function loadSdk() {
    if (!sdkPromise) {
      sdkPromise = import(SDK_URL).then(function (m) { return m.default || m.Anthropic; })
        .catch(function (e) { sdkPromise = null; throw e; });
    }
    return sdkPromise;
  }

  // Returns { questions } or throws an Error with .kind = "auth" | "network" | "refused" | "empty".
  function generateWithClaude(apiKey, category, levels, existing, fetchImpl) {
    return loadSdk().then(function (Anthropic) {
      var opts = { apiKey: apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 };
      if (fetchImpl) opts.fetch = fetchImpl;
      var client = new Anthropic(opts);
      var messages = [{ role: "user", content: userPrompt(category, levels, existing) }];
      var nudged = false;

      function turn(n) {
        if (n > 6) return Promise.reject(err("empty", "Claude didn't finish in time."));
        return client.beta.messages.create({
          model: MODEL,
          max_tokens: 16000,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          output_config: { effort: "high" }, // accuracy matters more than cost here
          system: SYSTEM,
          tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 10 }, SAVE_TOOL],
          tool_choice: { type: "auto" },
          messages: messages,
        }).then(function (res) {
          if (res.stop_reason === "refusal") throw err("refused", "Claude declined this request.");
          var call = res.content.filter(function (b) { return b.type === "tool_use" && b.name === "save_questions"; })[0];
          if (call && res.stop_reason !== "max_tokens") {
            return { questions: clean(call.input && call.input.questions, category, existing, "claude") };
          }
          if (res.stop_reason === "pause_turn") { // long web-search turn: send it back to continue
            messages.push({ role: "assistant", content: res.content });
            return turn(n + 1);
          }
          if (res.stop_reason === "end_turn" && !nudged) { // finished without saving: ask once
            nudged = true;
            messages.push({ role: "assistant", content: res.content });
            messages.push({ role: "user", content: "Please call save_questions now with the questions you have confirmed." });
            return turn(n + 1);
          }
          throw err("empty", "Claude didn't return any questions (" + res.stop_reason + ").");
        });
      }

      return turn(1).catch(function (e) {
        if (e.kind) throw e;
        if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
          throw err("auth", "The API key was rejected. Check it in Settings.");
        }
        if (e instanceof Anthropic.RateLimitError) throw err("network", "Too many requests right now.");
        if (e instanceof Anthropic.APIError && e.status) throw err("network", "Claude API error " + e.status + ".");
        throw err("network", "Couldn't reach Claude (offline?).");
      });
    }, function () {
      throw err("network", "Couldn't load the Claude library (offline?).");
    });
  }

  // ---------- Open Trivia DB ----------

  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function decodeResults(results) {
    return results.map(function (r) {
      return {
        question: decodeURIComponent(r.question), correct_answer: decodeURIComponent(r.correct_answer),
        difficulty: decodeURIComponent(r.difficulty),
      };
    });
  }

  // Open Trivia DB allows one request every 5 seconds, so requests run one after another.
  function fetchOpenTdb(category, levels, existing, fetchImpl) {
    var ids = OPENTDB[category];
    if (!ids) return Promise.reject(err("unsupported", "Open Trivia DB has no " + category + " category."));
    var f = fetchImpl || fetch.bind(root);
    var found = [];
    var jobs = [];
    levels.forEach(function (level) { ids.forEach(function (id) { jobs.push({ level: level, id: id }); }); });

    return jobs.reduce(function (p, job, i) {
      return p.then(function () {
        var have = found.filter(function (q) { return q.level === job.level; }).length;
        if (have >= PER_LEVEL) return;
        return (i ? wait(5500) : Promise.resolve()).then(function () {
          return f("https://opentdb.com/api.php?amount=30&type=multiple&encode=url3986&category=" + job.id + "&difficulty=" + job.level);
        }).then(function (r) { return r.json(); }).then(function (data) {
          if (!data || data.response_code !== 0 || !Array.isArray(data.results)) return;
          var fresh = fromOpenTdb(decodeResults(data.results), category, existing.concat(found));
          found = found.concat(fresh.slice(0, PER_LEVEL - have));
        });
      });
    }, Promise.resolve()).then(function () {
      if (!found.length) throw err("empty", "Open Trivia DB had no suitable new questions.");
      return { questions: found };
    }, function (e) {
      if (e.kind) throw e;
      throw err("network", "Couldn't reach Open Trivia DB (offline?).");
    });
  }

  function err(kind, message) { var e = new Error(message); e.kind = kind; return e; }

  var api = {
    THRESHOLD: THRESHOLD, PER_LEVEL: PER_LEVEL, MODEL: MODEL, OPENTDB: OPENTDB,
    needs: needs, clean: clean, fromOpenTdb: fromOpenTdb, userPrompt: userPrompt,
    generateWithClaude: generateWithClaude, fetchOpenTdb: fetchOpenTdb,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Refresh = api;
})(this);
