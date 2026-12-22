import type { Broker, Portfolio, Transaction } from '../types';
import { buildPortfolioTree } from './portfolioGroups';

/**
 * The Stats page's portfolio filter: which portfolios are counted, and what
 * that leaves of the transactions and of the brokers' cash.
 *
 * Exclusions are stored rather than inclusions, so a portfolio created later is
 * counted by default instead of silently missing from the totals.
 */

/**
 * Chip id for whatever belongs to no portfolio: broker cash that isn't
 * earmarked, and transactions with no (or a deleted) portfolio.
 */
export const UNASSIGNED_PORTFOLIO_ID = '__unassigned__';

/** Portfolios in the order the chips list them: each parent before its children. */
export function portfoliosInTreeOrder(portfolios: Portfolio[]): { portfolio: Portfolio; isChild: boolean }[] {
    const { groups, standalones } = buildPortfolioTree(portfolios);
    return [
        ...groups.map(g => ({
            order: g.parent.order,
            rows: g.members.map(m => ({ portfolio: m, isChild: m.id !== g.parent.id })),
        })),
        ...standalones.map(p => ({ order: p.order, rows: [{ portfolio: p, isChild: false }] })),
    ]
        .sort((a, b) => a.order - b.order)
        .flatMap(entry => entry.rows);
}

export interface PortfolioScopeInput {
    portfolios: Portfolio[];
    transactions: Transaction[];
    brokers: Broker[];
}

/**
 * Narrow everything to the portfolios not in `excludedIds`. The result can be
 * fed to the same calculations as the unfiltered data.
 *
 * A broker keeps the cash earmarked to the portfolios still counted, plus its
 * free cash while the unassigned bucket is counted. Earmarks adding up to more
 * than the broker holds never count for more than the cash really there.
 *
 * With nothing excluded the inputs come back untouched (same references).
 */
export function applyPortfolioScope(input: PortfolioScopeInput, excludedIds: string[]): PortfolioScopeInput {
    const { portfolios, transactions, brokers } = input;
    const known = new Set(portfolios.map(p => p.id));
    // Ids of portfolios deleted since are ignored.
    const excluded = new Set(excludedIds.filter(id => known.has(id) || id === UNASSIGNED_PORTFOLIO_ID));
    if (excluded.size === 0) return input;

    const bucketOf = (portfolioId?: string) =>
        portfolioId && known.has(portfolioId) ? portfolioId : UNASSIGNED_PORTFOLIO_ID;
    const isCounted = (portfolioId?: string) => !excluded.has(bucketOf(portfolioId));

    return {
        portfolios: portfolios.filter(p => !excluded.has(p.id)),
        transactions: transactions.filter(t => isCounted(t.portfolioId)),
        brokers: brokers.map(broker => {
            const cash = broker.currentLiquidity || 0;
            const available = Math.max(0, cash);
            const earmarks = Object.entries(broker.liquidityAllocations || {});
            const sum = (rows: [string, number][]) => rows.reduce((s, [, v]) => s + (v || 0), 0);

            const counted = earmarks.filter(([id]) => isCounted(id));
            const earmarked = sum(earmarks.filter(([id]) => known.has(id)));
            const countedEarmarked = sum(counted.filter(([id]) => known.has(id)));
            const free = cash - Math.min(available, earmarked);

            return {
                ...broker,
                currentLiquidity: Math.min(available, countedEarmarked)
                    + (excluded.has(UNASSIGNED_PORTFOLIO_ID) ? 0 : free),
                liquidityAllocations: Object.fromEntries(counted),
            };
        }),
    };
}
