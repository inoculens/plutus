# PLUTUS — instructions for AI agents (and humans)

Local-first portfolio tracker. Static site: `index.html`, the scripts under
`js/` (`js/app.js` boots the app), the stylesheets under `css/`, `netlify.toml`, and
`stamp-version.sh`.
No framework, no bundler. Production is `main` on `inoculens/plutus`; a push
there makes Netlify redeploy automatically (see Repositories and branches).

## Code layout — how the scripts fit together
- The app is a set of classic scripts sharing ONE global scope, listed in
  `index.html` (deferred, executed in order) and grouped by folder:
  `js/core` (generic helpers, dates), `js/data` (state model, validation,
  storage, backup), `js/fx`, `js/ledger` (pure accounting engine),
  `js/prices`, `js/ui` (views, dialogs, record form, render loop),
  `js/sync`, `js/analytics`. `js/app.js` loads last: version + boot.
  `js/boot/` holds the two scripts that run during parsing (consent default,
  startup loader); they are not deferred.
- Function declarations are only hoisted within their own file. Code that
  runs at load time (top-level `var x = f()`, IIFEs, listener wiring) may
  only use what its own file or an EARLIER file declares. Everything else
  runs after boot, so files call each other freely.
- One feature per file. A new file goes into the `index.html` script list
  in its folder group; tests read that list, so nothing else needs to know.
  `tests/script-order.test.js` loads every file on its own, in order, and
  fails on load-order mistakes, orphan files and a global name declared in
  two files.
- Tests load the app with `require('./app-source').appSource()` (and the
  styles with `cssSource()`), never by reading one file.
- Styles live in `css/`, one area per file, linked by `index.html` in
  cascade order: later files override earlier ones, so a rule's file
  position matters. `responsive.css` holds the phone redesign; the files
  after it are later refinements that intentionally win over it. Add a
  rule to the file of its area; if it has to override a rule that sits in a
  later file, change that rule there (or raise specificity). Never reorder
  the links casually.
- State reads: `loadState()` returns a private copy (safe to mutate, then
  `saveState`); `peekState()` returns the shared validated copy for
  read-only hot paths. Both are cached on the exact stored text: never
  bypass them by parsing `localStorage` yourself.
- Maps keyed by identifiers that come from the owner or from storage
  (ledger codes, account and record ids, tickers) are `dict()`
  (prototype-less, `js/core/util.js`), never `{}`, and are read as own
  properties: a ledger code such as `constructor` or `__proto__` must read
  as data, not as a built-in of `Object.prototype`.

## Performance — keep large ledgers snappy
- Owners keep hundreds to thousands of records. Anything that runs per
  paint must stay linear in the record count: no `loadState()` (a full
  copy) inside per-record loops or per-record helpers — use
  `peekState()` or pass the state in.
- Background fills that run on every paint (FX rates, historical prices)
  must share in-flight requests and back off after a failure (see
  `fxFillRate`, `histBlocked`); user actions such as saving a record may
  always hit the network. Background FX (display conversions and the net
  worth chart's daily rates) goes through `fxFillRate`: at most 6 at a
  time, and a currency pair that fails 3 times in a row is paused as a
  whole (a failed rate walks the whole official chain, 8 requests).
- Background market-history requests go through `histNetFetch`
  (`js/prices/fetch-guard.js`): at most 4 in flight, a timeout on each, and
  a host that fails 3 times in a row (network error, 429, 5xx) is paused
  instead of hammered. Quotes the totals need (transfers, expenses paid in
  an asset) are filled for every record; display-only quotes (the Exec. row
  of buys and sells) only for the records on screen. The history cache
  never evicts a quote the open ledger needs (`histNeeded`).
- The startup intro animates only `transform` / `opacity` (compositor
  only) and closes when both the app is ready and the intro has finished
  (`js/boot/startup-loader.js`). Don't drive it with fixed timers or
  animate `filter`. It plays once per browser session; later loads in the
  same session fade out as soon as the app is ready.
- `sw.js` (site root) lets the installed app open offline. It caches this
  site's own files only: never data, never another origin's response,
  never a non-GET request. Page loads go to the network first (every app
  route shares the cached `/`); `?v=`-stamped scripts and styles, fonts and
  icons are cache-first; each fresh app page prunes the cached scripts and
  styles it no longer references; a page address with a query (a drive
  sign-in returns its code there) is never stored. `registerShellWorker`
  (`js/app.js`) registers it after load, on https only; `netlify.toml`
  serves it with `Cache-Control: no-cache`. Rename `SHELL_CACHE` only when
  the cache layout itself changes.

## Repositories and branches — mandatory for every agent
- Two repositories, one branch that matters in each:
  - `sebaptcd/plutus`, branch `developing`: where ALL work happens. Agents
    commit and push here only.
  - `inoculens/plutus`, branch `main`: production. The owner pushes
    `sebaptcd/developing` there; Netlify deploys it. Agents never push to it.
- Every other branch is irrelevant: ignore it. That includes `main` on
  `sebaptcd/plutus` (not production, and stale), `developing` on
  `inoculens/plutus`, and any feature or agent branch. Never sync from,
  base work on, compare against, or open pull requests into them.
- "Is it live?" means "is the commit on `inoculens/plutus` `main`?". A change
  only on `sebaptcd/developing` is not deployed yet.
- Never commit to, push to, or merge into either `main` unless the owner
  explicitly tells you to.

## Session start — always work on latest
- Before ANY work: `git fetch origin`, switch to `developing`, then compare `HEAD`
  vs `origin/developing` (`git rev-parse HEAD`, `git rev-parse origin/developing`,
  or `git status -sb`).
- If the local files are not up to date with the remote `developing` branch
  (behind `origin/developing`, or no local `developing` yet): FIRST sync with `developing` on a
  clean tree (`git checkout developing`, then `git pull --ff-only origin developing`),
  re-verify, and only then start editing. Never sync from or base work on
  any `main` (see Repositories and branches).
- If the tree is dirty or the pull would overwrite local work: STOP and
  ask the owner before touching anything.
- Windows exception: a mode-only worktree difference on `stamp-version.sh`
  is expected when Git tracks it as `100755` but the local filesystem reports
  it as non-executable. Confirm `git diff -- stamp-version.sh` shows no
  content changes and `git ls-files -s stamp-version.sh` still shows `100755`;
  preserve the tracked executable mode and proceed without staging or
  otherwise changing the script. Any content difference or other dirty file
  still requires asking the owner.
- This applies to every new session and every new agent with no prompting
  needed.

## Versioning — mandatory on EVERY change
- The footer shows `<short-hash> (#<count>)`, e.g. `c493d6f (#111)`.
- A commit id only exists AFTER committing, so never hand-write it: the
  Netlify build runs `stamp-version.sh`, which stamps the exact id + count
  into `APP_VERSION` at deploy time.
- DO NOT reformat the `var APP_VERSION = '...';` line in `js/app.js`
  (single quotes, exact shape) — the stamp script's sed anchors on
  `^var APP_VERSION = '.*';$`. Reformatting it silently breaks stamping and
  the footer will show a stale version forever.
- Keep a sane fallback value on that line for local/`file://` use.
- Cache-busters: every local script and stylesheet tag in `index.html` has a
  `?v=` cache-buster. The same build step stamps each one with a checksum of
  that file's own content (git not needed), so a deploy changes exactly the
  URLs of the files that changed, and Netlify caches `/js/*` and `/css/*` as
  immutable. Never hand-bump them; keep the checked-in fallback values as
  they are. New tags must carry `?v=` too (`tests/stamp-version.test.js`).
- The footer renders the version automatically (`#app-ver`); users only ever
  see that string, never these notes.

## Netlify build script permissions — mandatory
- `stamp-version.sh` must remain executable in Git (`100755`): `netlify.toml`
  invokes it directly, and a missing executable bit fails the deploy with
  `Permission denied` (exit code 126).
- Before committing or pushing, verify the committed mode with
  `git ls-tree HEAD stamp-version.sh` (expect `100755 blob`). On Windows,
  filesystem permissions may not preserve the executable bit; if needed,
  set it in Git's index with `git update-index --chmod=+x stamp-version.sh`,
  stage the change, then verify the staged mode with
  `git ls-files -s stamp-version.sh` (expect `100755`).
- Never commit a mode change that makes this script non-executable. Do not
  rely on `chmod` or the Windows worktree mode as proof; Git's index/commit
  mode is what Netlify receives.

## Verify before every push
- Syntax-check every script with any available JS runtime
  (`node --check` each file under `js/`, e.g.
  `find js -name '*.js' -exec node --check {} \;`).
- Run the tests: `for t in tests/*.test.js; do node "$t" || { echo "FAILED: $t"; exit 1; }; done`
  (the `browser-*` tests need `npm ci --prefix tests` and Chromium; without
  them they print `SKIP` locally, and CI never skips them).
- Smoke-test the app in a browser when changing user-facing behavior.
- Verify `stamp-version.sh` is committed as mode `100755` (see above).

## Push cadence — mandatory for every agent
- Push each commit to `developing` as soon as it is finished and verified, with its
  complete message and technical overview (see Commit messages), even while
  the overall implementation is still in progress.
- Never keep finished commits local until the end of the task or reply and
  then push them all at once.
- Every push still follows "Verify before every push" and "Push replies".

## Invariants — do not break
- `isValidImportTrade` must keep accepting plain buy/sell trades; export
  envelope keys stay exactly
  `{app,version,exportedAt,settings,accounts,trades,priceOverrides}`.
- Unknown live prices stay `null` (never coerce to `0` — that fabricates
  a -100% loss).
- Grand totals = SUM of the per-account runs, never a blended global run.
- `computePositions` / `computeAverage` / `computeFifo` buy/sell math must
  preserve their established behavior.
- `fetchLivePrice` single-symbol behavior and `refreshAllPrices` return
  shape are established contracts — extend, don't reshape.
- New price APIs need a `SYMBOL_MAP` entry (verified against CoinGecko)
  and a manual-override fallback path. The CSP's `connect-src` is
  `'self' https:` (sync may target the owner's own WebDAV/S3 server), so
  there is no host list to extend. `script-src` allows exactly two Google
  paths (`/gtag/`, `/gsi/`); never widen it to whole hosts. Security
  headers live in the single `/*` rule of `netlify.toml`; other rules set
  caching only. The static pages (privacy, credits, 404) run under their
  own CSP with no inline scripts: their code is in `js/pages/`.
- Live crypto prices are a consensus of many venues (`js/prices/venues.js`,
  `js/prices/consensus.js`). A ticker goes into a venue's `VENUE_SYMBOLS`
  list only after that venue's market was checked against the CoinGecko
  price of the `SYMBOL_MAP` id (within 1%): a same-named ticker on another
  venue can be another asset (Coinbase's MNT is the Mongolian tugrik). Quotes
  with a timestamp older than 30 minutes, and cached prices older than 15
  minutes, never count as live. A coin that simply did not trade is valued at
  its last traded price for up to 31 days (owner rule, `consensusQuietQuote`):
  only from an aggregator, and only when every exchange listing it answered.
- A past crypto day without a price at any source keeps the price of the last
  day that had one, until the next (owner rule, for barely traded coins:
  `fetchLlamaLastPrice`, `carryLastPrice`). Only when the source answered: an
  outage stays a reported gap, and days before the first price stay unknown.
- Fiat rates are never a consensus (owner rule): official sources only, in
  a fixed order of priority, the first that answers wins: the ECB fixing
  (Frankfurter or the ECB Data Portal), then FED H.10, then central banks
  (`OFFICIAL_FX_PROVIDERS` in `js/fx/rates.js`). Unofficial daily services
  and the exchanges' own fiat markets are a last resort for today's rate
  only. Market data (crypto history, chart series) is fetched in USD and
  converted at the official fixing of its day, never at a data provider's
  own exchange rate.

## UX rules established with the owner
- Home stays minimal: totals + account cards only; details live in account
  views, fees/income on detail cards, trade history per account.
- Entry points live with their lists (section-level buttons); no duplicate
  top-bar action buttons.
- Errors: one calm banner line + "More details" popup; never dump ticker
  lists into the banner.
- Notifications (bell, `js/ui/notifications.js`) have two categories. Alerts
  pop up as banners and add up; `showBanner` files them itself (all but field
  hints). Silent ones (`notifySilent`) never pop up or count, and replace the
  previous one with the same key. What needs no action from the owner is
  silent: a missing live price of an asset no longer held, a source that failed
  while others covered it.
- National currencies are always called "fiat" in UI copy.
- Account list: 6 cards per page; the pager shows at most 3 numbers —
  first, current, last, with ellipses for the gaps (1 2 … 4, 1 … 50 … 100,
  1 … 99 100). The per-account records pager uses the same compact shape.
  Pagers wrap, never scroll horizontally; dice-grip reorder and bulk
  selection persist across pages; totals always cover every visible
  (filtered) account, never just the page.
- Accounts carry optional `color` (validated hex, avatar + border tint);
  bulk Change color offers presets, custom picker/hex, and reset.
- Selected records move to another account (Action → Move to account…) only
  through `planRecordMove` (`js/data/record-move.js`): same ticker and kind,
  the whole selection judged as one change, all or nothing. A new guard on
  saving a record belongs there too.
- Max buttons exist only on amounts that leave an account (sell, swap,
  expense, fiat exchange, third-party handover, transfer sources, amount
  lent); a buy or anything received has none. They all fill in `maxSpend`
  (`js/data/max-spend.js`), which must agree with the save guards: never more
  than they accept, on any date. A new guard on spending belongs there too.
- Layout is fixed, content is fluid: boxes never resize with values —
  truncate, fit, or reserve space instead (hero panel is the reference).
- Record cards (`js/ui/record-card.js`, `js/ui/record-figure.js`,
  `css/record-card.css`): a two-line head of plain text — type icon, what
  happened, date; on the right what it did to the viewed account and what it
  was worth. No pills: color only on the type icon, a gain or loss, and a
  warning. On phones the head is the whole card; a tap opens the facts as a
  label/value list where nothing is cut, then Edit, Duplicate and Delete. The
  head never changes when a card opens. New data goes into the facts, not the
  head. Layout is CSS only: never measure the head in script.
- Phones: every control answers a thumb (about 40px; at least 36px tall).
  `css/touch-targets.css`, loaded last, makes a control bigger where there is
  room and otherwise only grows its tap area (`::after`).
  `tests/browser-touch-targets.test.js` measures what a finger really hits.
- `main` must never create a stacking context (`position: relative` only,
  no `z-index`): the fixed mobile bottom-sheet menus (`.filter-panel`) must
  paint above the footer and the FAB.
- Commit each change separately with a clear message and push to `developing`
  (never `main`; see Repositories and branches).

## Push replies — mandatory for every agent, no prompting needed
- Every reply that reports a push must START with the confirmation line
  `Pushed to <branch> #<short-hash>`, e.g. `Pushed to developing #f993f82`.
  Nothing before it: no greeting, no preamble.
- The owner must never have to ask for this format again; AGENTS.md carries
  it, and coding agents load this file automatically.

## Commit messages — required format
- Every commit body must end with a technical overview of the changes made,
  concise and free of filler: what was changed, where, and why.
- The commit body must end with an agent signature line:
  `Commit made with <agent> <version (if relevant)>`.
- When creating a multi-line commit message in PowerShell, use actual line
  breaks (for example, multiple `-m` arguments or a here-string); never use
  literal `\n` escape sequences, which Git stores verbatim. Inspect the
  resulting message with `git show -s --format=%B HEAD` before pushing.
- The git author/committer must always be the human owner
  (`sebaptcd <dev@sebastian.ghiveci.com>`). No `Co-authored-by` trailers
  naming an AI assistant; agents must not appear as author or committer.
- Strip any agent co-author trailers before pushing; history must show only
  human authorship.
- This applies to every agent (Claude, Copilot, Codex, Cursor, or any
  other). Besides the signature line above, add no agent attribution to
  commits: no session-ID lines, no "Generated with <tool>" footers.
- Pull request titles carry no agent attribution.
- Every pull request description ends with one plain-text signature line in
  the same shape as the commit signature:
  `PR made with <agent> <version (if relevant)>`
  No emojis, no links, no session URLs, no other attribution.

## Commit signing — agent commits are unsigned
- Agent commits are NOT signed. Every agent commit already on `developing` is
  unsigned; verification comes from GitHub, which signs the merge commit
  when the owner merges (shown as Verified).
- Agent sandboxes can ship a global git config with `commit.gpgsign=true`
  and a sandbox-only SSH key. GitHub does not know that key, so every such
  commit shows "Unverified" (`unknown_key`) — worse than unsigned. Before
  the first commit of a session run `git config --local commit.gpgsign false`
  and confirm `git config --get commit.gpgsign` prints `false`.
- After committing, confirm there is no signature:
  `git cat-file -p HEAD | grep -c '^gpgsig'` must print `0`. Do not trust
  `git log --format=%G?` for this: without an allowed-signers file it
  prints `N` for signed SSH commits too.
- Never register an agent or sandbox key as a signing key on the owner's
  GitHub account, and never create, copy or import the owner's private key.
- A commit that was signed by mistake is not fixed by rewriting `developing` or
  `main`. Tell the owner; they can re-sign locally with their own key if
  they want that.
