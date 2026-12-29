# Portfolio Rebalancer

A self-hosted web app to **track, analyse and rebalance an investment portfolio** of ETFs and bonds — built to replace an over-complicated personal spreadsheet.

It answers the questions a buy-and-hold investor actually asks: *How is my net worth doing? Am I off my target allocation, and exactly what should I buy or sell to get back on track? Can I afford this planned expense over the next N years? Where is my cash sitting?*

Everything runs locally: a single Express server serves the API and the built React frontend, and all your data lives in your browser. Prices are refreshed on demand from public Italian/European market sources.

**It is free and non-commercial.** This is a personal utility tool, built and shared **free of charge** for personal, non-commercial use. Nothing here is sold, no plan is paid, there is no subscription, no account and no telemetry — the *public* and *private* tiers below are only a load-management setting on the shared price scraper, not a price list.

---

## What it is — and what it is *not* (constraints)

This is a **free, non-commercial personal utility tool with deliberate simplifications**. Read these before using it:

| Constraint | Detail |
|---|---|
| **Single currency** | Everything is reported in **EUR**. Foreign-currency quotes are converted to euro on the way in (see below); there is no multi-currency reporting. |
| **Local-first storage** | All portfolio data lives in your browser's `localStorage`. There is **no account, no server-side database**. Clearing the browser, switching device or using incognito loses the data unless you back it up. |
| **Backups are your job** | Export a JSON backup yourself, or enable the optional encrypted Azure Blob sync. Price history has its own separate backup. |
| **Prices via scraping, not official APIs** | Quotes come from a small set of fixed public sources, not a licensed market-data feed: **JustETF** (standard ETFs), **Borsa Italiana / MOT** (Italian BTPs & bonds), **CPRAM** (some active funds), **COMETA** and **ALIFOND** (the pension funds' own NAV pages), and **FT Markets** (anything the others don't list, e.g. Luxembourg-domiciled funds). No other tickers are supported out of the box. Quotes that come back in another currency (USD is common on FT Markets) are converted to EUR server-side using **xe.com** — the spot rate for live prices, the rate of each day for historical series — so the app only ever handles euro amounts. |
| **Public vs private price tier** | Without a private-tier key, *Update Price* runs on a **throttled public tier** (server-wide concurrency cap, prices cached up to ~24h). A private-tier key unlocks unlimited, real-time updates. Neither tier is sold: the key simply reserves the scraper for the instance owner. |
| **Asset universe** | Designed around **ETFs and bonds**. No crypto, options or derivatives modelling. |
| **Not financial advice** | Returns, forecasts and rebalancing suggestions are mechanical calculations on your own inputs. They are not advice. |

If you are comfortable with the above, you are welcome to use it as-is.

---

## Running it

```bash
npm install
npm run build      # builds the Vite frontend into dist/
npm start          # Express serves API + frontend on http://localhost:3001 (PORT to change it)
```

Then open the app and go to **Settings → Load Mock Data** to populate a full demo dataset that exercises every feature (this is also exactly what the screenshots below show).

**Tech stack:** React 19 + TypeScript + Vite, Recharts & ApexCharts, SweetAlert2 · Node.js + Express + Socket.IO · Puppeteer + Cheerio for scraping · `localStorage` with optional AES-256-GCM Azure Blob sync · Docker + GitHub Actions.

> All screenshots below are generated from the bundled mock dataset via `scripts/take_screenshots.js`. To regenerate them, serve the build on port 3002 and run the script (it answers the YNAB API itself with the mock accounts and never writes to YNAB):
>
> ```bash
> npm run build && NODE_ENV=production PORT=3002 npm start
> node scripts/take_screenshots.js   # APP_URL to point elsewhere, PUPPETEER_NO_SANDBOX=1 when running as root
> ```
>
> The calculation engines have known-answer checks in `scripts/verify-*.ts`, e.g. the backup round trip:
> `npx esbuild scripts/verify-backup-payload.ts --bundle --platform=node --format=esm | node --input-type=module`

---

## The app, page by page

### Home

The first page to open: net worth, what is left to do, what is coming up, and where the money sits.

- **Allocation and rebalancing** — every portfolio against its own targets (asset by asset, a group as one row), with the orders that bring it back: *Buy only, cash now* invests the cash set on the portfolio, capped to what its brokers hold for it; *Buy only, to target* says how much money it takes to be on target without selling, and what to buy with it; *Full rebalance* sells and buys, net of tax and fees. The first and the last are the same orders **Operations** proposes. Portfolios with € targets show how much is funded and what is left to buy; they never sell. The card only shows: orders are recorded from Operations.

### Dashboard

The home hub: the financial summary, broker performance, allocation charts and per-portfolio rebalancing tables.

![Dashboard summary cards](screenshots/dashboard_top.png)

**Financial summary cards** give the whole picture at a glance:

- **Total Cost** / **Invested Value** — what you paid vs what the holdings are worth now.
- **Price Appreciation** (unrealized only), **Total Appreciation** (unrealized + realized) and **Total Return** (appreciation + distributions), each with its percentage.
- **Liquidity** and **Net Worth** (holdings + cash).
- **Realized Gains** and **Distributions** (dividends / coupons) — tap either to see the breakdown.

![Broker performance & allocation](screenshots/dashboard_middle.png)

- **Broker Performance & Liquidity** — per-broker Total / Value / Cost / Return, plus available cash.
- **Allocation Overview** — donut charts for portfolio share, broker share and asset class.

![Rebalancing tables](screenshots/dashboard_bottom.png)

- **Per-portfolio rebalancing tables** — current vs target allocation with the explicit buy/sell amount needed to reach target, plus a **Buy Only** column that deploys new capital toward the target without selling (recurring savings plans live in [PAC](#pac), under Execute).
- **Single / Merged / Group** — a portfolio with sub-portfolios gets a three-way switch. *Single* is one table per member; *Group* is the comparison matrix, one column per member; **Merged** folds the whole group into a single table, as if parent and children were one portfolio. Each member's targets are normalized and scaled by its share of the group (taken from the [Asset Allocation](#asset-allocation-global-rebalancing) parent/child ratio, e.g. *Core 80% / Bond Buffer 20%*), so as long as parent and children hold different assets one merged rebalance closes both things at once: each member's own internal allocation *and* the ratio between them. Orders are booked against whichever member actually holds the asset, and the confirm dialog shows the split before anything is written.
- **∑ Aggregate** — every holding across every portfolio in one table: value, gain, actual weight and the value-weighted target the per-portfolio allocations add up to. It is a **readout, not a rebalancer** — a global order would have to be split across portfolios that answer to different goals, so acting happens in the per-portfolio tables above and, at goal level, in [Fund Relocation](#fund-relocation).
- **Sell friction** — a full rebalance sizes its buys on the *net* proceeds of the sales it proposes: the sale commissions come out first, so the plan stays payable. Each table's **Broker** selector picks the portfolio's *broker di appoggio*: with one selected, every leg is priced against that broker's commission plan and checked against its available cash; left on *Multi broker* (for a portfolio spread across several) the per-ticker heuristic applies and no cash check is made.
- **Goal matching** — a portfolio whose targets are set **in €** (see [Portfolios](#targets-in--goal-matching)) gets a different table: one row per target, ordered by **due date**, with what is held, the € target, the gap and what the **Liquidity** buys toward it. The nearest deadline is filled first; single bonds on the MOT are bought in **€1,000-nominal lots** (a lot the cash can't pay for doesn't block a cheaper row further down, and a gap under half a lot buys nothing); nothing is ever sold — a row above its target is only flagged *held*. *Exec Goal Buys* books the orders; virtual bonds are bought at price 1, i.e. the cash is parked on them. The demo's *Goal Ladder* shows a BTP funded to its house deposit, a 2029 rung partly funded before the cash runs out, and an overnight row still waiting:

![Goal matching table](screenshots/dashboard_goal_matching.png)

**Trade cost popover** — every Action / Buy Only cell reveals, on hover or tap, what that trade would actually cost: the implicit **bid/ask spread cost** plus the **simulated commission for every broker** (from each broker's commission plan), a **free-buy promo toggle** that waives the buy fee, and a **break-even holding time** — how long the asset's own historical return needs to offset a full buy→sell round trip including taxes. This makes two interchangeable instruments comparable: e.g. a commission-bearing ETF vs a commission-free one with a wider spread.

![Trade cost popover](screenshots/dashboard_trade_cost_popover.png)

**Withdrawal Simulation** lets you plan a divestment while keeping the portfolio close to its target weights: enter the **net cash you need** and it works backwards to the gross amount to sell, netting out capital-gains tax (26% stocks / 12.5% bonds, on the gain portion only) and the sell commissions of each asset's broker, then lists the per-asset sell actions and the resulting post-sale weights.

![Withdrawal simulation](screenshots/dashboard_withdrawal_simulation.png)

### Stats

A composition deep-dive across portfolios and macro exposure.

![Stats — pyramid](screenshots/stats_top.png)
![Stats — macro allocation](screenshots/stats_middle.png)
![Stats — per portfolio](screenshots/stats_bottom.png)

- **Portfolio chips** — one toggle per portfolio, above the tabs: switch some off and every figure and chart on the page (all three tabs, risk metrics included) is recomputed on what is left, with the counted value shown against the total. *All* / *None* are there to get to a single portfolio in two taps.
  - A portfolio brings along the broker cash earmarked to it. Cash earmarked to nobody, and transactions with no portfolio, sit under their own **Unassigned** chip, so the chips always add up to the full total.
  - A sub-portfolio left on without its parent is read as a portfolio of its own: it leaves the group and counts at its own goal in the pyramid.
  - The selection is remembered on the device, applies to Stats only, and adds to the family/person/illiquid scope chips. Portfolios created later are counted by default.

![Stats — portfolio chips](screenshots/stats_portfolio_filter.png)
- **Home cards and value history** — the Overview opens with the same cards as the Home (total value with its 1M/YTD/1Y change and KPIs, *Performance*, *Portfolios*, *Asset class totals*) plus a **value history** chart over 1M / 6M / 1Y / MAX, with or without cash, and the risk metrics of that same window. All of them follow the portfolio chips. Cash follows the same rule as in *Performance* (linked YNAB accounts, goals' ones left out, real past balances); with only some portfolios selected, today's earmarked cash is carried back.
- **Portfolio Pyramid** — wealth distribution by goal category (Growth → Protection → Security → Liquidity).
  - Parent/child groups count as **one portfolio**, so a sleeve carrying a *different* goal than its parent — the usual case for, say, a rolling bond ETF inside a growth core — is counted at the parent's level and drawn as a **lighter shade of that level's colour**, with its own goal named on hover. That is a re-bucketing, never a re-count: the pyramid's total is identical either way, and `nativeValue + Σ inherited === value` at every level. A portfolio with no goal at all stays outside the pyramid, group member or not — exactly as before.

![Goal pyramid with a merged, borrowed slice](screenshots/stats_goal_pyramid_merged.png)
- **Macro Allocation** — aggregate exposure (Stocks, Bonds, Cash…) vs your configured targets.
- **Per-portfolio breakdowns** with cost / value / return.
- **Group breakdowns** — where a portfolio has sub-portfolios (see *Parent Portfolio* in the portfolio form), the *By Portfolio* tab shows the parent and its children aggregated into a single set of charts first — one composition bar for the members' weights, group-level risk metrics, and a target blended by member value — then each portfolio again on its own. The Overview's *Value by Portfolio* pie has a **Single / Grouped** switch that folds children into their parent's slice. The rebalancing tables have their own **Single / Merged / Group** switch — see [Dashboard](#dashboard).

The *By Portfolio* and *By Broker* tabs repeat the same breakdown one level down — risk metrics and composition charts per portfolio (groups first, aggregated) and per broker:

![Stats — by portfolio, groups aggregated first](screenshots/stats_by_portfolio.png)
![Stats — by broker](screenshots/stats_by_broker.png)

### Fund Relocation

A what-if for moving money between buckets, with the friction included.

Portfolios here are logical containers over transactions, so relocating funds is not a bookkeeping edit: it is **sell there, buy here**, and the round trip permanently leaks capital-gains tax and two sets of commissions. Every other view would show the money simply arriving; this one shows what it costs to get there.

Either end can be a **whole parent/child group** as well as a single portfolio — both are listed in the pickers. A group instruction is expanded into real per-member moves *before* it is queued, so the queue, the what-if and the ledger only ever hold portfolios that exist. The split is not arbitrary: money leaving is taken from whichever member is heaviest against the group ratio and money arriving goes to whichever is lightest, so moving between goals quietly closes the parent/child ratio instead of dragging it further off. Picking a group and one of its own members as the two ends is refused — it is the same money.

![Fund Relocation — form and cost](screenshots/fund_relocation_top.png)

- **Goal flows — the editable pyramid.** Drag the target bar to say where your wealth should sit across the goals; because each portfolio is attached to a goal, the answer is a list of **moves between whole portfolios** (out of the portfolios of the goals over target, into those of the goals under it), never a pick of assets inside them. Donors and receivers are matched largest-first so the plan uses as few round trips as possible, each goal is drained proportionally to what its portfolios hold, and any leg too small to be worth its friction is dropped and reported. A **parent/child group counts as one portfolio** for that split — the same unit the pyramid counts it as — and the amount landing on it is then shared across its members by the **configured parent/child ratio**, taken from whoever is heaviest against it and given to whoever is lightest, so closing a goal gap also closes the group's ratio instead of handing it its money in the proportion it is already wrong in. *Queue* hands the moves to the sequence below, where they get priced like any other — and the before/after pyramid at the bottom shows whether the split you dragged is worth what it costs to reach.
- **Portfolios in play — Move, Freeze or Skip.** Under the bar, each portfolio of the pyramid says how it takes part: **Move** joins the plan in full; **Freeze** still counts toward its goal but is never sold or bought (a bond ladder answering to its dated goals); **Skip** leaves the split altogether, so the percentages are recomputed without it. It is a planner setting for this page only — every other view keeps counting all of them. The pyramid also has a **Liquidity** level, the cash not earmarked to a portfolio, so a target can deploy idle cash (*deploying cash, nothing is sold*) as well as move money between goals. When a goal under target has only frozen or skipped portfolios, the page says so instead of leaving the gap silently. The targets and the states are saved, and travel with the backup and Azure sync.
- **Source and destination are the same kind of thing** — either a **portfolio** or **cash**. That one switch covers a divestment (portfolio → cash), an investment (cash → portfolio, so no sale and no tax) and the full round trip (portfolio → portfolio).
- **Spend — money that simply stops being there.** The destination has a third option the source cannot have: *Spend*. Part of the cash is treated as **spent**, so it is no longer part of anything — net worth, liquidity, the macro split and the goal pyramid are all read without it. It is **never written to Transactions**: the ledger records positions, and a holiday or a new kitchen is not a position. That is the whole point of the endpoint — it exists to answer *what do my stats look like once this money is gone*, not to book it. Spend straight out of cash and nothing is sold and nothing is charged; spend more than the cash on hand and the same overdraft and minimum-liquidity warnings apply as anywhere else. Fund it out of a **portfolio** instead and the sale is priced in full (tax and fee included) and sized backwards from the amount you want to spend — the amount is exact, so the change whole shares leave behind stays in the account instead of being spent by accident, and it is reported. Net worth then falls by the spend **plus** the friction, and the before/after line names the two apart: friction is money paid to someone else, a spend is money you chose to use.
- **The exact asset is optional on each side, independently.** Pin nothing and the solver picks: it sells whatever is most overweight against the source's targets — so a relocation leaves the source *closer* to its allocation, not skewed — and buys the destination's most underweight units, routing an allocation group's order to the same member the Dashboard's *Buy Only* column would. Pin one side to sell (or buy) only that ticker; pin both for a straight X → Y swap.
- **The amount is what must land, not what leaves.** Enter the net you want working in the destination and the sales are sized backwards from it, including a second pass so the sale also covers the *buy* commission. Whole-share rounding means the plan can only overshoot, never under-deliver silently; when the source genuinely cannot raise the amount, it says so with the shortfall in euro.
- **Sell and buy tables** list every leg: shares, price, PMC, gross, the taxable portion, the rate applied (26% / 12.5% / 20% by asset class), commissions and the net. Tax hits only the sold portion — shares × (price − PMC) — and a leg sold at a loss is taxed 0 without offsetting the other legs' gains, since netting would need the *zainetto fiscale* the app does not model.
- **Transfer between brokers — an action, not a transaction.** Cash is held per broker, so a sale at Degiro cannot pay for a purchase at Directa: the plan lists the **wire** to make, from which broker to which and for how much, between the sells and the buys where it actually happens. It is flagged amber when the buying broker would otherwise go short (the buys cannot clear until the money arrives) and left neutral when it can pay from its own cash — then the wire only puts the proceeds back where they belong. Nothing is ever written to the ledger for it: no position changes and no gain is realised, so it stays out of the transactions and only moves the projected broker balances.
- **Warnings, not silent assumptions** — cash left undeployed by whole-share rounding, a wire the buys cannot clear without, and, for a cash source, the same three floors the rebalancer respects: overdraft, cash earmarked for other portfolios, and the broker's minimum liquidity.
- **Before / after** for net worth, invested, liquidity, cost basis, and the realized/unrealized split — a sale converts unrealized gain into realized, and taxed. Net worth falls by *exactly* the friction — plus whatever a *Spend* destination took out of it.
- **Chain several moves and see where you land.** *Add this move to the sequence* queues it and the form starts a new move **on top of the previous state** — the dropdowns offer the positions the earlier moves created, and the plan spends the cash they raised. This is not several independent what-ifs side by side: selling in step 3 what step 1 bought pays the commission twice and is taxed on the average cost step 1 produced, so a chain costs strictly more than its parts priced in isolation. Each step lists its own actions and friction when expanded, can be reordered or removed (the whole chain is re-priced), and the comparison at the bottom of the page always measures **today against the end of the sequence** — including the move still being edited.

- **Actions to perform, then "Mark as executed".** The queue is flattened into the steps you actually take, numbered across the whole chain and in the only order the money can travel in: *sell here → wire there → buy at the other end*. Confirming records the **sells and buys as transactions** and settles the broker balances the way the plan priced them — a sale credits its broker **net of the capital-gains tax and the fee**, each wire debits one broker and credits the other, a purchase debits what it costs including its fee. The wire is the one step that never reaches the ledger: nothing is bought, sold or earned by it. A move ending in a **spend** is listed but marked *simulated* and skipped whole — neither the spend nor the sale that would fund it is recorded, since committing half of it would leave the ledger disagreeing with the very what-if the move was made for. Liquidity is kept in the background from the plan's own figures, so re-align it by hand afterwards if your statement disagrees.

![Fund Relocation — before / after](screenshots/fund_relocation_middle.png)

- **The Stats charts, drawn twice** — Asset Allocation, Invested vs Liquidity, Value by Portfolio and Value by Broker, each as it is now and as the plan would leave it, with the euro delta per slice under the pair. A category keeps its colour across the two pies, so a portfolio that changes rank is still easy to follow. The page counts what the Stats page counts: the family/illiquid/person scope chips apply here too.

![Fund Relocation — the Stats charts before and after](screenshots/fund_relocation_charts.png)

- **Macro allocation and the goal pyramid, side by side.** Both are measured with the same calculators the Stats page uses, so the "before" column is that page's own arithmetic rather than a second opinion — and the pyramid total, which is net worth, visibly shrinks by the tax and commissions.

![Fund Relocation — the pyramid before and after](screenshots/fund_relocation_bottom.png)

### Performance

Historical net-worth and price charts, powered by the **daily price history** the app accumulates (see *Settings → Price History*).

![Performance — net worth](screenshots/performance_page.png)

- **Scope selector** — chart your whole **Net Worth**, a **parent/child group** as one portfolio, a single **portfolio**, a **broker**, or a single **asset**. Groups and their members are both listed, and the selector is single-choice, so a group is never charted on top of its own members.
- **An asset, by the position you hold** — by default an asset is measured as *My position*: the value of the units you hold, with buys and sells as cash flows, so TWR and MWR are the return you actually earned on it. *Unit price* shows the bare instrument instead, regardless of what you hold.
- **Ranges** — 1M / 6M / 1Y / MAX.
- **Value or Return** — *Value* is the euro line, *Return* the cumulative time-weighted return, which only gains and losses move: buying does not lift it. Net worth opens on *Value*; portfolios, groups, brokers and assets open on *Return*, since without its cash a portfolio goes up in value just because you bought something. The Home has the same switch on its net worth card, for the 1M / YTD / 1Y changes and the 12-month line; the last choice is remembered, and travels with the backup and Azure sync.
- **Include liquidity** (net worth and brokers) — once brokers are linked to YNAB accounts, the chart counts the cash of **on-budget accounts**, and of off-budget ones **not used for a goal** (🎯 in [YNAB Off-budget](#ynab-off-budget)), with its **real balance of each day** rebuilt from the account's movements: a buy only turns cash into securities and the line stays flat. An off-budget account that holds securities too — a portfolio's, or a broker's not migrated yet — counts with today's cash carried back, since its movements are not only cash; once migrated, the movements since then are used. Cash on goal accounts and on brokers not linked is left out, and the checkbox says how much, so the last point can be lower than the Net Worth card. Cash belongs to its broker, so the family / person / illiquid chips add or remove it together with the broker's securities. Movements are read when you open this page or the Home (once a day), with *Update History* and with *Update liquidity*; one YNAB dates a few days off the trade is lined up with it. With no broker linked, today's cash is carried back as a constant, plus uninvested sale proceeds.
- **Return toggle** — switch between **TWR** (Time-Weighted Return, strips out deposits/withdrawals), **MWR** (Money-Weighted Return, which on MAX matches the Dashboard's Total Appreciation) and **XIRR** — the annual internal rate of return on the dated flows: the starting value and the buys paid in, the sells (and, with *Total return* on, the coupons/dividends on their pay date) and the final value received, so each euro weighs for as long as it was invested. Over a range shorter than a year it says so, since a small gain compounds into a large yearly figure.
- **Risk metrics** — flow-adjusted **annualised return**, **annualised volatility**, **Sharpe ratio** — both against a fixed risk-free rate you type in and against the **historical ECB deposit facility rate**, synced from the ECB Data Portal, so each period is judged against the rate in force at the time and only over the days actually invested — and **max drawdown**, all computed on the return stream net of deposits/withdrawals so a withdrawal never counts as a "loss".
- **Distance from peak** — a dedicated row measuring the scope against its **high-water mark** instead of against the invested capital: how far below the peak it sits **right now**, the gain (**% and €, at today's capital**) still needed to get back, the **days under water** (and the longest such stretch), and the **max drawdown** with its peak → trough → recovery dates. Built on the same flow-adjusted index as the other risk metrics, so new money paid in never sets a fake peak and a disinvestment never digs a fake drawdown. A toggle opens the **underwater chart**, the whole curve of distance-from-peak over time.
- **Purchases on the chart** — every buy is marked on the line (toggle *Show purchases*) and coloured by how far the asset's close was, that day, below its own **highest close of the previous 12 months**: *near the high* (less than 2% below), *on a dip* (2–10%) or *on a deep dip* (10% or more). Below the chart, how much money went into each of the three, the average discount and the list of the buys. It follows the selected scope and range. Instruments that only ever rise, like overnight-rate funds, always read as near the high: pick a portfolio or a single asset to leave them out. A buy with fewer than 90 days of prices before it is *not classified* — run **Update History** once to download the year before each first purchase.
- **Caveat badges** flag where history isn't directly comparable — e.g. bonds held at *corso secco* (clean price, no accrued interest), monthly-NAV sources, or assets with no history yet.

![Performance — risk metrics](screenshots/performance_risk_metrics.png)

Distance from the high-water mark, with the underwater curve open:

![Performance — distance from peak](screenshots/performance_drawdown.png)

Per-asset view, here a long-duration govt bond priced at *corso secco*:

![Performance — single asset](screenshots/performance_asset.png)

Where the money went in, near the high or on a dip:

![Performance — purchase timing](screenshots/performance_purchases.png)

### Summary

A rolling-year read of your YNAB spending, turned into a plain-language cash-flow narrative and a set of deterministic suggestions.

![Summary analysis](screenshots/summary_analysis_top.png)

- **Cards** — income, consumption (structural + variable + compressible), investments, net savings and how much of the year's spending was drawn from **savings built in previous years** rather than from money assigned during the period.
- **Yearly summary** — the same figures written out as sentences, including which sinking funds your income financed and what was covered by past savings.
- **Suggestions** — rule-based, not predictive: protection fund = 6 months of recurring expenses, security bucket = goals due within 7 years, a warning ahead of each planned expense, and a flag for any category still unmapped.

![Summary — suggestions](screenshots/summary_analysis_middle.png)

- **Spending by macro category** — the year's outflows split into structural, variable, compressible, sinking funds and investments, each with its monthly average, its share of income and its top categories.
- **Budget selector** — each YNAB budget keeps its own rolling-year history, so a family budget and a personal one are analysed separately.

![Summary — per category](screenshots/summary_analysis_bottom.png)

- **Macro mapping** — every YNAB category group is assigned a macro class, and individual categories can override their group (here *Restaurants & Takeaway* is compressible while the rest of *Monthly Expenses* is variable). Unmapped groups are called out so nothing silently drops out of the totals.

![Summary — macro mapping](screenshots/summary_macro_mapping.png)

### Transactions

The full history of buys, sells, dividends and coupons, with a quick-add form.

![Transactions list](screenshots/transactions_page.png)

- **Add Transaction** (left) — ticker, direction (Buy / Sell / Dividend / Coupon), quantity, price, date, portfolio, broker, and a *free commission* flag that ticks itself when the ISIN is on that broker's free-buy list for the month.
- **History** (right) — sortable table, **Group by Portfolio, Broker or Asset**; each group header shows running totals and **total fees** (toggleable between EUR and %).
- **Inline & modal editing** for quick fixes vs full entry.
- **Broker cash auto-sync** — saving a new Buy automatically decreases the broker's available cash and a Sell increases it (dividends/coupons are excluded), keeping broker liquidity aligned with the trade history.
- **"Missing Free flag?" warning** — a Buy executed in a month/broker covered by a free-buy promotion (see *Settings → Free Buy Promotions*) but saved without the *Free* flag gets a ⚠ badge with a one-click fix.
- **Update Prices** triggers the live multi-source price refresh (see below).

**Bulk Edit** — select multiple rows to change broker / portfolio / commission together; unchanged fields keep a "keep original" label so you know exactly what will change. The toolbar also offers a quick **Export Excel** for the selected rows.

![Bulk edit toolbar](screenshots/transactions_bulk_edit.png)

**Excel Import** — import an `.xlsx` history from your broker; the importer recognises a `Broker` column and maps it onto each transaction.

![Import modal](screenshots/transactions_import_modal.png)

#### Grouping transactions

The **Group By** button cycles the history through `None → Portfolio → Broker → Asset`, splitting the transaction list into sections with a running summary in each header.

![Grouped by Portfolio](screenshots/transactions_group_by_portfolio.png)

- **By Portfolio** — every transaction routed to that portfolio (including its sub-portfolios' tickers when shared).

![Grouped by Broker](screenshots/transactions_group_by_broker.png)

- **By Broker** — transactions executed at that broker, useful for checking per-broker activity and fees.

![Grouped by Asset](screenshots/transactions_group_by_asset.png)

- **By Asset** — every Buy/Sell/Dividend/Coupon for a single ticker, grouped under its display name.

Each group header shows:

- **Number of transactions** in the group.
- **Bought** / **Sold** — total quantity bought and sold.
- **Cost Basis** — current book value of the held quantity (quantity × average purchase price).
- **Market Value** — current market value of the same holdings.
- **P&L** — unrealized gain/loss on the open position.
- **Realized** — gains/losses already locked in from past sells.
- **Total Fees** — sum of commissions paid (hidden if zero).
- **Distributions** — dividends/coupons received (hidden if zero).
- **Total Return** — P&L + Realized + Distributions, the overall result for the group.

A small **€ / %** toggle on each header switches P&L, Realized, Total Fees, Distributions and Total Return between absolute euro amounts and percentages of the cost basis.

### Portfolios

Organise investments into distinct portfolios (e.g. *Main Strategy*, *Bond Allocation*, *Safety Net*), including nested parent/child portfolios.

![Portfolios](screenshots/portfolios_page.png)

**Parent/child groups** — a portfolio nested under another is not just a visual grouping: the two are read as **one portfolio** wherever that is the useful reading (Stats pyramid, Performance, Fund Relocation, Asset Allocation).

A child is normally a **sleeve inside a core**, and it often carries a *different goal* than its parent — that is the point, not a mistake. The demo's *Bond Allocation* sits under the growth core on a **Security** goal: it holds a rolling aggregate bond ETF, which never matures, so it behaves like Security shaded toward Growth rather than either one cleanly. The group counts as one portfolio, so that value is counted at the parent's level in the pyramid and drawn there in a lighter tint of it (see *Stats*).

The **group ratio** — how the group splits internally between parent and children — is set here, from the ⚖ button on the parent's card:

- Give each member a **share %**. They are relative weights, so 80/20 and 8/2 mean the same thing; *Normalise to 100* rewrites them to read as percentages.
- Leave a member **blank** and it keeps its current share of the group — a portfolio added to a group is never planned down to zero before you have said what it should be.
- *Seed from current values* fills every share from what each member is worth today.

![Group ratio dialog](screenshots/portfolio_group_ratio.png)

The ratio drives the Dashboard's ⚖ *Portfolio rebalance* panel, the Merged allocation table, and how Asset Allocation splits the group's target across its members.

Each portfolio has its own **target allocation**, edited from the *Manage allocations* dialog. Targets must total 100%.

![Portfolio allocations](screenshots/portfolio_targets.png)

**Allocation (Market) Groups** — several interchangeable tickers can share a **single target %**. In the demo, *World Equity* holds one target of 70% over SWDA + VWRL:

![Allocation group](screenshots/portfolio_allocation_group.png)

- **Member priority** — the order decides which member is bought first / sold last.
- **Per-member rules** — flag a member *Never buy* (held but never topped up) or *Never sell* (never trimmed, e.g. to avoid realising a gain). The rebalancer respects these when splitting the group's target across its members.
- **Weighted mode** — alternatively, give the active members an **intra-group weight %** (must sum to 100): buys and sells then keep the members close to their weights instead of following priority order. The demo's *EM + Dividend Tilt* group splits its 100% target 60/40:

![Weighted allocation group](screenshots/portfolio_group_weighted.png)

**Virtual Bonds** — a placeholder for a bond you *plan* to buy (e.g. the next rung of a BTP ladder) before choosing the actual ISIN:

![Virtual bond in allocations](screenshots/portfolio_virtual_bond.png)

- A virtual bond has a **label, target maturity date and universe** (Italy-only or EU) and takes a normal **target %** in the portfolio's allocation.
- **Parking** — cash earmarked for it is parked on the placeholder (valued 1:1) so the rebalancer stops trying to deploy it elsewhere; the demo's *Safety Net* has €3,000 parked on its 2032 rung.
- **Bond proposals** — when the maturity window opens, the app suggests real bonds (from public bond lists) matching the target maturity, and **concretising** the placeholder swaps it for the chosen ISIN, migrating target % and parked cash into a real Buy.

**Concretising** happens from the *Concretizza* button on the placeholder's Dashboard row: the modal lists real bonds whose maturity falls inside the configured window (sorted by yield), picking one pre-fills ISIN and label, and you complete the fill with quantity, price, broker and portfolio. When the rung has a **€ target**, entering the price is enough: the modal proposes the quantity in whole €1,000-nominal lots, what it costs and how that compares with the cash already parked — *Use* copies it into the form. The rung's target and the goals pinned to it move over to the real ISIN:

![Concretize modal with bond proposals](screenshots/dashboard_concretize_modal.png)

The *New Virtual Bond* form, from the allocations dialog:

![New virtual bond form](screenshots/portfolio_virtual_bond_form.png)

#### Targets in € (goal matching)

A portfolio doesn't have to be a mix of weights. When it exists to pay for **dated goals** — the house deposit in 2027, the wedding in 2029 — what matters is that each chosen instrument holds a precise amount by a precise date: asset-liability matching. The switch at the top of *Manage allocations* turns the portfolio to **Target in €**:

![Targets in €](screenshots/portfolio_amount_targets.png)

- Every row — a ticker, a market group or a virtual bond — gets the **€ it must reach** (market value, i.e. quantity × price).
- A row can be fed by **YNAB goals**: pin one or more goals to it from [YNAB Goals](#ynab-goals) and its target becomes their sum, due by the nearest goal date (a virtual bond with no goal falls back to its target maturity). Rows no goal is pinned to keep a manual amount.
- Switching from % seeds each row with what its weight is worth today, so the switch itself plans no trade; switching back keeps the equivalent weights.
- Everywhere else — charts, merged groups, Fund Relocation — the portfolio reads as the weights its € targets imply (each target over their sum), so nothing downstream has to know.

### Asset Allocation (Global Rebalancing)

A top-down split of **total wealth** across portfolios — the complement to the per-portfolio drift on the Dashboard.

![Global rebalancing — targets](screenshots/global_rebalancing_top.png)
![Global rebalancing — deltas](screenshots/global_rebalancing_middle.png)
![Global rebalancing — actions](screenshots/global_rebalancing_bottom.png)

A **parent/child group counts as one row**: this page decides how big a bucket of wealth should be, and a group is one bucket. Its members appear underneath in read-only sub-rows, with the € each would get derived from the group ratio set on the Portfolios page — so the split is visible here but only editable there.

![Asset Allocation with a group row and its read-only members](screenshots/global_rebalancing_group_row.png)

Each portfolio's (or group's) target can be:

- **Fixed EUR** — an absolute amount.
- **% of total** — a percentage of the eligible wealth.
- **Locked** — counts toward the total but never moves.
- **Excluded** — ignored entirely.

There is no ratio setting here. Sharing one budget between portfolios is what a
parent/child group is for, and its split is the ratio on the Portfolios page —
so a proportion is stated in exactly one place.

There is a dedicated **Liquidity Target** (broker cash) row, a **sustainability indicator**, and per-portfolio delta vs current value with suggested buy/sell actions.

> **Upgrading from an earlier version.** Two things move on first load, once:
>
> - the parent/child ratio used to be implied here, by whatever the members' individual targets normalised to. It is read and rewritten as a group ratio on the portfolios, with the members' rows folded into a single group target — the ratio you had is the ratio you keep;
> - **Ratio Groups** are gone. A group with a stated budget is converted faithfully: a *Fixed EUR* group hands each member its share in euro, a *% of total* group hands each member its share of the percentage. A **Remainder** group stated no number of its own, so its members become **Locked** at their current value rather than being given an invented target — set one for them when you next open this page.

### Goals

Define ordered goals — Growth, Protection, Security, Liquidity… — and attach portfolios to them. Goals drive the pyramid visualisations on the Stats and Dashboard pages.

![Goals](screenshots/goals_page.png)
![New goal](screenshots/goal_form_modal.png)

### Brokers

Manage brokers, their commission model and their cash positions.

![Brokers](screenshots/brokers_page.png)

- **Commission models** — fixed, or percentage with min/max.
- **Transfer cost** — what this account charges to wire money **out** of it: free, a flat fee, or a percentage with an optional floor and ceiling. The fee belongs to the sender, so it is read from the account the money leaves — an everyday current account is a broker like any other here, with no commission plan and a SEPA fee on what it sends. The [YNAB funding plan](#funding-plan) prices every wire with it and checks the account can actually afford to send it.
- **Liquidity tracking** — available cash per broker, with an optional **minimum threshold** the forecast and rebalancer respect. New Buy/Sell transactions adjust the broker's cash automatically.
- **Liquidity allocations** — earmark part of a broker's cash to specific portfolios.
- **Cash remuneration** — a broker that pays interest on the cash parked there gets a gross **annual rate**, a **credit frequency** (daily, monthly, quarterly, every 6 months, yearly), the **day of the month** the interest lands on and the date it starts accruing from. Optionally only part of the liquidity is remunerated: *up to an amount* (the usual "remunerated up to €100,000" offer) or *a share of it*. A **withholding tax** (26% on Italian deposit interest, and what a new plan starts from) is taken off at source: only the net is credited, and only the net compounds — set it to 0 to be paid gross. Interest is ACT/365 on the remunerated slice, and the plan remembers what has already been credited so a period is never paid twice.
- **Update liquidity** — one button, two sources, kept apart so it is plain which figure comes from where. **Balances from YNAB** lists the brokers mapped to an account in Settings, with *current → YNAB balance → delta*; brokers mapped to different budgets are all refreshed in the same pass, and the preview names the budget each row came from. **Interest to credit** lists the remunerated brokers, with the period covered, how many credit dates it spans, and gross → tax → net. Each section has its own select-all and every row its own checkbox, so you can take both, either one, or single rows — what you leave unchecked is not touched. A broker that is both mapped *and* remunerated appears in both sections: picking both adds the interest on top of the bank balance that normally already contains it, so that combination is flagged as a double count. Interest left unchecked stays pending and comes back at the next update — only what is actually credited moves the plan's watermark.
- **Asset scope** — each broker is either **Personal** (optionally attributed to a person from the Settings *People* list) or **Family**, and can additionally be flagged **Illiquid** (e.g. a pension fund). The counting-scope chips on Dashboard, Stats, Forecast and Performance then filter the totals: *person A + family*, *only person A*, family excluded, and so on. Personal brokers with no person assigned are always counted.

![Update liquidity — the interest section, with the period covered and gross → tax → net per broker](screenshots/brokers_update_liquidity_modal.png)

Editing a broker lets you configure its **ownership** (personal/person or family), its **commission rules** (fixed fee, or percentage with optional min/max), the cost of a **wire into it**, the **minimum liquidity** to keep on hand — either as a percentage of the broker's value or a fixed amount, optionally split across portfolios — and its **cash remuneration**:

![Edit broker — commission, transfer cost & minimum liquidity](screenshots/brokers_edit_modal_commission.png)

![Edit broker — cash remuneration](screenshots/brokers_edit_modal_remuneration.png)

### Forecast

Project net worth and liquidity over a configurable horizon.

![Forecast — sustainable](screenshots/forecast_ok.png)

- **Inputs** — time horizon, monthly income/expenses, an annual-rebalance toggle, and **planned annual expenses** with their source goals and an *allow erosion of liquidity* control. The funding sources stay editable after the expense is in the plan: click the goal list on any planned expense — manual or imported from YNAB — to re-pick which goals (and so which portfolios) it draws from. Edits to an imported expense survive until the next *Sync from YNAB Goals*, which rebuilds the list.
- **Per-portfolio expected return** (annualised), derived from each portfolio's realised performance.
- **Verdict** updates live: **Sustainable**, **Risky** (expenses covered but a liquidity threshold is breached) or **Failed** (insolvency before the horizon ends).

**Monte Carlo (Volatility)** turns the single deterministic line into a distribution: it samples monthly returns from each portfolio's volatility (lognormal, uncorrelated) over hundreds of simulations, draws **10–90 and 25–75 percentile bands** plus the median, and reports a **probability of success**. Volatility is estimated from each portfolio's asset mix and downloaded/realised data, and can be overridden per portfolio.

![Forecast — Monte Carlo](screenshots/forecast_montecarlo.png)

**Cash-flow table** — a toggle next to the chart swaps the projection for a table that follows the money instead of drawing it. It opens on **Year 0** — today, before the first simulated month, with no flows of its own — so the first projected year is read against a figure in the table itself and the rows are numbered the way the chart is. Then, per year (or per month), it shows the **income flow**, the **planned expenses** that erode liquidity, the **market P/L**, the deepest **dip** below the high-water mark and the resulting **net worth**, with a totals row over the whole horizon. Each row reconciles exactly — opening + income − expenses + market = closing — and the dip is measured flow-adjusted, so spending 30k is never mistaken for a 30k crash. With Monte Carlo on, the table walks one **real simulated path** (pessimistic / median / optimistic, picked by final net worth) rather than the percentile envelope: the ups and downs in the rows are the random returns and drawdowns that path actually went through.

![Forecast — cash-flow table](screenshots/forecast_cashflow_table.png)

**⚡ Simulate drawdown** — the deterministic projection only ever grows, so the *Market* column never takes money away and a plan is never read against a bad decade. This button drops a **named crash** into it, and the severity belongs to the **asset class**, not to the portfolio: equity falls 20 / 35 / 50 / 80% depending on the scenario, bonds move by **duration and by which way rates went** (a flight to quality lifts the long end, a *rate & inflation shock* takes 30% off it), the money market barely registers — a couple of tenths of a percent, and only in a systemic freeze — while gold and crypto go wherever the scenario sends them. Each portfolio then falls by **its own mix**: 40% equity and 60% short bonds cannot lose 50%, and the simulation will not pretend it can.

It is a path, not a step. The fall is spread over months, the classes share the *timing* of the event but not its depth or its shape, and a Brownian bridge pinned to the trough gives bear-market rallies and green months inside a red year — while the trough and the exit level still land exactly where the scenario says. The crash is applied **on top of the drift**, so a money-market bucket keeps earning through it and the years outside the window are euro-for-euro identical to the undisturbed plan. The panel states the assumptions before the chart moves (what each class you hold does, what that blends to for your capital) and the consequences after (where net worth bottoms, measured **against the same plan with no crash** so a house deposit due that year is not charged to the crash, and how much compounding is never made back). Monte Carlo pauses while a crash is scripted: one is a random ensemble, the other a single written future.

![Forecast — simulated bear market](screenshots/forecast_drawdown.png)

Risky and failed plans:

![Forecast — risky](screenshots/forecast_riskyplan.png)
![Forecast — failed](screenshots/forecast_failed.png)

### Goal Pyramid

*Plan → Goal Pyramid* ties the goals, the holdings that pay for them and the operations that follow into one plan. There is one list of goals: the planned capex read from YNAB and the ones created here sit side by side, and the Forecast, Expense Planning, the Security Buffer and the investment plan read them all. A goal created here has no YNAB category and is flagged *not linked* in both pages: a sync leaves it alone and nothing about it is written to YNAB, until it is linked to a category — then the two become one. Once an expense has been made, **Mark as paid** closes its goal: the plan stops asking for it, the Forecast stops charging it, its investments are free again and a sync does not bring it back. Operations asks when a goal looks paid (its YNAB category was spent, or its date has passed; for a cyclical capex only what was spent in the current cycle counts, so one already moved on to its next date is not asked about again); a cyclical capex is emptied instead and starts again, for a target N years after the payment, in the plan, in the Forecast and at the next sync too.

- **Goals** — the emergency fund, the goals within the horizon (7 years by default) and the ones beyond it, on a donut and a timeline. Each goal can carry a priority (essential / enhancement), how many years its date can slip and why it matters, and shows when it will be ready.
- **Pyramid** — every holding sits on one level: **Protection** (emergency fund), **Security** (goals within the horizon, plus the psychological buffer of the Security Buffer target) or **Growth** (the rest). Holdings follow the role of their portfolio; what has no role waits in the **To place** tray, to be dragged onto a level, picked from its menu, or placed by *Sort for me*. Operating cash, pension funds and excluded portfolios stay outside.
- **Stay on plan** — what to move now (a level holding more than it needs, money of a goal that is now close still on Growth, PAC feeding a level above the one to fill, goals behind their date) and where the monthly savings go, level by level and month by month.

Inside a level, money goes first to the goals it is already allocated to, then to the others, nearest date first; a surplus only ever moves up. Monthly savings are read from Expense Planning (*Savings from income*, the average of its YNAB history), or from the active PAC without YNAB; only the horizon and the return of each level are set here. Moving a holding between levels changes the plan only: no transaction is recorded. Once the plan is in use, its operations also show in **Operations** and on the Home.

### Operations

*Execute → Operations* is the one list of what is still to be done, each item with its action. What the Dashboard suggests is there too:

- **Cash you can invest** — at the top, broker by broker, the same figure as the Dashboard's *You can invest*, and how much of it the investment plan or another account already takes.
- **Rebalance parent and children** — a group at least 1 point off the ratio set on the Portfolios page (due from 5 points): the *Sell + buy* moves between its members, and the new cash that would do it without selling. *Queue moves…* sends them to Fund Relocation, where tax and fees are priced; nothing is proposed while that queue holds moves.
- **Buy only, asset by asset** — every rebalance item lists its orders: quantity, asset, value and broker. When a portfolio has a *Liquidity* set but no cash allocated to it at a broker, its buys are still listed, and can be recorded once the cash is allocated.

### PAC

Auto-track a recurring investment plan (*piano di accumulo*) — since the app has no background jobs, installments are only ever computed on the fly and only ever recorded when you confirm them.

![PAC plans](screenshots/pac_plans.png)

- **Plans** — a plan buys either a **fixed EUR amount** or a **fixed quantity of units** of an asset, on a **broker + portfolio** pair, on a recurring schedule (weekly through yearly), with its own **fee model** (broker's commission plan, a fixed override, a percent override, or none) and, for the EUR-amount mode, a **rounding rule**: fractional units, whole units with the remainder parked, or whole units with the remainder parked *and* reused as extra budget for the next installment. Plans can be **paused**: they keep their history but stop suggesting new installments.
- **Portfolio plans** — instead of one asset, a plan can buy a **whole portfolio**: each installment's amount is split over the portfolio's assets by its **target quotas**, the way the Dashboard's *Buy only* column deploys cash (underweight assets first, in proportion to their gap from target; allocation groups route their share by their own member rules). The split is priced on the due date where the local history has a point, and honours the plan's fee model and rounding rule (fractional units invest every euro; whole units park the remainder). The due installment shows up in **Operations** and on the **Home** with what it would buy at today's prices; *Register…* opens the proposed orders, editable to what was actually filled, and records one Buy per asset.

The plan form picks the asset from a dropdown that shows its **descriptive label** (the ISIN is what gets stored), and previews the resulting quantity, fee, outlay and parked residue at the latest known price while you type:

![New PAC plan](screenshots/pac_plan_form.png)

- **Installments** — every plan's due installments (based on today's date), the upcoming one and the already-registered ones, in one schedule with its quantity, price, fee and parked residue.

![PAC installments](screenshots/pac_schedule.png)

- **Confirm** looks up the unit price at the installment's date from the local price history (with an on-demand backfill button, or a manual override, when it's missing), then records a matching Buy in Transactions. **Skip** marks an installment as intentionally not taken, **Undo** removes the transaction and reverses the parked residue.

![Confirm installment](screenshots/pac_confirm_modal.png)

- **Liquidity parking** — any leftover cash from whole-unit rounding is parked into the broker's existing **liquidity allocation** for that portfolio (the same mechanism used on the Brokers page), not left as an abstract number on the plan. With the *reuse* rounding rule it comes back as extra budget on the next installment (the *Carry-in used* line above).

### YNAB

Pull your [YNAB](https://www.youneedabudget.com/) budget category balances, say where each category's money should end up, and get back the two things that follow: **how much to wire to each broker** and **which orders to place**.

![YNAB import](screenshots/ynab_import.png)

- **Available** vs **budgeted this month** per category, grouped as YNAB groups them; search / filter, *mapped only*, *Sync now*.
- Each category says where its money **starts** — the *From* account, a broker like any other — and where it ends up: an **asset** (its money becomes shares), a **whole portfolio** (see below), or a **broker's cash** (it stays liquid there). An asset mapping can also name the **broker** the order goes through and the **portfolio** it belongs to. Categories with no account of their own use the plan's default one, set once under *Wire from*.
- Credentials and mappings stay on the device.

#### Funding plan

![YNAB funding plan](screenshots/ynab_funding_plan.png)

Everything below is computed from data the app already holds — the category balances, the broker commission plans, the [free-buy promotions](#settings) of the month and the last known prices.

- **Transfers to make**: one row per broker with what its orders and cash top-ups need, the cash it already holds — net of its **minimum liquidity** and of what *other* portfolios have earmarked — and the difference to wire, rounded up to the step you choose. A broker with enough cash reads *covered*.
- **Purchases to execute**: categories pointing at the same ticker, broker and portfolio are merged into **one order**, so one commission is paid instead of one per category. Orders are sized in whole units, or in whole **€1,000 lots** for a single bond on the MOT, and the residue is reported rather than hidden.
- **A whole portfolio as the destination** answers "this money is for the Main Strategy" without naming the instrument: the portfolio's own targets decide what to buy. A [percent-mode](#portfolios) portfolio spreads the money over its underweight rows, proportionally to each one's gap — the same buy-only distribution Asset Allocation and Fund Relocation use — while an [amount-mode](#targets-in--goal-matching) one fills its € targets **nearest due date first**, in whole bond lots. Nothing is ever sold, a row never receives more than its own gap, and the split hands over euro rather than share counts, so the only rounding is the commission-aware one downstream. Each slice then becomes an ordinary order: same commission, same lot sizing, same free-buy check, with its *Funded by* line naming the portfolio that split it.
- **Commissions** are priced per order, on that order's own trade value — not on the plan's total — against the broker's own plan (flat, or percent with a floor and a cap). An ISIN covered by a **free-buy promotion** at that broker this month, and a broker with no commission plan at all, are both priced as **free** and labelled with which of the two it is. The headline shows what the free plans waived.
- **Worth wiring a little more?** Each order says what it would take to fit **one more whole unit** (or one more bond lot) — commission included, recomputed at the larger size. *+€0.30 → 1 more* means thirty cents of extra wire buys another share instead of leaving the money idle.
- **Where the money comes from**: every wire names the account it leaves, and is priced with **that** account's [transfer cost](#brokers) — the sender pays the bank, not the destination. A broker funded by two different accounts shows both legs with their own amounts and fees. A fee that eats more than the flag threshold of its wire is marked *costly wire*, the hint that one bigger transfer beats repeating small ones.
- **Leaving your accounts** is the mirror image: per sending account, what goes out, what the bank charges, the free cash it holds (net of its minimum liquidity and of what it has earmarked) and what is left afterwards — flagged *short* when the plan asks for more than it has, before any money moves. *Register purchases* then moves both ends: the wire out of the sender with its fee, and into the broker that receives it.
- Whether the fee comes **out of the category's money** (one share less is bought) or is an **extra outlay the wire has to cover** is a toggle — as is funding from *available* rather than *budgeted this month*, fractional instead of whole shares, and whether the cash already at the broker counts.
- Orders that cannot be placed say why: no known price, no broker, no portfolio, or not enough money for one unit yet. A commission that eats more than a configurable share of the trade is flagged too.
- **Register purchases** books the ready orders as real Buy transactions — free ones flagged as such — and moves the broker cash by the exact amounts: the wire in, the orders and their fees out. The YNAB side stays yours to record.
- **Before / after**: below the plan, the same what-if [Fund Relocation](#fund-relocation) draws — net worth, invested, liquidity and cost basis, the macro allocation against its targets, the Stats pies (asset allocation, invested vs liquidity, by portfolio, by broker), value per portfolio and the goal pyramid — read once today and once on the state *Register* would leave. It is not a separate model: it applies the very commit Register writes, so it follows the *Also credit the wires* checkbox and leaves out the orders that are not ready. Two tables are specific to funding: **Assets bought**, with each asset's value and its weight in net worth before and after, and **Cash at each account**, where the wires land and leave — flagged when an account would go negative. The net-worth line splits the change into money arriving from accounts the app does not count, commissions and bank fees.

![YNAB funding before / after](screenshots/ynab_funding_whatif.png)

### YNAB Goals

Sync a chosen "Investment Goals" YNAB category group and fund each goal from one or more portfolios.

![YNAB goals](screenshots/ynab_goals.png)

<img src="screenshots/mobile_ynab_goals.png" alt="YNAB goals on a phone" width="300"> <img src="screenshots/ynab_goal_setup.png" alt="Setup of one goal" width="520">

- The goals read as **one list**, a row per goal: its name with target and due date, the **cash** it holds in YNAB, what is **invested** for it and **where** (portfolio › asset), and the **progress** toward the target — a bar split into cash and investments, with what is still to go. A strip on top adds up targets, cash, invested and overall coverage.
- On a phone each row becomes a compact block — name and setup button on top, the bar, cash and invested side by side, then where the money sits.
- The list is split at the [Goal Pyramid](#goal-pyramid) horizon — **within 7 years** (by default), **beyond**, no date, paid or archived — nearest date first, each part with its targets and what is still to go. Every capex says how far it is (*in 8 months*, *in 3y 2m*, *overdue*), and its colour is stronger the closer its date.
- **Setup** (the ⚙ button, or a click on the row) opens everything else about the goal: the full figures, monthly funding and its allocations, which are added, edited and removed there.
- **Allocations** link portfolios, or a whole **parent/child group**, to a goal with an amount; **suggested monthly funding** is compared against YNAB's own monthly funding, with warnings when they drift apart.
- An allocation on a **parent/child group** is one entry, and every page shares it over the members by what they hold today: a goal within the Goal Pyramid horizon takes cash and bonds maturing by its date first, then other bonds, then the rest, wherever they sit in the group; a goal further out, or with no date, takes a pro-rata part of each member. What is allocated to a single member comes first, then the group's goals by date. *Setup* shows the current split. Deleting the parent removes the allocation.
- **The whole portfolio is for this capex** (or the whole group) needs no amount: the goal counts everything held there, cash included, and follows its value from then on — pension funds aside, since they cannot pay a goal. Amounts other goals have there in € come first and are left out. Only one goal at a time can take the whole of a portfolio. When it is worth more than the goal still needs, only what is needed is planned to be sold: the rest stays invested.
- **A capex assigned to another portfolio needs no bond.** Bonds are searched only for what sits on the portfolios meant for capex: the ones with the GOAL role (*Portfolios → Security Buffer target*) or with [targets in €](#targets-in--goal-matching). What is allocated elsewhere — a growth portfolio, say — is paid by that portfolio: no *Bond search*, and the investment plan asks neither money nor bonds for that part, only for what is still uncovered. With no such portfolio set, every portfolio counts.
- **Bonds are proposed from the horizon in**: a capex due beyond the [Goal Pyramid](#goal-pyramid) horizon (7 years by default) gets no *Bond search*, and the investment plan sets no money aside for it — that goes to growth — wherever it is assigned, in full or in part. Both start once its date comes within the horizon.
- An allocation can also name its **covering asset** inside the portfolio. On a portfolio with [targets in €](#targets-in--goal-matching) that amount becomes the asset's target, so several goals can share one bond; the goal then counts as covered only by its share of what the asset actually holds (*€3,000 of €8,000*), not by the target itself.

![Pinning a goal to a covering asset](screenshots/ynab_goal_pin_modal.png)

### YNAB Off-budget

How the investments read in YNAB by **purpose** rather than by broker: instead of one tracking account per broker ("Broker X Investments"), one per goal, one per portfolio and one for the cash a broker keeps off budget. The page previews the split, then **migrates one broker account at a time** — the only place the app ever writes to YNAB, always behind an explicit confirmation and inside the [write guard](#settings).

![YNAB off-budget map](screenshots/ynab_offbudget.png)

- **Accounts by purpose**, each with its expected balance:
  - 🎯 one per [YNAB goal](#ynab-goals) — or category — covered by investments: its share of the holdings it is allocated to, split across the brokers that hold them;
  - 🏦 one per portfolio, a **parent and its children merged** into one account: whatever no goal claims, long-term money included;
  - 🏛 the same for a portfolio held only at illiquid brokers (a pension fund), which simply stays where it is;
  - 💵 the cash of a broker that has **no on-budget account** — cash and securities sit together off budget today, and the cash stays there.
- **Brokers**: each is linked to the off-budget account that holds it in YNAB today. A broker whose cash is an on-budget account (the one linked for the liquidity sync) is type **A**: its off-budget account holds securities only. Otherwise it is type **B** — including a broker whose liquidity sync reads its own off-budget cash account (💵): once migrated, link it in Settings and its cash updates from YNAB like the others. Linking it before the migration is flagged, since the account still holds the securities too. Family brokers are left out by default; any broker can be switched in or out.
- **A goal's share** is read off its allocations: pinned to an asset or a group, from those holdings in that portfolio; on the whole portfolio, from all of it — pro rata to what each holding is worth, in units, so it follows the market from then on. The amount is what must be left **after the capital-gains tax**, so a holding with a gain gives a few more units than its price alone would ask; each capex shows *after tax … of …*. A holding never gives away more than it is worth: over-claimed holdings scale their claims down, and the page says so.
- **Only units that can be bought or sold**: a share is made of whole shares, or whole lots (€1,000 nominal) for a bond on the MOT, rounded up so the capex never falls below its amount. Only a holding already owned in fractions, and a pension fund, are split in fractions.
- **Returns stay with the capex**: once frozen, its units are its own, whatever they are worth. Units go back to the portfolio only when its allocations are cut, in proportion and with their returns (half the allocation, half the units), starting from the holdings it is no longer allocated to; when a price drop leaves it below its amount after tax, the page suggests bringing in the whole units it lacks. For shares frozen before the tool recorded the amount asked, it is read back from the write-back log.
- **Only goals due within the horizon get their share out of the portfolio**: the horizon is the one of the Goal Pyramid (7 years unless changed). A goal further out, or with no date, stays on its portfolio's 🏦 account; once its date comes within the horizon, the page suggests the move. A far goal that already holds shares in YNAB is tagged *beyond horizon* and the suggestions offer to move them back to their portfolio — nothing moves without your confirmation.
- **Latent tax**: the capital-gains tax on each account's gain today, at the asset's own rate — the figure that would sit as the uncleared part of the account.
- **Checks**: the accounts add up to the securities plus the off-budget cash (*Balanced*); each broker account's YNAB balance is compared with the tool's value (*To realign*); a linked account that is on budget, missing, or linked twice is flagged, as is an allocation no holding backs.
- **Migration**: per broker account, the tracking-to-tracking transfers that empty it into the accounts above (no category, no effect on Ready to Assign) — the cash of a type-B broker and a pension fund *stay in place*. **Migrate…** opens the exact operations: a realignment of the broker account to the tool's value when YNAB differs, the tracking accounts to create (named with their prefix, editable), one transfer per destination with its memo, and the P/L and latent-tax lines. Nothing is sent until the confirmation box is ticked.
  - **Every account by purpose reads in three parts**: the transfers in and out at **cost basis (PMC)**; **one P/L line** (value − PMC, cleared); **one latent-tax line** (uncleared). The unrealised gains leave the broker account as one line and land on the P/L lines of the accounts that take the shares. The two lines are created once and then updated in place, so the account never fills with revaluation rows; the cleared balance reads the gross value, the working balance the net one.
  - Before writing, YNAB is read again: if the broker account's balance moved since the preview, nothing is written.
  - Every transaction carries the `[PRB]` memo prefix, the **purple** flag and an import id unique to the migration, so the tool's writes are easy to find in YNAB and a retried request cannot book them twice. The memo lists the holdings moved.
  - Accounts created by a migration are added to the write guard and linked to their destination.
  - The goal shares moved are **frozen in units** (quantity and cost of each holding), so from then on a goal's value follows the market rather than the euro amount of its allocation. The frozen shares are a ledger of movements (+units in, −units out), one set per write, so later reassignments and rollbacks stay exact.
  - A migrated broker is marked as such and cannot be migrated twice; its account is then compared with what stays in it.
  - After the migration, an account whose frozen shares differ from what it should hold shows it next to its expected balance (*should hold: … (±…)*), with a **Reassign…** link.
- **Reassign shares…** (once a broker is migrated) moves goal shares between accounts by purpose: from a goal to another goal, from a portfolio to a goal, or from a goal back to its own portfolio. The dialog suggests the moves that bring each account to what it should hold; or pick *From*, *To* and an amount (*Max* = all the shares movable), rounded to whole units — up when a goal receives them, down when they go back to a portfolio. It shows the transfer — at cost basis (PMC) — and the units that move; the P/L and latent-tax lines of both accounts are updated in place, so gains, losses and tax follow the shares. Both accounts must hold their PMC in YNAB first: one that does not (a manual transfer, an account migrated before P/L lines existed) asks for a revaluation. It writes after the confirmation, with the same guard, re-read balances, `[PRB]` memo, purple flag, log and rollback as a migration. Only shares at migrated brokers move this way: elsewhere the goal allocations still decide, and the migration follows them. Portfolio → portfolio is refused (holdings belong to their own portfolio), as is a holding sent to a portfolio that does not hold it.

![Reassigning shares between accounts by purpose](screenshots/ynab_offbudget_reassign.png)


![Migrating one broker account](screenshots/ynab_offbudget_migrate.png)

- **Revalue…** (once a broker is migrated, and offered by a banner whenever an account needs it) brings each account by purpose to the value of what it holds at migrated brokers, at today's prices, by updating its two lines in place: the **P/L** (value − PMC, cleared, its memo listing units and prices) and the **latent tax** (uncleared). The PMC is touched only when YNAB no longer matches the shares held — a purchase, a sale, a manual transfer — with one cleared *alignment* line; when that gap is bigger than a price move would explain the account is flagged and left unticked. An account migrated before P/L lines existed (its transfer carried the market value) gets a one-time *reclassification*: the gain moves out of the PMC into a new P/L line, the balance does not change. One outside the write guard is shown but blocked. The page compares balances without the tool's tax line, so a revalued account reads ✓. Rollback puts both lines back to their previous amounts.

![Revaluing the accounts by purpose](screenshots/ynab_offbudget_revalue.png)

- **Goals that go away keep their shares in view.** A goal still holding frozen shares cannot be deleted (move them with Reassign first), and a goals-group sync archives it instead of dropping it. An archived or removed goal that still holds shares stays listed with its account, tagged *archived* / *removed*, and the suggestions offer to move its shares back to their portfolio.
- **Orphan shares**: frozen units of a holding that no longer exists at a migrated broker (sold without a reassignment, or moved to another portfolio) are listed apart — they count nowhere, and would otherwise come back to the goal if the same ticker were bought there again. **Release…** drops them from the goal in the tool, writing nothing to YNAB (move the money in YNAB yourself if the goal account still holds it); the release is logged and can be rolled back.
- **Write-back log**: every write the tool made, recorded before and after each step (so a migration interrupted halfway is still listed). **Roll back** deletes every transaction it created, both sides of each transfer, and releases its frozen shares — newest first: a write cannot be rolled back while a later one on the same accounts is still in place; the accounts it created stay in YNAB, empty, to close by hand — the API cannot delete accounts. The log travels with the backup and Azure sync.
- **Write guard**: accounts can be linked only once [Settings](#settings) names the one budget allowed and ticks its off-budget accounts the tool may use. Until then — or while the active budget is another one — linking and migrating are locked. Every link, every write and every rollback is checked against the guard; on-budget accounts and anything left unticked (a house, a car, a loan) are never offered nor written.

<img src="screenshots/mobile_ynab_offbudget.png" alt="YNAB off-budget map on a phone" width="300">

### Settings

The control room for data, sync, price refresh and integrations.

![Settings — private tier & encryption](screenshots/settings_private_tier.png)

- **Private Update Price** — paste a private-tier key to unlock unlimited real-time price updates; without it, *Update Price* uses the throttled, cached public tier. The key is not something you buy: it is configured by whoever runs the instance (server env var `PREMIUM_KEYS`, kept under its original name for deployment compatibility) to reserve the scraper for their own use. It is stored only in this browser and is never uploaded with the Azure backup.
- **Local data encryption** — optional second-layer AES encryption for everything stored in this browser (transactions, portfolios, YNAB key, Azure passphrase…). When enabled, **the app opens locked**: nothing is decrypted or shown until you enter your passphrase on the lock screen, at every load, and an **auto-lock** (configurable, in minutes of inactivity) brings the lock screen back when you leave it open. The lock screen also offers *Reset & wipe local data* (double confirmation) for a forgotten passphrase. **If you forget it and have no Azure backup, the data is unrecoverable.**

![Lock screen — passphrase at app start](screenshots/unlock_screen.png)

![Settings — price history](screenshots/settings_price_history.png)

- **YNAB write guard** — inside the YNAB section: the one budget, and the off-budget (tracking) accounts of it, that the [YNAB Off-budget](#ynab-off-budget) page may link and any write-back may ever touch. Nothing chosen means nothing is allowed; on-budget accounts are never offered; changing the budget empties the list. The choice travels with the backup and Azure sync, so every device gets the same guard.

![Settings — YNAB write guard](screenshots/settings_ynab_write_guard.png)

- **Data Management** — JSON backup / restore (plaintext). The file carries exactly what the Azure sync carries — portfolios, transactions, targets, goals, virtual bonds, PAC plans, people, scope and planner settings, and every YNAB mapping, goal, write-back log and frozen share — and nothing local-only (credentials, price history, YNAB spending history). Restoring an older backup only replaces what that file carries: anything it predates (e.g. YNAB mappings in a pre-v7 file) keeps its current value instead of being wiped. With Azure sync on, the restored data also replaces the Azure copy a few seconds later — the restore dialog says so.
- **Price History** — a *separate* backup for the daily price-history series; **Update History** backfills each asset from **a year before its first purchase**, so even the first buy can be compared with the high that preceded it.
- **Cloud Sync (Azure)** — optional encrypted Blob sync: data is encrypted with AES-256-GCM in the browser before upload, so Azure only ever stores an opaque blob. With more than one device on the same copy, none ever replaces a newer version unasked: on opening, on coming back to the page and before every upload it checks the copy, and asks whether to restore it or replace it. Data that has not changed is not uploaded again.

**Free Buy Promotions** — paste a broker's monthly list of commission-free ISINs (free text, ISINs are auto-detected) and pick the month and the broker running the promo:

![Free buy promotions](screenshots/settings_free_buy.png)
![Free buy ISIN list popup](screenshots/settings_free_buy_modal.png)

The saved lists are **broker-aware**: they pre-arm the free-buy toggle in the Dashboard's trade-cost popover and drive the *"Missing Free flag?"* warning in the transaction list — both only for trades at that broker.

![Settings — definitions & developer tools](screenshots/settings_bottom.png)

- **People** — the members of your household. A broker marked *Personal* can be attributed to one of them, which is what powers the per-person counting-scope chips. Deleting a person leaves their brokers personal but unattributed, so nothing disappears from the totals.
- **YNAB** — personal access token, budget selection, the "Investment Goals" category group and the **broker ↔ YNAB account** mapping used by *Update liquidity* on the Brokers page. Each broker picks its own **budget** and then an account inside it, so brokers can be split across several budgets of the same token; the budget saved at the top stays the primary one, the one category import, YNAB Goals and spending analysis read from. The relation is one-to-one *within a budget*: assigning an account that already backs another broker moves it, while the same account id in a different budget is a different account.
- **Asset Registry & Settings** — asset classes/subclasses, custom labels, macro and goal targets.
- **Developer Tools** — *Load Mock Data* (full feature coverage: portfolios and groups, targets in €, virtual bonds, PAC plans, people and scope, free-buy promos, a year of price history, and the YNAB side — budgets, category mappings, goals and their allocations, spending history, broker ↔ account mappings, the off-budget map with its write guard — plus Fund Relocation targets with a frozen portfolio) and the *Danger Zone* clear-all. The mock YNAB token is fake, so nothing ever reaches YNAB, and the write-back log starts empty.

![Load Mock Data confirm](screenshots/settings_mock_confirm.png)

### Live Price Updates

Real-time feedback during the multi-source refresh, over WebSockets.

Without a private-tier key, the update starts with the **public-tier notice** (throttled, shared-cache prices):

![Public tier notice](screenshots/price_update_public_tier.png)

![Updating prices](screenshots/updating_prices.png)

- Per-ISIN progress with success / error states; one failing asset never aborts the batch.
- **Survives the background.** The update runs on the server, so locking the phone or switching app (iOS suspends the page and drops its connection) does not stop it: on return the app reconnects and collects what it missed, even if the browser reloaded the tab. Results wait up to 30 minutes (`UPDATE_JOB_TTL_MS`), in memory only — if the server restarted meanwhile, the app asks again for the missing assets.
- Where the source exposes it, the result also shows **bid/ask spread %** and **volatility %**; public-tier results are flagged *cached · may be delayed*:

![Prices updated](screenshots/updating_prices_done.png)

### Mobile

Every list view has a **dense expandable layout** on small screens — compact rows with the essentials (ticker, side, amount, fee, warnings), tap to expand. Wide tables are never left to horizontal scrolling, which would hide the column the page exists for: the *Fund Relocation* sell/buy tables become the same expandable rows, and its before/after tables become one line per item reading `before → after` with the change kept in view. The Dashboard's KPI cards pair up two per row instead of stacking ten deep, the before/after pies scale with the card, and no page scrolls sideways down to a 320px screen:

<p>
  <img src="screenshots/mobile_dashboard.png" width="30%" alt="Mobile dashboard" />
  <img src="screenshots/mobile_transactions.png" width="30%" alt="Mobile add transaction" />
  <img src="screenshots/mobile_transactions_expanded.png" width="30%" alt="Mobile dense transaction list" />
</p>

The [YNAB](#ynab) page follows the same rule. Its two tables are wider than a phone, and the mapping one is a *form*: left to scroll sideways it would hide the very dropdowns it exists for. On a phone each row becomes a card instead — the category name as its title, its figures as labelled lines, and the destination / broker / portfolio dropdowns full-width underneath, with the lines a row has nothing to say in simply left out. The funding plan does the same, so each broker's wire and each order reads top to bottom:

<p>
  <img src="screenshots/mobile_ynab_mappings.png" width="30%" alt="Mobile YNAB category mappings" />
  <img src="screenshots/mobile_ynab_funding_plan.png" width="30%" alt="Mobile YNAB funding plan" />
</p>

### Disclaimer

A dedicated page documenting local-only storage, data usage and the non-commercial nature of the tool.

![Disclaimer](screenshots/disclaimer_page.png)

---

## Privacy Policy

This reflects how the app actually handles data today.

- **What is stored, and where.** All portfolio data — transactions (including broker details and fees), portfolios and allocation groups, targets, market data, daily price history, goals, broker liquidity, and YNAB configuration/mappings — is stored **only in your browser's `localStorage`** (keys such as `portfolio_transactions`, `portfolio_targets_v2`, `portfolio_market_data`, `portfolio_price_history`, `portfolio_goals`, `portfolio_ynab_*`). None of it is sent to our server or to third parties as part of normal use.

- **Optional local encryption.** You may enable second-layer AES encryption so that everything above is encrypted at rest in the browser, gated by a passphrase requested on every load — the app opens on a lock screen and locks itself again after a configurable idle time. The passphrase is never transmitted; if lost, encrypted local data cannot be recovered without an Azure backup.

- **Optional cloud sync (Azure).** If you enable Azure Blob sync, the data is encrypted with **AES-256-GCM in the browser** using a passphrase you choose, and only the resulting **opaque ciphertext blob** is uploaded to your own Azure container via a SAS URL. The passphrase is never sent to Azure. **YNAB credentials and the private-tier price key are intentionally excluded from the Azure payload**; price history is backed up separately.

- **Data sent to price sources.** Price lookups send **only the ISIN and the chosen source** to the `/api/price` endpoint, which fetches the quote from the relevant public page (JustETF, Borsa Italiana/MOT, CPRAM, COMETA, ALIFOND, FT Markets). No personal identifiers, balances or portfolio data are transmitted. A non-EUR quote triggers one extra request to xe.com for the exchange rate, carrying only the currency pair. On the public tier, responses may be served from a short-lived server-side cache.

- **Data sent to YNAB.** YNAB calls go **directly from your browser to YNAB** using your personal access token. The token is stored locally and is never synced to Azure.

- **Cookies.** The app sets no cookies for its own functionality. Server-side scraping only dismisses third-party cookie banners (e.g. Borsa Italiana) while fetching prices; it does not create cookies for you.

- **Your device, your responsibility.** Because the data lives in your browser, its safety depends on your device and browser security (login, screen lock, user profiles, disk encryption). Enabling local encryption adds a layer, but device hygiene still matters.

- **Removing your data.** Use **Settings → Danger Zone → Clear all data**, or clear the browser's site data / `localStorage`. Private/incognito sessions discard everything on close.

---

## A note on how this was built

This project was developed with the help of agentic AI tools — **Antigravity**, **Codex** and **Claude Code** — used for implementation, refactoring, scraper development, testing, screenshotting and documentation.

**The product design, the feature decisions and the technical direction were entirely human.** The AI executed against goals, constraints and architectural choices defined by a person; it did not decide what to build or where the project should go.
