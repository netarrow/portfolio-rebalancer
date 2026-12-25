// Known-answer and property checks for goal allocations on a parent/child group.
// Invented data only: no real tickers, goals or amounts.
// Run with: npx esbuild scripts/verify-group-goal-allocations.ts --bundle --platform=node --format=esm | node --input-type=module
import type { Portfolio, YnabGoal, YnabGoalAllocation } from '../src/types';
import { allocationPortfolioIds, groupHoldings, splitGroupAllocations, type GroupHolding } from '../src/utils/groupGoalAllocations';
import { buildMaturityLadder } from '../src/utils/maturityLadder';
import { buildPlannedForecastExpenses } from '../src/utils/plannedForecastExpenses';
import { payGoal, undoPayment } from '../src/utils/paidGoals';

let checks = 0;
const eq = (label: string, actual: unknown, expected: unknown) => {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
    checks++;
    console.log(`ok ${label}`);
};

const NOW = new Date(2030, 0, 15);
const portfolio = (id: string, over: Partial<Portfolio> = {}) => ({ id, name: id, order: 0, allocations: {}, ...over }) as Portfolio;
const portfolios = [portfolio('core', { goalId: 'G' }), portfolio('safe', { parentId: 'core', goalId: 'S' }), portfolio('alone')];
const goal = (id: string, targetDate?: string, over: Partial<YnabGoal> = {}) =>
    ({ id, ynabBudgetId: 'b', name: id, targetAmount: 10000, targetDate, cashCoverage: 0, targetSource: 'manual-override', lastSyncedAt: '', ...over }) as YnabGoal;
const alloc = (id: string, ynabGoalId: string, amount: number, over: Partial<YnabGoalAllocation> = {}): YnabGoalAllocation =>
    ({ id, ynabGoalId, amount, portfolioId: 'core', group: true, createdAt: '', updatedAt: '', ...over });
const HELD: Record<string, GroupHolding[]> = {
    core: [{ key: 'WORLD', value: 60000, kind: 'rest' }],
    safe: [{ key: 'B31', value: 8000, kind: 'bond', maturityDate: '2031-01-01' }, { key: 'B40', value: 12000, kind: 'bond', maturityDate: '2040-01-01' }],
};
const split = (allocations: YnabGoalAllocation[], goals: YnabGoal[], held = HELD) =>
    splitGroupAllocations({ allocations, goals, portfolios, holdingsOf: id => held[id] ?? [], horizonYears: 7, now: NOW });
const parts = (list: YnabGoalAllocation[], from: string) => list.filter(a => a.groupAllocationId === from).map(a => [a.portfolioId, a.amount]);

// ── Who gets what ──
{
    const single = [alloc('s', 'near', 100, { group: undefined })];
    eq('nothing on a group: same list', split(single, [goal('near', '2032-01-01')]) === single, true);
    const near = split([alloc('a', 'near', 10000)], [goal('near', '2032-01-01')]);
    eq('near goal: the bonds of the child', near.map(a => [a.id, a.portfolioId, a.amount, a.group, a.groupAllocationId]), [['a@safe', 'safe', 10000, undefined, 'a']]);
    eq('near goal: growth only for what is left', parts(split([alloc('a', 'near', 25000)], [goal('near', '2032-01-01')]), 'a'), [['core', 5000], ['safe', 20000]]);
    eq('far goal: pro rata', parts(split([alloc('a', 'far', 8000)], [goal('far', '2045-01-01')]), 'a'), [['core', 6000], ['safe', 2000]]);
    eq('no date: pro rata', parts(split([alloc('a', 'some', 8000)], [goal('some')]), 'a'), [['core', 6000], ['safe', 2000]]);
    const two = split([alloc('l', 'later', 10000), alloc('n', 'near', 15000)], [goal('near', '2032-01-01'), goal('later', '2034-01-01')]);
    eq('nearest first, whatever the order', [parts(two, 'n'), parts(two, 'l')], [[['safe', 15000]], [['core', 5000], ['safe', 5000]]]);
    const direct = split([alloc('a', 'near', 10000), alloc('d', 'other', 15000, { group: undefined, portfolioId: 'safe' })], [goal('near', '2032-01-01'), goal('other', '2036-01-01')]);
    eq('a member allocation comes first', parts(direct, 'a'), [['core', 5000], ['safe', 5000]]);
    const closed = split([alloc('a', 'near', 10000), alloc('d', 'old', 20000, { group: undefined, portfolioId: 'safe' })], [goal('near', '2032-01-01'), goal('old', '2029-01-01', { archived: true })]);
    eq('a closed goal takes nothing', parts(closed, 'a'), [['safe', 10000]]);
}

// ── Always the whole amount ──
{
    const sum = (list: YnabGoalAllocation[]) => Math.round(list.reduce((s, a) => s + a.amount, 0) * 100) / 100;
    eq('more than the group holds', sum(split([alloc('a', 'near', 100000)], [goal('near', '2032-01-01')])), 100000);
    eq('empty group: on the parent', parts(split([alloc('a', 'near', 500)], [goal('near', '2032-01-01')], {}), 'a'), [['core', 500]]);
    eq('cents', sum(split([alloc('a', 'far', 1000.01), alloc('b', 'far', 333.33)], [goal('far', '2045-01-01')])), 1333.34);
    const lone = splitGroupAllocations({ allocations: [alloc('a', 'near', 500)], goals: [goal('near', '2032-01-01')], portfolios: [portfolios[0]], holdingsOf: id => HELD[id], horizonYears: 7, now: NOW });
    eq('children gone: the parent', parts(lone, 'a'), [['core', 500]]);
}

// ── Members, holdings ──
{
    eq('members', [allocationPortfolioIds({ portfolioId: 'core', group: true }, portfolios), allocationPortfolioIds({ portfolioId: 'core' }, portfolios)], [['core', 'safe'], ['core']]);
    const held = groupHoldings(portfolio('safe', { liquidity: 50 }), {
        transactions: [{ id: 't', ticker: 'BND', amount: 10, price: 100, date: '2029-01-01', direction: 'Buy', portfolioId: 'safe' }],
        assetSettings: [{ ticker: 'BND', source: 'MOT', assetClass: 'Bond', maturityDate: '2031-01-01' }],
        marketData: { BND: { price: 100, lastUpdated: '' } }, virtualBonds: [],
        brokers: [{ id: 'k', name: 'k', liquidityAllocations: { safe: 200 } }],
    });
    eq('holdings', held.map(h => [h.key, h.value, h.kind, h.maturityDate]), [['BND', 1000, 'bond', '2031-01-01'], ['_LIQ_', 250, 'cash', undefined]]);
}

// ── Downstream ──
{
    const goals = [goal('near', '2032-01-01', { targetAmount: 8000 })];
    const stored = [alloc('a', 'near', 8000)];
    const ladder = buildMaturityLadder({
        portfolios: [
            { id: 'core', name: 'core', holdings: [{ key: 'WORLD', label: 'World', value: 60000, kind: 'liquid' }] },
            { id: 'safe', name: 'safe', holdings: [{ key: 'B31', label: 'B31', value: 8000, kind: 'bond', maturityDate: '2031-01-01' }, { key: 'B40', label: 'B40', value: 12000, kind: 'bond', maturityDate: '2040-01-01' }] },
        ], goals, allocations: split(stored, goals),
    });
    eq('the bond maturing in time pays: nothing to sell', ladder.goals.get('near')!.status, 'covered');
    eq('Forecast: the goals of every member', buildPlannedForecastExpenses(goals, stored, portfolios)[0].allowedGoalIds, ['G', 'S']);
    eq('paid and undone: still on the group', undoPayment(payGoal(goals[0], stored, '2031-12-01')).allocations, stored);
}
console.log(`\n${checks} checks passed`);
