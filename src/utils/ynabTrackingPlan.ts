/**
 * Off-budget map: from one YNAB tracking account per broker to one per purpose.
 *
 * Today the invested money sits in YNAB as one off-budget account per broker
 * ("Broker X Investments" …). What the budget wants to show is what that money is
 * FOR, so the same value is re-cut into:
 *   🎯 one account per YNAB goal (or category) that investments cover;
 *   🏦 one per portfolio — a parent and its children merged into one — holding
 *      whatever no goal claims (long-term money included);
 *   🏛 the same, for a portfolio held only at illiquid brokers (pension funds);
 *   💵 the cash of a broker whose cash lives in YNAB off-budget, mixed with its
 *      securities, because it has no on-budget account of its own.
 *
 * This module is pure and read-only: it computes the expected balance of every
 * destination and the transfers that would move each broker account there. The
 * caller decides what, if anything, is ever written.
 *
 * How a goal's share ("quota") of the holdings is worked out, from the YNAB
 * goal allocations as they stand:
 *  - an allocation covers `coveredBy(a)` € — its own amount, or for a row of an
 *    amount-mode portfolio its share of what the row holds. That is what must be
 *    left AFTER the capital-gains tax, so the units taken are worth more than it
 *    when there is a gain;
 *  - pinned to an asset or a market group, that value is taken from the
 *    holdings of those tickers in the allocation's portfolio, pro rata to what
 *    each holding is worth, whichever broker holds it;
 *  - on the portfolio as a whole, from every holding of the portfolio, pro rata;
 *  - a holding never gives away more than it is worth: when its claims exceed
 *    it they are scaled down together, and the plan says so;
 *  - only a goal due within the horizon (Goal Pyramid, 7 years by default) takes
 *    its share out: further out, or with no date, it stays on its portfolio's
 *    account until the date gets near.
 *  - the share is a number of units that can be bought or sold: whole shares, or
 *    whole lots of a bond, rounded up so the goal never falls below its amount.
 *    Only a holding already owned in fractions is split in fractions.
 * The share is expressed in units of each holding (quantity and cost basis), so
 * the goal's value follows the market from here on. Once a migration has frozen
 * it, the returns stay with the goal: units leave it only when its allocations
 * are cut, in proportion (returns included), and are added only when it falls
 * below its amount after tax. See wantedUnits below.
 */
import type {
    AssetDefinition,
    YnabGoalQuote,
    Broker,
    Portfolio,
    Transaction,
    VirtualBond,
    YnabAccountMappings,
    YnabGoal,
    YnabGoalAllocation,
    YnabTrackingConfig,
} from '../types';
import { isVirtualBondTicker } from '../types';
import { calculateAssets, isCashTicker } from './portfolioCalculations';
import { lotUnitsFor } from './amountTargets';
import { ceilToLot, roundLots, tradableLot } from './tradableLots';
import { resolveGroups } from './allocationGroups';
import { buildPortfolioTree } from './portfolioGroups';
import { pinnedAllocationCoverage } from './goalAllocationCoverage';
import { capitalGainsRate, resolveAssetClass } from './rebalanceCosts';
import { checkYnabGuardBudget, checkYnabWriteTarget } from './ynabWriteGuard';
import { withinHorizon } from './wealthPyramid';

type MarketData = Record<string, { price: number; lastUpdated: string }>;

/** Account-name prefixes, so each kind of account reads at a glance in YNAB's sidebar. */
export const TRACKING_PREFIX = {
    goal: '🎯',
    portfolio: '🏦',
    pension: '🏛',
    'broker-cash': '💵',
} as const;

export type TrackingDestinationKind = keyof typeof TRACKING_PREFIX;

export const goalDestinationKey = (goalId: string) => `goal:${goalId}`;
export const portfolioDestinationKey = (rootPortfolioId: string) => `portfolio:${rootPortfolioId}`;
export const cashDestinationKey = (brokerId: string) => `cash:${brokerId}`;

/** A YNAB account as the plan needs it: identity, kind and balances in €. */
export interface TrackingAccountRef {
    id: string;
    name: string;
    onBudget: boolean;
    balance: number;          // working balance (cleared + uncleared)
    clearedBalance: number;
}

/** One position: a ticker held in one portfolio at one broker. */
export interface TrackingHolding {
    key: string;              // `${portfolioId}|${brokerId}|${ticker}`
    portfolioId: string;
    brokerId: string;
    ticker: string;
    label: string;
    quantity: number;
    price: number;
    value: number;
    cost: number;             // quantity × average price
    taxRate: number;          // capital-gains rate of its asset class
    lot: number;              // units it trades in; 0 = held in fractions
}

/** A slice of a holding attributed to one destination. */
export interface TrackingPiece {
    holdingKey: string;
    brokerId: string;
    ticker: string;
    label: string;
    quantity: number;
    value: number;
    cost: number;
    latentTax: number;        // max(0, value − cost) × rate
}

export interface TrackingDestination {
    key: string;
    kind: TrackingDestinationKind;
    /** Name the account would get: prefix + goal / portfolio / broker name. */
    accountName: string;
    baseName: string;
    goalId?: string;
    /**
     * The goal is archived or no longer exists, but still holds frozen shares
     * in YNAB: the account stays listed so they can be reassigned.
     */
    inactiveGoal?: 'archived' | 'removed';
    /** Due beyond the horizon, or undated: its share belongs on its portfolio's account for now. */
    beyondHorizon?: boolean;
    portfolioId?: string;     // root of the parent/child group
    memberNames?: string[];   // portfolios merged into it, root first
    memberIds?: string[];     // their ids, same order
    brokerId?: string;
    value: number;            // gross market value (or cash)
    /**
     * What this account should hold: enough units to leave a goal its amount
     * after tax, plus the returns of the ones it already has. Equal to `value`
     * until a broker is migrated: from then on `value` follows the frozen
     * shares (units × price), and a gap between the two is what a
     * reassignment would move.
     */
    desiredValue: number;
    /** The same in units, by holding key. */
    desiredUnits: Record<string, number>;
    /** Goals: € its allocations ask of each holding, after tax. */
    asked: Record<string, number>;
    /** Goals: the € that were asked when its frozen shares moved in, by holding. */
    frozenAsked: Record<string, number>;
    /** Goals with an amount (not a whole portfolio): € that must be left after tax. */
    netTarget?: number;
    /**
     * The part of `value` already in YNAB: the pieces at migrated brokers.
     * It is what a revaluation brings the account to (gross), with its own
     * latent tax.
     */
    migratedValue: number;
    /** Cost basis (PMC) of the migrated pieces: what the transfers into the account carry. */
    migratedCost: number;
    migratedLatentTax: number;
    cost: number;
    latentTax: number;
    net: number;              // value − latentTax
    pieces: TrackingPiece[];
    accountId?: string;
    account?: TrackingAccountRef;
    /**
     * expected value − the linked account's working balance; when the account
     * is also a broker's source, its balance once the securities have left.
     */
    accountDifference?: number;
    /** The linked account is also a broker account the split moves money out of. */
    sharesSourceAccount?: boolean;
}

export type TrackingBrokerKind = 'A' | 'B';

export interface TrackingBroker {
    brokerId: string;
    name: string;
    /**
     * 'A' = its cash is an on-budget YNAB account (the one the liquidity sync
     * reads), so its off-budget account holds securities only. 'B' = no
     * on-budget account: its off-budget account holds cash and securities.
     */
    kind: TrackingBrokerKind;
    included: boolean;
    excludedBy?: 'family' | 'manual';
    illiquid: boolean;
    ownerId?: string;
    securities: number;
    /** Cash expected in its off-budget account — type B only, 0 otherwise. */
    cash: number;
    expected: number;         // securities + cash
    sourceAccountId?: string;
    sourceAccount?: TrackingAccountRef;
    /**
     * expected − the source account's working balance: what a realignment would
     * book. Once migrated, the account should only hold what stays in it.
     */
    realignment?: number;
    /** Its account has already been split by a write-back that is still in place. */
    migrated: boolean;
}

export interface TrackingTransfer {
    toKey: string;
    amount: number;           // market value of what goes there
    /** Cost basis (PMC) of it: what the YNAB transfer carries (cash: the cash). */
    cost: number;
    latentTax: number;
    /** Destination is the source account itself: the money just stays. */
    staysInPlace: boolean;
}

export interface TrackingMigration {
    brokerId: string;
    sourceAccountId?: string;
    transfers: TrackingTransfer[];
    total: number;
    /** Already applied to YNAB: shown for reference, not to be applied again. */
    done: boolean;
}

export type TrackingWarningKind =
    | 'unbacked-allocation'   // pinned to something the portfolio does not hold
    | 'over-allocated'        // claims on a holding exceed what it is worth
    | 'excluded-broker-claim' // a goal's share sits at an excluded broker
    | 'no-broker'             // holdings with no broker on their transactions
    | 'missing-source'        // an included broker with holdings but no YNAB account
    | 'account-reused'        // one YNAB account linked to two different roles
    | 'account-on-budget'     // a source or destination that is not a tracking account
    | 'account-missing'       // a linked account is gone (closed/deleted)
    | 'guard'                 // the write guard does not allow this budget
    | 'account-not-allowed'   // a linked account is outside the write guard
    | 'quote-exceeds-holding' // frozen shares claim more units than are held
    | 'liquidity-on-mixed-account' // liquidity read from an account still holding securities
    | 'shares-of-inactive-goal'     // an archived/removed goal still holds frozen shares
    | 'orphan-goal-shares';         // frozen shares of a holding that no longer exists

export interface TrackingWarning {
    kind: TrackingWarningKind;
    message: string;
}

export interface TrackingPlan {
    holdings: TrackingHolding[];
    brokers: TrackingBroker[];
    destinations: TrackingDestination[];
    migrations: TrackingMigration[];
    totals: {
        securities: number;   // included holdings
        cash: number;         // included type-B cash
        destinations: number;
    };
    /** Destinations add up to securities + cash, to the cent. */
    balanced: boolean;
    warnings: TrackingWarning[];
    /**
     * Frozen goal shares whose holding is gone (sold, or moved to another
     * portfolio): they count nowhere, and would silently come back if the same
     * ticker were bought again there — release them once dealt with.
     */
    orphanShares: { goalId: string; goalName: string; holdingKey: string; portfolioId: string; brokerId: string; ticker: string; quantity: number; cost: number }[];
}

export interface TrackingPlanInput {
    portfolios: Portfolio[];
    transactions: Transaction[];
    brokers: Broker[];
    assetSettings: AssetDefinition[];
    marketData: MarketData;
    goals: YnabGoal[];
    allocations: YnabGoalAllocation[];
    virtualBonds: VirtualBond[];
    /** Broker ↔ on-budget account links of the liquidity sync: they make a broker type A. */
    liquidityMappings: YnabAccountMappings;
    config: YnabTrackingConfig;
    /** Accounts of the primary budget, when loaded; balances are then compared. */
    accounts?: TrackingAccountRef[];
    /** Budget the accounts belong to (the primary one), checked against the write guard. */
    budgetId?: string;
    /** Brokers whose account a still-applied write-back has already split. */
    migratedBrokerIds?: string[];
    /**
     * Ledger of frozen goal shares: one +/- movement per holding per write
     * (a migration freezes +units, a reassignment moves −units from one goal
     * and +units to another). Their sum is what each goal holds today at a
     * migrated broker.
     */
    goalQuotes?: YnabGoalQuote[];
    /**
     * accountId -> amount of the tool's latent-tax line in it (≤ 0). Balances
     * are compared without it: the value is gross, the tax is a line apart.
     */
    taxLineAmounts?: Record<string, number>;
    /**
     * Only goals due within this many years get their share on an account of
     * their own. Absent = every goal does, whatever its date.
     */
    horizonYears?: number;
    /** Today, for the horizon. */
    now?: Date;
}

export const quoteHoldingKey = (q: Pick<YnabGoalQuote, 'portfolioId' | 'brokerId' | 'ticker'>) =>
    `${q.portfolioId}|${q.brokerId}|${q.ticker}`;

/**
 * Sums the ledger: units and cost each goal holds of each holding, and the €
 * they were moved in for. A movement recorded before that was kept counts for
 * its cost on the way in, for its share of the units on the way out.
 */
export function currentGoalQuotes(ledger: YnabGoalQuote[]): Map<string, Map<string, { quantity: number; cost: number; asked: number }>> {
    const out = new Map<string, Map<string, { quantity: number; cost: number; asked: number }>>(); // holdingKey -> goalId -> units
    for (const q of ledger) {
        const key = quoteHoldingKey(q);
        let byGoal = out.get(key);
        if (!byGoal) { byGoal = new Map(); out.set(key, byGoal); }
        const cur = byGoal.get(q.goalId) ?? { quantity: 0, cost: 0, asked: 0 };
        const asked = q.asked ?? (q.quantity >= 0 ? q.cost : cur.quantity > 0 ? cur.asked * q.quantity / cur.quantity : 0);
        byGoal.set(q.goalId, { quantity: cur.quantity + q.quantity, cost: cur.cost + q.cost, asked: Math.max(0, cur.asked + asked) });
    }
    for (const [key, byGoal] of out) {
        for (const [goalId, v] of byGoal) if (Math.abs(v.quantity) < 1e-9) byGoal.delete(goalId);
        if (byGoal.size === 0) out.delete(key);
    }
    return out;
}

export const NO_BROKER_ID = '';

const cents = (v: number): number => Math.round(v * 100) / 100;
const EPS = 0.005;

const sameTicker = (a: string, b: string): boolean =>
    isVirtualBondTicker(a) || isVirtualBondTicker(b) ? a === b : a.toUpperCase() === b.toUpperCase();

const stringRecord = (raw: unknown): Record<string, string> => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw as Record<string, unknown>)
        .filter((e): e is [string, string] => !!e[0] && typeof e[1] === 'string' && e[1].length > 0));
};

/** Reads a stored or imported config, dropping anything malformed. */
export function normalizeYnabTrackingConfig(raw: unknown): YnabTrackingConfig {
    const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const inclusion = obj.brokerInclusion && typeof obj.brokerInclusion === 'object' && !Array.isArray(obj.brokerInclusion)
        ? Object.fromEntries(Object.entries(obj.brokerInclusion as Record<string, unknown>).filter(([k, v]) => k && typeof v === 'boolean')) as Record<string, boolean>
        : {};
    const guardBudgetId = typeof obj.guardBudgetId === 'string' && obj.guardBudgetId ? obj.guardBudgetId : undefined;
    const guardAccountIds = guardBudgetId && Array.isArray(obj.guardAccountIds)
        ? [...new Set(obj.guardAccountIds.filter((id): id is string => typeof id === 'string' && id.length > 0))]
        : [];
    return {
        brokerSources: stringRecord(obj.brokerSources),
        destinationAccounts: stringRecord(obj.destinationAccounts),
        ...(Object.keys(inclusion).length > 0 ? { brokerInclusion: inclusion } : {}),
        ...(guardBudgetId ? { guardBudgetId, guardAccountIds } : {}),
    };
}

/** Sets (or clears, with null) one entry of a record, returning a new record. */
export const withEntry = <T,>(record: Record<string, T> | undefined, key: string, value: T | null): Record<string, T> => {
    const next = { ...(record ?? {}) };
    if (value === null) delete next[key];
    else next[key] = value;
    return next;
};

/** Default inclusion: family brokers (the household's, e.g. a child's PAC) stay out. */
export const isBrokerIncluded = (broker: Broker | undefined, config: YnabTrackingConfig): { included: boolean; excludedBy?: 'family' | 'manual' } => {
    const forced = broker ? config.brokerInclusion?.[broker.id] : undefined;
    if (forced === true) return { included: true };
    if (forced === false) return { included: false, excludedBy: 'manual' };
    if (broker?.familyAsset) return { included: false, excludedBy: 'family' };
    return { included: true };
};

/** Every non-cash position, split by portfolio and broker. */
export function buildTrackingHoldings(input: Pick<TrackingPlanInput, 'transactions' | 'assetSettings' | 'marketData'>): TrackingHolding[] {
    const groups = new Map<string, Transaction[]>();
    for (const tx of input.transactions) {
        if (!tx.portfolioId || isCashTicker(tx.ticker)) continue;
        const k = `${tx.portfolioId}|${tx.brokerId ?? NO_BROKER_ID}`;
        const list = groups.get(k);
        if (list) list.push(tx); else groups.set(k, [tx]);
    }
    const out: TrackingHolding[] = [];
    for (const [k, txs] of groups) {
        const [portfolioId, brokerId] = k.split('|');
        const { assets } = calculateAssets(txs, input.assetSettings, input.marketData);
        for (const a of assets) {
            if (!(a.quantity > 1e-9) || !(a.currentValue > 0)) continue;
            const price = a.currentPrice ?? (a.currentValue / a.quantity);
            const assetClass = resolveAssetClass(a, input.assetSettings);
            out.push({
                key: `${portfolioId}|${brokerId}|${a.ticker}`,
                portfolioId,
                brokerId,
                ticker: a.ticker,
                label: a.label || a.ticker,
                quantity: a.quantity,
                price,
                value: a.currentValue,
                cost: a.quantity * a.averagePrice,
                taxRate: capitalGainsRate(assetClass),
                // A pension fund is always in fractions.
                lot: assetClass === 'PensionFund' ? 0 : tradableLot(a.quantity, lotUnitsFor(a.ticker, price, input.assetSettings)),
            });
        }
    }
    return out.sort((a, b) => a.key.localeCompare(b.key));
}

const unitPrice = (h: TrackingHolding): number => h.value / h.quantity;
/** What one unit leaves once sold: its price less the tax on its gain. */
const unitNet = (h: TrackingHolding): number =>
    unitPrice(h) - Math.max(0, unitPrice(h) - h.cost / h.quantity) * h.taxRate;

type UnitsByGoal = Map<string, Map<string, number>>; // holdingKey -> goalId -> units

/**
 * The units each goal should hold of each holding.
 *
 * `claims` are the exact units that leave each goal its amount after tax. Where
 * nothing is migrated they are rounded to tradable lots, upwards. At a migrated
 * broker the goal starts from the units it holds: it keeps them all, whatever
 * they are worth, unless its allocations now ask less than when the units moved
 * in — then it gives back the units that came with the difference, returns
 * included, starting from the holdings it is no longer allocated to. Units are
 * added only when what it keeps is below its amount after tax.
 */
function wantedUnits(input: {
    holdings: TrackingHolding[];
    claims: UnitsByGoal;
    asked: UnitsByGoal;
    /** holdingKey -> goal that takes all the others leave of it. */
    wholeOf: Map<string, string>;
    /** Units claimed by goals too far away: a whole-portfolio goal leaves them there. */
    reserved: Map<string, number>;
    held: Map<string, Map<string, { quantity: number; cost: number; asked: number }>>;
    isMigrated: (h: TrackingHolding) => boolean;
    isIncluded: (h: TrackingHolding) => boolean;
}): UnitsByGoal {
    const { holdings, claims, asked, wholeOf, reserved, held, isMigrated, isIncluded } = input;
    const out: UnitsByGoal = new Map(holdings.map(h => [h.key, new Map<string, number>()]));
    const free = (h: TrackingHolding) => Math.max(0, h.quantity - [...out.get(h.key)!.values()].reduce((s, v) => s + v, 0));
    const add = (h: TrackingHolding, goalId: string, units: number) => {
        const m = out.get(h.key)!;
        if (units > 1e-9) m.set(goalId, (m.get(goalId) ?? 0) + units);
    };
    const goalIds = new Set<string>();
    for (const m of [...claims.values(), ...held.values()]) for (const id of m.keys()) goalIds.add(id);

    /** Units worth `need` € after tax: from the holdings where the goal has less than it claims, then from any of these. */
    const topUp = (own: TrackingHolding[], goalId: string, need: number): Map<string, number> => {
        const rows = own.map(h => {
            const max = free(h);
            return { h, max, lacking: Math.min(max, Math.max(0, claims.get(h.key)!.get(goalId)! - (out.get(h.key)!.get(goalId) ?? 0))) };
        });
        const lacking = rows.reduce((s, r) => s + r.lacking * unitNet(r.h), 0);
        const room = rows.reduce((s, r) => s + (r.max - r.lacking) * unitNet(r.h), 0);
        const first = lacking > 0 ? Math.min(1, need / lacking) : 0;
        const then = room > 0 ? Math.min(1, Math.max(0, need - lacking) / room) : 0;
        return roundLots(rows.map(r => ({
            key: r.h.key, units: r.lacking * first + (r.max - r.lacking) * then, max: r.max, lot: r.h.lot, unitValue: unitNet(r.h),
        })), need, 'up');
    };

    // Not migrated yet: the claims, in whole lots. An excluded broker rounds on
    // its own, so it never makes up for what an included one should hold.
    for (const included of [true, false]) for (const goalId of goalIds) {
        const own = holdings.filter(h => !isMigrated(h) && isIncluded(h) === included && claims.get(h.key)?.has(goalId));
        const items = own.map(h => ({ key: h.key, units: claims.get(h.key)!.get(goalId)!, max: free(h), lot: h.lot, unitValue: unitNet(h) }));
        const units = roundLots(items, items.reduce((s, i) => s + i.units * i.unitValue, 0), 'up');
        own.forEach(h => add(h, goalId, units.get(h.key) ?? 0));
    }
    // A holding claimed by several goals can leave one short: the others make up for it.
    for (const included of [true, false]) for (const goalId of goalIds) {
        const own = holdings.filter(h => !isMigrated(h) && isIncluded(h) === included && claims.get(h.key)?.has(goalId));
        const need = own.reduce((s, h) => s + (asked.get(h.key)?.get(goalId) ?? 0) - (out.get(h.key)!.get(goalId) ?? 0) * unitNet(h), 0);
        if (!(need > EPS)) continue;
        const units = topUp(own, goalId, need);
        own.forEach(h => add(h, goalId, units.get(h.key) ?? 0));
    }

    // Migrated: what each goal keeps of the units it holds.
    const migrated = holdings.filter(isMigrated);
    const mine = (h: TrackingHolding, goalId: string) => wholeOf.get(h.key) !== goalId;
    const keptNet = new Map<string, number>();
    const keep: { h: TrackingHolding; goalId: string; net: number }[] = [];
    for (const goalId of goalIds) {
        const own = migrated.filter(h => mine(h, goalId));
        const asks = own.reduce((s, h) => s + (asked.get(h.key)?.get(goalId) ?? 0), 0);
        if (!(asks > EPS)) continue;
        const pieces = own.flatMap(h => { const v = held.get(h.key)?.get(goalId); return v ? [{ h, v }] : []; });
        const askedThen = pieces.reduce((s, p) => s + p.v.asked, 0);
        // One holding at a time, in a fixed order: the moves that follow can be
        // written in any order, and end up in the same place.
        let cut = asks < askedThen - 0.5 ? askedThen - asks : 0;
        const stillAsked = (h: TrackingHolding) => Number((asked.get(h.key)?.get(goalId) ?? 0) > 0);
        pieces.sort((a, b) => stillAsked(a.h) - stillAsked(b.h) || a.h.key.localeCompare(b.h.key));
        for (const { h, v } of pieces) {
            const part = Math.min(cut, v.asked);
            cut -= part;
            add(h, goalId, v.asked > 0 ? v.quantity * (1 - part / v.asked) : v.quantity);
            const net = unitPrice(h) - Math.max(0, unitPrice(h) - v.cost / v.quantity) * h.taxRate;
            keep.push({ h, goalId, net });
        }
    }
    for (const { h, goalId, net } of keep) {
        const units = out.get(h.key)!.get(goalId) ?? 0;
        const up = ceilToLot(units, h.lot) - units;
        if (up > 1e-9 && up <= free(h) + 1e-9) add(h, goalId, up);
        keptNet.set(goalId, (keptNet.get(goalId) ?? 0) + (out.get(h.key)!.get(goalId) ?? 0) * net);
    }
    // …and what it lacks to have its amount after tax: first its fair part
    // of holdings claimed by several goals, then the full amount if units are
    // still free (what it keeps can sit in other holdings).
    for (const full of [false, true]) for (const goalId of goalIds) {
        const own = migrated.filter(h => claims.get(h.key)?.has(goalId));
        const wanted = own.reduce((s, h) => s + (full ? asked.get(h.key)?.get(goalId) ?? 0 : claims.get(h.key)!.get(goalId)! * unitNet(h)), 0);
        const need = wanted - (keptNet.get(goalId) ?? 0);
        if (!(need > EPS)) continue;
        const units = topUp(own, goalId, need);
        own.forEach(h => add(h, goalId, units.get(h.key) ?? 0));
        keptNet.set(goalId, (keptNet.get(goalId) ?? 0) + own.reduce((s, h) => s + (units.get(h.key) ?? 0) * unitNet(h), 0));
    }

    // A whole portfolio takes what the others leave of each holding.
    for (const h of holdings) {
        const goalId = wholeOf.get(h.key);
        if (!goalId) continue;
        const left = Math.max(0, free(h) - (reserved.get(h.key) ?? 0));
        add(h, goalId, reserved.get(h.key) && h.lot > 0 ? Math.floor(left / h.lot + 1e-6) * h.lot : left);
    }
    return out;
}

export function buildTrackingPlan(input: TrackingPlanInput): TrackingPlan {
    const { portfolios, brokers, goals, allocations, config } = input;
    const warnings: TrackingWarning[] = [];
    const warn = (kind: TrackingWarningKind, message: string) => warnings.push({ kind, message });

    const brokerById = new Map(brokers.map(b => [b.id, b]));
    const portfolioById = new Map(portfolios.map(p => [p.id, p]));
    const goalById = new Map(goals.filter(g => !g.archived).map(g => [g.id, g]));
    const accountById = new Map((input.accounts ?? []).map(a => [a.id, a]));
    const brokerName = (id: string) => id === NO_BROKER_ID ? '(no broker)' : (brokerById.get(id)?.name ?? id);
    const portfolioName = (id: string) => portfolioById.get(id)?.name ?? id;

    const holdings = buildTrackingHoldings(input);
    const holdingByKey = new Map(holdings.map(h => [h.key, h]));

    // ── Goal claims on the holdings ──────────────────────────────────
    const coverage = pinnedAllocationCoverage({
        portfolios,
        transactions: input.transactions,
        assetSettings: input.assetSettings,
        marketData: input.marketData,
        allocations,
        goals,
        virtualBonds: input.virtualBonds,
    });
    // Units each goal needs of each holding to have its amount after tax, and
    // the € (after tax) its allocations ask of it.
    const claims: UnitsByGoal = new Map();
    const asked: UnitsByGoal = new Map();
    const addTo = (map: UnitsByGoal, holdingKey: string, goalId: string, value: number) => {
        let byGoal = map.get(holdingKey);
        if (!byGoal) { byGoal = new Map(); map.set(holdingKey, byGoal); }
        byGoal.set(goalId, (byGoal.get(goalId) ?? 0) + value);
    };
    const claimedValue = new Map<string, number>(); // holdingKey -> € covered, before tax is added
    const wholeOf = new Map<string, string>();

    // Too far away, or undated: its share stays on the portfolio's account.
    const now = input.now ?? new Date();
    const beyondHorizon = (goalId: string): boolean => {
        const goal = goalById.get(goalId);
        return !!goal && input.horizonYears !== undefined && !withinHorizon(goal.targetDate, now, input.horizonYears);
    };

    // A whole portfolio is read last: it is what the others leave of each holding.
    for (const a of [...allocations].sort((x, y) => Number(!!x.whole) - Number(!!y.whole))) {
        const goal = goalById.get(a.ynabGoalId);
        if (!goal) continue;
        const value = coverage.get(a.id) ?? a.amount;
        if (!(value > 0)) continue;
        const portfolio = portfolioById.get(a.portfolioId);
        let tickers: string[] | null = null;
        if (a.ticker) {
            const group = portfolio ? resolveGroups(portfolio).groupById[a.ticker] : undefined;
            tickers = group ? group.members : [a.ticker];
        }
        const eligible = holdings.filter(h =>
            h.portfolioId === a.portfolioId && (!tickers || tickers.some(t => sameTicker(t, h.ticker))));
        const total = eligible.reduce((s, h) => s + h.value, 0);
        if (!(total > 0)) {
            warn('unbacked-allocation',
                `"${goal.name}": ${cents(value)} € on ${portfolioName(a.portfolioId)}${a.ticker ? ` › ${a.ticker}` : ''} is not backed by any holding, so it is left out.`);
            continue;
        }
        if (a.whole) {
            if (!beyondHorizon(goal.id)) eligible.forEach(h => { if (!wholeOf.has(h.key)) wholeOf.set(h.key, goal.id); });
            continue;
        }
        // The same fraction of every holding, large enough to leave `value`
        // once each one has paid its own tax.
        const share = value / eligible.reduce((s, h) => s + h.quantity * unitNet(h), 0);
        eligible.forEach(h => {
            addTo(claims, h.key, goal.id, h.quantity * share);
            addTo(asked, h.key, goal.id, a.amount * (h.value / total));
            claimedValue.set(h.key, (claimedValue.get(h.key) ?? 0) + value * (h.value / total));
        });
    }

    // A holding never gives away more than there is.
    for (const [holdingKey, byGoal] of claims) {
        const h = holdingByKey.get(holdingKey)!;
        const units = [...byGoal.values()].reduce((s, v) => s + v, 0);
        if (units > h.quantity) {
            for (const [goalId, v] of byGoal) byGoal.set(goalId, v * h.quantity / units);
        }
        const claimed = claimedValue.get(holdingKey) ?? 0;
        if (claimed > h.value + EPS) {
            warn('over-allocated',
                `${h.label} in ${portfolioName(h.portfolioId)} at ${brokerName(h.brokerId)} is worth ${cents(h.value)} € but capex items claim ${cents(claimed)} €: every claim is scaled down by the same ratio.`);
        }
    }

    // The far goals' claims are dropped only now, so a `whole` allocation does
    // not take them for free money.
    const reserved = new Map<string, number>();
    for (const [holdingKey, byGoal] of claims) {
        for (const [goalId, units] of [...byGoal]) {
            if (!beyondHorizon(goalId)) continue;
            reserved.set(holdingKey, (reserved.get(holdingKey) ?? 0) + units);
            byGoal.delete(goalId);
            asked.get(holdingKey)?.delete(goalId);
        }
    }

    // Desired = what each goal should hold (wantedUnits). Actual = the same,
    // except at a migrated broker, where the frozen shares rule: the goal
    // accounts already hold them in YNAB, whatever the allocations say now.
    const migratedSet = new Set(input.migratedBrokerIds ?? []);
    const actualUnits: UnitsByGoal = new Map();
    // Units and cost the frozen shares give each goal, per holding.
    const frozen = currentGoalQuotes(input.goalQuotes ?? []);
    const held = new Map<string, Map<string, { quantity: number; cost: number; asked: number }>>();
    // Every goal, archived ones included, for the names of frozen-share holders.
    const anyGoalById = new Map(goals.map(g => [g.id, g]));
    const goalLabel = (goalId: string) => anyGoalById.get(goalId)?.name ?? 'Removed capex';
    // A goal that holds frozen shares keeps holding them in YNAB even once
    // archived or deleted in the tool: it stays a holder until reassigned.
    const holderGoalIds = new Set<string>();
    for (const h of holdings) {
        if (!migratedSet.has(h.brokerId)) continue;
        const byGoal = frozen.get(h.key);
        if (!byGoal) continue;
        let units = 0;
        byGoal.forEach(v => { if (v.quantity > 0) units += v.quantity; });
        const ratio = units > h.quantity + 1e-9 ? h.quantity / units : 1;
        if (ratio < 1) {
            warn('quote-exceeds-holding',
                `${h.label} in ${portfolioName(h.portfolioId)} at ${brokerName(h.brokerId)}: capex items hold ${units.toFixed(4)} units but only ${h.quantity.toFixed(4)} are left (sold?) — every capex share is scaled down.`);
        }
        const out = new Map<string, { quantity: number; cost: number; asked: number }>();
        byGoal.forEach((v, goalId) => {
            if (!(v.quantity > 0)) return;
            out.set(goalId, { quantity: v.quantity * ratio, cost: v.cost * ratio, asked: v.asked });
            holderGoalIds.add(goalId);
        });
        if (out.size > 0) held.set(h.key, out);
    }
    const isIncluded = (h: TrackingHolding) => isBrokerIncluded(brokerById.get(h.brokerId), config).included;
    const desiredUnits = wantedUnits({
        holdings, claims, asked, wholeOf, reserved, held, isIncluded,
        isMigrated: h => migratedSet.has(h.brokerId) && isIncluded(h),
    });
    for (const h of holdings) {
        actualUnits.set(h.key, migratedSet.has(h.brokerId)
            ? new Map([...(held.get(h.key) ?? [])].map(([goalId, v]) => [goalId, v.quantity]))
            : desiredUnits.get(h.key)!);
        // What a whole-portfolio goal is asked: all it takes, at today's value.
        const goalId = wholeOf.get(h.key);
        const units = goalId ? desiredUnits.get(h.key)!.get(goalId) : undefined;
        if (goalId && units) addTo(asked, h.key, goalId, units * unitPrice(h));
    }
    for (const goalId of holderGoalIds) {
        if (goalById.has(goalId)) continue;
        warn('shares-of-inactive-goal',
            `"${goalLabel(goalId)}" is ${anyGoalById.has(goalId) ? 'archived' : 'no longer in the tool'} but still holds investments in YNAB: reassign them (to its portfolio or another capex) to empty its account.`);
    }
    // Frozen shares whose holding no longer exists at a migrated broker.
    const holdingKeys = new Set(holdings.map(h => h.key));
    const orphanShares: TrackingPlan['orphanShares'] = [];
    for (const [key, byGoal] of frozen) {
        if (holdingKeys.has(key)) continue;
        const [portfolioId, brokerId, ticker] = key.split('|');
        if (!migratedSet.has(brokerId)) continue;
        byGoal.forEach((v, goalId) => {
            if (!(v.quantity > 1e-9)) return;
            orphanShares.push({ goalId, goalName: goalLabel(goalId), holdingKey: key, portfolioId, brokerId, ticker, quantity: v.quantity, cost: v.cost });
        });
    }
    for (const o of orphanShares) {
        warn('orphan-goal-shares',
            `"${o.goalName}" holds ${o.quantity.toFixed(4)} units of ${o.ticker} in ${portfolioName(o.portfolioId)} at ${brokerName(o.brokerId)}, but that holding is gone (sold, or moved to another portfolio). Move the money out of its YNAB account if needed, then release those units.`);
    }

    // ── Brokers ──────────────────────────────────────────────────────
    const brokerIdsWithHoldings = new Set(holdings.map(h => h.brokerId));
    const relevantBrokerIds = new Set<string>([
        ...brokerIdsWithHoldings,
        ...Object.keys(config.brokerSources).filter(id => brokerById.has(id)),
    ]);
    const trackingBrokers: TrackingBroker[] = [];
    const includedBroker = new Map<string, boolean>();
    for (const brokerId of relevantBrokerIds) {
        const broker = brokerById.get(brokerId);
        const { included, excludedBy } = isBrokerIncluded(broker, config);
        includedBroker.set(brokerId, included);
        // Type A = its cash is an ON-budget account. A liquidity link to an
        // off-budget account (the broker's own 💵 cash account, once migrated)
        // keeps it type B: the cash still sits off budget.
        const link = brokerId !== NO_BROKER_ID ? input.liquidityMappings[brokerId] : undefined;
        const linkedAccount = link ? accountById.get(link.accountId) : undefined;
        const ownAccounts = new Set([config.brokerSources[brokerId], config.destinationAccounts[cashDestinationKey(brokerId)]].filter(Boolean));
        const kind: TrackingBrokerKind = !link ? 'B'
            : linkedAccount ? (linkedAccount.onBudget ? 'A' : 'B')
                : ownAccounts.has(link.accountId) ? 'B' : 'A';
        if (link && kind === 'B' && config.brokerSources[brokerId] === link.accountId
            && !(input.migratedBrokerIds ?? []).includes(brokerId)) {
            warn('liquidity-on-mixed-account',
                `${brokerName(brokerId)}'s liquidity is read from its YNAB account, which still holds securities too: the liquidity update would count them as cash. Link it after the migration, when only the cash stays there.`);
        }
        const securities = holdings.filter(h => h.brokerId === brokerId).reduce((s, h) => s + h.value, 0);
        const cash = kind === 'B' && broker ? Math.max(0, broker.currentLiquidity ?? 0) : 0;
        const sourceAccountId = config.brokerSources[brokerId];
        const sourceAccount = sourceAccountId ? accountById.get(sourceAccountId) : undefined;
        trackingBrokers.push({
            brokerId,
            name: brokerName(brokerId),
            kind,
            included,
            excludedBy,
            illiquid: !!broker?.illiquid,
            ownerId: broker?.ownerId,
            securities: cents(securities),
            cash: cents(cash),
            expected: cents(securities + cash),
            sourceAccountId,
            sourceAccount,
            realignment: sourceAccount ? cents(securities + cash - sourceAccount.balance) : undefined,
            migrated: (input.migratedBrokerIds ?? []).includes(brokerId),
        });
        if (brokerId === NO_BROKER_ID && securities > 0) {
            warn('no-broker', `${cents(securities)} € of holdings have no broker on their transactions: they cannot be traced to a YNAB account.`);
        }
        if (included && securities + cash > EPS && !sourceAccountId && brokerId !== NO_BROKER_ID) {
            warn('missing-source', `${brokerName(brokerId)} holds ${cents(securities + cash)} € but no YNAB off-budget account is linked to it yet.`);
        }
    }
    trackingBrokers.sort((a, b) => Number(b.included) - Number(a.included) || a.name.localeCompare(b.name));

    // ── Destinations ─────────────────────────────────────────────────
    const tree = buildPortfolioTree(portfolios);
    const rootOf = new Map<string, { root: Portfolio; members: Portfolio[] }>();
    tree.groups.forEach(g => g.members.forEach(m => rootOf.set(m.id, { root: g.parent, members: g.members })));
    tree.standalones.forEach(p => rootOf.set(p.id, { root: p, members: [p] }));

    const destinations = new Map<string, TrackingDestination>();
    const destination = (key: string, init: () => Omit<TrackingDestination, 'value' | 'desiredValue' | 'desiredUnits' | 'asked' | 'frozenAsked' | 'migratedValue' | 'migratedCost' | 'migratedLatentTax' | 'cost' | 'latentTax' | 'net' | 'pieces'>) => {
        let d = destinations.get(key);
        if (!d) {
            d = { ...init(), value: 0, desiredValue: 0, desiredUnits: {}, asked: {}, frozenAsked: {}, migratedValue: 0, migratedCost: 0, migratedLatentTax: 0, cost: 0, latentTax: 0, net: 0, pieces: [] };
            destinations.set(key, d);
        }
        return d;
    };
    // `heldCost` = a frozen share's own cost basis; otherwise its part of the holding's.
    const addPiece = (d: TrackingDestination, h: TrackingHolding, quantity: number, heldCost?: number) => {
        const value = quantity * unitPrice(h);
        if (!(value > 1e-9)) return;
        const cost = heldCost ?? h.cost * (quantity / h.quantity);
        const latentTax = Math.max(0, value - cost) * h.taxRate;
        d.pieces.push({ holdingKey: h.key, brokerId: h.brokerId, ticker: h.ticker, label: h.label, quantity, value, cost, latentTax });
        d.value += value;
        d.cost += cost;
        d.latentTax += latentTax;
        if (migratedSet.has(h.brokerId)) {
            d.migratedValue += value;
            d.migratedCost += cost;
            d.migratedLatentTax += latentTax;
        }
    };

    // A portfolio bucket is "pension" when everything it holds sits at illiquid brokers.
    const bucketIlliquid = new Map<string, boolean>();
    for (const h of holdings) {
        if (!includedBroker.get(h.brokerId)) continue;
        const rootId = rootOf.get(h.portfolioId)?.root.id ?? h.portfolioId;
        const illiquid = !!brokerById.get(h.brokerId)?.illiquid;
        bucketIlliquid.set(rootId, (bucketIlliquid.get(rootId) ?? true) && illiquid);
    }

    const goalDestination = (goalId: string) => {
        const name = goalLabel(goalId);
        const inactive: TrackingDestination['inactiveGoal'] = goalById.has(goalId) ? undefined : anyGoalById.has(goalId) ? 'archived' : 'removed';
        return destination(goalDestinationKey(goalId), () => ({
            key: goalDestinationKey(goalId),
            kind: 'goal',
            accountName: `${TRACKING_PREFIX.goal} ${name}`,
            baseName: name,
            goalId,
            ...(inactive ? { inactiveGoal: inactive } : {}),
            ...(beyondHorizon(goalId) ? { beyondHorizon: true } : {}),
        }));
    };
    const portfolioDestination = (portfolioId: string) => {
        const group = rootOf.get(portfolioId);
        const root = group?.root;
        const rootId = root?.id ?? portfolioId;
        const kind: TrackingDestinationKind = bucketIlliquid.get(rootId) ? 'pension' : 'portfolio';
        return destination(portfolioDestinationKey(rootId), () => ({
            key: portfolioDestinationKey(rootId),
            kind,
            accountName: `${TRACKING_PREFIX[kind]} ${root?.name ?? portfolioName(rootId)}`,
            baseName: root?.name ?? portfolioName(rootId),
            portfolioId: rootId,
            memberNames: (group?.members ?? []).map(m => m.name),
            memberIds: (group?.members ?? []).map(m => m.id),
        }));
    };

    const excludedClaims = new Map<string, number>(); // goalId -> €
    for (const h of holdings) {
        const wanted = desiredUnits.get(h.key)!;
        if (!isIncluded(h)) {
            wanted.forEach((units, goalId) => excludedClaims.set(goalId, (excludedClaims.get(goalId) ?? 0) + units * unitPrice(h)));
            continue;
        }
        let taken = 0;
        actualUnits.get(h.key)!.forEach((units, goalId) => {
            const d = goalDestination(goalId);
            const frozenShare = held.get(h.key)?.get(goalId);
            addPiece(d, h, units, frozenShare?.cost);
            if (frozenShare) d.frozenAsked[h.key] = frozenShare.asked;
            taken += units;
        });
        const rest = h.quantity - taken;
        if (rest * unitPrice(h) > EPS) addPiece(portfolioDestination(h.portfolioId), h, rest);
        // What each account should hold, next to what is actually there.
        const want = (d: TrackingDestination, units: number) => {
            d.desiredUnits[h.key] = units;
            d.desiredValue += units * unitPrice(h);
        };
        let wantedTotal = 0;
        wanted.forEach((units, goalId) => { want(goalDestination(goalId), units); wantedTotal += units; });
        if ((h.quantity - wantedTotal) * unitPrice(h) > EPS) want(portfolioDestination(h.portfolioId), h.quantity - wantedTotal);
        asked.get(h.key)?.forEach((v, goalId) => { goalDestination(goalId).asked[h.key] = v; });
    }
    const wholeGoals = new Set(wholeOf.values());
    for (const d of destinations.values()) {
        const target = Object.values(d.asked).reduce((s, v) => s + v, 0);
        if (d.goalId && target > EPS && !wholeGoals.has(d.goalId)) d.netTarget = cents(target);
    }
    excludedClaims.forEach((v, goalId) => {
        if (v > EPS) warn('excluded-broker-claim',
            `${cents(v)} € of "${goalById.get(goalId)?.name ?? goalId}" sit at excluded brokers and are left out of its account.`);
    });

    // Type-B cash stays at the broker, in an account of its own.
    for (const b of trackingBrokers) {
        if (!b.included || b.kind !== 'B' || !(b.cash > 0)) continue;
        const d = destination(cashDestinationKey(b.brokerId), () => ({
            key: cashDestinationKey(b.brokerId),
            kind: 'broker-cash',
            accountName: `${TRACKING_PREFIX['broker-cash']} ${b.name}`,
            baseName: b.name,
            brokerId: b.brokerId,
        }));
        d.value += b.cash;
        d.desiredValue += b.cash;
        d.cost += b.cash;
    }

    // Goals with an account linked but nothing invested still get their row.
    for (const key of Object.keys(config.destinationAccounts)) {
        if (destinations.has(key) || !key.startsWith('goal:')) continue;
        const goal = goalById.get(key.slice('goal:'.length));
        if (!goal) continue;
        destination(key, () => ({
            key, kind: 'goal', accountName: `${TRACKING_PREFIX.goal} ${goal.name}`, baseName: goal.name, goalId: goal.id,
            ...(beyondHorizon(goal.id) ? { beyondHorizon: true } : {}),
        }));
    }

    const kindOrder: Record<TrackingDestinationKind, number> = { goal: 0, portfolio: 1, pension: 2, 'broker-cash': 3 };
    const destinationList = [...destinations.values()].map(d => {
        const accountId = config.destinationAccounts[d.key];
        const account = accountId ? accountById.get(accountId) : undefined;
        const value = cents(d.value);
        const latentTax = cents(d.latentTax);
        return {
            ...d,
            value,
            desiredValue: cents(d.desiredValue),
            migratedValue: cents(d.migratedValue),
            migratedCost: cents(d.migratedCost),
            migratedLatentTax: cents(d.migratedLatentTax),
            cost: cents(d.cost),
            latentTax,
            net: cents(value - latentTax),
            pieces: d.pieces.sort((a, b) => b.value - a.value),
            accountId,
            account,
            accountDifference: account ? cents(value - (account.balance - (input.taxLineAmounts?.[account.id] ?? 0))) : undefined,
        };
    }).sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind] || a.baseName.localeCompare(b.baseName));

    // ── Migration: what leaves each broker account, and where to ─────
    const migrations: TrackingMigration[] = [];
    for (const b of trackingBrokers) {
        if (!b.included) continue;
        const byDest = new Map<string, { value: number; cost: number; latentTax: number }>();
        const add = (key: string, value: number, cost: number, latentTax: number) => {
            const cur = byDest.get(key) ?? { value: 0, cost: 0, latentTax: 0 };
            byDest.set(key, { value: cur.value + value, cost: cur.cost + cost, latentTax: cur.latentTax + latentTax });
        };
        for (const d of destinationList) {
            for (const p of d.pieces) {
                if (p.brokerId === b.brokerId) add(d.key, p.value, p.cost, p.latentTax);
            }
            if (d.kind === 'broker-cash' && d.brokerId === b.brokerId) add(d.key, b.cash, b.cash, 0);
        }
        const transfers: TrackingTransfer[] = [...byDest.entries()]
            .map(([toKey, v]) => ({
                toKey,
                amount: cents(v.value),
                cost: cents(v.cost),
                latentTax: cents(v.latentTax),
                staysInPlace: !!b.sourceAccountId && config.destinationAccounts[toKey] === b.sourceAccountId,
            }))
            .filter(t => t.amount > 0)
            .sort((x, y) => y.amount - x.amount);
        if (transfers.length === 0) continue;
        migrations.push({
            brokerId: b.brokerId,
            sourceAccountId: b.sourceAccountId,
            transfers,
            total: cents(transfers.reduce((s, t) => s + t.amount, 0)),
            done: b.migrated,
        });
        // After the split the broker account only keeps what stays in it.
        if (b.migrated && b.sourceAccount) {
            const stays = transfers.filter(t => t.staysInPlace).reduce((x, t) => x + t.amount, 0);
            b.realignment = cents(stays - (b.sourceAccount.balance - (input.taxLineAmounts?.[b.sourceAccount.id] ?? 0)));
        }
    }

    // A destination that is also a broker's own account (its cash, or a
    // pension fund left where it is) still holds that broker's securities
    // today: compare it with what it will hold once they have moved out.
    for (const d of destinationList) {
        if (!d.account) continue;
        const outflow = migrations
            .filter(m => !m.done && m.sourceAccountId === d.accountId)
            .reduce((s, m) => s + m.transfers.filter(t => !t.staysInPlace).reduce((x, t) => x + t.amount, 0), 0);
        if (outflow > 0) {
            d.accountDifference = cents(d.value - (d.account.balance - (input.taxLineAmounts?.[d.account.id] ?? 0) - outflow));
            d.sharesSourceAccount = true;
        }
    }

    // ── Account sanity: each YNAB account plays one role, off budget ─
    const roles = new Map<string, string[]>();
    const role = (accountId: string, label: string) => {
        const list = roles.get(accountId);
        if (list) list.push(label); else roles.set(accountId, [label]);
    };
    Object.entries(config.brokerSources).forEach(([brokerId, accountId]) => role(accountId, `source of ${brokerName(brokerId)}`));
    Object.entries(config.destinationAccounts).forEach(([key, accountId]) => {
        const d = destinationList.find(x => x.key === key);
        role(accountId, `destination ${d?.accountName ?? key}`);
    });
    const guardBudget = checkYnabGuardBudget(config, input.budgetId);
    if (!guardBudget.ok) warn('guard', guardBudget.message);
    for (const [accountId, labels] of roles) {
        const account = accountById.get(accountId);
        const name = account?.name ?? accountId;
        if (guardBudget.ok) {
            const verdict = checkYnabWriteTarget(config, { budgetId: input.budgetId!, accountId, onBudget: account?.onBudget, accountName: account?.name });
            if (!verdict.ok && verdict.reason === 'account-not-allowed') {
                warn('account-not-allowed', `${verdict.message} It is linked as ${labels.join(', ')}.`);
            }
        }
        // A source may also be its own broker's destination: that is the money staying put.
        const destinations = labels.filter(l => l.startsWith('destination'));
        const sources = labels.filter(l => l.startsWith('source'));
        if (sources.length > 1 || destinations.length > 1) {
            warn('account-reused', `YNAB account "${name}" is linked more than once (${labels.join(', ')}).`);
        }
        if (input.accounts) {
            if (!account) warn('account-missing', `A linked YNAB account (${labels.join(', ')}) no longer exists or is closed.`);
            else if (account.onBudget) warn('account-on-budget', `"${name}" is an on-budget account: only tracking (off-budget) accounts can be ${labels.join(', ')}.`);
        }
    }

    const securities = holdings.filter(h => includedBroker.get(h.brokerId)).reduce((s, h) => s + h.value, 0);
    const cash = trackingBrokers.filter(b => b.included && b.kind === 'B').reduce((s, b) => s + b.cash, 0);
    const destinationsTotal = destinationList.reduce((s, d) => s + d.value, 0);

    return {
        holdings,
        brokers: trackingBrokers,
        destinations: destinationList,
        migrations,
        totals: { securities: cents(securities), cash: cents(cash), destinations: cents(destinationsTotal) },
        balanced: Math.abs(destinationsTotal - (securities + cash)) < 0.01 * Math.max(1, destinationList.length),
        warnings,
        orphanShares,
    };
}
