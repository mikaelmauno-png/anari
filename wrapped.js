// Season Wrapped: the finished season told as a swipeable story, one slide at
// a time, the same for the whole league. Linked from the standings once the
// season is over and from Past seasons. ?season=20262027 opens an archived
// season; ?final previews the current one as if it had ended.
//
// Everything is worked out in the browser from files the stats update already
// writes. The only extra is the empty-net totals (emptynet.json), which the
// update fetches once, when the season ends.

// ---------- loading ----------

// The season to show and everything the slides need. Missing extras (daily
// standings, game logs, empty-net totals) are null; their slides are skipped.
async function loadWrapped() {
  const archived = await loadSeasonIndex();
  const wanted = Number(new URLSearchParams(location.search).get("season"));
  if (wanted && archived.includes(wanted)) return loadArchived(wanted);

  const stats = await loadJSON("data/stats.json");
  // The current season once it's over and archived: the archive has the empty-net totals
  if (archived.includes(stats.season)) return loadArchived(stats.season);
  if (finalPreview()) {
    const [league, daily, logs, emptyNet] = await Promise.all([
      loadLeague(),
      loadJSON("data/history/daily.json").catch(() => null),
      loadJSON("data/gamelogs.json").catch(() => null),
      loadJSON("data/emptynet.json").catch(() => null),
    ]);
    AVAILABILITY = {};  // no missed-games badges in a season summary
    // The real totals are only fetched at season end, so the preview makes up
    // believable ones and labels them as demo numbers
    const demo = !emptyNet;
    return { league, stats, daily, logs, emptyNet: emptyNet || demoEmptyNet(stats), demo, preview: true };
  }
  // Mid-season without ?final: the latest finished season, if any
  if (archived.length) return loadArchived(archived[0]);
  return null;
}

async function loadArchived(season) {
  const dir = `data/seasons/${season}`;
  const optional = name => loadJSON(`${dir}/${name}`).catch(() => null);
  const [league, stats, caps, daily, logs, emptyNet] = await Promise.all([
    loadJSON(`${dir}/league.json`), loadJSON(`${dir}/stats.json`), optional("caphits.json"),
    optional("daily.json"), optional("gamelogs.json"), optional("emptynet.json"),
  ]);
  league.lookedUpCaps = caps;
  return { league, stats, daily, logs, emptyNet, demo: false, preview: false };
}

// Made-up empty-net totals for the preview: a small, fixed share of each
// skater's goals and points. "Random" per player but the same on every load.
function demoEmptyNet(stats) {
  const players = {};
  for (const s of stats.skaters) {
    // Two numbers between 0 and 1 from the player id (a simple integer hash)
    const r1 = (Math.imul(s.id, 2654435761) >>> 0) % 1000 / 1000;
    const r2 = (Math.imul(s.id + 7, 2246822519) >>> 0) % 1000 / 1000;
    const g = Math.min(s.g, Math.floor(s.g * 0.18 * r1 + r1 * 0.9));
    const p = Math.min(s.p, g + Math.floor((s.p - s.g) * 0.08 * r2 + r2 * 0.6));
    if (g || p) players[s.id] = [g, p];
  }
  return { players };
}

// ---------- the numbers ----------

const itemKey = item => item.id ?? item.abbrev;
const itemName = item => item.name || item.abbrev;
// Unique managers who picked the player in a game log, in pick order
const logManagers = log => [...new Set(log.picks.map(p => p.manager))];

// A pick's stat in its category's own terms, e.g. "41 G", "+12.30 GSAx"
function statText(cat, item) {
  if (cat.kind === "team") return `${item.pts} pts, #${item.rank} overall`;
  if (cat.key === "value") return item.cap ? `${costText(costValue(item.p, item.cap))} k€/P` : "–";
  const v = cat.value(item);
  return cat.decimals ? `${v > 0 ? "+" : ""}${v.toFixed(cat.decimals)} ${cat.unit}` : `${v} ${cat.unit}`;
}

// The race: days each manager led, how often the lead changed, the biggest
// lead and the biggest deficit the winner came back from. From the standings
// after every day (in-season points, without the playoff picks).
function raceStats(league, days, winner) {
  const lead = Object.fromEntries(league.managers.map(m => [m, 0]));
  for (const d of days) for (const m of d.first) lead[m]++;
  // Skip the opening week: with nearly everything tied, totals and leads are noise
  const counted = days.slice(Math.min(7, days.length - 1));

  let changes = 0, prevKey = null, leaderSince = counted[0].date;
  let biggestLead = null, deficit = { gap: 0 };
  for (const d of counted) {
    // Who's in first, as one string so a change is easy to spot (ties count)
    const key = d.first.slice().sort().join("+");
    if (prevKey !== null && key !== prevKey) { changes++; leaderSince = d.date; }
    prevKey = key;
    const totals = d.table.map(r => r.total).sort((a, b) => b - a);
    if (d.first.length === 1 && (!biggestLead || totals[0] - totals[1] > biggestLead.gap)) {
      biggestLead = { manager: d.first[0], gap: totals[0] - totals[1], date: d.date };
    }
    const behind = totals[0] - d.table.find(r => r.manager === winner).total;
    if (behind > deficit.gap) deficit = { gap: behind, date: d.date };
  }
  return { lead, changes, leaderSince, finalLeaders: counted[counted.length - 1].first, biggestLead, deficit, days: days.length };
}

// Points left on the table: for each pick, the best player in the category who
// was still available at that manager's turn (not taken by anyone picking
// earlier in league.pickOrder, nor by the manager's own other picks), and the
// category points that player would have scored instead, everyone else's
// picks unchanged.
function regretStats(league, stats, results) {
  const perManager = Object.fromEntries(league.managers.map(m => [m, { manager: m, regrets: [], lost: 0 }]));
  // One copy of the league per manager, with all their better picks swapped in
  const perfect = Object.fromEntries(league.managers.map(m => [m, JSON.parse(JSON.stringify(league))]));

  for (const { cat, entries } of results) {
    const order = (league.pickOrder || {})[cat.key] || league.managers;
    const ranked = rankedPicks(cat, stats);
    for (const e of entries) {
      // Skip picks that can't be scored (not found, or no cap hit for €/point)
      if (!e.item || (cat.key === "value" && !e.cap)) continue;
      const slot = order.indexOf(e.manager);
      const taken = new Set(entries
        .filter(o => o !== e && o.item && (o.manager === e.manager || order.indexOf(o.manager) < slot))
        .map(o => itemKey(o.item)));
      const best = ranked.find(c => !taken.has(itemKey(c.item)));
      // compareEntries < 0 means `best` ranks strictly ahead of the actual pick
      if (!best || compareEntries(best, e) >= 0) continue;

      // Score the category again with just this one pick swapped
      const picks = [].concat(league.picks[cat.key][e.manager]);
      const index = picks.indexOf(e.pick);
      const swapIn = cat.kind === "team" ? best.item.abbrev : best.item.id;
      const swapped = JSON.parse(JSON.stringify(league));
      swapped.picks[cat.key][e.manager] = picks.map((p, i) => i === index ? swapIn : p);
      const after = scoreCategory(cat, swapped, stats).find(o => o.manager === e.manager && o.item && itemKey(o.item) === itemKey(best.item));
      const lostPts = (after ? after.points : e.points) - e.points;

      const mine = perfect[e.manager].picks[cat.key];
      mine[e.manager] = [].concat(mine[e.manager]).map((p, i) => i === index ? swapIn : p);
      perManager[e.manager].regrets.push({ cat, entry: e, best, lostPts });
      perManager[e.manager].lost += lostPts;
    }
  }
  // Where each manager would have finished with all their better picks
  for (const m of league.managers) {
    const pm = perManager[m];
    pm.regrets.sort((a, b) => b.lostPts - a.lostPts);
    if (!pm.lost) continue;
    const rows = finalStandings(perfect[m], stats).rows;
    const row = rows.find(r => r.manager === m);
    const next = rows.find(r => r.manager !== m && (row.place === 1 ? true : r.place === 1));
    pm.ifPerfect = { place: row.place, total: row.total, margin: Math.abs(row.total - next.total) };
  }
  return league.managers.map(m => perManager[m]).sort((a, b) => b.lost - a.lost);
}

// Empty-net goals and points of the picks in the scoring categories. Goals
// count for the goals category; the points categories use empty-net points.
const EN_CATS = ["goals", "points", "finnish", "rookies", "value"];
function emptyNetStats(league, stats, results, emptyNet) {
  const en = id => emptyNet.players[id] || [0, 0];
  const rows = [];
  for (const { cat, entries } of results) {
    if (!EN_CATS.includes(cat.key)) continue;
    for (const e of entries) {
      if (!e.item) continue;
      const [g, p] = en(e.item.id);
      const isGoals = cat.key === "goals";
      const total = isGoals ? e.item.g : e.item.p;
      rows.push({ cat, manager: e.manager, item: e.item, enG: g, enP: p,
        counted: isGoals ? g : p, total, share: total ? (isGoals ? g : p) / total : 0 });
    }
  }
  // Each manager's empty-net points over their distinct players (McDavid picked
  // for both goals and points counts once)
  const perManager = league.managers.map(m => {
    const seen = new Map(rows.filter(r => r.manager === m).map(r => [r.item.id, r]));
    return { manager: m, enG: [...seen.values()].reduce((s, r) => s + r.enG, 0), enP: [...seen.values()].reduce((s, r) => s + r.enP, 0) };
  }).sort((a, b) => b.enP - a.enP || b.enG - a.enG);
  // The pick who leaned on the empty net the most, as a share of their category stat
  const cheapest = rows.filter(r => r.counted > 0).sort((a, b) => b.share - a.share || b.counted - a.counted)[0];
  // League-wide context: the NHL leader in empty-net points
  const [leaderId, [lg, lp]] = Object.entries(emptyNet.players).sort((a, b) => b[1][1] - a[1][1] || b[1][0] - a[1][0])[0] || [null, [0, 0]];
  const leader = leaderId && stats.skaters.find(s => String(s.id) === String(leaderId));
  return { rows, perManager, cheapest, leader: leader ? { item: leader, enG: lg, enP: lp } : null };
}

// Single games by any pick: the biggest scoring night, hat tricks, the most
// penalty minutes, and the best and worst goalie nights (GSAx).
function nightStats(logs) {
  const all = Object.values(logs.logs);
  const games = kind => all.filter(l => l.kind === kind).flatMap(l => l.games.map(g => ({ ...g, log: l })));
  const skaters = games("skater"), goalies = games("goalie");
  const top = (list, by) => list.slice().sort(by)[0] || null;
  return {
    points: top(skaters, (a, b) => b.p - a.p || b.g - a.g),
    hatTricks: skaters.filter(g => g.g >= 3).sort((a, b) => a.date.localeCompare(b.date)),
    pim: top(skaters.filter(g => g.pim > 0), (a, b) => b.pim - a.pim),
    bestGoalie: top(goalies, (a, b) => b.gsax - a.gsax),
    worstGoalie: top(goalies, (a, b) => a.gsax - b.gsax),
  };
}

// Playoff picks: teams everyone backed that missed, lone believers, and teams
// that made it with nobody's support.
function playoffStats(league, stats) {
  const made = new Set(stats.teams.filter(t => t.inPlayoffs).map(t => t.abbrev));
  const pickers = {};
  for (const m of league.managers) {
    for (const a of (league.playoffs || {})[m] || []) (pickers[String(a).toUpperCase()] ||= []).push(m);
  }
  const team = ab => stats.teams.find(t => t.abbrev === ab) || { abbrev: ab, name: ab };
  const n = league.managers.length;
  return {
    hits: league.managers.map(m => ({ manager: m, hits: ((league.playoffs || {})[m] || []).filter(a => made.has(String(a).toUpperCase())).length,
      of: ((league.playoffs || {})[m] || []).length })).sort((a, b) => b.hits - a.hits),
    everyoneWrong: Object.keys(pickers).filter(ab => pickers[ab].length === n && !made.has(ab)).map(team),
    loneRight: Object.keys(pickers).filter(ab => pickers[ab].length === 1 && made.has(ab)).map(ab => ({ team: team(ab), manager: pickers[ab][0] })),
    loneWrong: Object.keys(pickers).filter(ab => pickers[ab].length === 1 && !made.has(ab)).map(ab => ({ team: team(ab), manager: pickers[ab][0] })),
    nobody: [...made].filter(ab => !pickers[ab]).map(team),
  };
}

// ---------- slides ----------
//
// Each slide is { html, mc?, celebrate? }: its content, an optional manager
// whose color tints the slide, and whether to fire the confetti when it opens.

const mgr = (league, m) => `<span class="wr-mgr"${mcStyle(league, m)}>${esc(m)}</span>`;
const mgrs = (league, list) => list.map(m => mgr(league, m)).join(" & ");
const day = iso => fmtDay(iso, { day: "numeric", month: "short" });
const plural = (n, word, many = word + "s") => `${n} ${n === 1 ? word : many}`;
const gameLine = g => `${g.home ? "vs" : "at"} ${esc(g.opp)}, ${day(g.date)}`;

function introSlide(league, stats, data) {
  return { html: `
    <p class="wr-kicker">${esc(league.name)} · ${seasonLabel(stats.season)}</p>
    <h2 class="wr-title">Season Wrapped</h2>
    <p class="wr-lead">${league.managers.length} managers, ${CATEGORIES.length} categories, 82 games.
      Here's how it went.</p>
    ${data.preview ? `<p class="wr-note">Preview: the season isn't over yet, so these are the numbers so far.</p>` : ""}
    <p class="wr-hint">Tap the right side or swipe for the next slide</p>` };
}

function raceSlides(league, race, winners) {
  const order = league.managers.slice().sort((a, b) => race.lead[b] - race.lead[a]);
  const max = Math.max(1, ...Object.values(race.lead));
  const topDays = race.lead[order[0]];
  const slides = [{
    mc: order[0],
    html: `
      <p class="wr-kicker">The race</p>
      <h2 class="wr-title">${mgr(league, order[0])} spent <span class="wr-big">${topDays}</span> days in first</h2>
      <div class="wr-bars">${order.map(m => `
        <div class="wr-bar-row"${mcStyle(league, m)}>
          <span class="wr-bar-name">${esc(m)}</span>
          <span class="wr-bar"><span style="width:${Math.round(race.lead[m] / max * 100)}%"></span></span>
          <span class="wr-bar-n">${race.lead[m]}</span>
        </div>`).join("")}</div>
      <p class="wr-lead">First place changed hands <b>${plural(race.changes, "time")}</b>${race.changes
        ? `. ${mgrs(league, race.finalLeaders)} ${race.finalLeaders.length > 1 ? "have" : "has"} been on top since ${day(race.leaderSince)}.`
        : `: ${mgrs(league, race.finalLeaders)} led from the opening week to the end.`}</p>
      <p class="wr-note">Out of ${race.days} days, by the standings after each day's games. Ties count for everyone tied; the opening week doesn't count for lead changes.</p>`,
  }];

  // Biggest lead, and whether the winner had to come back
  const bl = race.biggestLead;
  const winner = winners[0];
  const blew = bl && !winners.includes(bl.manager);
  slides.push({
    mc: blew ? bl.manager : winner,
    html: `
      <p class="wr-kicker">Swings</p>
      ${bl ? `<div class="wr-stat">
        <div class="wr-stat-n">${bl.gap}</div>
        <div class="wr-stat-label">points: the biggest lead of the season, ${mgr(league, bl.manager)} on ${day(bl.date)}${blew ? ". It didn't last." : ""}</div>
      </div>` : ""}
      ${race.deficit.gap > 2 ? `<div class="wr-stat">
        <div class="wr-stat-n">−${race.deficit.gap}</div>
        <div class="wr-stat-label">${mgr(league, winner)}'s deepest hole, on ${day(race.deficit.date)}. ${winners.length > 1 ? "Still finished on top." : "Came back to win anyway."}</div>
      </div>` : race.deficit.gap
        ? `<p class="wr-lead">${mgr(league, winner)} was never more than ${plural(race.deficit.gap, "point")} behind after the opening week.</p>`
        : `<p class="wr-lead">${mgr(league, winner)} was never behind after the opening week.</p>`}`,
  });
  return slides;
}

function nightsSlide(league, nights) {
  const tile = (label, g, value, detail) => !g ? "" : `
    <div class="wr-tile"${mcStyle(league, logManagers(g.log)[0])}>
      <div class="wr-tile-label">${label}</div>
      <div class="wr-tile-n">${value}</div>
      <div><b>${esc(g.log.name)}</b> <span class="wr-muted">${gameLine(g)}</span></div>
      <div class="wr-muted">${detail} · ${mgrs(league, logManagers(g.log))}</div>
    </div>`;
  const p = nights.points, b = nights.bestGoalie, w = nights.worstGoalie;
  return { html: `
    <p class="wr-kicker">Big nights</p>
    <h2 class="wr-title">The best (and worst) single games by your picks</h2>
    <div class="wr-tiles">
      ${tile("Biggest scoring night", p, `${p?.p} P`, `${p?.g} G ${p?.a} A`)}
      ${tile("Best goalie night", b, `${b?.gsax > 0 ? "+" : ""}${b?.gsax.toFixed(2)}`, `GSAx · ${b?.sa - b?.ga} saves on ${b?.sa}`)}
      ${tile("Most penalty minutes", nights.pim, `${nights.pim?.pim} PIM`, "in one game")}
      ${tile("Worst goalie night", w, `${w?.gsax.toFixed(2)}`, `GSAx · ${w?.ga} goals on ${w?.sa} shots`)}
    </div>
    <p class="wr-lead">${nights.hatTricks.length
      ? `${plural(nights.hatTricks.length, "hat trick")} by league picks: ${[...new Set(nights.hatTricks.map(g => g.log.name))].map(n =>
          `${esc(n)}${nights.hatTricks.filter(g => g.log.name === n).length > 1 ? ` ×${nights.hatTricks.filter(g => g.log.name === n).length}` : ""}`).join(", ")}.`
      : "Not a single hat trick by a league pick."}</p>` };
}

function emptyNetSlide(league, en, demo) {
  const c = en.cheapest;
  return {
    mc: c?.manager,
    html: `
      <p class="wr-kicker">Cheap points</p>
      ${c ? `<h2 class="wr-title"><span class="wr-big">${c.counted}</span> of ${esc(c.item.name)}'s ${c.total} ${c.cat.key === "goals" ? "goals" : "points"} came with the net empty</h2>
        <p class="wr-lead">That's ${Math.round(c.share * 100)}%, the most of any pick (${mgr(league, c.manager)}, ${esc(c.cat.label.toLowerCase())}).</p>`
        : `<h2 class="wr-title">Not one empty-net point by a league pick</h2>`}
      <table class="wr-table">
        <thead><tr><th>Manager</th><th title="Empty-net goals">EN goals</th><th title="Empty-net points">EN points</th></tr></thead>
        <tbody>${en.perManager.map(r => `<tr${mcStyle(league, r.manager)}><th scope="row">${mgr(league, r.manager)}</th><td>${r.enG}</td><td>${r.enP}</td></tr>`).join("")}</tbody>
      </table>
      ${en.leader ? `<p class="wr-note">NHL leader: ${esc(en.leader.item.name)} (${esc(en.leader.item.team)}), ${plural(en.leader.enP, "empty-net point")}.</p>` : ""}
      <p class="wr-note">Picks in the goals, points, Finnish, rookie and €/point categories; a player picked twice counts once.</p>
      ${demo ? `<p class="wr-demo">Demo numbers: the real empty-net totals are fetched when the season ends.</p>` : ""}`,
  };
}

function regretSlides(league, regrets) {
  const worst = regrets[0];
  if (!worst || !worst.lost) {
    return [{ html: `<p class="wr-kicker">Points left on the table</p>
      <h2 class="wr-title">Nobody could have done better with the players still available. Remarkable.</h2>` }];
  }
  const line = r => `
    <li>
      <span class="wr-muted">${esc(r.cat.label)}</span><br>
      Took <b>${esc(itemName(r.entry.item))}</b> (${statText(r.cat, r.entry.item)}).
      <b>${esc(itemName(r.best.item))}</b> was still there (${statText(r.cat, r.best.item)})${r.lostPts ? `: <b class="wr-loss">+${r.lostPts}</b>` : ", but it wouldn't have changed the points"}.
    </li>`;
  const ifText = pm => !pm.ifPerfect ? "" : pm.ifPerfect.place === 1
    ? `With all of them: <b>1st place</b>, by ${plural(pm.ifPerfect.margin, "point")}.`
    : `With all of them: still ${ordinal(pm.ifPerfect.place)}, ${plural(pm.ifPerfect.margin, "point")} short of first.`;
  return [{
    mc: worst.manager,
    html: `
      <p class="wr-kicker">Points left on the table</p>
      <h2 class="wr-title">${mgr(league, worst.manager)} left <span class="wr-big">${worst.lost}</span> category points on the table</h2>
      <ul class="wr-list">${worst.regrets.filter(r => r.lostPts).slice(0, 3).map(line).join("")}</ul>
      <p class="wr-lead">${ifText(worst)}</p>
      <p class="wr-note">Compared with the best player in each category nobody had taken by ${esc(worst.manager)}'s turn in the pick order, everyone else's picks unchanged.</p>`,
  }, {
    html: `
      <p class="wr-kicker">Points left on the table</p>
      <h2 class="wr-title">The rest of the league</h2>
      ${regrets.slice(1).map(pm => `
        <div class="wr-card"${mcStyle(league, pm.manager)}>
          <div class="wr-card-head">${mgr(league, pm.manager)} <span class="wr-card-n">${pm.lost ? `−${pm.lost}` : "0"}</span></div>
          ${pm.lost ? (r => `<div>Biggest miss: ${esc(itemName(r.best.item))} instead of ${esc(itemName(r.entry.item))} <span class="wr-muted">(${esc(SHORT[r.cat.key])}, +${r.lostPts})</span></div>`)(pm.regrets[0])
            : `<div>Every pick was the best one available. Or close enough to cost nothing.</div>`}
          ${pm.lost ? `<div class="wr-muted">${ifText(pm)}</div>` : ""}
        </div>`).join("")}`,
  }];
}

function playoffSlide(league, po) {
  const teams = list => list.map(t => esc(t.abbrev)).join(", ");
  return { html: `
    <p class="wr-kicker">Playoff picks</p>
    <h2 class="wr-title">${mgr(league, po.hits[0].manager)} called <span class="wr-big">${po.hits[0].hits}</span> of ${po.hits[0].of} playoff teams</h2>
    <div class="wr-bars">${po.hits.map(h => `
      <div class="wr-bar-row"${mcStyle(league, h.manager)}>
        <span class="wr-bar-name">${esc(h.manager)}</span>
        <span class="wr-bar"><span style="width:${Math.round(h.hits / Math.max(1, h.of) * 100)}%"></span></span>
        <span class="wr-bar-n">${h.hits}</span>
      </div>`).join("")}</div>
    <ul class="wr-list">
      ${po.everyoneWrong.length ? `<li><b>Everyone was wrong about</b> ${teams(po.everyoneWrong)}: picked by all, missed the playoffs.</li>` : ""}
      ${po.loneRight.map(x => `<li><b>Lone believer:</b> ${mgr(league, x.manager)} was the only one to pick ${esc(x.team.abbrev)}. They made it.</li>`).join("")}
      ${po.loneWrong.map(x => `<li><b>Lonely, and wrong:</b> only ${mgr(league, x.manager)} picked ${esc(x.team.abbrev)}. They missed.</li>`).join("")}
      ${po.nobody.length ? `<li><b>Nobody believed in</b> ${teams(po.nobody)}. Made it anyway.</li>` : ""}
    </ul>` };
}

function winnerSlide(league, stats, rows, data) {
  return {
    celebrate: true,
    mc: rows[0].manager,
    html: `
      <p class="wr-kicker">And the winner is</p>
      ${bannerHTML(league, stats.season, rows, data.preview ? " · preview" : "")}
      <table class="wr-table wr-final">
        <thead><tr><th>#</th><th>Manager</th><th>Total</th><th title="Playoff picks">PO</th><th title="Categories won">Wins</th></tr></thead>
        <tbody>${rows.map(r => `<tr${mcStyle(league, r.manager)}><td>${r.place}</td><th scope="row">${mgr(league, r.manager)}</th>
          <td><b>${r.total}</b></td><td>${r.po}</td><td>${r.wins}</td></tr>`).join("")}</tbody>
      </table>`,
  };
}

// One line per manager, built from the slides before
function summarySlide(league, rows, results, race, regrets, en, link) {
  return { html: `
    <p class="wr-kicker">The season in one line</p>
    ${rows.map(r => {
      const won = results.filter(x => x.entries.some(e => e.manager === r.manager && e.place === 1)).map(x => SHORT[x.cat.key]);
      const bits = [
        `${ordinal(r.place)}, ${r.total} pts`,
        won.length ? `won ${won.join(", ")}` : "no category wins",
        race ? plural(race.lead[r.manager], "day") + " in first" : null,
        `${regrets.find(x => x.manager === r.manager).lost} pts left on the table`,
        en ? plural(en.perManager.find(x => x.manager === r.manager).enP, "empty-net point") : null,
      ].filter(Boolean);
      return `<div class="wr-card"${mcStyle(league, r.manager)}>
        <div class="wr-card-head">${mgr(league, r.manager)}</div>
        <div>${bits.join(" · ")}</div>
      </div>`;
    }).join("")}
    <p class="wr-lead"><a href="${link}">Full final standings →</a></p>` };
}

const ordinal = n => `${n}${[, "st", "nd", "rd"][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || "th"}`;

function buildSlides(data) {
  const { league, stats } = data;
  const { results, rows } = finalStandings(league, stats);
  const winners = rows.filter(r => r.place === 1).map(r => r.manager);
  const race = data.daily && data.daily.days.length > 8 ? raceStats(league, dailyEnds(league, data.daily, stats), winners[0]) : null;
  const regrets = regretStats(league, stats, results);
  const en = data.emptyNet ? emptyNetStats(league, stats, results, data.emptyNet) : null;
  const nights = data.logs ? nightStats(data.logs) : null;

  return [
    introSlide(league, stats, data),
    ...(race ? raceSlides(league, race, winners) : []),
    ...(nights ? [nightsSlide(league, nights)] : []),
    ...(en ? [emptyNetSlide(league, en, data.demo)] : []),
    ...regretSlides(league, regrets),
    playoffSlide(league, playoffStats(league, stats)),
    winnerSlide(league, stats, rows, data),
    // Past seasons has the full tables (?final shows the current season there as a preview)
    summarySlide(league, rows, results, race, regrets, en, data.preview ? "seasons.html?final" : `seasons.html?season=${stats.season}`),
  ];
}

// ---------- the story player ----------

function play(slides) {
  const stage = document.getElementById("stage");
  const bars = document.getElementById("progress");
  const content = document.getElementById("slide");
  bars.innerHTML = slides.map(() => `<span></span>`).join("");
  // Start where the address says (#3), so a reload keeps your place
  let at = Math.min(slides.length - 1, Math.max(0, Number(location.hash.slice(1)) - 1 || 0));

  const show = (i, dir = 1) => {
    at = Math.min(slides.length - 1, Math.max(0, i));
    const s = slides[at];
    content.innerHTML = s.html;
    content.style.cssText = s.mc ? `--mc:${managerColor(LEAGUE, s.mc)}` : "";
    content.scrollTop = 0;
    // Restart the entrance animation (slides in from the side you're going to)
    content.classList.remove("in-next", "in-prev");
    void content.offsetWidth;
    content.classList.add(dir > 0 ? "in-next" : "in-prev");
    [...bars.children].forEach((b, n) => { b.className = n < at ? "done" : n === at ? "now" : ""; });
    history.replaceState(null, "", `#${at + 1}`);
    document.getElementById("prev").disabled = at === 0;
    document.getElementById("next").textContent = at === slides.length - 1 ? "Done" : "Next";
    const trophy = content.querySelector(".trophy");
    if (trophy) trophy.addEventListener("click", ev => { ev.stopPropagation(); celebrate(trophy); });
    if (s.celebrate) setTimeout(() => celebrate(trophy), 350);
  };
  const next = () => at === slides.length - 1 ? (location.href = "./") : show(at + 1, 1);
  const prev = () => show(at - 1, -1);

  // Tap: left third goes back, the rest goes forward (links and buttons work as usual)
  stage.addEventListener("click", e => {
    if (e.target.closest("a, button, select")) return;
    const box = stage.getBoundingClientRect();
    (e.clientX - box.left < box.width / 3 ? prev : next)();
  });
  document.getElementById("prev").addEventListener("click", prev);
  document.getElementById("next").addEventListener("click", next);
  addEventListener("keydown", e => {
    if (e.key === "ArrowRight" || e.key === " ") { e.preventDefault(); next(); }
    if (e.key === "ArrowLeft") prev();
  });
  // Swipe sideways (a mostly vertical drag is scrolling, not a swipe)
  let x0 = null, y0 = null;
  stage.addEventListener("touchstart", e => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  stage.addEventListener("touchend", e => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    x0 = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      (dx < 0 ? next : prev)();
      // Don't also treat the swipe as a tap
      stage.addEventListener("click", ev => ev.stopImmediatePropagation(), { capture: true, once: true });
    }
  });
  show(at, 1);
}

let LEAGUE = null;  // the shown season's league, for slide colors

async function main() {
  try {
    const data = await loadWrapped();
    if (!data) {
      document.getElementById("slide").innerHTML = `
        <p class="wr-kicker">Season Wrapped</p>
        <h2 class="wr-title">Opens when the season ends</h2>
        <p class="wr-lead">Once every team has played 82 games, the season's story shows up here.</p>
        <p class="wr-lead"><a href="./">Back to the standings</a></p>`;
      return;
    }
    LEAGUE = data.league;
    document.title = `${data.league.name} ${seasonLabel(data.stats.season)} Wrapped`;
    play(buildSlides(data));
  } catch (err) {
    console.error(err);
    document.getElementById("slide").innerHTML = `<p class="warn">Could not load data: ${esc(err.message)}</p>`;
  }
}

main();
