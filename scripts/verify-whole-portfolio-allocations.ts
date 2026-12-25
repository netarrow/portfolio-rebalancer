// Known-answer checks for a goal that takes a whole portfolio (or group) with no amount.
// Invented data only: no real tickers, goals or amounts.
// Run with: npx esbuild scripts/verify-whole-portfolio-allocations.ts --bundle --platform=node --format=esm | node --input-type=module
import type { Portfolio, YnabGoal, YnabGoalAllocation } from '../src/types';
import { splitGroupAllocations, wholeTakenBy, withWholeAmounts, type GroupHolding } from '../src/utils/groupGoalAllocations';
import { buildMaturityLadder } from '../src/utils/maturityLadder';
import { buildExpensePlanningTargets, capexRouting } from '../src/utils/expensePlanningTargets';
import { payGoal, undoPayment } from '../src/utils/paidGoals';
import { buildTrackingPlan } from '../src/utils/ynabTrackingPlan';

let checks = 0;
const eq = (label: string, actual: unknown, expected: unknown) => {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
    checks++;
    console.log(`ok ${label}`);
};

const portfolio = (id: string, over: Partial<Portfolio> = {}) => ({ id, name: id, order: 0, allocations: {}, ...over }) as Portfolio;
const portfolios = [portfolio('core'), portfolio('safe', { parentId: 'core' }), portfolio('alone')];
const goal = (id: string, targetDate?: string, over: Partial<YnabGoal> = {}) =>
    ({ id, ynabBudgetId: 'b', name: id, targetAmount: 10000, targetDate, cashCoverage: 0, targetSource: 'manual-override', lastSyncedAt: '', ...over }) as YnabGoal;
const alloc = (id: string, ynabGoalId: string, portfolioId: string, over: Partial<YnabGoalAllocation> = {}): YnabGoalAllocation =>
    ({ id, ynabGoalId, portfolioId, amount: 0, createdAt: '', updatedAt: '', ...over });
const whole = (id: string, goalId: string, portfolioId: string, over: Partial<YnabGoalAllocation> = {}) => alloc(id, goalId, portfolioId, { whole: true, ...over });
const HELD: Record<string, GroupHolding[]> = {
    core: [{ key: 'WORLD', value: 60000, kind: 'rest' }],
    safe: [{ key: 'B31', value: 20000, kind: 'bond', maturityDate: '2031-01-01' }],
    alone: [{ key: 'FUND', value: 7000.456, kind: 'rest' }, { key: '_LIQ_', value: 500, kind: 'cash' }],
};
const goals = [goal('car', '2032-01-01'), goal('trip', '2034-01-01'), goal('old', '2029-01-01', { archived: true })];
const split = (allocations: YnabGoalAllocation[], held = HELD) =>
    splitGroupAllocations({ allocations, goals, portfolios, holdingsOf: id => held[id] ?? [], horizonYears: 7, now: new Date(2030, 0, 15) });
const read = (list: YnabGoalAllocation[]) => list.map(a => [a.id, a.portfolioId, a.amount]);

// ── What it is worth ──
eq('all of it, to the cent, never above', read(split([whole('w', 'car', 'alone')])), [['w', 'alone', 7500.45]]);
eq('it follows the market', read(split([whole('w', 'car', 'alone')], { alone: [{ key: 'FUND', value: 9000, kind: 'rest' }] })), [['w', 'alone', 9000]]);
eq('an empty portfolio is worth nothing', read(split([whole('w', 'car', 'alone')], {})), [['w', 'alone', 0]]);
eq('less what others have there in €', read(split([whole('w', 'car', 'alone'), alloc('t', 'trip', 'alone', { amount: 2000 })])), [['w', 'alone', 5500.45], ['t', 'alone', 2000]]);
eq('a closed goal takes nothing', read(split([whole('o', 'old', 'alone'), whole('w', 'car', 'alone')])), [['o', 'alone', 0], ['w', 'alone', 7500.45]]);
eq('never twice', read(split([whole('b', 'trip', 'alone'), whole('a', 'car', 'alone')])), [['b', 'alone', 0], ['a', 'alone', 7500.45]]);
{
    const stored = [whole('w', 'car', 'core', { group: true }), alloc('t', 'trip', 'safe', { amount: 5000 })];
    const parts = split(stored);
    eq('a whole group: every member, less its own €', read(parts), [['w@core', 'core', 60000], ['w@safe', 'safe', 15000], ['t', 'safe', 5000]]);
    eq('as stored, at its value', withWholeAmounts(stored, parts).map(a => [a.id, a.amount, !!a.group]), [['w', 75000, true], ['t', 5000, false]]);
    eq('a group amount leaves a whole member alone', read(split([alloc('g', 'trip', 'core', { group: true, amount: 5000 }), whole('w', 'car', 'safe')])), [['g@core', 'core', 5000], ['w', 'safe', 20000]]);
}

// ── One goal only ──
{
    const taken = [whole('w', 'car', 'core', { group: true }), whole('o', 'old', 'alone')];
    eq('a member of a taken group', wholeTakenBy({ portfolioId: 'safe' }, taken, goals, portfolios)?.id, 'car');
    eq('not by itself, not by a closed goal', [wholeTakenBy({ portfolioId: 'safe' }, taken, goals, portfolios, 'w')?.id, wholeTakenBy({ portfolioId: 'alone' }, taken, goals, portfolios)?.id], [undefined, undefined]);
    const stored = [whole('w', 'car', 'alone')];
    eq('paid and undone: still the whole', undoPayment(payGoal(goals[0], stored, '2031-12-01')).allocations, stored);
}

// ── A portfolio worth more than the goal: only what it needs is sold ──
{
    const own = split([whole('w', 'car', 'core', { group: true })]);
    const ladder = buildMaturityLadder({
        portfolios: [
            { id: 'core', name: 'core', holdings: [{ key: 'WORLD', label: 'World', value: 60000, kind: 'liquid' }] },
            { id: 'safe', name: 'safe', holdings: [{ key: 'B31', label: 'B31', value: 20000, kind: 'bond', maturityDate: '2031-01-01' }] },
        ], goals, allocations: own,
    });
    const car = ladder.goals.get('car')!;
    eq('paid by the bond in time, nothing sold', [car.fromMaturity.map(p => p.amount), car.fromSelling, car.missing, car.status], [[10000], [], 0, 'covered']);
    const input = { goals, allocations: own, horizonMonths: 6, today: '2031-10-01', ladder: ladder.goals };
    eq('due soon: 10k back to cash', capexRouting(input).liquidity.map(i => [i.goalId, i.divest]), [['car', 10000]]);
    const targets = buildExpensePlanningTargets({ ...input, emergency: null, emergencyPortfolioIds: [], heldByPortfolio: { core: 60000, safe: 20000 } });
    eq('…and the rest stays where it is', [targets.get('core')?.total, targets.get('safe')?.total], [60000, 10000]);

    const small = split([whole('w', 'car', 'alone')]);
    const short = buildMaturityLadder({ portfolios: [{ id: 'alone', name: 'alone', holdings: [{ key: 'FUND', label: 'Fund', value: 7500.45, kind: 'liquid' }] }], goals, allocations: small });
    eq('worth less than the goal: the gap is missing', short.goals.get('car')!.missing, 2499.55);
}

// ── YNAB accounts: the goal owns what others leave of each holding ──
{
    const buy = (id: string, ticker: string, amount: number) => ({ id, ticker, amount, price: 1, date: '2029-01-01', direction: 'Buy' as const, portfolioId: 'alone', brokerId: 'k' });
    const plan = buildTrackingPlan({
        portfolios, goals, virtualBonds: [], brokers: [{ id: 'k', name: 'k', liquidityAllocations: { alone: 500 } }],
        transactions: [buy('1', 'AAA', 6000), buy('2', 'BBB', 3000)],
        assetSettings: [{ ticker: 'AAA', source: 'ETF', assetClass: 'Stock' }, { ticker: 'BBB', source: 'ETF', assetClass: 'Stock' }],
        marketData: { AAA: { price: 1, lastUpdated: '' }, BBB: { price: 1, lastUpdated: '' } },
        // 9,500 with the cash: the securities alone are 9,000.
        allocations: [whole('w', 'car', 'alone', { amount: 7500 }), alloc('t', 'trip', 'alone', { amount: 2000, ticker: 'AAA' })],
        liquidityMappings: {}, config: { brokerSources: {}, destinationAccounts: {} }, accounts: [], budgetId: 'b',
    });
    eq('no holding claimed twice', plan.warnings.filter(w => w.kind === 'over-allocated' || w.kind === 'unbacked-allocation'), []);
}
console.log(`\n${checks} checks passed`);
