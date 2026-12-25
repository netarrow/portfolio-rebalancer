import type { AssetDefinition, Portfolio, PyramidRole, VirtualBond, YnabGoal, YnabGoalAllocation } from '../types';
import { getVirtualBondId, isVirtualBondTicker } from '../types';
import { maturityFromLabel, type GoalLadder } from './maturityLadder';
import { isGroupKey } from './portfolioCalculations';
import { withinHorizon } from './wealthPyramid';

/**
 * Whether a planned capex still has to be tied to a precise product. An
 * allocation pinned to a bond maturing in time (a real one, or a virtual bond)
 * is matched: that bond pays it at maturity. One pinned to another precise
 * product (an ETF, a stock) is a choice already made: no bond to search. What
 * is allocated to the portfolio as a whole (or to a group of tickers), or to a
 * bond maturing too late, still has to be tied to a product: that part is
 * flagged for a bond search. What is assigned to a portfolio that is not one
 * for capex bonds (a growth one, say) is a choice already made too: that
 * portfolio pays it, no bond to search. Nor is there one for a capex due beyond
 * the Goal Pyramid horizon: its bond is proposed once the date gets near. What is not invested yet (saved as cash in YNAB,
 * or not funded) waits.
 */
export interface CapexBond {
    label: string;
    amount: number;
    maturityDate?: string;
    /** A virtual bond not bought yet. */
    planned: boolean;
    /** Matures after the capex date: it will not be back in time. */
    late: boolean;
}

export interface CapexBondMatch {
    bonds: CapexBond[];
    /** Allocated to the portfolio as a whole, or to a group of tickers: no product chosen yet. */
    generic: number;
    /** Pinned to a precise product that is not a bond (an ETF, a stock): already chosen. */
    pinned: number;
    /** On portfolios that are not for capex bonds: they pay it, no bond needed. */
    elsewhere: number;
    /**
     * What needs a bond now: the invested part not tied to a product yet
     * (allocated to the portfolio as a whole or to a group) or on a late bond,
     * up to target − YNAB cash − on-time bonds. What is still being saved as
     * cash in the YNAB category gets its bond later, once it is invested.
     */
    toMatch: number;
    /** target − YNAB cash − on-time bonds, invested or not. */
    uncovered: number;
    /**
     * With the maturity ladder: what the portfolios already pay in time from
     * bonds maturing before the date and from their cash, wherever the
     * allocation is pinned.
     */
    readyInTime: number;
    /** Dated, active, and with an invested part left to match. */
    needsSearch: boolean;
}

const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;
const round = (x: number) => Math.round(x * 100) / 100;

/**
 * The portfolios where a capex is paid with bonds: the ones with the GOAL role
 * and the ones with € targets. None of them = undefined: any portfolio may be.
 */
export const capexBondPortfolioIds = (portfolios: Portfolio[], roles: Record<string, PyramidRole>): Set<string> | undefined => {
    const ids = portfolios.filter(p => roles[p.id] === 'goal' || p.targetMode === 'amount').map(p => p.id);
    return ids.length > 0 ? new Set(ids) : undefined;
};

/** When a capex gets a bond at all. */
export interface CapexBondRules {
    /** See capexBondPortfolioIds; absent = every portfolio. */
    portfolioIds?: Set<string>;
    /** Only for a capex due within this many years; absent = any date. */
    horizonYears?: number;
    /** Today, for the horizon. */
    now?: Date;
}

export const capexBondMatch = (
    goal: YnabGoal,
    allocations: YnabGoalAllocation[],
    assetDefs: AssetDefinition[],
    virtualBonds: VirtualBond[],
    /**
     * The capex' row of the maturity ladder. An allocation to a portfolio as a
     * whole is then matched by what that portfolio really holds: bonds maturing
     * in time and cash pay it, only what would have to be sold (or is not
     * ready in time) still needs a bond.
     */
    ladder?: GoalLadder,
    rules: CapexBondRules = {},
): CapexBondMatch => {
    const defByTicker = new Map(assetDefs.map(d => [d.ticker.toUpperCase(), d]));
    const date = goal.targetDate?.slice(0, 10);
    const bonds: CapexBond[] = [];
    let generic = 0;
    let pinned = 0;
    let elsewhere = 0;
    const lateBondPortfolios: string[] = [];
    const forBonds = (portfolioId: string) => !rules.portfolioIds || rules.portfolioIds.has(portfolioId);
    allocations.filter(a => a.ynabGoalId === goal.id && a.amount > 0).forEach(a => {
        const ticker = a.ticker;
        if (ticker && isVirtualBondTicker(ticker)) {
            const vb = virtualBonds.find(b => b.id === getVirtualBondId(ticker));
            const maturityDate = vb?.targetMaturityDate;
            const late = !!(date && maturityDate && maturityDate > date);
            if (late) lateBondPortfolios.push(a.portfolioId);
            bonds.push({ label: vb?.label ?? 'Virtual bond', amount: a.amount, maturityDate, planned: !vb?.resolvedIsin, late });
            return;
        }
        const def = ticker ? defByTicker.get(ticker.toUpperCase()) : undefined;
        if (ticker && def?.assetClass === 'Bond' && def.source !== 'ETF' && ISIN_RE.test(ticker.toUpperCase())) {
            const label = def.label || ticker;
            const maturityDate = def.maturityDate ?? maturityFromLabel(label);
            const late = !!(date && maturityDate && maturityDate > date);
            if (late) lateBondPortfolios.push(a.portfolioId);
            bonds.push({ label, amount: a.amount, maturityDate, planned: false, late });
            return;
        }
        if (ticker && !isGroupKey(ticker)) pinned += a.amount;
        else if (!forBonds(a.portfolioId)) elsewhere += a.amount;
        else generic += a.amount;
    });
    const need = Math.max(0, (goal.targetAmount ?? 0) - (goal.cashCoverage || 0));
    // A bond maturing too late does not cover the capex.
    const onTime = bonds.filter(b => !b.late).reduce((s, b) => s + b.amount, 0);
    const uncovered = Math.max(0, need - onTime);
    const late = bonds.filter(b => b.late).reduce((s, b) => s + b.amount, 0);
    let toMatch = Math.min(Math.max(0, uncovered - elsewhere), generic + late);
    let readyInTime = 0;
    if (ladder) {
        const sum = (parts: { amount: number }[]) => parts.reduce((s, p) => s + p.amount, 0);
        readyInTime = sum(ladder.fromMaturity) + sum(ladder.fromCash);
        // Allocated but not payable in time from maturities or cash: sold from
        // liquid assets, or missing. The unallocated part waits, as before.
        // A late bond keeps its portfolio in, wherever it is.
        const counts = (portfolioId: string) => forBonds(portfolioId) || lateBondPortfolios.includes(portfolioId);
        const notReady = sum(ladder.fromSelling.filter(p => counts(p.portfolioId)))
            + Object.entries(ladder.missingByPortfolio).reduce((s, [id, v]) => s + (counts(id) ? v : 0), 0);
        toMatch = Math.min(toMatch, notReady);
    }
    if (rules.horizonYears !== undefined && !withinHorizon(date, rules.now ?? new Date(), rules.horizonYears)) toMatch = 0;
    toMatch = round(toMatch);
    return { bonds, generic: round(generic), pinned: round(pinned), elsewhere: round(elsewhere), toMatch, uncovered: round(uncovered), readyInTime: round(readyInTime), needsSearch: !goal.archived && !!date && toMatch > 0.5 };
};
