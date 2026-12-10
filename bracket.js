// Playoff bracket: each manager picks the winner of all 15 playoff series before
// the first game, plus how many games each 1st-round series lasts and, as the
// tiebreaker, the total goals in the Cup Final. Picks are shared as a summary
// and entered into league.json ("bracket"), like the draft page.
//
// Scoring (the NHL's own bracket game): 10 / 25 / 50 / 100 points per correct
// series winner in rounds 1–4, plus 3 for the exact number of games in a
// 1st-round series, which only counts when the winner is right too.
//
// Series come from data/bracket.json (written by scripts/fetch_stats.py). Before
// the regular season ends that is the NHL's projection from today's standings;
// the page is then only open to Mauno, as a preview.

const PREVIEW_MANAGER = "Mauno";          // who sees the page before the real bracket exists
const STORE_KEY = "anari-bracket";        // choices in progress, on this device only
const ROUND_POINTS = { 1: 10, 2: 25, 3: 50, 4: 100 };
const GAMES_BONUS = 3;
const ROUND_NAMES = { 1: "1st round", 2: "2nd round", 3: "Conference final", 4: "Stanley Cup Final" };

// Which series' winners meet in each later series (the NHL's series letters)
const FEEDS = { I: ["A", "B"], J: ["C", "D"], K: ["E", "F"], L: ["G", "H"], M: ["I", "J"], N: ["K", "L"], O: ["M", "N"] };
const LETTERS = "ABCDEFGHIJKLMNO".split("");
const roundOf = l => l <= "H" ? 1 : l <= "L" ? 2 : l <= "N" ? 3 : 4;
const confOf = l => l === "O" ? null : "ABCDIJM".includes(l) ? "E" : "W";

let ctx = null;   // { league, bracket, preview }
let state = { manager: null, picks: {} };  // picks[manager] = { winners: {A: "OTT"}, games: {A: 6}, goals: 31 }
let demo = false; // preview only: show the results view with made-up results

const load = () => readStore(STORE_KEY, null);
const save = () => writeStore(STORE_KEY, state);
const blank = () => ({ winners: {}, games: {}, goals: null });
const mine = () => (state.picks[state.manager] ||= blank());

// ---------- the bracket a set of picks implies ----------

// The two teams in a series: the real ones for the 1st round (and for later
// rounds once known), otherwise whoever these picks sent through.
function teamsIn(letter, picks, series = ctx.bracket.series) {
  if (roundOf(letter) === 1) {
    const s = series[letter];
    return s ? [s.top.abbrev, s.bottom.abbrev] : [];
  }
  return FEEDS[letter].map(f => picks.winners[f]).filter(Boolean);
}

// Drop later-round picks that no longer fit, e.g. after changing a 1st-round winner
function prune(picks) {
  for (const l of LETTERS) {
    if (picks.winners[l] && !teamsIn(l, picks).includes(picks.winners[l])) delete picks.winners[l];
    if (roundOf(l) === 1 && !picks.winners[l]) delete picks.games[l];
  }
}

const teamName = abbrev => {
  for (const s of Object.values(ctx.bracket.series)) {
    if (s.top.abbrev === abbrev) return s.top.name;
    if (s.bottom.abbrev === abbrev) return s.bottom.name;
  }
  return abbrev;
};
// Seed label from the 1st round, e.g. "D1" (division 1st) or "WC2" (2nd wildcard)
const seedOf = abbrev => {
  for (const l of "ABCDEFGH") {
    const s = ctx.bracket.series[l];
    if (s?.top.abbrev === abbrev) return s.top.seed;
    if (s?.bottom.abbrev === abbrev) return s.bottom.seed;
  }
  return "";
};

// ---------- scoring ----------

// Points for one manager's picks against the series results so far, and the
// most they could still finish with.
function scoreBracket(picks, series) {
  // Teams already knocked out: the loser of every decided series
  const out = new Set();
  for (const s of Object.values(series)) {
    if (s.winner) out.add(s.winner === s.top.abbrev ? s.bottom.abbrev : s.top.abbrev);
  }
  const byRound = { 1: 0, 2: 0, 3: 0, 4: 0 };
  let bonus = 0, correct = 0, max = 0;
  const marks = {}; // letter -> "right" | "wrong" | "open", for showing each pick
  for (const l of LETTERS) {
    const pick = picks.winners?.[l];
    const s = series[l];
    const r = roundOf(l);
    if (!pick) { marks[l] = "none"; continue; }
    if (s && s.winner) {
      if (s.winner === pick) {
        byRound[r] += ROUND_POINTS[r]; correct++;
        // The series-length bonus needs the right winner and the exact number of games
        if (r === 1 && picks.games?.[l] === s.games) bonus += GAMES_BONUS;
        marks[l] = "right";
      } else marks[l] = "wrong";
    } else if (out.has(pick)) {
      marks[l] = "wrong"; // the picked team is already out of the playoffs
    } else {
      marks[l] = "open";
      max += ROUND_POINTS[r];
      // Bonus still possible if the opponent hasn't already won too many games
      // for the series to end in the picked number (the winner always ends on 4)
      if (r === 1 && s && picks.games?.[l]) {
        const oppWins = s.top.abbrev === pick ? s.bottomWins : s.topWins;
        if (picks.games[l] - 4 >= oppWins) max += GAMES_BONUS;
      }
    }
  }
  const points = byRound[1] + byRound[2] + byRound[3] + byRound[4] + bonus;
  return { byRound, bonus, correct, points, max: points + max, marks };
}

// Everyone's scores, ranked. Ties on points go to the closest guess of total
// goals in the Cup Final, once the Final is over.
function standings(entries, bracket) {
  const rows = Object.entries(entries).map(([manager, picks]) => ({
    manager, picks, ...scoreBracket(picks, bracket.series),
    goalsOff: bracket.finalGoals != null && picks.goals != null ? Math.abs(picks.goals - bracket.finalGoals) : null,
  }));
  const key = r => [-r.points, r.goalsOff ?? Infinity];
  rows.sort((a, b) => key(a)[0] - key(b)[0] || key(a)[1] - key(b)[1]);
  rows.forEach(r => {
    r.place = 1 + rows.filter(o => o.points > r.points ||
      (o.points === r.points && o.goalsOff != null && (r.goalsOff == null || o.goalsOff < r.goalsOff))).length;
  });
  return rows;
}

// Problems with an entry in league.json (typos, a team that can't be in that series)
function entryWarnings(picks) {
  const w = [];
  for (const l of LETTERS) {
    const p = picks.winners?.[l];
    if (!p) w.push(`no pick for series ${l}`);
    else if (!teamsIn(l, picks).includes(p)) w.push(`series ${l}: ${p} can't be in that series`);
    if (roundOf(l) === 1 && ![4, 5, 6, 7].includes(picks.games?.[l])) w.push(`series ${l}: games should be 4–7`);
  }
  if (typeof picks.goals !== "number") w.push("no tiebreaker (Final goals)");
  return w;
}

// ---------- picker ----------

function pickerHTML() {
  const { league } = ctx;
  const p = state.manager ? mine() : null;
  const managers = `<div class="mgrs">${league.managers.map(m =>
    `<button type="button" class="mgr-btn" aria-pressed="${m === state.manager}" data-m="${esc(m)}">
      <span class="swatch" style="background:${managerColor(league, m)}"></span>${esc(m)}</button>`).join("")}</div>`;
  if (!p) return managers + `<p class="muted">Choose who you are to start.</p>`;

  // One card per conference and round, then the Final
  const groups = [];
  for (const r of [1, 2, 3]) for (const conf of ["E", "W"]) {
    groups.push({ title: `${conf === "E" ? "East" : "West"} · ${ROUND_NAMES[r]}`, r, letters: LETTERS.filter(l => roundOf(l) === r && confOf(l) === conf) });
  }
  groups.push({ title: ROUND_NAMES[4], r: 4, letters: ["O"] });

  return managers + `<div class="grid rounds">${groups.map(g => `
    <section class="card${g.r === 4 ? " wide" : ""}">
      <h3>${g.title} <small class="muted">${ROUND_POINTS[g.r]} pts per series${g.r === 1 ? ` · +${GAMES_BONUS} for the exact games` : ""}</small></h3>
      ${g.letters.map(l => seriesHTML(l, p)).join("")}
      ${g.r === 4 ? `
        <label class="tiebreak">Tiebreaker: total goals in the Final, both teams, all games
          <input type="number" inputmode="numeric" min="0" max="99" id="goals" value="${p.goals ?? ""}" placeholder="e.g. 30">
        </label>` : ""}
    </section>`).join("")}</div>`;
}

function seriesHTML(l, p) {
  const teams = teamsIn(l, p);
  const r = roundOf(l);
  // Later rounds before their teams are picked: say where they come from
  const slots = r === 1 ? teams : [0, 1].map(i => teams[i] || null);
  const label = (t, i) => t
    ? `<span class="seed">${esc(seedOf(t))}</span><b>${esc(t)}</b><small>${esc(teamName(t))}</small>`
    : `<small class="muted">Winner of ${FEEDS[l][i]}</small>`;
  return `
    <div class="series" data-l="${l}">
      <div class="pair">${slots.map((t, i) => `
        <button type="button" class="team" data-l="${l}" data-team="${t || ""}" ${t ? "" : "disabled"}
          aria-pressed="${!!t && p.winners[l] === t}">${label(t, i)}</button>`).join(`<span class="vs">vs</span>`)}</div>
      ${r === 1 ? `
        <div class="games" role="group" aria-label="Number of games">
          <span class="muted">${p.winners[l] ? `${esc(p.winners[l])} in` : "Games"}</span>
          ${[4, 5, 6, 7].map(n => `<button type="button" class="g" data-l="${l}" data-n="${n}"
            aria-pressed="${p.games[l] === n}" ${p.winners[l] ? "" : "disabled"}>${n}</button>`).join("")}
        </div>` : ""}
    </div>`;
}

function missing(p) {
  const out = [];
  const winners = LETTERS.filter(l => p.winners[l]).length;
  if (winners < 15) out.push(`${15 - winners} series winner${winners === 14 ? "" : "s"}`);
  const games = LETTERS.filter(l => roundOf(l) === 1 && p.games[l]).length;
  if (games < 8) out.push(`games for ${8 - games} 1st-round series`);
  if (p.goals == null) out.push("the tiebreaker");
  return out;
}

function summaryText() {
  const p = mine();
  const lines = [`${ctx.league.name} playoff bracket ${seasonLabel(ctx.bracket.season)}: ${state.manager}`];
  for (const r of [1, 2, 3, 4]) {
    const parts = LETTERS.filter(l => roundOf(l) === r).map(l => {
      const w = p.winners[l];
      if (!w) return `${l}: –`;
      const other = teamsIn(l, p).find(t => t !== w);
      return `${w}${r === 1 && p.games[l] ? ` in ${p.games[l]}` : ""}${other ? ` (vs ${other})` : ""}`;
    });
    lines.push(`${ROUND_NAMES[r]}: ${parts.join(" · ")}`);
  }
  lines.push(`Final goals: ${p.goals ?? "–"}`);
  // The exact entry for league.json, so it can be pasted in without retyping
  const entry = { winners: Object.fromEntries(LETTERS.filter(l => p.winners[l]).map(l => [l, p.winners[l]])),
    games: Object.fromEntries(LETTERS.filter(l => p.games[l]).map(l => [l, p.games[l]])), goals: p.goals };
  lines.push("", "For league.json:", `"${state.manager}": ${JSON.stringify(entry)}`);
  return lines.join("\n");
}

function summaryHTML() {
  if (!state.manager) return "";
  const todo = missing(mine());
  return `
    <section class="card">
      <h3>Send your bracket</h3>
      <pre class="summary">${esc(summaryText())}</pre>
      ${todo.length ? `<p class="warn">Still missing: ${todo.map(esc).join(", ")}</p>` : `<p class="up">All done ✓</p>`}
      <div class="actions">
        ${navigator.share ? `<button type="button" id="share">Share</button>` : ""}
        <button type="button" id="copy">Copy</button>
        <span class="muted" id="copied"></span>
      </div>
      <p class="hint">Send this to Mikael before the first game. Your choices are saved on this device.</p>
    </section>`;
}

// ---------- results ----------

function resultsHTML(entries, bracket) {
  const { league } = ctx;
  const managers = league.managers.filter(m => entries[m]);
  if (!managers.length) return `<p class="muted">No brackets entered yet.</p>`;
  const rows = standings(entries, bracket);
  const done = !!bracket.series.O?.winner;
  const table = `
    <div class="scroll"><table class="standings">
      <thead><tr><th>#</th><th class="mgr">Manager</th><th title="1st round">R1</th><th title="2nd round">R2</th>
        <th title="Conference finals">CF</th><th title="Stanley Cup Final">SCF</th><th title="Series-length bonus">+G</th>
        <th>Points</th><th title="Most points still possible">Max</th></tr></thead>
      <tbody>${rows.map(r => `
        <tr class="${meClass(r.manager)}${r.place === 1 ? " lead" : ""}"${mcStyle(league, r.manager)}>
          <td class="place">${r.place}</td>
          <th scope="row" class="mgr">${esc(r.manager)}</th>
          ${[1, 2, 3, 4].map(n => `<td>${r.byRound[n]}</td>`).join("")}
          <td>${r.bonus}</td>
          <td class="total">${r.points}</td>
          <td class="muted">${r.max}</td>
        </tr>`).join("")}</tbody>
    </table></div>
    ${bracket.finalGoals != null ? `<p class="hint">Cup Final goals: ${bracket.finalGoals}. Guesses: ${rows.map(r =>
      `${esc(r.manager)} ${r.picks.goals ?? "–"}`).join(", ")}.</p>` : ""}
    ${done ? `<p class="up"><b>Bracket winner: ${rows.filter(r => r.place === 1).map(r => esc(r.manager)).join(" & ")}</b></p>` : ""}`;

  // Every series with everyone's pick, grouped by round
  const cell = (r, l) => {
    const pick = r.picks.winners?.[l];
    const g = roundOf(l) === 1 && r.picks.games?.[l] ? ` in ${r.picks.games[l]}` : "";
    // Mark a 1st-round pick that also got the number of games right
    const s = bracket.series[l];
    const bonus = r.marks[l] === "right" && roundOf(l) === 1 && r.picks.games?.[l] === s.games;
    return `<td class="pk ${r.marks[l]}">${pick ? `${esc(pick)}${g}${bonus ? ` <small class="bonus">+${GAMES_BONUS}</small>` : ""}` : "–"}</td>`;
  };
  const order = meFirst(managers).map(m => rows.find(r => r.manager === m));
  const matrix = [1, 2, 3, 4].map(n => `
    <section class="card wide">
      <h3>${ROUND_NAMES[n]} <small class="muted">${ROUND_POINTS[n]} pts${n === 1 ? ` · +${GAMES_BONUS} for the exact games` : ""}</small></h3>
      <div class="scroll"><table class="picks">
        <thead><tr><th>Series</th>${order.map(r => `<th${mcStyle(league, r.manager)}><span class="swatch" style="background:${managerColor(league, r.manager)}"></span>${esc(r.manager)}</th>`).join("")}</tr></thead>
        <tbody>${LETTERS.filter(l => roundOf(l) === n).map(l => {
          const s = bracket.series[l];
          const status = !s ? `<span class="muted">not set yet</span>`
            : s.winner ? `<b>${esc(s.winner)}</b> in ${s.games}`
            : s.topWins + s.bottomWins ? `${s.topWins > s.bottomWins ? esc(s.top.abbrev) : s.bottomWins > s.topWins ? esc(s.bottom.abbrev) : "tied"} ${Math.max(s.topWins, s.bottomWins)}–${Math.min(s.topWins, s.bottomWins)}`
            : `<span class="muted">not started</span>`;
          return `<tr><th scope="row">${s ? `${esc(s.top.abbrev)}–${esc(s.bottom.abbrev)}` : l}<small>${status}</small></th>
            ${order.map(r => cell(r, l)).join("")}</tr>`;
        }).join("")}</tbody>
      </table></div>
    </section>`).join("");

  const warns = managers.map(m => [m, entryWarnings(entries[m])]).filter(([, w]) => w.length);
  return table + `<div class="grid">${matrix}</div>` + warns.map(([m, w]) =>
    `<p class="warn">⚠ ${esc(m)}'s entry in league.json: ${w.slice(0, 4).map(esc).join("; ")}${w.length > 4 ? ` and ${w.length - 4} more` : ""}</p>`).join("");
}

// ---------- preview helpers (made-up results, only for Mauno's preview) ----------

// A small repeatable random number generator, so the demo stays the same between renders
function seeded(n) { return () => ((n = (n * 1103515245 + 12345) % 2147483648) / 2147483648); }

// Plays out the projected bracket with made-up results, and gives each manager
// without picks a random bracket, so the results view can be checked early.
function demoData() {
  const rnd = seeded(7);
  const series = JSON.parse(JSON.stringify(ctx.bracket.series));
  const winners = {};
  for (const l of LETTERS) {
    let s = series[l];
    if (!s) {
      const [a, b] = FEEDS[l].map(f => series[f]).map(x => x.winner === x.top.abbrev ? x.top : x.bottom);
      s = series[l] = { round: roundOf(l), top: a, bottom: b, topWins: 0, bottomWins: 0 };
    }
    // Every series is over, except the Final, which is still going 2–1
    if (l === "O") { s.topWins = 2; s.bottomWins = 1; s.winner = null; s.games = null; continue; }
    const topWon = rnd() < 0.6;
    const loserWins = Math.floor(rnd() * 4);
    Object.assign(s, { topWins: topWon ? 4 : loserWins, bottomWins: topWon ? loserWins : 4,
      winner: topWon ? s.top.abbrev : s.bottom.abbrev, games: 4 + loserWins });
    winners[l] = s.winner;
  }
  const entries = {};
  for (const m of ctx.league.managers) {
    const own = state.picks[m];
    if (own && LETTERS.every(l => own.winners[l])) { entries[m] = own; continue; }
    const p = blank();
    for (const l of LETTERS) {
      const teams = teamsIn(l, p);
      p.winners[l] = teams[rnd() < 0.5 ? 0 : 1];
      if (roundOf(l) === 1) p.games[l] = 4 + Math.floor(rnd() * 4);
    }
    p.goals = 20 + Math.floor(rnd() * 20);
    entries[m] = p;
  }
  return { entries, bracket: { ...ctx.bracket, series, finalGoals: null } };
}

// ---------- page ----------

function render() {
  const { league, bracket, preview } = ctx;
  const lock = bracket.lock ? new Date(bracket.lock) : null;
  const locked = !preview && lock && Date.now() >= lock.getTime();
  const entries = league.bracket || {};
  const meta = document.getElementById("meta");
  meta.textContent = `${seasonLabel(bracket.season)} playoffs · ` + (preview
    ? "preview from today's standings"
    : locked ? `picks locked · updated ${new Date(bracket.updated).toLocaleString()}`
    : lock ? `picks lock ${lock.toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`
    : "picks lock when the first game starts");

  document.getElementById("notice").innerHTML = preview ? `
    <section class="card preview">
      <b>Preview, only for ${esc(PREVIEW_MANAGER)}</b>
      <p class="muted">Others see this page once the regular season is over. These matchups are the NHL's projection
        from today's standings and will change.</p>
      <button type="button" id="demo" aria-pressed="${demo}">${demo ? "Back to the picker" : "Show the results view with made-up results"}</button>
    </section>` : "";

  const pick = document.getElementById("pick");
  const results = document.getElementById("results");
  if (preview && demo) {
    pick.innerHTML = "";
    const d = demoData();
    results.innerHTML = `<h2>Results <small class="muted">made-up demo</small></h2>` + resultsHTML(d.entries, d.bracket);
    return;
  }
  if (locked) {
    pick.innerHTML = "";
    results.innerHTML = `<h2>Results</h2>` + resultsHTML(entries, bracket);
    return;
  }
  pick.innerHTML = `<h2>Your bracket</h2>${pickerHTML()}<h2>Summary</h2><div id="summary">${summaryHTML()}</div>`;
  // Before the lock, show who has sent their picks but not the picks themselves
  const inn = league.managers.filter(m => entries[m]);
  results.innerHTML = preview ? "" : `<h2>Entered</h2><p class="muted">${league.managers.map(m =>
    `<span class="swatch" style="background:${managerColor(league, m)}"></span>${esc(m)} ${inn.includes(m) ? "✓" : "waiting"}`).join(" · ")}</p>`;
}

function onClick(e) {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.id === "demo") { demo = !demo; render(); return; }
  if (t.classList.contains("mgr-btn")) { state.manager = t.dataset.m; save(); render(); return; }
  if (t.classList.contains("team")) {
    const p = mine(), l = t.dataset.l;
    // Tap a picked team again to clear the pick
    if (p.winners[l] === t.dataset.team) delete p.winners[l]; else p.winners[l] = t.dataset.team;
    prune(p); save(); render(); return;
  }
  if (t.classList.contains("g")) {
    const p = mine(), l = t.dataset.l, n = Number(t.dataset.n);
    if (p.games[l] === n) delete p.games[l]; else p.games[l] = n;
    save(); render(); return;
  }
  if (t.id === "copy") {
    const done = ok => { document.getElementById("copied").textContent = ok ? "Copied" : "Select the text above and copy it"; };
    navigator.clipboard?.writeText(summaryText()).then(() => done(true), () => done(false)) ?? done(false);
  }
  if (t.id === "share") navigator.share({ text: summaryText() }).catch(() => {});
}

function onInput(e) {
  if (e.target.id !== "goals") return;
  const v = parseInt(e.target.value, 10);
  mine().goals = Number.isFinite(v) && v >= 0 ? v : null;
  save();
  // Only the summary changes; redrawing the whole picker would close the phone keyboard
  document.getElementById("summary").innerHTML = summaryHTML();
}

// The page is open to everyone once the real bracket is set; before that only
// to the preview manager (chosen under Settings → Who are you?).
function closedHTML(why) {
  return document.querySelector("header").outerHTML + `
    <section class="card" style="margin-top:20px">
      <h3>The playoff bracket opens when the regular season ends</h3>
      <p class="muted">${why}</p>
    </section>`;
}

async function main() {
  try {
    const [league, bracket] = await Promise.all([loadLeague(), loadJSON("data/bracket.json").catch(() => null)]);
    if (!bracket || bracket.season !== league.season || !Object.keys(bracket.series).length) {
      document.querySelector("main").innerHTML = closedHTML("The matchups aren't known yet.");
      document.getElementById("meta").textContent = `${seasonLabel(league.season)} playoffs`;
      return;
    }
    const preview = !!bracket.projected;
    if (preview && me() !== PREVIEW_MANAGER) {
      document.querySelector("main").innerHTML = closedHTML("The matchups depend on the final standings.");
      document.getElementById("meta").textContent = `${seasonLabel(league.season)} playoffs`;
      return;
    }
    ctx = { league, bracket, preview };
    const saved = load();
    // Choices saved for another season's bracket don't carry over
    if (saved && saved.season === bracket.season && !!saved.projected === preview) state = saved;
    state.season = bracket.season;
    state.projected = preview;
    if (state.manager && !league.managers.includes(state.manager)) state.manager = null;
    if (!state.manager && league.managers.includes(me())) state.manager = me();
    for (const p of Object.values(state.picks)) prune(p);
    document.addEventListener("click", onClick);
    document.addEventListener("input", onInput);
    render();
  } catch (err) {
    showError(err);
  }
}

main();
