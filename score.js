// Änäri fantasy league: shared scoring and helpers for all pages. Reads
// league.json (rules + picks) and stats files written by scripts/fetch_stats.py.
const CATEGORIES = [
  { key: "goals", label: "Most goals", kind: "skater", value: s => s.g, unit: "G" },
  { key: "points", label: "Most points", kind: "skater", value: s => s.p, tiebreak: s => s.g, unit: "P" },
  {
    key: "finnish", label: "Most points, Finnish player", kind: "skater", value: s => s.p, tiebreak: s => s.g, unit: "P",
    check: s => s.nat === "FIN" ? null : `not Finnish (${s.nat || "unknown"})`,
  },
  { key: "gsax", label: "GSAx", kind: "goalie", value: g => g.gsax, unit: "GSAx", decimals: 2, source: "MoneyPuck" },
  { key: "pim", label: "Penalty minutes", kind: "skater", value: s => s.pim, unit: "PIM" },
  { key: "value", label: "€ per point", kind: "skater", value: null, unit: "k€/P" },
  {
    key: "rookies", label: "Most points, rookie", kind: "skater", value: s => s.p, tiebreak: s => s.g, unit: "P",
    check: s => s.rookie ? null : "not a rookie",
  },
  { key: "presidents", label: "Presidents' Trophy", kind: "team", value: t => -t.rank, unit: "" },
];

// € per point, lower is better. Ranking works on "higher is better" values, so
// the cost is negated; a player with no points ranks last.
const costValue = (p, cap) => p > 0 ? -cap / p : -Infinity;
const costText = v => v === -Infinity ? "no points" : `${Math.round(-v * 1000)}`;

const norm = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

const lastName = full => norm(full.split(" ").slice(1).join(" ") || full);

// A pick is "Name", "Last name", "Name (TEAM)", a numeric NHL player id, or for
// the value category {player, capHit}. When several players match, the
// category's rule (e.g. Finnish, rookie) picks between them. Returns {item, warning}.
function resolve(pick, pool, kind, check) {
  const raw = typeof pick === "object" && pick !== null ? pick.player : pick;
  if (kind === "team") {
    const t = pool.find(t => t.abbrev === String(raw).toUpperCase() || norm(t.name) === norm(String(raw)));
    return t ? { item: t } : { warning: `team "${raw}" not found` };
  }
  if (typeof raw === "number" || /^\d+$/.test(raw)) {
    const p = pool.find(p => p.id === Number(raw));
    return p ? { item: p } : { warning: `id ${raw} not found (no games yet?)` };
  }
  const m = String(raw).match(/^(.*?)\s*\(([A-Za-z]{2,3})\)\s*$/);
  const name = norm(m ? m[1] : raw);
  const team = m ? m[2].toUpperCase() : null;
  let hits = pool.filter(p => norm(p.name) === name);
  if (hits.length === 0) hits = pool.filter(p => lastName(p.name) === name);
  if (team) {
    // A traded player's team changes; fall back to the name alone if it's unique.
    const onTeam = hits.filter(p => p.team === team);
    if (onTeam.length || hits.length > 1) hits = onTeam;
  }
  if (hits.length > 1 && check) {
    const ok = hits.filter(p => !check(p));
    if (ok.length) hits = ok;
  }
  if (hits.length === 0) return { warning: `"${raw}" not found (no games yet, or misspelled?)` };
  if (hits.length > 1) {
    hits.sort((a, b) => b.gp - a.gp);
    return { item: hits[0], warning: `"${raw}" is ambiguous; add the team, e.g. "${hits[0].name} (${hits[0].team})"` };
  }
  return { item: hits[0] };
}

// Sorts best first; 0 means a real tie.
function compareEntries(a, b) {
  if (Math.abs(a.value - b.value) > 1e-9) return b.value - a.value;
  return (b.tb || 0) - (a.tb || 0);
}

function scoreCategory(cat, league, stats) {
  const pool = { skater: stats.skaters, goalie: stats.goalies, team: stats.teams }[cat.kind];
  const entries = [];
  for (const manager of league.managers) {
    let picks = (league.picks[cat.key] || {})[manager] || [];
    if (!Array.isArray(picks)) picks = [picks];
    for (const pick of picks) {
      const { item, warning } = resolve(pick, pool, cat.kind, cat.check);
      const e = { manager, pick, item, warnings: warning ? [warning] : [], value: 0 };
      if (item) {
        const bad = cat.check && cat.check(item);
        if (bad) e.warnings.push(bad);
        if (cat.key === "value") {
          const cap = Number((pick && pick.capHit) || item.cap);
          if (item.elc) e.warnings.push("entry-level contract");
          if (!cap) e.warnings.push("cap hit missing; add it to capHits in league.json");
          else { e.cap = cap; e.value = costValue(item.p, cap); }
        } else {
          e.value = cat.value(item);
          if (cat.tiebreak) e.tb = cat.tiebreak(item);
        }
      } else if (cat.kind === "team") {
        e.value = -Infinity;
      }
      entries.push(e);
    }
  }
  // Competition ranking: a tie on the stat is broken by the category's tiebreak
  // (goals for the points categories); entries still tied share the higher
  // place (and its points), and the following place is skipped.
  entries.sort(compareEntries);
  for (const e of entries) {
    e.place = 1 + entries.filter(o => compareEntries(o, e) < 0).length;
    e.tied = entries.some(o => o !== e && compareEntries(o, e) === 0);
    e.points = league.scoring[e.place - 1] || 0;
  }
  for (const e of entries) {
    // The closest entry strictly ahead
    const ahead = entries.filter(o => compareEntries(o, e) < 0).pop();
    e.gap = ahead ? gapText(cat, e, ahead) : null;
  }
  return entries;
}

const fmtNum = (v, d = 0) => (Math.round(v * 10 ** d) / 10 ** d).toFixed(d);

// How far an entry is behind the one directly ahead of it, in the category's terms.
function gapText(cat, e, ahead) {
  if (!e.item || !ahead.item) return null;
  const who = esc(ahead.manager);
  if (cat.kind === "team") {
    const d = ahead.item.pts - e.item.pts;
    return d > 0 ? `${fmtNum(d)} pt${d === 1 ? "" : "s"} behind ${who}` : `level on points with ${who}, behind on tiebreak`;
  }
  if (cat.key === "value") {
    if (!e.cap || ahead.value === -Infinity) return null;
    // Points needed at the same cap hit to get under the € per point ahead
    const need = Math.floor(e.cap / -ahead.value + 1e-9) + 1 - e.item.p;
    return need > 0 ? `${fmtNum(need)} more point${need === 1 ? "" : "s"} to pass ${who}` : null;
  }
  const d = ahead.value - e.value;
  if (d > 1e-9) return `${fmtNum(d, cat.decimals || 0)} ${cat.unit} behind ${who}`;
  if (cat.tiebreak) return `level on ${cat.unit} with ${who}, ${fmtNum(ahead.tb - e.tb)} G behind on tiebreak`;
  return null;
}

// ---------- daily standings ----------

// Standings after every day: the current stats with each day's totals put in.
// The daily file lists only what changed each day, so totals carry forward.
function dailyEnds(league, daily, now) {
  const st = JSON.parse(JSON.stringify(now));
  const sk = new Map(st.skaters.map(s => [String(s.id), s]));
  const gk = new Map(st.goalies.map(g => [String(g.id), g]));
  const tm = new Map(st.teams.map(t => [t.abbrev, t]));
  for (const s of st.skaters) s.g = s.p = s.pim = 0;
  for (const g of st.goalies) g.gsax = 0;
  return daily.days.map(d => {
    for (const [id, [g, p, pim]] of Object.entries(d.s)) { const s = sk.get(id); if (s) Object.assign(s, { g, p, pim }); }
    for (const [id, gsax] of Object.entries(d.g)) { const g = gk.get(id); if (g) g.gsax = gsax; }
    for (const [ab, [rank, pts]] of Object.entries(d.t)) { const t = tm.get(ab); if (t) Object.assign(t, { rank, pts }); }
    const { table } = computeStandings(league, st);
    return { date: d.date, table, ...ends(table) };
  });
}

// Who is first (wins break a tie on total, as in the standings) and who is last
function ends(table) {
  const min = Math.min(...table.map(r => r.total));
  return { first: table.filter(r => r.place === 1).map(r => r.manager), last: table.filter(r => r.total === min).map(r => r.manager) };
}

// ---------- projection ----------

const SEASON_GAMES = 82;

// Season totals at the current pace: every stat scaled by 82 / team games played,
// so missed games count against a player. The playoff picture is redrawn from
// projected points (top 3 per division, then 2 wildcards per conference).
function projectStats(stats) {
  const proj = JSON.parse(JSON.stringify(stats));
  const teamGp = Object.fromEntries(proj.teams.map(t => [t.abbrev, t.gp]));
  const factor = team => teamGp[team] ? SEASON_GAMES / teamGp[team] : 0;
  for (const s of proj.skaters) {
    const f = factor(s.team);
    s.g *= f; s.p *= f; s.pim *= f;
  }
  for (const g of proj.goalies) g.gsax *= factor(g.team);
  for (const t of proj.teams) t.pts = t.gp ? t.pts * SEASON_GAMES / t.gp : 0;
  proj.teams.sort((a, b) => b.pts - a.pts || b.ptsPct - a.ptsPct);
  proj.teams.forEach((t, i) => { t.rank = i + 1; t.inPlayoffs = false; });
  for (const conf of new Set(proj.teams.map(t => t.conf))) {
    const inConf = proj.teams.filter(t => t.conf === conf);
    for (const div of new Set(inConf.map(t => t.div))) {
      inConf.filter(t => t.div === div).slice(0, 3).forEach(t => { t.inPlayoffs = true; });
    }
    inConf.filter(t => !t.inPlayoffs).slice(0, 2).forEach(t => { t.inPlayoffs = true; });
  }
  return proj;
}

// The regular season is over once every team has played 82 games. Add ?final to
// the address to preview the end-of-season view.
function finalPreview() {
  return typeof location !== "undefined" && new URLSearchParams(location.search).has("final");
}
function seasonOver(stats) {
  return finalPreview() || (stats.teams.length > 0 && stats.teams.every(t => t.gp >= SEASON_GAMES));
}

// Final ranking: by total; a tie for first goes to whoever won the most
// categories (1st places, shared 1sts count), and is shared if that's level too.
function rankFinal(league, rows) {
  for (const r of rows) r.wins = CATEGORIES.filter(c => r.byCat[c.key] === league.scoring[0]).length;
  const top = Math.max(...rows.map(r => r.total));
  const better = (o, r) => o.total > r.total || (o.total === top && r.total === top && o.wins > r.wins);
  rows.sort((a, b) => b.total - a.total || (a.total === top ? b.wins - a.wins : 0));
  for (const r of rows) r.place = 1 + rows.filter(o => better(o, r)).length;
  const tiedOnTotal = rows.filter(r => r.total === top);
  rows.decidedByWins = tiedOnTotal.length > 1 && rows.filter(r => r.place === 1).length < tiedOnTotal.length;
  return rows;
}

// ---------- next-season draft ----------
//
// Each manager submits (league.draft[manager]):
//   firstPicks: the 8 category keys, most wanted first, for claiming 1st pick
//   choices:    { category: [1st, 2nd, 3rd, 4th choice] }
//   playoffs:   8 East + 8 West team abbreviations (not drafted, overlap is fine)
// The order comes from last season's final standings, reversed (last place first).

// Managers from last place to first, using the final ranking (tie for first
// broken by category wins); any remaining tie keeps the league.json order.
// Final standings: category points plus the playoff picks, 2 per team that made it
function finalStandings(league, stats) {
  const { results, table } = computeStandings(league, stats);
  const po = playoffPoints(league, stats.teams);
  return { results, rows: rankFinal(league, table.map(r => ({ ...r, po: po[r.manager] || 0, total: r.total + (po[r.manager] || 0) }))) };
}

function draftOrder(league, stats) {
  const { rows } = finalStandings(league, stats);
  const idx = m => league.managers.indexOf(m);
  return rows.slice().sort((a, b) => b.place - a.place || idx(a.manager) - idx(b.manager)).map(r => r.manager);
}

// Two rounds, last place first: each manager claims their highest-ranked
// category nobody has claimed yet and picks 1st in it. The rest of that
// category's order continues around the reverse standings, so everyone picks
// 1st, 2nd, 3rd and 4th exactly twice.
function categoryOrders(league, reverse) {
  const draft = league.draft || {};
  const claimed = {};
  for (let round = 0; round < 2; round++) {
    for (const m of reverse) {
      const wanted = [...((draft[m] || {}).firstPicks || []), ...CATEGORIES.map(c => c.key)];
      const key = wanted.find(k => CATEGORIES.some(c => c.key === k) && !claimed[k]);
      if (key) claimed[key] = m;
    }
  }
  return Object.fromEntries(CATEGORIES.map(c => {
    const start = reverse.indexOf(claimed[c.key]);
    return [c.key, reverse.map((_, i) => reverse[(start + i) % reverse.length])];
  }));
}

// In pick order, each manager gets their highest choice that's still available.
function runDraft(league, stats) {
  const reverse = draftOrder(league, stats);
  const orders = categoryOrders(league, reverse);
  const draft = league.draft || {};
  const results = CATEGORIES.map(cat => {
    const pool = { skater: stats.skaters, goalie: stats.goalies, team: stats.teams }[cat.kind];
    const taken = new Set();
    // Same player whether written "McDavid", "Connor McDavid" or "Connor McDavid (EDM)"
    const keyOf = choice => {
      const { item } = resolve(choice, pool, cat.kind, cat.check);
      return item ? `id:${item.id || item.abbrev}` : `name:${norm(String(choice))}`;
    };
    const picks = orders[cat.key].map((m, i) => {
      const choices = (((draft[m] || {}).choices || {})[cat.key] || []).filter(Boolean);
      if (!draft[m]) return { manager: m, slot: i + 1, waiting: true };
      const n = choices.findIndex(c => !taken.has(keyOf(c)));
      if (n < 0) return { manager: m, slot: i + 1, pick: null, choices };
      taken.add(keyOf(choices[n]));
      return { manager: m, slot: i + 1, pick: choices[n], choiceNo: n + 1, choices };
    });
    return { cat, picks };
  });
  return { reverse, orders, results };
}

// The next-season draft opens once the regular season is over
function showDraftLinks(stats) {
  if (!seasonOver(stats)) return;
  document.querySelectorAll(".draft-link").forEach(el => { el.hidden = false; });
}

// The playoff bracket (bracket.html) opens to everyone once the regular season
// is over; before that only Mauno sees the link, for a preview.
function showBracketLinks(stats) {
  if (!seasonOver(stats) && me() !== "Mauno") return;
  document.querySelectorAll(".bracket-link").forEach(el => { el.hidden = false; });
}

// The season's Wrapped (wrapped.html) opens once the regular season is over.
// In the ?final preview the link keeps ?final, so Wrapped previews too.
function showWrappedLinks(stats) {
  if (!seasonOver(stats)) return;
  document.querySelectorAll(".wrapped-link").forEach(el => {
    el.hidden = false;
    if (finalPreview()) el.querySelector("a").href = "wrapped.html?final";
  });
}

// 2 points per playoff pick that's in a playoff spot
function playoffPoints(league, teams) {
  const inSpot = new Set(teams.filter(t => t.inPlayoffs).map(t => t.abbrev));
  return Object.fromEntries(league.managers.map(m =>
    [m, ((league.playoffs || {})[m] || []).filter(a => inSpot.has(String(a).toUpperCase())).length * 2]));
}

// Cap hits come from two places: data/caphits.json, looked up on CapFreeze a few
// players a day by the stats update (by NHL id), and league.capHits, entered by
// hand ("Name", "Name (TEAM)" or id -> millions, or "ELC" for entry-level
// contracts, which aren't eligible for €/point). Hand entries win.
function applyCapHits(league, stats) {
  const warnings = [];
  const looked = (league.lookedUpCaps && league.lookedUpCaps.players) || {};
  for (const item of stats.skaters) {
    const e = looked[item.id];
    if (!e) continue;
    item.capSource = "CapFreeze";
    // Guessed ELCs (age-based) are listed for checking; ones inferred from a
    // complete non-ELC list (e.via set) are taken as known
    if (e.elc) { item.elc = true; item.elcAssumed = !e.via; item.capIfNotElc = e.cap; }
    else item.cap = e.cap;
  }
  for (const [key, val] of Object.entries(league.capHits || {})) {
    const { item, warning } = resolve(key, stats.skaters, "skater");
    if (warning) warnings.push(`capHits: ${warning}`);
    if (!item) continue;
    item.capSource = "league.json";
    item.elcAssumed = false;
    if (String(val).toUpperCase() === "ELC") { item.elc = true; delete item.cap; }
    else { item.elc = false; item.cap = Number(val); }
  }
  return warnings;
}

// Players whose cap hit isn't entered yet but who would beat the best known
// €/point pick if paid the league minimum. Fill these in until the list is empty.
function valueCandidates(league, stats, best, limit = 12) {
  const minCap = league.minCap || 0.85;
  const draftCutoff = Math.floor(stats.season / 10000) - 3;
  const all = stats.skaters
    .filter(s => s.cap === undefined && !s.elc && s.p > 0 && (!best || costValue(s.p, minCap) > best.value))
    .sort((a, b) => b.p - a.p || a.gp - b.gp)
    .map(s => ({
      item: s,
      // Above this cap hit the player can't beat the current best
      maxCap: best && best.value > -Infinity ? s.p * -best.value : null,
      likelyElc: s.rookie || (s.draft && s.draft >= draftCutoff),
    }));
  return { list: all.slice(0, limit), total: all.length };
}

// Every eligible player, best first. For €/point only players with a known cap
// hit count.
function rankedPicks(cat, stats) {
  const pool = { skater: stats.skaters, goalie: stats.goalies, team: stats.teams }[cat.kind];
  let candidates;
  if (cat.key === "value") {
    candidates = pool.filter(s => s.cap && !s.elc).map(s => ({ item: s, cap: s.cap, value: costValue(s.p, s.cap) }));
  } else {
    candidates = pool.filter(x => !cat.check || !cat.check(x))
      .map(x => ({ item: x, value: cat.value(x), tb: cat.tiebreak && cat.tiebreak(x) }));
  }
  candidates.sort(compareEntries);
  return candidates;
}

// The best pick each manager could have made in this season's pick order
// (league.pickOrder): everyone gets the best player nobody ahead of them took.
// Without a pick order, just the single best pick.
function bestPicks(cat, league, stats) {
  const ranked = rankedPicks(cat, stats);
  const order = (league.pickOrder || {})[cat.key];
  if (!order) return ranked.slice(0, 1);
  return order.map((manager, i) => ({ manager, slot: i + 1, ...ranked[i] }));
}

function computeStandings(league, stats) {
  const capWarnings = applyCapHits(league, stats);
  const results = CATEGORIES.map(cat => ({ cat, entries: scoreCategory(cat, league, stats), best: bestPicks(cat, league, stats) }));
  const value = results.find(r => r.cat.key === "value");
  value.candidates = valueCandidates(league, stats, value.best[0]?.item ? value.best[0] : null);
  value.capWarnings = capWarnings;
  const table = league.managers.map(manager => {
    const byCat = {};
    for (const { cat, entries } of results) {
      byCat[cat.key] = entries.filter(e => e.manager === manager).reduce((s, e) => s + e.points, 0);
    }
    return { manager, byCat, total: Object.values(byCat).reduce((a, b) => a + b, 0) };
  });
  table.sort((a, b) => b.total - a.total);
  for (const row of table) row.place = 1 + table.filter(o => o.total > row.total).length;
  return { results, table };
}

// ---------- rendering ----------

const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const SHORT = { goals: "G", points: "P", finnish: "FIN", gsax: "GSAx", pim: "PIM", rookies: "ROO", presidents: "PRES", value: "€/P" };

function fmtValue(cat, e) {
  if (!e.item) return "–";
  if (cat.kind === "team") return `${e.item.pts} pts · ${e.item.gp} GP`;
  if (cat.key === "value") return e.cap ? `${costText(e.value)} <small>${e.value > -Infinity ? "k€/P " : ""}(${e.cap} M / ${e.item.p} P)</small>` : "–";
  const v = cat.value(e.item);
  const shown = cat.decimals ? v.toFixed(cat.decimals) : v;
  const tb = cat.tiebreak ? ` · ${cat.tiebreak(e.item)} G` : "";
  return `${cat.decimals && v > 0 ? "+" : ""}${shown} <small>${cat.unit}${tb} · ${e.item.gp} GP</small>`;
}

function pickLabel(cat, e) {
  if (e.item) return cat.kind === "team" ? esc(e.item.name) : `${esc(e.item.name)} <small>${esc(e.item.team)}</small>${outBadge(e.item.id)}`;
  return esc(typeof e.pick === "object" ? e.pick.player : e.pick);
}

// Seasons archived by the stats update in data/seasons/ (none until the first one ends)
async function loadSeasonIndex() {
  return ((await loadJSON("data/seasons/index.json").catch(() => null)) || {}).seasons || [];
}
async function showPastSeasonsLink() {
  if (!finalPreview() && !(await loadSeasonIndex()).length) return;
  document.querySelectorAll(".seasons-link").forEach(el => { el.hidden = false; });
}

// Winner banner of a finished season. The trophy replays the confetti.
function bannerHTML(league, season, rows, note = "") {
  const winners = rows.filter(r => r.place === 1);
  const names = winners.map(r => esc(r.manager)).join(" and ");
  const runnerUp = rows.find(r => r.place > 1);
  return `
    <div class="banner">
      <button type="button" class="trophy" aria-label="Celebrate again" title="Celebrate again">🏆</button>
      <div>
        <div class="banner-title">${names} ${winners.length > 1 ? "share" : "wins"} the ${seasonLabel(season)} ${esc(league.name)}</div>
        <div class="muted">${winners.length > 1
          ? `${winners[0].total} points and ${winners[0].wins} category wins each`
          : rows.decidedByWins
            ? `${winners[0].total} points, level with ${esc(runnerUp.manager)}; won on category wins (${winners[0].wins} vs ${runnerUp.wins})`
            : `${winners[0].total} points${runnerUp ? ` · runner-up ${esc(runnerUp.manager)} ${runnerUp.total}` : ""}`}${note}</div>
      </div>
    </div>`;
}

// Celebration bursting from the banner's trophy (or a winning card), in the
// theme's own style: paper confetti in Newspaper, neon sparks in Vaporwave,
// a full-screen aurora in Northern lights, colored confetti everywhere else.
// Skipped when the device asks for reduced motion.
function celebrate(from) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const theme = document.documentElement.dataset.theme;
  if (theme === "aurora") return auroraBurst();
  const css = getComputedStyle(document.documentElement);
  const series = ["--s1", "--s2", "--s3", "--s4"].map(v => css.getPropertyValue(v).trim());
  const gold = css.getPropertyValue("--gold").trim();
  burst(from, theme === "vaporwave" ? SPARKS([...series, "#ffffff"])
    : theme === "newspaper" ? PAPER : CONFETTI([...series, gold]));
}

// Northern lights: a CSS-animated aurora over the whole screen (.aurora-burst in style.css)
function auroraBurst() {
  const el = document.createElement("div");
  el.className = "aurora-burst";
  el.setAttribute("aria-hidden", "true");
  document.body.append(el);
  el.addEventListener("animationend", () => el.remove());
}

// Particle styles for burst(). Each says how many bits, how they fly
// (speed, gravity, drag), how long the show lasts and how one bit is drawn.
const CONFETTI = colors => ({
  count: 180, speed: [6, 17], gravity: 0.3, drag: 0.985, length: 4200, colors,
  draw(ctx, b) {
    ctx.rotate(b.rot);
    ctx.scale(1, Math.cos(b.rot * 2));  // tumbling
    ctx.fillStyle = b.color;
    ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
  },
});
// Newsprint scraps: bigger, slower, fluttering side to side as they fall
const PAPER = {
  count: 110, speed: [5, 12], gravity: 0.16, drag: 0.965, length: 5200, flutter: 0.25,
  colors: ["#f6f1e4", "#ece4d2", "#ddd3bc", "#f6f1e4", "#8b1e1e"],
  draw(ctx, b) {
    ctx.rotate(b.rot);
    ctx.scale(1, Math.cos(b.rot * 1.5));
    const w = b.w * 1.6, h = b.h * 1.4;
    ctx.fillStyle = b.color;
    ctx.fillRect(-w / 2, -h / 2, w, h);
    // A few grey lines of "print" on the light scraps
    if (b.color !== "#8b1e1e") {
      ctx.fillStyle = "rgb(28 26 23 / 0.35)";
      for (let y = -h / 2 + 3; y < h / 2 - 2; y += 3) ctx.fillRect(-w / 2 + 2, y, w - 4, 0.8);
    }
  },
};
// Neon sparks: short glowing streaks drawn along their direction of travel,
// added together ("lighter") so overlapping sparks get brighter
const SPARKS = colors => ({
  count: 150, speed: [8, 18], gravity: 0.12, drag: 0.955, length: 2600, colors, composite: "lighter",
  draw(ctx, b) {
    ctx.strokeStyle = b.color;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-b.vx * 2.2, -b.vy * 2.2);  // tail points back where it came from
    // Glow: a wide faint stroke under a thin bright one (cheaper than canvas blur on phones)
    ctx.globalAlpha *= 0.3; ctx.lineWidth = 7; ctx.stroke();
    ctx.globalAlpha /= 0.3; ctx.lineWidth = 2; ctx.stroke();
  },
});

// Shared particle engine: bits fly out of `from` (or the upper middle of the
// screen) on a full-screen canvas that removes itself when the show is over.
function burst(from, style) {
  const canvas = document.createElement("canvas");
  canvas.className = "confetti";
  canvas.setAttribute("aria-hidden", "true");
  document.body.append(canvas);
  const w = innerWidth, h = innerHeight, dpr = devicePixelRatio || 1;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  const box = from ? from.getBoundingClientRect() : { left: w / 2, top: h / 3, width: 0, height: 0 };
  const x0 = box.left + box.width / 2, y0 = box.top + box.height / 2;
  const [lo, hi] = style.speed;
  const bits = Array.from({ length: style.count }, (_, i) => {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 2.2, speed = lo + Math.random() * (hi - lo);
    return { x: x0, y: y0, vx: Math.cos(angle) * speed + (Math.random() - 0.5) * 3, vy: Math.sin(angle) * speed,
      w: 5 + Math.random() * 5, h: 8 + Math.random() * 6, rot: Math.random() * 6, spin: (Math.random() - 0.5) * 0.35,
      phase: Math.random() * 6, color: style.colors[i % style.colors.length] };
  });
  const start = performance.now(), length = style.length;
  const frame = now => {
    const age = now - start;
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = style.composite || "source-over";
    ctx.globalAlpha = Math.max(0, Math.min(1, (length - age) / 1000));  // fade out over the last second
    for (const b of bits) {
      b.vy += style.gravity; b.vx *= style.drag; b.vy *= style.drag;
      if (style.flutter) b.vx += Math.sin(age / 220 + b.phase) * style.flutter;
      b.x += b.vx; b.y += b.vy; b.rot += b.spin;
      ctx.save();
      ctx.translate(b.x, b.y);
      style.draw(ctx, b);
      ctx.restore();
    }
    if (age < length) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}

// ---------- shared page helpers ----------

// Fixed categorical order (validated palette slots 1-4), by manager order in
// league.json, so a manager keeps the same color on every page.
const SERIES = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)"];
const managerColor = (league, m) => SERIES[league.managers.indexOf(m) % SERIES.length];
// The manager's color as a CSS variable (--mc) on their row, so a theme can tint
// that manager's numbers (Vaporwave colors each total in its manager's color).
// Empty for a name not in this league, so the theme falls back to its accent.
const mcStyle = (league, m) => league.managers.includes(m) ? ` style="--mc:${managerColor(league, m)}"` : "";

const seasonLabel = season => `${String(season).slice(0, 4)}–${String(season).slice(6)}`;
const fmtDay = (iso, opts = { weekday: "short", day: "numeric", month: "short" }) =>
  new Date(iso + "T12:00:00").toLocaleDateString("en-GB", opts);

// Per-device settings and small bits of remembered state (localStorage can be
// unavailable, e.g. in private mode, so every access is guarded)
const SETTINGS_KEY = "anari-settings";
const SETTING_DEFAULTS = {
  cards: "hidden",     // last game night cards: "hidden" | "revealed"
  me: "",              // which manager this device belongs to ("" = just watching)
  spoilerFree: false,  // cover last night's results until your card is turned
  theme: "auto",       // color theme: "auto" (follow device) | "light" | "dark" | "vaporwave" | "newspaper" | "aurora" | "contrast" (applied by theme.js)
};
function getSettings() {
  try { return { ...SETTING_DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") }; }
  catch { return { ...SETTING_DEFAULTS }; }
}
function setSetting(key, value) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...getSettings(), [key]: value })); } catch { /* not saved */ }
}
function readStore(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function writeStore(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* not saved */ }
}

// ---------- "This is me" ----------

const me = () => getSettings().me || "";
const meClass = m => (m && m === me() ? " me" : "");
// Managers with this device's manager first, the rest in their usual order
const meFirst = managers => [...managers].sort((a, b) => (b === me()) - (a === me()));

// ---------- spoiler-free mode ----------

const FLIPPED_KEY = "anari-flipped";    // { date, managers: [...] } turned on the Last round page
const SPOILER_OK_KEY = "anari-spoiler-ok"; // date the viewer chose "show anyway"

// Has this device seen last night's results? (Your own card turned, or every
// card if you haven't said who you are, or "show anyway" for that night.)
function resultsUnlocked(league, nightDate) {
  const s = getSettings();
  if (!s.spoilerFree || s.cards === "revealed") return true;
  if (readStore(SPOILER_OK_KEY, null) === nightDate) return true;
  const seen = readStore(FLIPPED_KEY, {});
  const turned = seen.date === nightDate ? seen.managers || [] : [];
  return s.me ? turned.includes(s.me) : league.managers.every(m => turned.includes(m));
}

// Covers the given elements with a "turn your card first" box until unlocked.
async function spoilerGate(league, elements, nightDate) {
  if (!getSettings().spoilerFree) return;
  if (!nightDate) {
    try { nightDate = (await loadJSON("data/lastnight.json")).date; } catch { return; }
  }
  if (resultsUnlocked(league, nightDate)) return;
  const els = elements.filter(Boolean);
  els.forEach(el => el.classList.add("spoiler-hidden"));
  const cover = document.createElement("div");
  cover.className = "spoiler-cover card";
  cover.innerHTML = `
    <b>Spoiler-free mode</b>
    <p class="muted">Results from ${fmtDay(nightDate)} are hidden until you turn ${me() ? "your card" : "the cards"} on
      <a href="round.html">Last round</a>.</p>
    <button type="button">Show anyway</button>`;
  cover.querySelector("button").addEventListener("click", () => {
    writeStore(SPOILER_OK_KEY, nightDate);
    unlockSpoilers();
  });
  els[0].before(cover);
}

function unlockSpoilers() {
  document.querySelectorAll(".spoiler-cover").forEach(el => el.remove());
  document.querySelectorAll(".spoiler-hidden").forEach(el => el.classList.remove("spoiler-hidden"));
}

// league.json plus the cap hits looked up so far (missing files are fine)
async function loadLeague() {
  const [league, caps, avail] = await Promise.all([
    loadJSON("league.json"), loadJSON("data/caphits.json").catch(() => null),
    loadJSON("data/availability.json").catch(() => null),
  ]);
  league.lookedUpCaps = caps;
  AVAILABILITY = (avail && avail.players) || {};
  return league;
}

// Picked players who've missed their team's latest games (injury, scratch or
// suspension), from data/availability.json, plus IR/LTIR from CapFreeze.
// Goalies only from 3 in a row, since a backup starting once or twice is normal.
let AVAILABILITY = {};
const IR_LABEL = { IR: "IR", LTIR: "LTIR", SELTIR: "LTIR, season" };
function missedGames(id) {
  const a = AVAILABILITY[id];
  return a && (a.status || a.missed >= (a.kind === "goalie" ? 3 : 1)) ? a : null;
}
function irText(a) {
  return a.status ? `On ${a.status === "SELTIR" ? "season-ending LTIR" : a.status} (CapFreeze, since ${fmtDay(a.since, { day: "numeric", month: "short" })})` : "";
}
function outBadge(id) {
  const a = missedGames(id);
  if (!a) return "";
  const since = a.lastPlayed ? `Last played ${fmtDay(a.lastPlayed, { weekday: "short", day: "numeric", month: "short" })}` : "No games this season";
  const title = [irText(a), `${since}; ${a.team} has played ${a.missed} game${a.missed === 1 ? "" : "s"} since`].filter(Boolean).join(". ");
  return ` <span class="out" title="${esc(title)}">${a.status ? `${IR_LABEL[a.status] || esc(a.status)}${a.missed ? " · " : ""}` : ""}${a.missed ? `missed ${a.missed}` : ""}</span>`;
}

async function loadJSON(path) {
  const r = await fetch(`${path}?t=${Date.now()}`);
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}

function showError(err) {
  console.error(err);
  document.querySelector("main").insertAdjacentHTML("beforeend",
    `<p class="warn">Could not load data: ${esc(err.message)}</p>`);
}
