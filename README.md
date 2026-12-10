# Änäri

Standings for our NHL fantasy league. Eight categories, scored 5 / 3 / 2 / 1 for places 1–4. Tied picks share the higher place.

| Key in `league.json` | Category | Source |
|---|---|---|
| `goals` | Most goals | NHL |
| `points` | Most points | NHL |
| `finnish` | Most points by a Finnish player (nationality FIN) | NHL |
| `gsax` | Goals saved above expected | MoneyPuck |
| `pim` | Penalty minutes | NHL |
| `rookies` | Most points by a rookie | NHL |
| `presidents` | Presidents' Trophy (league standings, team abbreviation) | NHL |
| `value` | Cap hit per point, lowest wins (no entry-level contracts) | NHL + cap hit in `league.json` |

## Pages

- **Standings** (`index.html`): totals, every category, and each manager's best possible pick in that category's pick order (`pickOrder` in `league.json`): everyone gets the best player nobody ahead of them took.
- **Last round** (`round.html`): the latest game night as soon as its first game has started (stat lines from the NHL box scores, so live games show too, marked as live or not started at the last update) and fantasy score changes this week and last week. Tapping a game in *Scores* opens its details: goals per period, shots on goal, each team's players with points or PIM, and goalies' saves, with league picks marked by the manager's color and category. Periods come from the goal list in the NHL scoreboard; if those goals don't add up to the final score, the period table is left out rather than shown wrong.
- **Playoffs** (`playoffs.html`): how many of each manager's playoff picks (8 East + 8 West, in `playoffs` in `league.json`) are in a playoff spot now. 2 points per correct team, not yet counted in the totals.
- **Next round** (`next.html`): who plays on the next game night, with opponents and local start times, and each manager's games over the next 7 days.
- **Picks** (`picks.html`): game-by-game stats of any pick, chosen from a menu grouped by manager: skaters' goals, assists, points, PIM and ice time; goalies' saves, save % and GSAx; teams' results. A player picked in several categories has a menu item (and chart) for each. Under the chart, *Compare on the chart* draws other picks of the same stat on top (goals with goals; P, FIN, ROO and €/P together as points), by game number rather than date. The fetch script writes these to `data/gamelogs.json`.
- **Missed games:** picks who haven't played in their team's latest games get a red *missed N* badge on the standings cards, Next round and Picks (goalies only after 3, since backups start some games). It comes from the NHL game logs and team schedules (`data/availability.json`), so it covers injuries, healthy scratches and suspensions without telling them apart, and shows from the first missed game. Players on IR or LTIR get that in the badge too (*LTIR · missed 13*), from the injury designations on [CapFreeze's transactions page](https://capfreeze.com/transactions.html), checked once a day into `data/injuries.json`. CapFreeze refreshes every week or two, so a placement can show up late, and a player who has played since it appeared isn't marked. ESPN's injury feed would give reasons, but Disney's terms forbid automated access, so it isn't used.
- **Trend** (`trend.html`): each manager's points above or below the league average at the end of every week (Monday–Sunday). Below it, *Category trend* picks any category from a dropdown and shows either each manager's category points or their pick's underlying stat, week by week plus the latest stats as “Now”.

- **Playoff bracket** (`bracket.html`, linked from the Playoffs page and the standings footer): a separate game for the playoffs, scored like the NHL's own bracket game. Before the first playoff game each manager picks the winner of all 15 series and how many games each 1st-round series lasts, plus total goals in the Cup Final as the tiebreaker, then shares a summary. It ends with a ready-made line for `bracket` in `league.json`, e.g. `"Mauno": {"winners": {"A": "OTT", …, "O": "CAR"}, "games": {"A": 6, …}, "goals": 31}` (series letters as in the NHL feed: A–D East 1st round, E–H West, I–L 2nd round, M–N conference finals, O the Final). Points per correct winner: 10 / 25 / 50 / 100 by round, +3 for the exact number of games in a 1st-round series when the winner is right too. Ties go to the closest goals guess. Not counted in the season standings. Picks lock when the first game starts; until then the page shows who has entered but not their picks. Matchups and results come from the NHL bracket feed into `data/bracket.json`. Until the regular season ends that feed is a projection from the current standings, and the page and its links only open for Mauno (Settings → *Who are you?*), as a preview with a made-up results view. The preview is hidden, not protected: anyone could still find the matchups, but there's nothing secret in them.

- **Settings** (`settings.html`, the gear icon in the top right corner): per-device preferences. *Who are you?* highlights your rows and picks and puts your cards first. *Last game night cards* start hidden or revealed; cards you turn stay turned until the next game night. *Spoiler-free mode* covers the standings, category cards, weekly changes, scores and playoff picture until you've turned your own card (or tap “Show anyway”). *Theme* is Automatic (light or dark, following the device), Light, Dark, Vaporwave, Newspaper, Northern lights or High contrast; `theme.js` applies it in each page's `<head>` so pages don't flash in the wrong colors.
- **Next season** (`draft.html`, linked from the footers once the regular season is over; `?final` previews it): the next-season draft. Each manager ranks where they want the 1st pick, gives 4 ranked choices per category, and picks 8 + 8 playoff teams, then shares a summary. Submissions go into `draft` in `league.json`. The order is last season's final standings reversed: over two rounds each manager claims the 1st pick in their highest-ranked free category, and the rest of each category's order continues around that list (everyone picks 1st, 2nd, 3rd and 4th twice). In each category everyone gets their highest choice nobody ahead took; within a category no two managers share a pick.

**End of season:** once every team has played 82 games, the standings switch to final: playoff picks (2 points per team that made it) are added to the totals, the projection is hidden, and a winner banner appears. A tie for first goes to whoever won the most categories, and is shared if that's level too. The first time each device opens the final standings, confetti bursts from the trophy (tap the 🏆 to replay it; skipped when the device is set to reduce motion). The fetch script also archives the final stats and league file in `data/seasons/<season>/` and lists the archived seasons in `data/seasons/index.json`. Add `?final` to the standings address to preview it; the preview plays the confetti on every load.

**Season Wrapped** (`wrapped.html`, linked from the standings footer once the season is over and from each season on Past seasons; `?final` previews it, `?season=20262027` opens an archived season): the season as a swipeable story, the same for everyone. Tap the right side, swipe or use the arrow keys to move on. Slides: days in first and lead changes; the biggest lead and the winner's deepest hole (both skip the opening week); the best and worst single games by any pick, plus hat tricks; *Cheap points*, the picks' empty-net goals and points; *Points left on the table*, the best player in each category nobody had taken by your turn in the pick order and the category points he'd have scored, everyone else's picks unchanged; playoff picks everyone got wrong and lone believers; the winner; and each manager's season in one line. It's worked out in the browser from the archived season, so the fetch script also copies the daily standings and game logs into `data/seasons/<season>/` (refreshed until `league.json` moves to the next season) and fetches every skater's empty-net totals once into `emptynet.json`. Before that file exists the preview uses made-up empty-net numbers, labelled as demo numbers.

**Past seasons** (`seasons.html`, linked from the standings footer once a season is archived): each archived season's winner, final standings with playoff picks, and category results, with a switcher when there are several. `?final` adds the current season as a preview.

## Editing picks

Edit `league.json`. A pick can be:

- a name: `"Auston Matthews"` (accents don't matter)
- a name with a team, when the name is ambiguous: `"Sebastian Aho (CAR)"`
- an NHL player id: `8478402`
- for `presidents`, a team abbreviation: `"COL"`

A manager can have several picks in a category. Each pick is ranked on its own. The page shows a ⚠ next to picks that can't be found or break a category rule (not Finnish, not a rookie, missing cap hit).

## Cap hits

Cap hits come from two places, in millions:

- **Looked up automatically:** once a day the stats update takes the 10 highest-scoring players who could still beat the cheapest known €/point pick and have no cap hit yet. It looks them up on [CapFreeze](https://capfreeze.com/players.html) (one page request) and saves them to `data/caphits.json`. CapFreeze doesn't mark entry-level contracts, so a cheap deal (under $1.1M) for a player aged 24 or under, a rookie or a recent draft pick is assumed to be one. The €/point card lists those so you can check them.
- **By hand** in `capHits` in `league.json`. These always win. Use `"ELC"` for entry-level contracts, which aren't eligible:

```json
"capHits": { "Zuccarello": 1.0, "Matt Boldy (MIN)": 7.0, "Gavin McKenna": "ELC" }
```

Every drafted €/point player needs a cap hit. The €/point card shows how many players without one could still beat the best known pick; that list shrinks as lookups come in and as the season goes on.

## Stats

`scripts/fetch_stats.py` downloads current stats into `data/stats.json`, the last game night into `data/lastnight.json`, a snapshot of season totals through every Sunday into `data/history/`, and the totals after every day into `data/history/daily.json` (for the days-in-first/last count on Trend). Missed weeks and days are rebuilt from date-filtered stats. On GitHub, `.github/workflows/update-stats.yml` is started by an external cron job on [cron-job.org](https://cron-job.org) hourly 05:30–09:30 Finnish time. It calls GitHub's workflow API with a fine-grained token that can only run this repo's Actions; the token expires after a year and cron-job.org emails on failures. GitHub's own schedule covers the rest of the day, 4 times between late morning and midnight, as a best effort. To run it manually from the Actions tab, use *Update stats → Run workflow*. Locally:

```bash
python3 scripts/fetch_stats.py
python3 -m http.server 8765
```
