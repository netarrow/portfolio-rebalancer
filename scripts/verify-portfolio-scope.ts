// Known-answer checks for the Stats portfolio chips: what is left of the
// transactions and of the brokers' cash once some portfolios are switched off.
// Run with: npx esbuild scripts/verify-portfolio-scope.ts --bundle --format=esm | node --input-type=module
import type { Broker, Portfolio, Transaction } from '../src/types';
import { applyPortfolioScope, portfoliosInTreeOrder, UNASSIGNED_PORTFOLIO_ID as FREE } from '../src/utils/portfolioScope';

const assertEq = (label: string, actual: unknown, expected: unknown) => {
    const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
    if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
    console.log(`ok ${label} = ${a}`);
};

const portfolios = [
    { id: 'solo', name: 'Solo', order: 1 },
    { id: 'kid', name: 'Kid', order: 0, parentId: 'core' },
    { id: 'core', name: 'Core', order: 2 },
] as Portfolio[];
const tx = (id: string, portfolioId?: string) => ({ id, portfolioId }) as Transaction;
const transactions = [tx('t1', 'solo'), tx('t2', 'kid'), tx('t3', 'core'), tx('t4'), tx('t5', 'deleted')];
const brokers = [
    { id: 'normal', name: 'n', currentLiquidity: 1000, liquidityAllocations: { solo: 300, core: 200 } },
    { id: 'over', name: 'o', currentLiquidity: 100, liquidityAllocations: { solo: 80, core: 50 } },
    { id: 'overdrawn', name: 'd', currentLiquidity: -40 },
    { id: 'stale', name: 's', currentLiquidity: 500, liquidityAllocations: { deleted: 100, solo: 50 } },
] as Broker[];
const input = { portfolios, transactions, brokers };
const run = (excluded: string[]) => {
    const r = applyPortfolioScope(input, excluded);
    return { tx: r.transactions.map(t => t.id), cash: r.brokers.map(b => b.currentLiquidity), r };
};

assertEq('chips: parent before child', portfoliosInTreeOrder(portfolios).map(x => [x.portfolio.id, x.isChild]),
    [['solo', false], ['core', false], ['kid', true]]);
assertEq('nothing excluded is a no-op', applyPortfolioScope(input, []) === input, true);
assertEq('a deleted portfolio id is a no-op', applyPortfolioScope(input, ['deleted']) === input, true);

const noSolo = run(['solo']);
assertEq('without solo: transactions', noSolo.tx, ['t2', 't3', 't4', 't5']);
assertEq('without solo: cash', noSolo.cash, [700, 50, -40, 450]);
assertEq('without solo: earmarks', noSolo.r.brokers[0].liquidityAllocations, { core: 200 });

const onlySolo = run(['core', 'kid', FREE]);
assertEq('only solo: transactions', onlySolo.tx, ['t1']);
assertEq('only solo: cash', onlySolo.cash, [300, 80, 0, 50]);
assertEq('only solo: portfolios', onlySolo.r.portfolios.map(p => p.id), ['solo']);

const onlyFree = run(['solo', 'core', 'kid']);
assertEq('only unassigned: transactions', onlyFree.tx, ['t4', 't5']);
assertEq('only unassigned: cash', onlyFree.cash, [500, 0, -40, 450]);

const none = run(['solo', 'core', 'kid', FREE]);
assertEq('none: transactions', none.tx, []);
assertEq('none: cash', none.cash, [0, 0, 0, 0]);
assertEq('inputs are not mutated', brokers[0].currentLiquidity, 1000);
