/**
 * Goal allocations on a whole parent/child group.
 *
 * Stored as one record (`group: true`, `portfolioId` = the parent): the goal
 * counts on the group, not on a fixed share of each member. Everything that
 * reads allocations works portfolio by portfolio, so the record is split here,
 * once, over what the members hold today:
 *  - a goal within the horizon takes the safest money first, wherever it sits
 *    in the group: cash and bonds maturing by its date, then other bonds, then
 *    the rest;
 *  - a goal further out, or with no date, takes a bit of everything, pro rata.
 * What is allocated to the members directly comes first, then the group goals
 * by date: no euro is given twice while there are others left. What the group
 * does not hold is shared by the members' value, so the parts always add up.
 *
 * Pure. See scripts/verify-group-goal-allocations.ts.
 */
import type { AssetDefinition, Broker, Portfolio, Transaction, VirtualBond, YnabGoal, YnabGoalAllocation } from '../types';
import { getVirtualBondId, isVirtualBondTicker } from '../types';
import { resolveGroups } from './allocationGroups';
import { maturityFromLabel } from './maturityLadder';
import { calculateAssets, isCashTicker } from './portfolioCalculations';
import { buildPortfolioTree } from './portfolioGroups';
import { withinHorizon } from './wealthPyramid';

const EPS = 0.005;
const round = (x: number) => Math.round(x * 100) / 100;

export interface GroupHolding {
    key: string;
    value: number;
    /** 'cash' is ready any day, a 'bond' at its maturity (if known), the 'rest' at a price risk. */
    kind: 'cash' | 'bond' | 'rest';
    maturityDate?: string;
}

/** Portfolios an allocation counts on: every member of its group, parent first, or just its own. */
export const allocationPortfolioIds = (a: Pick<YnabGoalAllocation, 'portfolioId' | 'group'>, portfolios: Portfolio[]): string[] =>
    (a.group && buildPortfolioTree(portfolios).groups.find(g => g.members.some(m => m.id === a.portfolioId))?.members.map(m => m.id))
    || [a.portfolioId];

const tierOf = (h: GroupHolding, date?: string): number =>
    h.kind === 'cash' || (h.kind === 'bond' && !!h.maturityDate && !!date && h.maturityDate <= date) ? 0 : h.kind === 'bond' ? 1 : 2;

/** The same list with each group allocation replaced by its members' parts; itself when there is none. */
export function splitGroupAllocations(input: {
    allocations: YnabGoalAllocation[];
    portfolios: Portfolio[];
    goals: YnabGoal[];
    holdingsOf: (portfolioId: string) => GroupHolding[];
    horizonYears: number;
    now: Date;
}): YnabGoalAllocation[] {
    const { allocations, portfolios, goals } = input;
    if (!allocations.some(a => a.group)) return allocations;
    const goalById = new Map(goals.map(g => [g.id, g]));
    const portfolioById = new Map(portfolios.map(p => [p.id, p]));
    const dateOf = (a: YnabGoalAllocation) => goalById.get(a.ynabGoalId)?.targetDate?.slice(0, 10);

    type Row = GroupHolding & { portfolioId: string; left: number };
    const rowsByPortfolio = new Map<string, Row[]>();
    const rowsOf = (id: string) => {
        let rows = rowsByPortfolio.get(id);
        if (!rows) {
            rows = input.holdingsOf(id).filter(h => h.value > EPS).map(h => ({ ...h, portfolioId: id, left: h.value }));
            rowsByPortfolio.set(id, rows);
        }
        return rows;
    };
    /** Takes `amount` tier by tier (or pro rata over all of it); returns what was not there. */
    const take = (rows: Row[], amount: number, tier: (h: Row) => number, onTake?: (id: string, used: number) => void): number => {
        let ask = amount;
        [0, 1, 2].forEach(t => {
            const own = rows.filter(r => r.left > EPS && tier(r) === t);
            const total = own.reduce((s, r) => s + r.left, 0);
            const used = Math.min(ask, total);
            if (used <= 0) return;
            own.forEach(r => {
                const part = used * r.left / total;
                r.left -= part;
                onTake?.(r.portfolioId, part);
            });
            ask -= used;
        });
        return Math.max(0, ask);
    };
    // A closed goal takes nothing from the others.
    const active = (a: YnabGoalAllocation) => { const g = goalById.get(a.ynabGoalId); return !!g && !g.archived && a.amount > EPS; };
    const byDate = (a: YnabGoalAllocation, b: YnabGoalAllocation) => (dateOf(a) ?? '9999').localeCompare(dateOf(b) ?? '9999');

    // What the members already owe on their own.
    allocations.filter(a => !a.group && active(a)).sort((a, b) => Number(!a.ticker) - Number(!b.ticker) || byDate(a, b)).forEach(a => {
        const portfolio = portfolioById.get(a.portfolioId);
        if (!portfolio) return;
        const tickers = a.ticker && new Set((resolveGroups(portfolio).groupById[a.ticker]?.members ?? [a.ticker]).map(t => t.toUpperCase()));
        take(rowsOf(a.portfolioId).filter(r => !tickers || tickers.has(r.key.toUpperCase())), a.amount, h => tierOf(h, dateOf(a)));
    });

    const partsOf = new Map<string, YnabGoalAllocation[]>();
    allocations.filter(a => a.group).sort((a, b) => Number(!active(a)) - Number(!active(b)) || byDate(a, b)).forEach(a => {
        const ids = allocationPortfolioIds(a, portfolios);
        const rows = ids.flatMap(rowsOf);
        const got = new Map(ids.map(id => [id, 0]));
        const add = (id: string, v: number) => { got.set(id, got.get(id)! + v); };
        const near = withinHorizon(dateOf(a), input.now, input.horizonYears);
        const short = active(a) ? take(rows, a.amount, near ? h => tierOf(h, dateOf(a)) : () => 0, add) : a.amount;
        if (short > EPS) {
            const total = rows.reduce((s, r) => s + r.value, 0);
            if (total > 0) rows.forEach(r => add(r.portfolioId, short * r.value / total));
            else add(ids[0], short);
        }
        // Cents: the largest part takes the rounding, so the parts add up to the amount.
        const parts = ids.map(id => ({ id, amount: round(got.get(id)!) }));
        const largest = parts.reduce((m, p) => p.amount > m.amount ? p : m, parts[0]);
        largest.amount = round(largest.amount + a.amount - parts.reduce((s, p) => s + p.amount, 0));
        partsOf.set(a.id, parts.filter(p => p.amount > 0).map(p => {
            const part = { ...a, id: `${a.id}@${p.id}`, portfolioId: p.id, amount: p.amount, groupAllocationId: a.id };
            delete part.group;
            return part;
        }));
    });
    return allocations.flatMap(a => a.group ? partsOf.get(a.id)! : [a]);
}

/** What a portfolio holds, as the split reads it. Pension funds cannot pay a goal: left out. */
export function groupHoldings(portfolio: Portfolio, input: {
    transactions: Transaction[];
    assetSettings: AssetDefinition[];
    marketData: Record<string, { price: number; lastUpdated: string }>;
    virtualBonds: VirtualBond[];
    brokers: Broker[];
}): GroupHolding[] {
    const defByTicker = new Map(input.assetSettings.map(d => [d.ticker.toUpperCase(), d]));
    const { assets } = calculateAssets(input.transactions.filter(t => t.portfolioId === portfolio.id), input.assetSettings, input.marketData);
    const out: GroupHolding[] = assets.filter(a => a.currentValue > 0 && a.assetClass !== 'PensionFund').map(a => {
        const base = { key: a.ticker, value: a.currentValue };
        if (isVirtualBondTicker(a.ticker)) {
            return { ...base, kind: 'bond', maturityDate: input.virtualBonds.find(b => b.id === getVirtualBondId(a.ticker))?.targetMaturityDate };
        }
        if (isCashTicker(a.ticker) || a.assetClass === 'Cash') return { ...base, kind: 'cash' };
        if (a.assetClass !== 'Bond') return { ...base, kind: 'rest' };
        return { ...base, kind: 'bond', maturityDate: defByTicker.get(a.ticker.toUpperCase())?.maturityDate ?? maturityFromLabel(a.label) };
    });
    const cash = Math.max(0, portfolio.liquidity || 0) + input.brokers.reduce((s, b) => s + Math.max(0, b.liquidityAllocations?.[portfolio.id] || 0), 0);
    if (cash > 0) out.push({ key: '_LIQ_', value: cash, kind: 'cash' });
    return out;
}
