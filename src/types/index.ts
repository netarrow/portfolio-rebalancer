export type TransactionDirection = 'Buy' | 'Sell' | 'Dividend' | 'Coupon';

export const isIncomeDirection = (d: TransactionDirection): boolean => d === 'Dividend' || d === 'Coupon';

export type CommissionType = 'fixed' | 'percent';

export interface Broker {
  id: string;
  name: string;
  description?: string;
  // Scope flags: family = assets/liquidity belonging to the household rather
  // than the user; illiquid = not readily spendable (e.g. pension fund).
  // Views offer toggles to include/exclude flagged brokers from the counts.
  familyAsset?: boolean;
  illiquid?: boolean;
  // Person this broker belongs to, for personal (non-family) brokers only.
  // Empty = personal but unattributed: always counted, never filtered out.
  ownerId?: string;
  currentLiquidity?: number;
  minLiquidityType?: 'percent' | 'fixed';
  minLiquidityPercentage?: number;
  minLiquidityAmount?: number;
  // Minimum linked to Expense Planning: the cash the account has to hold
  // there (the hold of utils/cashPlan: operating cash + capex due soon + set
  // aside + emergency fund held as cash) is
  // kept in minLiquidityType 'fixed' / minLiquidityAmount, so every view
  // reading the minimum follows it. The minimum the user typed is kept in
  // minLiquidityManual: it applies again once unlinked, or while Expense
  // Planning has no figure for this account.
  minLiquidityLinked?: boolean;
  minLiquidityManual?: { type: 'percent' | 'fixed'; percentage?: number; amount?: number };
  liquidityAllocations?: Record<string, number>; // portfolioId -> EUR amount
  // Commission plan
  commissionType?: CommissionType;
  commissionFixed?: number;    // € per transaction (fixed mode)
  commissionPercent?: number;  // % of transaction value (percent mode)
  commissionMin?: number;      // optional minimum fee (percent mode)
  commissionMax?: number;      // optional maximum fee (percent mode)
  // Interest paid on the cash sitting at this broker. Absent = no remuneration.
  remuneration?: BrokerRemuneration;
  // What this account charges to wire money OUT of it. The fee is the sender's,
  // so it is read from the broker the money leaves — a current account modelled
  // as a broker, typically. Absent = free.
  transferCost?: BrokerTransferCost;
}

// How a wire out of an account is priced: free, a flat bank fee, or a % of the
// amount (usually with a floor and a ceiling).
export type TransferCostType = 'free' | 'fixed' | 'percent';

export interface BrokerTransferCost {
  type: TransferCostType;
  fixed?: number;    // € per wire, type 'fixed'
  percent?: number;  // % of the amount wired, type 'percent'
  min?: number;      // € floor, type 'percent'
  max?: number;      // € ceiling, type 'percent'
}

// How often the accrued interest is actually credited to the account.
export type RemunerationFrequency = 'daily' | 'monthly' | 'quarterly' | 'semiannual' | 'annual';

// Which slice of the liquidity earns the rate: everything, everything up to a
// ceiling (the usual "remunerated up to €100,000" offer), or a fixed share.
export type RemunerationBaseType = 'all' | 'capped' | 'percent';

// A broker's cash remuneration plan, plus the watermark of what has already
// been credited so the same period is never counted twice.
export interface BrokerRemuneration {
  annualRatePercent: number;        // gross annual rate on the remunerated base
  frequency: RemunerationFrequency;
  creditDay?: number;               // 1–31, day of the month interest lands; ignored when daily
  baseType?: RemunerationBaseType;  // defaults to 'all'
  baseCap?: number;                 // € remunerated at most, when 'capped'
  basePercent?: number;             // % of the liquidity remunerated, when 'percent'
  withholdingPercent?: number;      // tax withheld at source on the interest (26% in Italy); absent = paid gross
  startDate: string;                // ISO date interest starts accruing from; also anchors the schedule
  lastCreditDate?: string;          // ISO date of the last period already credited
  totalAccrued?: number;            // € credited so far by the liquidity update
}

// A household member a personal broker can be attributed to. Managed in
// Settings; referenced by Broker.ownerId.
export interface Person {
  id: string;
  name: string;
  order: number; // display order (lower = first)
}

// Which flagged brokers are counted in totals (true = included). Persisted as
// a single app-wide preference; every counting view renders the same toggles.
/** What the Home's headline changes and sparkline show. */
export type HomeChartMode = 'value' | 'return';

export interface AssetScope {
  includeFamily: boolean;
  includeIlliquid: boolean;
  // Persons whose personal brokers are left out of the counts. Modelled as an
  // exclusion list so a newly created person is counted by default, matching
  // the include-by-default behaviour of the two flags above.
  excludedPersonIds?: string[];
}

export const CASH_TICKER_PREFIX = '_CASH_';
export const getCashTicker = (brokerId: string) => `${CASH_TICKER_PREFIX}${brokerId}`;

// Allocation groups: a single target % covering several interchangeable tickers
// (e.g. "All World" = VWCE + XMAU). The group id is used as a key in
// Portfolio.allocations just like a ticker, so the "sum to 100%" math is unchanged.
export const GROUP_TICKER_PREFIX = '_GRP_';

export const VBOND_TICKER_PREFIX = '_VBOND_';
export const getVirtualBondTicker = (id: string) => `${VBOND_TICKER_PREFIX}${id}`;
export const isVirtualBondTicker = (t: string) => t.startsWith(VBOND_TICKER_PREFIX);
export const getVirtualBondId = (ticker: string) => ticker.replace(VBOND_TICKER_PREFIX, '');

export type AssetClass = 'Stock' | 'Bond' | 'Commodity' | 'Crypto' | 'Cash' | 'PensionFund';
export type AssetSubClass =
  | 'International' | 'Local'     // Stock
  | 'Short' | 'Medium' | 'Long'   // Bond
  | 'Gold'                        // Commodity
  | 'Balanced'                    // PensionFund
  | '';                           // Crypto/None

export type FinancialGoal = 'Growth' | 'Protection' | 'Security' | 'Liquidity';

export type MacroAllocation = {
  [key in AssetClass]?: number;
};

export type GoalAllocation = {
  [key in FinancialGoal]?: number;
};

export interface Goal {
  id: string;
  title: string;
  description?: string;
  order: number;
}

/**
 * How a portfolio takes part in the Fund Relocation pyramid:
 *  - 'active'   counts toward its goal and may be sold from / bought into;
 *  - 'frozen'   counts toward its goal but no move ever touches it;
 *  - 'excluded' does not count at all — out of the base and out of the moves.
 *
 * Fund Relocation only. The Stats pyramid, the Dashboard and every other
 * readout keep counting every portfolio: this says what the PLANNER may do,
 * not what the wealth IS. Use the counting-scope flags for the latter.
 */
export type GoalFlowPortfolioState = 'active' | 'frozen' | 'excluded';

// Per-member rule inside an allocation group.
export interface AllocationMemberRule {
  noBuy?: boolean;   // never add to this member (e.g. a promo that ended)
  noSell?: boolean;  // never reduce this member (e.g. avoid realizing gains/tax)
  weight?: number;   // intra-group weight % (0-100); ignored when noBuy && noSell
}

// A market group: one target % shared by several interchangeable tickers.
export interface AllocationGroup {
  id: string;            // group key (GROUP_TICKER_PREFIX + uuid); also a key in Portfolio.allocations
  label: string;         // e.g. "All World"
  members: string[];     // ordered priority tickers (index 0 = buy-first / sell-last)
  memberRules?: Record<string, AllocationMemberRule>;
}

export type PortfolioTargetUnit = 'percent' | 'amount';

export interface Portfolio {
  id: string;
  name: string;
  description?: string;
  allocations?: Record<string, number>; // Ticker | groupId -> Percentage (0-100)
  allocationGroups?: AllocationGroup[];  // multi-asset "market" groups (target stored in allocations[groupId])
  // How targets are expressed. 'percent' (default) keeps the portfolio at a mix
  // of weights. 'amount' is asset-liability matching: every row gets a fixed
  // € target — typically the YNAB goals it covers — and the plan only buys
  // toward those gaps, nearest due date first, never selling. In 'amount' mode
  // `allocations` still holds the equivalent weights (each target over the sum
  // of targets), derived on every change, so views reading weights keep working.
  targetMode?: PortfolioTargetUnit;
  amountTargets?: Record<string, number>; // Ticker | groupId -> € target, for rows no goal is linked to
  liquidity?: number; // Cash available for rebalancing
  // Broker this portfolio trades through ("broker di appoggio"). When set, the
  // full rebalance prices every leg against this broker's commission plan,
  // checks the plan against its cash, and stamps generated transactions with it.
  // Unset = multi-broker: the per-ticker last-transaction heuristic, no cash
  // check — the right mode for a portfolio spread across several brokers.
  preferredBrokerId?: string;
  goalId?: string;
  parentId?: string; // ID of parent portfolio for nested Core/Satellite grouping
  // Share of the parent/child group this portfolio belongs to, 0-100. Set on
  // the parent AND on each child from the Portfolios page, where the group's
  // ratio is edited as a whole. Absent = "no ratio configured for this member":
  // it keeps its current share of the group's value, so a member added later is
  // never silently planned down to zero. Meaningless on a standalone portfolio.
  groupSharePercent?: number;
  order: number; // Display order (lower = left)
}

export type PortfolioTargetMode =
  | 'excluded'   // Not counted in total, no target
  | 'locked'     // Counts in total, target = current value (does not move)
  | 'fixed'      // Target = fixed EUR amount
  | 'percent'    // Target = X% of eligible total
  | 'expense'    // Target = EUR from Expense Planning (emergency fund + capex not due, allocated here)
  | 'rest';      // Target = what the other rows leave, in equal parts among 'rest' rows

// A row here is a bucket of wealth: a standalone portfolio, or a whole
// parent/child group counted as one. Ratios are NOT set here — how a group
// divides internally is `Portfolio.groupSharePercent`, edited on the Portfolios
// page, and this target is simply shared out by it.
export interface PortfolioTargetConfig {
  mode: PortfolioTargetMode;
  value: number;          // fixed: EUR | percent: 0-100 | expense: filled in at use | excluded/locked: ignored
}

// 'expense': the operating cash Expense Planning computes, filled in at use.
export type LiquidityTargetMode = 'fixed' | 'percent' | 'expense';

export interface LiquidityTargetConfig {
  mode: LiquidityTargetMode;
  value: number; // EUR if fixed, 0-100 if percent
}

export interface AssetAllocationSettings {
  liquidityTarget?: LiquidityTargetConfig;
  portfolioTargets: Record<string, PortfolioTargetConfig>;
}

// Free-buy promo list: ISINs whose BUY commission is waived by a specific
// broker in a given month (e.g. a rotating "free purchase" promotion). Entered
// in Settings as free text + reference month + broker; one entry per
// month/broker pair.
export interface FreeCommissionPeriod {
    monthKey: string;   // 'YYYY-MM'
    brokerId?: string;  // broker running the promo; absent = legacy entry, matches any broker
    isins: string[];    // uppercase ISINs free to buy in that month at that broker
}

export interface Transaction {
  id: string;
  ticker: string;
  amount: number;
  price: number;
  date: string;
  direction: TransactionDirection;
  portfolioId?: string;
  brokerId?: string;
  freeCommission?: boolean;
}

export interface Asset {
  ticker: string;
  label?: string;
  assetClass: AssetClass;
  assetSubClass?: AssetSubClass;
  quantity: number;
  averagePrice: number;
  currentPrice?: number;
  currentValue: number;
  lastUpdated?: string;
  gain?: number;
  gainPercentage?: number;
}

// Daily/monthly close-price history per ticker, accumulated by price updates
// and backfilled from the chart APIs of the scraped sources. Kept compact
// ([date, price] tuples) because the whole map lives in localStorage.
export type PricePoint = [string, number]; // ['YYYY-MM-DD', closePrice]

export interface TickerPriceHistory {
  points: PricePoint[]; // ascending by date, unique dates
  granularity: 'D' | 'M';
  // 'clean' = corso secco (MOT bonds from the chart API, no accrued interest);
  // 'dirty' = market price / NAV. Daily tel-quel snapshots must never be
  // appended to a clean series.
  priceBasis?: 'clean' | 'dirty';
  lastHistoryFetch?: string;
}

export type PriceHistoryMap = Record<string, TickerPriceHistory>;

// Where an asset's price and history are scraped from. 'FT' (markets.ft.com)
// is the catch-all for instruments the other sources don't list — typically
// Luxembourg-domiciled mutual funds, which publish no price on Borsa Italiana.
// 'COMETA' and 'ALIFOND' are pension funds keyed by a free-text ticker instead
// of an ISIN; for ALIFOND the ticker also picks the comparto (default DINAMICO).
export type PriceSource = 'ETF' | 'MOT' | 'CPRAM' | 'COMETA' | 'FT' | 'ALIFOND';

// Formerly "Target", now acts as Asset Registry/Settings
export interface AssetDefinition {
  ticker: string;
  label?: string;
  source?: PriceSource;
  assetClass?: AssetClass;
  assetSubClass?: AssetSubClass;
  /** A bond's maturity ('YYYY-MM-DD'): when its money is back, for the capex maturity ladder. */
  maturityDate?: string;
}

export type BondUniverse = 'IT' | 'EU';

export interface VirtualBond {
  id: string;
  label: string;
  targetMaturityDate: string;
  universe: BondUniverse;
  minMonthsBefore: number;
  maxMonthsBefore: number;
  resolvedIsin?: string;
  resolvedAt?: string;
  createdAt: string;
}

export interface BondProposal {
  isin: string;
  name: string;
  maturityDate: string;
  yield?: number;
  currency?: string;
  universe: BondUniverse;
  /** Reference price per 100 of nominal. */
  price?: number | null;
  /** Annual coupon %, read from the description; 0 for zero-coupon. */
  coupon?: number | null;
  zeroCoupon?: boolean;
  /** Monitor's calculation type: 'Fisso' (fixed, redeemed at 100) or 'Minimo' (inflation-linked floor). */
  calcType?: string | null;
}

// YNAB integration

// A budget of the connected YNAB token, as needed to label and address it.
export interface YnabBudgetRef {
  id: string;
  name: string;
  currencyIso: string;
}

export interface YnabConfig {
  apiKey: string;
  // Primary budget: the one categories and Goals read from.
  // Broker ↔ account mappings and the Summary analysis can point at any budget
  // of the token.
  budgetId: string;
  budgetName?: string;
  currencyIso?: string;
  // Budgets visible to the token, cached so the broker mapping UI can offer
  // them without a fresh "Verify". Device-local, like the API key.
  budgets?: YnabBudgetRef[];
  // Budget the Summary analysis is currently looking at. Independent of the
  // primary budget: switching it must not move categories, Goals or forecast.
  // Unset = analyse the primary budget.
  summaryBudgetId?: string;
  lastSyncAt?: string;
  avgMonthsWindow?: number;
  goalsGroupId?: string;
  goalsGroupName?: string;
  lastGoalsSyncAt?: string;
  lastAccountsSyncAt?: string;
}

// A YNAB account, qualified by the budget that holds it: account ids are only
// unique within a budget, and a broker may be backed by any budget's account.
export interface YnabAccountMapping {
  budgetId: string;
  accountId: string;
}

// brokerId -> YNAB account. Strictly 1:1 per (budgetId, accountId): an account
// backs a single broker, so assigning it elsewhere moves it. The same account
// id in a different budget is a different account and maps independently.
export type YnabAccountMappings = Record<string, YnabAccountMapping>;

// brokerId -> every movement of its linked YNAB account, from which the past
// balances are rebuilt. Local-only cache, read again from YNAB.
export type BrokerCashHistory = Record<string, {
  account: string; // mappingKey of the account the movements were read from
  onBudget: boolean;
  movements: Array<[string, number]>; // ['YYYY-MM-DD', EUR], ascending
  fetchedAt: string;
}>;

// How the off-budget (tracking) accounts of the primary budget are meant to be
// split: from one account per broker to one per purpose — a YNAB goal, a
// portfolio (parent and children merged), a broker's own cash. Read by the
// off-budget map, which only previews; nothing here is ever written to YNAB
// by itself. Account ids belong to the primary budget, where the goal
// categories live: a transfer cannot cross budgets.
export interface YnabTrackingConfig {
  // brokerId -> off-budget account holding that broker in YNAB today, the
  // source the split moves money out of.
  brokerSources: Record<string, string>;
  // Destination key -> tracking account chosen for it. Keys are built by
  // utils/ynabTrackingPlan (`goal:<id>`, `portfolio:<rootId>`, `cash:<brokerId>`).
  destinationAccounts: Record<string, string>;
  // brokerId -> forced in (true) or out (false) of the split. Absent = the
  // default: family brokers out, every other broker in.
  brokerInclusion?: Record<string, boolean>;
  // Write guard, set in Settings: the only budget, and the only off-budget
  // accounts of it, that the off-budget map may link and any write-back may
  // ever touch. Absent = nothing is allowed. Account ids belong to guardBudgetId.
  guardBudgetId?: string;
  guardAccountIds?: string[];
}

export const EMPTY_YNAB_TRACKING_CONFIG: YnabTrackingConfig = { brokerSources: {}, destinationAccounts: {} };

// ── YNAB write-back log ─────────────────────────────────────────────
// Every write the tool makes to YNAB is recorded here, before and after it
// happens, so it can be shown and rolled back. Kept with the other YNAB
// mappings (local + backup/Azure): it holds YNAB ids and amounts, no credential.

export interface YnabWriteLogTransaction {
  id: string;                    // YNAB transaction id (the side the tool created)
  accountId: string;
  amount: number;                // €, signed as booked on accountId
  importId: string;
  // realign: balance set to the tool's value before a migration (and the
  // gains it hands to the P/L lines); transfer (at cost basis, PMC);
  // revalue: an alignment of the account to its cost basis; pl: the account's
  // single P/L line (cleared) and tax: its single latent-tax line
  // (uncleared), each created once and then updated in place.
  role: 'realign' | 'transfer' | 'revalue' | 'pl' | 'tax';
  destinationKey?: string;
  transferAccountId?: string;    // the other account of a transfer
  transferTransactionId?: string;// the other side of a transfer
  // Set when the write updated an existing transaction instead of creating
  // one: rolling back puts this amount back rather than deleting it.
  previousAmount?: number;
  updatedInPlace?: boolean;
}

export type YnabWriteLogStatus = 'pending' | 'applied' | 'failed' | 'rolled-back' | 'rollback-partial';

export interface YnabWriteLogEntry {
  id: string;
  // 'migration' splits one broker account; 'reassignment' moves goal shares
  // between accounts by purpose (goal → goal, portfolio → goal, goal → portfolio);
  // 'revaluation' books the P/L since the last one and updates the latent tax.
  // 'release' writes nothing to YNAB: it only drops frozen shares whose
  // holding is gone, so they cannot come back on a later purchase.
  // 'note' rewrites capex categories: [PRB] target line, name postfix, target.
  kind: 'migration' | 'reassignment' | 'revaluation' | 'release' | 'note';
  budgetId: string;
  brokerId: string;              // the migrated broker; '' for a reassignment
  label: string;                 // e.g. "Migration of Broker X"
  date: string;                  // date booked on the transactions, 'YYYY-MM-DD'
  createdAt: string;
  updatedAt: string;
  status: YnabWriteLogStatus;
  createdAccounts: { id: string; name: string; destinationKey: string }[];
  transactions: YnabWriteLogTransaction[];
  duplicateImportIds?: string[];
  // kind 'note': each note written, with the one it replaced (to roll back).
  notes?: YnabWriteLogNote[];
  error?: string;
  rolledBackAt?: string;
}

// One capex category the Writeback rewrote: its note ([PRB] line), its name
// ([Invested] postfix), its target. Only the fields it changed are set.
export interface YnabWriteLogNote {
  categoryId: string;
  categoryName: string;
  previousNote?: string | null;
  note?: string;
  previousName?: string;
  name?: string;
  previousTarget?: YnabCategoryTarget | null;
  target?: YnabCategoryTargetWrite;
}

// One movement of a goal's share of one holding, in units. The stored list is a
// ledger: a migration freezes +units per goal, a reassignment moves −units from
// one goal and +units to another, and their sum is what each goal holds. From
// a migration on, a goal's value follows the market (units × price) instead of
// the euro amount of its allocation. Rolling a write back drops its movements.
export interface YnabGoalQuote {
  entryId: string;               // write-log entry that froze it
  goalId: string;
  portfolioId: string;
  brokerId: string;
  ticker: string;
  quantity: number;              // signed: + units in, − units out
  cost: number;                  // € cost basis of that quantity, signed alike
  // € the capex allocations asked for with it, signed alike: tells a cut of the
  // allocations (units go back) from a return (they stay). Absent on movements
  // older than this field.
  asked?: number;
  frozenAt: string;
}

// One row of the "update broker liquidity" preview. A row is one operation on
// one broker: either its YNAB account balance (kind 'ynab') or the interest its
// own remuneration plan has accrued (kind 'interest'). A broker with both
// produces two rows, picked independently — the modal lists them in separate
// sections so it is plain which figure comes from where.
export interface BrokerLiquiditySyncRow {
  id: string;             // `${kind}:${brokerId}` — brokerId alone is not unique
  brokerId: string;
  brokerName: string;
  kind: 'ynab' | 'interest';
  // The same broker also has a row in the other section: taking both means the
  // interest is added on top of a bank balance that likely already contains it.
  overlaps: boolean;
  // YNAB side — set on 'ynab' rows only.
  ynabBudgetId?: string;
  ynabBudgetName?: string;
  ynabAccountId?: string;
  ynabAccountName?: string;
  // Interest earned since the last credited period, when the broker is remunerated.
  interest?: BrokerAccrual;
  currentLiquidity: number;
  newLiquidity: number;   // result of THIS row alone, ignoring the broker's other row
  delta: number;
  // 'account-missing' = the mapped account is gone/closed in YNAB;
  // 'budget-missing' = its budget is unreachable with the current token.
  // Both are shown for context but can never be applied. Always 'ok' on
  // 'interest' rows, which need nothing external.
  status: 'ok' | 'account-missing' | 'budget-missing';
  allocatedTotal: number; // sum of liquidityAllocations, to warn on shortfalls
}

// Interest a remunerated broker has earned over the credit dates that fell
// between its watermark and today. Produced by utils/brokerRemuneration.
export interface BrokerAccrual {
  fromDate: string;          // ISO date the window starts from (exclusive)
  toDate: string;            // ISO date of the last credit inside the window
  amount: number;            // € actually credited across the window, net of tax
  grossAmount: number;       // € earned before the withholding
  withheld: number;          // € of tax withheld (grossAmount − amount)
  credits: number;           // how many credit dates it covers
  base: number;              // remunerated slice of the liquidity
  annualRatePercent: number;
  withholdingPercent: number;
}

// A category's own target in YNAB (its goal_* fields), amounts in €.
export interface YnabCategoryTarget {
  type: string;                  // 'TB' | 'TBD' | 'MF' | 'NEED' | 'DEBT'
  amount: number;
  date?: string;                 // 'YYYY-MM-DD'
  cadence?: number;              // 0 or absent = it does not repeat
  cadenceFrequency?: number;
  needsWholeAmount?: boolean;    // NEED: "set aside another" (true) or "refill up to"
}

// What the tool writes there: null removes the target, no `date` leaves it as it is.
export interface YnabCategoryTargetWrite {
  amount: number | null;
  date?: string;
}

// The target as last read, with the category's cash then (€).
export interface YnabCategoryTargetState {
  target: YnabCategoryTarget | null;
  balance: number;
  assigned: number;
}

export interface YnabCategory {
  id: string;
  groupId: string;
  groupName: string;
  name: string;
  balanceMilliunits: number;
  budgetedMilliunits?: number;
  avgBudgetedMilliunits?: number;
  avgMonthsCount?: number;
  // Average monthly outflow over the last 12 complete months (−activity, so a
  // positive figure is money spent), and how many of those months YNAB had.
  avgSpentMilliunits?: number;
  spentMonthsCount?: number;
  note?: string;
  // The name as YNAB has it, when it carries the tool's "[Invested]" postfix
  // (`name` is always read without it).
  rawName?: string;
  goalType?: string;
  goalTargetMilliunits?: number;
  // YNAB's own goal target date ('YYYY-MM-DD'), set on dated goals (TBD/NEED).
  goalTargetMonth?: string;
  // YNAB goal cadence: 0 = one-off target by date, 1+ = recurring (monthly,
  // weekly, yearly…). Tells a one-time NEED target apart from a repeating one.
  goalCadence?: number;
  // The whole target, as read by the capex sync; null = the category has none.
  target?: YnabCategoryTarget | null;
  activityMilliunits?: number;
}

export interface YnabCategoryGroupSummary {
  id: string;
  name: string;
  categoryCount: number;
}

// Where a goal's target amount/date came from. 'ynab-goal' = YNAB's own goal
// fields (goal_target / goal_target_month), used when the category name and
// note carry no explicit target of their own.
export type YnabGoalTargetSource = 'parsed-name' | 'parsed-note' | 'ynab-goal' | 'manual-override';

// A planned capex that comes back: a car, a boiler, a laptop. Setting money
// aside for it month by month IS its depreciation, paid in advance — so the
// yearly quota (target ÷ years) is its cost of living, and the purchase itself
// is the use of the fund, not a cost on top. See utils/sinkingFunds.
export interface SinkingCycle {
  years: number;                 // how often the expense comes back
  inflationPercent?: number;     // yearly growth of its price, for the next target
  startDate?: string;            // 'YYYY-MM-DD' the current cycle started setting aside; absent = target date − years
}

export interface YnabGoal {
  id: string;
  ynabBudgetId: string;
  name: string;
  targetAmount?: number;
  targetDate?: string;
  cashCoverage: number;
  ynabMonthlyFunding?: number;
  ynabActivityThisMonth?: number;
  goalType?: string;
  targetSource: YnabGoalTargetSource;
  lastSyncedAt: string;
  archived?: boolean;
  // 'category' = created from the YNAB page for a category outside the goals
  // group (to track where its money is invested, or to give it a target). A
  // goals-group sync never archives or deletes those: they are not its own.
  // 'tool' = created here, with no YNAB category (ynabBudgetId is ''): a sync
  // leaves it alone and nothing about it is written to YNAB. See utils/toolGoals.
  origin?: 'goals-group' | 'category' | 'tool';
  // The category note as last read from (or written to) YNAB: tells a [PRB]
  // line edited in YNAB apart from one the tool still has to write.
  ynabNote?: string;
  // The category name in YNAB carries the "[Invested]" postfix.
  ynabInvestedTag?: boolean;
  // The category's own target in YNAB; absent = not read yet.
  ynabTargetState?: YnabCategoryTargetState;
  // Day it was paid ('YYYY-MM-DD'), always with `archived`: a sync leaves it
  // closed. What was invested for it is kept to undo. See utils/paidGoals.
  paidAt?: string;
  releasedAllocations?: YnabGoalAllocation[];
  // Its Forecast expense as it was (enabled, funding choices), to undo.
  releasedExpense?: PlannedForecastExpense;
  // Set in the tool only (YNAB knows nothing of it): the expense is cyclical.
  cycle?: SinkingCycle;
  // Cyclical: how it was before its last payment started a new cycle. A sync
  // still reading the old target keeps the new one; it also undoes the payment.
  lastPayment?: GoalPayment;
}

export interface GoalPayment {
  paidAt: string;
  targetAmount?: number;
  targetDate?: string;
  targetSource: YnabGoalTargetSource;
  cycle: SinkingCycle;
  allocations: YnabGoalAllocation[];
}

export interface YnabGoalAllocation {
  id: string;
  portfolioId: string;
  ynabGoalId: string;
  amount: number;
  // Row of the portfolio that covers the goal (ticker, `_GRP_` or `_VBOND_`
  // key). Absent = the portfolio as a whole. In an amount-mode portfolio the
  // allocations pointing at a row add up to that row's € target.
  ticker?: string;
  // On a whole parent/child group: `portfolioId` is the parent, no ticker.
  // Stored as is; readers get one part per member (utils/groupGoalAllocations).
  group?: boolean;
  // On such a part, never stored: the allocation it comes from.
  groupAllocationId?: string;
  // The whole portfolio (or group) is for this goal, whatever it is worth: no
  // ticker, stored `amount` is 0. Readers get today's value in `amount`, less
  // what is allocated there in € (utils/groupGoalAllocations).
  whole?: boolean;
  createdAt: string;
  updatedAt: string;
}

// Where a single field (target amount or target date) of a sync candidate was
// taken from. 'local' = kept from the goal already stored in YNAB Goals, so a
// re-sync proposes it again instead of blanking it.
export type YnabGoalFieldSource = 'parsed-name' | 'parsed-note' | 'ynab-goal' | 'local';

export interface YnabGoalSyncCandidate {
  ynabCategoryId: string;
  ynabCategoryName: string;
  // Name the goal will be stored under: the category name stripped of its
  // "- 2500€ - 2030" tail when it carries one. Editable in the sync modal.
  parsedName: string;
  rawNote: string | null;
  // The YNAB name carries the "[Invested]" postfix.
  investedTag?: boolean;
  targetState?: YnabCategoryTargetState;
  // Values that will be applied: the name/note parse when it found something,
  // otherwise YNAB's own goal target, otherwise the value already stored in
  // YNAB Goals. Editable in the sync modal before confirming.
  parsedAmount: number | null;
  parsedDate: string | null;
  // Provenance of each of the two values above, for the modal's captions.
  amountSource: YnabGoalFieldSource | null;
  dateSource: YnabGoalFieldSource | null;
  confidence: 'high' | 'medium' | 'low';
  cashCoverage: number;
  ynabMonthlyFunding: number | null;
  ynabActivityThisMonth: number | null;
  // YNAB's own goal target, kept for display even when the parse wins.
  ynabTargetAmount: number | null;
  ynabTargetDate: string | null;
  goalType: string | null;
  matchedYnabGoalId: string | null;
  parsedSource: 'parsed-name' | 'parsed-note' | 'ynab-goal' | null;
  existingTargetSource: YnabGoalTargetSource | null;
  existingTargetAmount: number | null;
  existingTargetDate: string | null;
  action: 'create' | 'update' | 'skip';
}

// Forecast planned expense imported from a YNAB Goal. The forecast year is
// derived at render time from targetDate (so entries stay correct as calendar
// years pass). `enabled` toggles the expense in the simulation without losing
// it; removing it from the list is a hard delete until the next "Restore from
// YNAB Goals", which rebuilds the whole list from the current goals.
export interface PlannedForecastExpense {
  id: string;             // stable: equals the source ynabGoalId
  ynabGoalId: string;
  description: string;    // goal name at import time
  targetDate: string;     // 'YYYY-MM-DD'
  amount: number;         // goal targetAmount at import time
  enabled: boolean;
  allowedGoalIds: string[];  // manual Goal ids allowed to fund it (empty = all portfolios)
  erosionAllowed: boolean;
  importedAt: string;
}

// Where the money a YNAB category holds is meant to end up. An 'asset' target
// may also name the broker the purchase goes through and the portfolio it
// belongs to: both are optional (the funding plan falls back to the portfolio's
// preferred broker, then to the broker that last bought the ticker), but naming
// them is what lets the plan price the commission and register the trade.
// A 'portfolio' target names the destination without naming the instrument:
// the money is for that portfolio, and the funding plan spreads it over the
// portfolio's own targets (by weight, or by € target on an amount-mode one).
export type YnabMappingTarget =
  | { kind: 'asset'; ticker: string; brokerId?: string; portfolioId?: string }
  // `wholeGroup` on the root of a parent/child group funds the whole group,
  // shared over its members by the group ratio; absent, only that portfolio.
  | { kind: 'portfolio'; portfolioId: string; wholeGroup?: boolean; brokerId?: string }
  | { kind: 'cash'; brokerId: string }
  | { kind: 'unmapped' };

export interface YnabCategoryMapping {
  categoryId: string;
  target: YnabMappingTarget;
  // Account the money leaves from — a broker like any other (a current account
  // is modelled as one). It pays the wire's fee out of its own liquidity, and
  // the plan checks it can actually afford the transfer. Absent = the funding
  // plan's default source, and failing that an unnamed account.
  // It is also where the category's Available sits today: the coverage check
  // adds up the categories of each account against that account's liquidity.
  sourceBrokerId?: string;
  // Counts toward the emergency fund (its cash and invested money together).
  emergencyFund?: boolean;
}

// ── YNAB funding plan ───────────────────────────────────────────────
// Turns the mapped categories into "wire this much to the broker, then place
// these orders". Every figure comes from data already in the app: the category
// balances, the broker commission plans, the free-buy promos and the last known
// prices.

// Which YNAB figure funds the plan: the money actually sitting in the category
// ('balance') or only what was budgeted to it this month ('budgeted').
export type YnabFundingSourceField = 'balance' | 'budgeted';

// 'lot' buys whole units only — and whole €1,000 lots for single bonds on the
// MOT — leaving the residue as cash; 'fractional' buys the exact share count.
export type YnabFundingRounding = 'lot' | 'fractional';

export interface YnabFundingSettings {
  source: YnabFundingSourceField;
  rounding: YnabFundingRounding;
  // true: the commission is paid out of the category's own money (less is
  // invested); false: it is an outlay on top, so the wire has to cover it.
  feesFromBudget: boolean;
  // Count the cash already at the broker (net of its minimum liquidity and of
  // what other portfolios have earmarked) against the amount to wire.
  useBrokerCash: boolean;
  // Round each wire up to a whole multiple of this many € (0 = to the cent).
  transferRoundingStep: number;
  // Flag an order whose commission eats more than this % of the trade value.
  feeWarnPercent: number;
  // Account the wires leave from unless a category names its own.
  defaultSourceBrokerId?: string;
  // ── Coverage check (liquidity per account, emergency fund, goals) ──
  // Months of fixed (structural) spending the emergency fund should cover.
  emergencyMonths?: number;
  // Months of fixed + variable + compressible spending each account should
  // keep liquid for the categories that live on it ("working capital").
  workingCapitalMonths?: number;
  // A dated goal due within this many months must already be cash.
  goalHorizonMonths?: number;
  // Emergency fund sources beyond single categories: every category of these
  // YNAB category groups, and the whole value of these portfolios.
  emergencyGroupIds?: string[];
  emergencyPortfolioIds?: string[];
}

export const DEFAULT_YNAB_FUNDING_SETTINGS: YnabFundingSettings = {
  source: 'balance',
  rounding: 'lot',
  feesFromBudget: true,
  useBrokerCash: true,
  transferRoundingStep: 10,
  feeWarnPercent: 1,
  emergencyMonths: 6,
  workingCapitalMonths: 1,
  goalHorizonMonths: 3,
};

// ── YNAB spending analysis (rolling 12 months) ──────────────────────

export type YnabMacroCategory = 'structural' | 'variable' | 'compressible' | 'investments' | 'sinking';

export interface YnabMacroMappings {
  // groupId → macro class; a category override (categoryId key) wins over its group.
  groups: Record<string, YnabMacroCategory>;
  categories: Record<string, YnabMacroCategory>;
  // categoryId → id of another budget: the category is money handed to that
  // budget (e.g. a personal "family expenses" line), so the analysis splits its
  // outflow by that budget's own spending mix instead of giving it one class.
  linkedBudgets?: Record<string, string>;
  // categoryId → one category of another budget: the category pays for that
  // specific line (tracked there too), so its outflow counts as that category
  // — class and decision — and that category is left out of the split of the
  // generic links to the same budget, so it is not counted twice.
  linkedCategories?: Record<string, YnabLinkedCategory>;
  // When the spending was decided: 'past' = commitments taken earlier (rent,
  // loans, contracts), 'current' = chosen now, 'future' = set aside for later.
  // Per group, with per-category overrides, like the macro class.
  decisionGroups?: Record<string, YnabDecisionHorizon>;
  decisionCategories?: Record<string, YnabDecisionHorizon>;
}

export type YnabDecisionHorizon = 'past' | 'current' | 'future';

export interface YnabLinkedCategory {
  budgetId: string;
  categoryId: string;
}

export interface YnabMonthCategorySnapshot {
  categoryId: string;
  name: string;
  groupId: string;
  groupName: string;
  budgetedMilliunits: number;
  activityMilliunits: number; // negative = outflow
}

export interface YnabMonthSnapshot {
  month: string; // 'YYYY-MM-01'
  incomeMilliunits: number;
  budgetedMilliunits: number;
  activityMilliunits: number;
  categories: YnabMonthCategorySnapshot[];
  syncedAt: string;
}

// budgetId -> rolling window of that budget's months. Every budget of the token
// keeps its own history, so switching the Summary between them needs no re-sync.
export type YnabSpendingHistoryByBudget = Record<string, YnabMonthSnapshot[]>;

export interface PortfolioSummary {
  totalValue: number;
  totalCost: number;
  allocation: { [key in AssetClass]?: number }; // Percentage by class
  totalGain: number;
  totalGainPercentage: number;
}

// ── PAC (piano di accumulo) auto-tracking ───────────────────────────
// Recurring investment plan: every N periods, buy a fixed EUR amount or a
// fixed quantity of a ticker in a given portfolio at a given broker. There is
// no background scheduler, so installments are only ever generated on the fly
// (pacSchedule.ts) from startDate/frequency and materialized into a real
// Transaction only when the user explicitly confirms one.
export type PacFrequency = 'weekly' | 'biweekly' | 'monthly' | 'bimonthly' | 'quarterly' | 'semiannual' | 'annual';
export type PacContributionMode = 'amount' | 'quantity';
// 'fractional': buy the exact (possibly fractional) share count, no residue.
// 'floor': buy whole units only; the leftover cash is parked on the broker's
//          liquidityAllocations for this portfolio and left there.
// 'floor-carry': same leftover parking, but the residue is also reused as
//          extra budget for the next installment (see carryInFor).
export type PacRoundingMode = 'fractional' | 'floor' | 'floor-carry';
// How the trade fee is sourced: the broker's own commission plan, a flat
// override, a percent-of-trade-value override, or no fee at all.
export type PacCostMode = 'broker' | 'fixed' | 'percent' | 'none';
// What a plan buys: one asset ('asset', the default), or a whole portfolio
// ('portfolio'): each installment's amount is spread over the portfolio's
// assets by its target quotas, Buy-only style (underweight first).
export type PacTarget = 'asset' | 'portfolio';

export interface PacPlan {
    id: string;
    name: string;
    // Absent = 'asset'. A 'portfolio' plan has no ticker ('') and is always mode 'amount'.
    target?: PacTarget;
    ticker: string;
    portfolioId: string;
    brokerId: string;
    mode: PacContributionMode;
    amount?: number;    // EUR budget per installment, mode 'amount'
    quantity?: number;  // fixed unit count per installment, mode 'quantity'
    frequency: PacFrequency;
    startDate: string;  // 'YYYY-MM-DD', first due date
    endDate?: string;   // 'YYYY-MM-DD', last due date (inclusive); absent = open-ended
    costMode: PacCostMode;
    costFixed?: number;    // EUR, costMode 'fixed'
    costPercent?: number;  // % of trade value, costMode 'percent'
    // true: the fee is deducted from `amount` itself (less is invested);
    // false: the fee is an outlay on top of `amount` (full amount invested).
    // Ignored in mode 'quantity' (there is no budget to net against).
    costsIncluded: boolean;
    rounding: PacRoundingMode; // only meaningful in mode 'amount'
    active: boolean; // paused plans keep their history but stop surfacing new due installments
    createdAt: string;
}

// One row per due date of a plan. Absence of an entry for a due date means
// "not yet actioned" (still pending in the summary view). Keyed by
// (planId, dueDate) rather than its own id since a plan has at most one
// installment per due date.
export interface PacExecution {
    planId: string;
    dueDate: string;
    skipped?: boolean;        // user explicitly skipped this installment
    transactionId?: string;   // id of the Transaction created on confirm (the first one, for a portfolio plan)
    transactionIds?: string[]; // portfolio plan: every Transaction created on confirm
    orders?: { ticker: string; quantity: number; price: number }[]; // portfolio plan: what was bought
    executedDate?: string;    // date recorded on the Transaction (usually === dueDate)
    price?: number;           // unit price used
    quantity?: number;        // units bought
    cost?: number;            // fee applied, EUR
    carryIn?: number;         // residue consumed from a prior installment's carryOut ('floor-carry' only)
    carryOut?: number;        // residue left by this installment, parked on the broker
    parkedDelta?: number;     // carryOut − carryIn: net change applied to Broker.liquidityAllocations
    priceSource?: 'history' | 'manual';
    confirmedAt?: string;     // when the user actually clicked confirm/skip (audit only)
}

// Second-Layer Encryption: persisted opt-in config (itself stored in plaintext).
export interface SLEConfig {
  enabled: boolean;
  salt: string;                  // base64-encoded random salt for PBKDF2
  verifier: string;              // enc:v1:... of a known plaintext, used to validate passphrase
  idleTimeoutMinutes: number;    // auto-lock after N minutes of inactivity
}


// ── Operations queue (Execute → Operations) ─────────────────────────
// What still has to be done is detected live from the data; what has been
// done from the Operations page is recorded here, with what it produced.
export type OperationKind =
  | 'prices' | 'liquidity' | 'broker-cash' | 'pac' | 'rebalance' | 'capex-notes' | 'capex-bond'
  | 'virtual-bond' | 'ynab-writeback' | 'ynab-revalue' | 'capex-sync' | 'backup'
  | 'goal-flows' | 'relocation-queue' | 'capex-match' | 'price-history' | 'bond-maturity' | 'free-buy' | 'capex-sell' | 'sinking-fund' | 'invest-plan' | 'wealth-plan' | 'capex-paid' | 'group-ratio';

export interface OperationRecord {
  id: string;
  /** The detected to-do it settled, e.g. "pac:<planId>:<date>". */
  key: string;
  kind: OperationKind;
  title: string;
  /** done = its action ran; skipped = dismissed for good; snoozed = hidden until `until`. */
  status: 'done' | 'skipped' | 'snoozed';
  at: string;
  until?: string;
  /** What it did, in a few words: "3 transactions created". */
  detail?: string;
  transactionIds?: string[];
}

// ── Security Buffer target (Portfolios page) ────────────────────────
// Role of a portfolio in the Omney pyramid, as the Security Buffer reads it.
// BUFFER is never assigned: the children of a CRESCITA ('growth') parent are
// the buffer by derivation. 'excluded' = left out (pension funds, third-party
// plans, illiquid or someone else's assets). Unassigned = not counted either.
export type PyramidRole = 'emergency' | 'goal' | 'growth' | 'excluded';

export interface SecurityBufferSettings {
  /** Year of birth; the age is worked out from it every year. */
  birthYear?: number;
  /** Risk-free rate typed by hand, in % (2 = 2%), and the date it refers to. */
  riskFreePct?: number;
  riskFreeDate?: string;      // 'YYYY-MM-DD'
  /** Floor of the buffer, % of L3. */
  minPct: number;
  /** How much a covered pyramid lowers the buffer, 0..1. */
  pyramidCredit: number;
  /** portfolioId → role. */
  roles: Record<string, PyramidRole>;
}

export const DEFAULT_SECURITY_BUFFER_SETTINGS: SecurityBufferSettings = {
  minPct: 10,
  pyramidCredit: 0.5,
  roles: {},
};

// ── Goal Pyramid (Plan → Goal Pyramid) ──────────────────────────────
// Every holding sits on a level of the pyramid, and the levels pay for the
// goals: the emergency fund, what is due soon, what is far away.
export type WealthLevel = 'protection' | 'security' | 'growth';
/** 'outside' = not part of the pyramid (pension fund, operating cash); 'tray' = still to place. */
export type WealthPlace = WealthLevel | 'outside' | 'tray';
export type WealthGoalPriority = 'essential' | 'enhancement';

/** What the planner adds to a goal, YNAB capex included (YNAB knows nothing of it). */
export interface WealthGoalMeta {
  priority?: WealthGoalPriority;
  /** The date can slip by this many years. */
  flexYears?: number;
  /** Why it matters, in the user's words. */
  why?: string;
}

export interface WealthPlanSettings {
  /** A goal due within this many years belongs to Security, further out to Growth. */
  horizonYears: number;
  /** Emergency fund typed by hand; absent = the target of Expense Planning. */
  emergencyTarget?: number;
  /** Expected yearly return of each level, %. */
  returns: Record<WealthLevel, number>;
  /** Holding key → where the user put it; absent = the default of its portfolio's role. */
  placements: Record<string, WealthPlace>;
  /** Goal id (YNAB capex or created here) → what the planner adds. */
  goalMeta: Record<string, WealthGoalMeta>;
}

export const DEFAULT_WEALTH_PLAN_SETTINGS: WealthPlanSettings = {
  horizonYears: 7,
  returns: { protection: 0, security: 2, growth: 4 },
  placements: {},
  goalMeta: {},
};
