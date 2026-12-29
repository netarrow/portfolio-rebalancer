// Where each portfolio stands against its own targets, and the orders that
// bring it back: buying with the cash it has now, buying only until it is on
// target, or a full rebalance. The Home card and the Operations to-dos read
// the same analysis, so they cannot disagree.
// See scripts/verify-portfolio-allocation-status.ts.
import type { AssetDefinition, Broker, Portfolio, Transaction, VirtualBond, YnabGoal, YnabGoalAllocation } from '../types';
import { isVirtualBondTicker } from '../types';
import { calculateAssets, isCashTicker, isGroupKey } from './portfolioCalculations';
import { distributeGroupDelta, memberInfoFromAssets, resolveGroups } from './allocationGroups';
import { buildPortfolioCalc, buildRebalanceOrders, computeBuyOnly, computeFullRebalance } from './rebalanceOrders';
import { amountTargetOrders, amountTargetUnits, planAmountBuys, resolveAmountTargets, type AmountPlan, type AmountTargetRow } from './amountTargets';
import { realCashAllocations } from './brokerLiquidity';

type MarketData = Record<string, { price: number; lastUpdated: string }>;

interface AnalysisInput {
    portfolio: Portfolio;
    transactions: Transaction[];
    assetSettings: AssetDefinition[];
    marketData: MarketData;
    /** As stored: allocations above the broker's cash are cut down here. */
    brokers: Broker[];
}

/**
 * Cash a portfolio can really invest now: what is set on it, capped to what
 * its brokers (or its preferred one) hold for it. `brokers` already cut down.
 */
const deployableCash = (portfolio: Portfolio, brokers: Broker[], preferred?: Broker): number => {
    const held = brokers.filter(b => !preferred || b.id === preferred.id)
        .reduce((s, b) => s + (b.liquidityAllocations?.[portfolio.id] || 0), 0);
    return Math.max(0, Math.min(portfolio.liquidity || 0, held));
};

export const ordersValue = (orders: Transaction[], direction?: 'Buy' | 'Sell'): number =>
    orders.filter(o => !direction || o.direction === direction).reduce((s, o) => s + o.amount * o.price, 0);

export interface AllocationRow {
    key: string;
    label: string;
    value: number;
    /** Weight today and target, 0-100 of the portfolio (its cash included). */
    current: number;
    target: number;
}

export interface PercentAnalysis {
    total: number;
    /** Broker cash allocated to the portfolio, part of the total. */
    cash: number;
    /** One row per asset or group, held or targeted; the cash is not a row. */
    rows: AllocationRow[];
    /** Largest distance from target, in points, and the row it belongs to. */
    drift: number;
    worst: string;
    deployable: number;
    /** Buy only with the cash available now. */
    cashOrders: Transaction[];
    /** Buy only with the Liquidity typed on the portfolio, whether or not a broker holds it. */
    plannedOrders: Transaction[];
    /** Buy only until every target is met, nothing sold. */
    buyOrders: Transaction[];
    /** Rows to buy that no order can reach: no price, or a group whose rules stop it. */
    unbuyable: string[];
    /** Held rows with no target: only selling empties them. */
    untargeted: string[];
    fullOrders: Transaction[];
    /** Tax and commissions of the full rebalance's sales. */
    fullCost: number;
}

/** A portfolio run by weights. Null when it has no targets or holds nothing. */
export const analysePercentPortfolio = (input: AnalysisInput): PercentAnalysis | null => {
    const { portfolio, transactions, assetSettings, marketData } = input;
    const allocations = portfolio.allocations || {};
    if (Object.values(allocations).reduce((s, v) => s + (v || 0), 0) <= 0) return null;
    // Orders are for real money: a broker's cash allocations are cut down to
    // what the broker actually holds when they add up to more.
    const brokers = input.brokers.map(realCashAllocations);
    const pc = buildPortfolioCalc(portfolio, transactions, assetSettings, marketData, brokers);
    if (pc.totalValue <= 0) return null;
    const resolved = resolveGroups(portfolio);
    const preferredBroker = brokers.find(b => b.id === portfolio.preferredBrokerId);

    // ── Rows: a group is one row ──
    const row = (key: string, label: string, value: number, target: number): AllocationRow =>
        ({ key, label, value, target, current: (value / pc.totalValue) * 100 });
    const rows: AllocationRow[] = [];
    new Set([...pc.assets.map(a => a.ticker), ...Object.keys(allocations)]).forEach(t => {
        if (isCashTicker(t) || isGroupKey(t) || resolved.tickerToGroupId[t.toUpperCase()]) return;
        const asset = pc.assets.find(a => a.ticker === t);
        rows.push(row(t, asset?.label || t, asset?.currentValue || 0, allocations[t] || 0));
    });
    Object.values(resolved.groupById).forEach(g => {
        const info = memberInfoFromAssets(g.members, pc.assets, marketData);
        rows.push(row(g.id, g.label || g.id, Object.values(info).reduce((s, m) => s + m.currentValue, 0), allocations[g.id] || 0));
    });
    let drift = 0;
    let worst = '';
    rows.forEach(r => {
        const d = Math.abs(r.current - r.target);
        if (!isVirtualBondTicker(r.key) && d > drift) { drift = d; worst = isGroupKey(r.key) ? r.label : r.key; }
    });

    // ── Buy only with the cash there is ──
    const deployable = deployableCash(portfolio, brokers, preferredBroker);
    const buyPc = { ...pc, portfolio: { ...portfolio, liquidity: deployable } };
    const base = { resolved, marketData, allTransactions: transactions, preferredBroker };
    const buyOnly = computeBuyOnly(buyPc, resolved, marketData);
    const cashOrders = buildRebalanceOrders({ ...base, mode: 'BuyOnly', portfolioCalc: buyPc, buyOnly });
    const plannedOrders = buildRebalanceOrders({ ...base, mode: 'BuyOnly', portfolioCalc: pc, buyOnly: computeBuyOnly(pc, resolved, marketData) });

    // ── Buy only to target: the portfolio grows until the heaviest row fits
    // its weight, and every other row is bought up to its own. Cash it already
    // holds is part of what gets invested; rows with no target stay out of it. ──
    const untargetedRows = rows.filter(r => r.target <= 0 && r.value > 0.5);
    const size = Math.max(
        pc.totalValue - untargetedRows.reduce((s, r) => s + r.value, 0),
        ...rows.filter(r => r.target > 0).map(r => r.value / (r.target / 100)),
    );
    const target: { byUnit: Record<string, number>; memberBuy: ReturnType<typeof computeBuyOnly>['memberBuy'] } = { byUnit: {}, memberBuy: {} };
    const unbuyable: string[] = [];
    rows.forEach(r => {
        const gap = size * (r.target / 100) - r.value;
        if (r.target <= 0 || gap <= 0.5) return;
        const group = resolved.groupById[r.key];
        if (group) {
            const memberInfo = memberInfoFromAssets(group.members, pc.assets, marketData);
            const dist = distributeGroupDelta({ deltaEur: gap, members: group.members, memberInfo, rules: group.memberRules });
            // A buy can come with sales inside a weighted group: not in buy only.
            const buys = Object.values(dist.actions).filter(a => a.shares > 0);
            buys.forEach(a => { target.memberBuy[a.ticker.toUpperCase()] = a; });
            if (buys.length === 0 && (dist.blocked || Object.values(memberInfo).every(m => m.price <= 0))) unbuyable.push(r.label);
            return;
        }
        if ((pc.assets.find(a => a.ticker === r.key)?.currentPrice || 0) <= 0) { unbuyable.push(r.label); return; }
        target.byUnit[r.key] = gap;
    });
    const buyOrders = buildRebalanceOrders({ ...base, mode: 'BuyOnly', portfolioCalc: pc, buyOnly: target });

    // ── Full ──
    const fullRebalance = computeFullRebalance(pc, resolved, marketData, assetSettings, input.brokers, preferredBroker);
    const fullOrders = buildRebalanceOrders({ ...base, mode: 'Full', portfolioCalc: pc, buyOnly, fullRebalance });

    return {
        total: pc.totalValue,
        cash: pc.cashAssetsValue,
        rows: rows.filter(r => r.value > 0.5 || r.target > 0),
        drift, worst, deployable, cashOrders, plannedOrders, buyOrders, unbuyable,
        untargeted: untargetedRows.map(r => r.label),
        fullOrders, fullCost: fullRebalance.friction.total,
    };
};

export interface AmountAnalysis {
    targets: AmountTargetRow[];
    /** € held and € wanted, per row. */
    rows: { key: string; label: string; value: number; target: number }[];
    /** Share of the € targets already covered, 0-100. */
    funded: number;
    deployable: number;
    plan: AmountPlan;
    cashOrders: Transaction[];
    /** Every gap closed to the nearest lot. */
    buyOrders: Transaction[];
}

/** A portfolio run by € targets: it only buys, nearest due date first. */
export const analyseAmountPortfolio = (input: AnalysisInput & {
    goals: YnabGoal[];
    allocations: YnabGoalAllocation[];
    virtualBonds: VirtualBond[];
    date: string;
}): AmountAnalysis | null => {
    const { portfolio, assetSettings, marketData, date } = input;
    const targets = resolveAmountTargets(portfolio, input.allocations, input.goals, input.virtualBonds);
    if (targets.length === 0) return null;
    const brokers = input.brokers.map(realCashAllocations);
    const portfolioTransactions = input.transactions.filter(t => t.portfolioId === portfolio.id);
    const { assets } = calculateAssets(portfolioTransactions, assetSettings, marketData);
    const units = amountTargetUnits({ portfolio, rows: targets, assets, assetSettings, marketData });
    const deployable = deployableCash(portfolio, brokers, brokers.find(b => b.id === portfolio.preferredBrokerId));
    const ordersFor = (plan: AmountPlan) =>
        amountTargetOrders({ portfolio, units, plan, portfolioTransactions, date, brokerId: portfolio.preferredBrokerId });
    const amounts = units.map(u => u.unit);
    const plan = planAmountBuys(amounts, deployable);
    const wanted = amounts.reduce((s, u) => s + u.target, 0);
    const { groupById } = resolveGroups(portfolio);
    const labelOf = (key: string) => groupById[key]?.label || assetSettings.find(a => a.ticker.toUpperCase() === key.toUpperCase())?.label || key;
    return {
        targets,
        rows: amounts.map(u => ({ key: u.key, label: labelOf(u.key), value: u.currentValue, target: u.target })),
        funded: wanted > 0 ? (amounts.reduce((s, u) => s + Math.min(u.currentValue, u.target), 0) / wanted) * 100 : 100,
        deployable, plan,
        cashOrders: deployable > 0 ? ordersFor(plan) : [],
        buyOrders: ordersFor(planAmountBuys(amounts, plan.required + 0.01)),
    };
};
