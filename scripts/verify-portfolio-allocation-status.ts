// Known-answer checks for the Home's allocation card: drift, buy only with the
// cash there is, buy only to target, full rebalance. Invented data only.
// Run with: npx esbuild scripts/verify-portfolio-allocation-status.ts --bundle --format=esm --platform=node | node --input-type=module
import { analyseAmountPortfolio, analysePercentPortfolio, ordersValue } from '../src/utils/portfolioAllocationStatus';
import { detectRebalance } from '../src/utils/operationsQueue';
import type { AssetDefinition, Broker, Portfolio, Transaction } from '../src/types';

const check = (label: string, actual: unknown, expected: unknown) => {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
    console.log(`ok ${label} = ${a}`);
};
const tx = (ticker: string, amount: number): Transaction =>
    ({ id: `${ticker}-${amount}`, ticker, amount, price: 10, date: '2030-01-02', direction: 'Buy', portfolioId: 'pf', brokerId: 'b1' } as Transaction);
const px = { price: 10, lastUpdated: '2030-03-01T00:00:00Z' };
const marketData = { AAA: px, BBB: px, CCC: px, ZZZ: px };
const brief = (orders: Transaction[]) => orders.map(o => [o.direction, o.ticker, o.amount]);
const run = (portfolio: Partial<Portfolio>, transactions: Transaction[], brokers: Broker[] = [], assetSettings: AssetDefinition[] = []) =>
    analysePercentPortfolio({ portfolio: { id: 'pf', name: 'Core', order: 0, ...portfolio }, transactions, assetSettings, marketData, brokers });

// 600/400 against 50/50: 10 points off.
const a = run({ allocations: { AAA: 50, BBB: 50 } }, [tx('AAA', 60), tx('BBB', 40)])!;
check('drift', [Math.round(a.drift), a.total], [10, 1000]);
check('no cash: no cash orders', a.cashOrders.length, 0);
check('buy only to target: only the light one, up to the heavy one', brief(a.buyOrders), [['Buy', 'BBB', 20]]);
check('full: sell the heavy, buy the light', brief(a.fullOrders), [['Sell', 'AAA', 10], ['Buy', 'BBB', 10]]);

// Cash of the portfolio: capped to the broker's, and part of what gets on target.
const broker = { id: 'b1', name: 'Broker', currentLiquidity: 100, liquidityAllocations: { pf: 200 } } as unknown as Broker;
const c = run({ allocations: { AAA: 50, BBB: 50 }, liquidity: 200 }, [tx('AAA', 60), tx('BBB', 40)], [broker])!;
check('cash capped to the broker', [c.deployable, ordersValue(c.cashOrders)], [100, 100]);
check('buy only to target does not add the cash twice', ordersValue(c.buyOrders), 200);
const even = run({ allocations: { AAA: 50, BBB: 50 }, liquidity: 100 }, [tx('AAA', 50), tx('BBB', 50)], [broker])!;
check('invested part even: the cash is what is left to buy', brief(even.buyOrders), [['Buy', 'AAA', 5], ['Buy', 'BBB', 5]]);

// A holding with no target: buy only leaves it, full sells it.
const z = run({ allocations: { AAA: 50, BBB: 50 } }, [tx('AAA', 50), tx('BBB', 30), tx('ZZZ', 10)])!;
check('untargeted listed', z.untargeted, ['ZZZ']);
check('untargeted: not in the buy only size', brief(z.buyOrders), [['Buy', 'BBB', 20]]);
check('untargeted: full sells it', brief(z.fullOrders).some(o => o[0] === 'Sell' && o[1] === 'ZZZ' && o[2] === 10), true);

// No price, and a group whose rules stop buying: named, never ordered.
check('no price', run({ allocations: { AAA: 50, NOPX: 50 } }, [tx('AAA', 50)])!.unbuyable, ['NOPX']);
const g = run({
    allocations: { AAA: 50, _GRP_w: 50 },
    allocationGroups: [{ id: '_GRP_w', label: 'World', members: ['BBB', 'CCC'], memberRules: { BBB: { noBuy: true }, CCC: { noBuy: true } } }],
} as Partial<Portfolio>, [tx('AAA', 60), tx('BBB', 40)])!;
check('frozen group', [g.unbuyable, g.buyOrders.length], [['World'], 0]);
const g2 = run({
    allocations: { AAA: 50, _GRP_w: 50 },
    allocationGroups: [{ id: '_GRP_w', label: 'World', members: ['BBB', 'CCC'], memberRules: { BBB: { noBuy: true } } }],
} as Partial<Portfolio>, [tx('AAA', 60), tx('BBB', 40)], [], [{ ticker: 'CCC' } as AssetDefinition])!;
check('group buys through its allowed member', brief(g2.buyOrders), [['Buy', 'CCC', 20]]);

check('no targets', run({ allocations: {} }, [tx('AAA', 50)]), null);
check('empty portfolio', run({ allocations: { AAA: 100 } }, []), null);

// Same orders as the Operations to-do.
const pf = { id: 'pf', name: 'Core', order: 0, allocations: { AAA: 50, BBB: 50 } } as Portfolio;
const todo = detectRebalance({ portfolios: [pf], transactions: [tx('AAA', 60), tx('BBB', 40)], assetSettings: [], marketData, brokers: [] });
check('same full orders as Operations', brief(todo[0].orders!), brief(a.fullOrders));

// € targets: 500 of 800 held, cash for one more hundred.
const am = analyseAmountPortfolio({
    portfolio: { ...pf, targetMode: 'amount', amountTargets: { AAA: 500, BBB: 300 }, liquidity: 100 }, transactions: [tx('AAA', 50)],
    assetSettings: [], marketData, brokers: [broker], goals: [], allocations: [], virtualBonds: [], date: '2030-03-01',
})!;
check('amount: funded', am.funded, 62.5);
check('amount: cash now', brief(am.cashOrders), [['Buy', 'BBB', 10]]);
check('amount: to target', brief(am.buyOrders), [['Buy', 'BBB', 30]]);
console.log('all portfolio allocation status checks passed');
