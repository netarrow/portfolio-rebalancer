// Known-answer checks for Execute → Operations: each detector raises its to-do
// only while the condition holds, and snoozed keys stay hidden until their date.
// Run with: npx esbuild scripts/verify-operations-queue.ts --bundle --format=esm --platform=node | node --input-type=module
import {
    addOperationRecord, buildCashInvestOrders, detectBondMaturities, crossBrokerCash, detectBrokerCash, detectSinkingFunds, detectCapexMatching, detectFreeBrokerCash, detectFreeBuyPromos,
    detectGoalFlows, detectGroupRatio, investableCash, detectPriceHistory, detectRelocationQueue, detectLiquidity, detectPac, detectPrices, detectRebalance, detectSyncs, detectVirtualBonds,
    normalizeOperations, visibleTodos, type OperationTodo,
} from '../src/utils/operationsQueue';
import type { CashPlan } from '../src/utils/cashPlan';
import type { AssetDefinition, Broker, Goal, OperationRecord, PacPlan, Portfolio, Transaction, YnabGoal, YnabGoalAllocation } from '../src/types';

const check = (label: string, actual: unknown, expected: unknown) => {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
    console.log(`ok ${label} = ${a}`);
};

const now = new Date('2030-03-15T10:00:00Z');
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();

// Prices
const md = { AAA: { price: 10, lastUpdated: hoursAgo(2) }, BBB: { price: 20, lastUpdated: hoursAgo(30) } };
check('prices: one stale', detectPrices({ tickers: ['AAA', 'BBB'], marketData: md, now }).map(t => t.detail), ['1 of 2 tickers older than a day: BBB']);
check('prices: missing price counts', detectPrices({ tickers: ['CCC'], marketData: md, now }).length, 1);
check('prices: fresh', detectPrices({ tickers: ['AAA'], marketData: md, now }).length, 0);

// Liquidity: YNAB-mapped broker, last update from the records
const broker = { id: 'b1', name: 'Broker One', currentLiquidity: 1000 } as Broker;
const rec = (kind: OperationRecord['kind'], at: string, status: OperationRecord['status'] = 'done', key: string = kind, until?: string): OperationRecord =>
    ({ id: `${key}-${at}`, key, kind, title: key, status, at, ...(until ? { until } : {}) });
check('liquidity: never updated', detectLiquidity({ brokers: [broker], ynabBrokerIds: new Set(['b1']), records: [], now }).length, 1);
check('liquidity: updated 2 days ago', detectLiquidity({ brokers: [broker], ynabBrokerIds: new Set(['b1']), records: [rec('liquidity', hoursAgo(48))], now }).length, 0);
check('liquidity: not mapped, no plan', detectLiquidity({ brokers: [broker], ynabBrokerIds: new Set(), records: [], now }).length, 0);

// PAC
const plan = { id: 'p1', name: 'Monthly ETF', ticker: 'AAA', portfolioId: 'pf', brokerId: 'b1', mode: 'amount', amount: 100, frequency: 'monthly', startDate: '2030-01-10', costMode: 'none', costsIncluded: false, rounding: 'floor', active: true, createdAt: '' } as unknown as PacPlan;
const pac = detectPac({ plans: [plan], executions: [{ planId: 'p1', dueDate: '2030-01-10', transactionId: 't' }], now });
check('pac: due dates not actioned', pac.map(t => [t.key, t.urgency]), [['pac:p1:2030-02-10', 'overdue'], ['pac:p1:2030-03-10', 'overdue']]);
check('pac: nothing before the plan was created', detectPac({ plans: [{ ...plan, createdAt: '2030-03-01T09:00:00Z' }], executions: [], now }).map(t => t.dueDate), ['2030-03-10']);
check('pac: titled by the plan name', pac[0].title, 'PAC instalment: Monthly ETF');
check('pac: paused plan', detectPac({ plans: [{ ...plan, active: false }], executions: [], now }).length, 0);

// Rebalance: 80/20 target held 50/50 → drift 30 points
const pf: Portfolio = { id: 'pf', name: 'Core', allocations: { AAA: 80, BBB: 20 } } as Portfolio;
const tx = (ticker: string, amount: number, price: number): Transaction =>
    ({ id: `${ticker}-${amount}`, ticker, amount, price, date: '2030-01-02', direction: 'Buy', portfolioId: 'pf', brokerId: 'b1' } as Transaction);
const prices = { AAA: { price: 10, lastUpdated: hoursAgo(1) }, BBB: { price: 10, lastUpdated: hoursAgo(1) } };
const reb = detectRebalance({ portfolios: [pf], transactions: [tx('AAA', 50, 10), tx('BBB', 50, 10)], assetSettings: [], marketData: prices, brokers: [] });
check('rebalance: drifted', reb.map(t => [t.key, t.orders?.map(o => [o.direction, o.ticker, o.amount])]), [['rebalance:pf:full', [['Buy', 'AAA', 30], ['Sell', 'BBB', 30]]]]);
const onTarget = detectRebalance({ portfolios: [pf], transactions: [tx('AAA', 79, 10), tx('BBB', 21, 10)], assetSettings: [], marketData: prices, brokers: [] });
check('rebalance: within the threshold', onTarget.length, 0);
check('rebalance: amount mode left out', detectRebalance({ portfolios: [{ ...pf, targetMode: 'amount' }], transactions: [tx('AAA', 50, 10)], assetSettings: [], marketData: prices, brokers: [] }).length, 0);

// Buy only: never more than the cash the broker really holds for the portfolio
const cashPf: Portfolio = { ...pf, allocations: { AAA: 50, BBB: 50 }, liquidity: 5000, preferredBrokerId: 'b1' } as Portfolio;
const thin = { id: 'b1', name: 'Broker One', currentLiquidity: 600, liquidityAllocations: { pf: 1000, other: 200 } } as unknown as Broker;
const buy = detectRebalance({ portfolios: [cashPf], transactions: [tx('AAA', 50, 10), tx('BBB', 50, 10)], assetSettings: [], marketData: prices, brokers: [thin] })
    .find(t => t.mode === 'BuyOnly');
check('buy only capped to the real cash', [buy?.detail.startsWith('€500 to deploy'), buy?.orders?.reduce((s, o) => s + o.amount * o.price, 0)], [true, 500]);
check('a leftover under €100: no buy only', detectRebalance({ portfolios: [{ ...cashPf, liquidity: 27 }], transactions: [tx('AAA', 50, 10), tx('BBB', 50, 10)], assetSettings: [], marketData: prices, brokers: [thin] }).map(t => t.mode).filter(m => m === 'BuyOnly'), []);
check('no cash at the broker: no buy only', detectRebalance({ portfolios: [cashPf], transactions: [tx('AAA', 50, 10), tx('BBB', 50, 10)], assetSettings: [], marketData: prices, brokers: [{ ...thin, currentLiquidity: 0 }] }).filter(t => t.orders).length, 0);
const unfunded = detectRebalance({ portfolios: [cashPf], transactions: [tx('AAA', 50, 10), tx('BBB', 50, 10)], assetSettings: [], marketData: prices, brokers: [{ ...thin, currentLiquidity: 0 }] });
check('no cash at the broker: the Dashboard\'s buys are shown, not executable', unfunded.map(t => [t.key, t.urgency, t.preview?.map(o => [o.direction, o.ticker, o.amount])]),
    [['rebalance:pf:buyonly-unfunded', 'info', [['Buy', 'AAA', 250], ['Buy', 'BBB', 250]]]]);

// Parent/child ratio: 80/20 configured, held 50/50
{
    const parent = { id: 'pf', name: 'Core', groupSharePercent: 80 } as Portfolio;
    const child = { id: 'kid', name: 'Buffer', parentId: 'pf', groupSharePercent: 20 } as Portfolio;
    const run = (a: number, b: number, queued: Parameters<typeof detectGroupRatio>[0]['queued'] = []) => detectGroupRatio({
        portfolios: [parent, child], transactions: [tx('AAA', a, 10), { ...tx('BBB', b, 10), portfolioId: 'kid' }],
        brokers: [], assetSettings: [], marketData: prices, queued,
    });
    const off = run(50, 50);
    check('group ratio: the move back to it', off.map(t => [t.key, t.urgency, t.requests]), [['group-ratio:pf', 'due', [
        { from: { kind: 'portfolio', portfolioId: 'kid' }, to: { kind: 'portfolio', portfolioId: 'pf' }, netAmount: 300 }]]]);
    check('group ratio: both ways back', off[0].lines?.map(l => l.text), ['Buffer → Core €300', 'or add €1,500 of new cash: Core +€1,500']);
    check('group ratio: a small drift is a notice', run(78, 22).map(t => t.urgency), ['info']);
    check('group ratio: in line', run(80, 20).length, 0);
    check('group ratio: waits for the queue', run(50, 50, off[0].requests).length, 0);
}

// Investable cash: the Dashboard's figure stays whole, whoever takes it
{
    const cash = (brokerId: string, amount: number): OperationTodo => ({ key: `broker-cash:${brokerId}`, kind: 'broker-cash', brokerId, amount, title: '', detail: '', urgency: 'due' });
    const names = ['a', 'b', 'c'].map(id => ({ id, name: id.toUpperCase() } as Broker));
    check('investable: split between plan, other account and free', investableCash({
        found: [cash('a', 4000), cash('b', -500), cash('c', 5000)], crossed: [cash('a', 3000), cash('b', -500)], placed: { a: 2500 }, brokers: names,
    }).map(c => [c.name, c.amount, c.inPlan, c.wired, c.rest]), [['C', 5000, 0, 5000, 0], ['A', 4000, 2500, 1000, 500]]);
}

// Virtual bonds with parked cash
const vb = { id: 'v1', label: 'BTP ~2032', targetMaturityDate: '2032-06-01', universe: 'IT', minMonthsBefore: 1, maxMonthsBefore: 6, createdAt: '' } as const;
const parked = { id: 'pk', ticker: '_VBOND_v1', amount: 2000, price: 1, date: '2030-01-01', direction: 'Buy' } as Transaction;
check('virtual bond: parked', detectVirtualBonds({ virtualBonds: [vb], transactions: [parked] }).map(t => t.key), ['virtual-bond:v1']);
check('virtual bond: resolved', detectVirtualBonds({ virtualBonds: [{ ...vb, resolvedIsin: 'IT0000000001' }], transactions: [parked] }).length, 0);

// Syncs
check('syncs', detectSyncs({ goalsGroupSet: true, lastGoalsSyncAt: hoursAgo(24 * 10), azureEnabled: true, azureLastSync: hoursAgo(24), now }).map(t => t.key), ['capex-sync']);

// Snooze, records
const todos: OperationTodo[] = [
    { key: 'a', kind: 'prices', title: 'a', detail: '', urgency: 'info' },
    { key: 'b', kind: 'pac', title: 'b', detail: '', urgency: 'overdue' },
];
const snoozed = [rec('prices', hoursAgo(1), 'snoozed', 'a', new Date(now.getTime() + 86_400_000).toISOString())];
check('snoozed hidden, overdue first', visibleTodos(todos, snoozed, now).map(t => t.key), ['b']);
check('snooze expired', visibleTodos(todos, [rec('prices', hoursAgo(50), 'snoozed', 'a', hoursAgo(1))], now).map(t => t.key), ['b', 'a']);
const replaced = addOperationRecord(snoozed, rec('prices', hoursAgo(0), 'snoozed', 'a', hoursAgo(0)));
check('a new snooze replaces the old one', replaced.length, 1);
check('done records accumulate', addOperationRecord(addOperationRecord([], rec('prices', hoursAgo(2))), rec('prices', hoursAgo(1))).length, 2);
check('normalize drops malformed', normalizeOperations([rec('prices', hoursAgo(1)), { id: 'x' }, null]).length, 1);


// Interest: a remunerated broker, a cent-sized accrual is not a to-do
const remunerated = (rate: number) => ({ id: 'r1', name: 'Saver', currentLiquidity: 10000, remuneration: { annualRatePercent: rate, frequency: 'monthly', creditDay: 1, startDate: '2030-01-01' } } as unknown as Broker);
check('interest due', detectLiquidity({ brokers: [remunerated(3)], ynabBrokerIds: new Set(), records: [], now }).length, 1);
check('interest of cents', detectLiquidity({ brokers: [remunerated(0.01)], ynabBrokerIds: new Set(), records: [], now }).length, 0);
// Broker cash out of range (same figures as the Dashboard cards)
const bc = (liq: number, min: number, alloc = 0): Broker => ({ id: 'c1', name: 'Cash Broker', currentLiquidity: liq, minLiquidityType: 'fixed', minLiquidityAmount: min, ...(alloc ? { liquidityAllocations: { pf: alloc } } : {}) } as Broker);
const cash = (b: Broker, reserve = true) => detectBrokerCash({ brokers: [b], transactions: [], assetSettings: [], marketData: {}, reserveAllocatedCash: reserve });
check('broker cash: below the minimum', cash(bc(800, 1000)).map(t => [t.urgency, t.amount]), [['due', -200]]);
check('broker cash: within tolerance', cash(bc(950, 1000)).length, 0);
check('broker cash: allocated cash reserved too', cash(bc(1200, 1000, 500)).map(t => t.amount), [-300]);
check('broker cash: allocated cash not reserved', cash(bc(1200, 1000, 500), false).map(t => t.amount), [200]);
check('broker cash: you can invest', cash(bc(3000, 1000)).map(t => [t.title, t.amount]), [['You can invest €2,000 from Cash Broker', 2000]]);
check('broker cash: from €100, like the Dashboard', [cash(bc(1100, 1000)).length, cash(bc(1099, 1000)).length], [1, 0]);
check('broker cash: no minimum, nothing to say', cash(bc(3000, 0)).length, 0);
check('broker cash: negative without a minimum', cash(bc(-400, 0)).map(t => t.amount), [-400]);
const invest = buildCashInvestOrders({ portfolio: pf, amount: 1000, broker: bc(3000, 1000), transactions: [tx('AAA', 50, 10), tx('BBB', 50, 10)], assetSettings: [], marketData: prices, brokers: [] });
check('invest free cash: Buy only toward the targets, at that broker', invest.map(o => [o.direction, o.ticker, o.amount, o.brokerId]), [['Buy', 'AAA', 100, 'c1']]);

// Free cash on a broker with no minimum: invest it (the case detectBrokerCash leaves out)
check('free cash: no minimum', detectFreeBrokerCash({ brokers: [bc(3000, 0)], reserveAllocatedCash: true }).map(t => [t.key, t.amount]), [['broker-cash:c1', 3000]]);
check('free cash: earmarked cash left out', detectFreeBrokerCash({ brokers: [bc(3000, 0, 2950)], reserveAllocatedCash: false }).length, 0);
check('free cash: a minimum is detectBrokerCash\'s', detectFreeBrokerCash({ brokers: [bc(3000, 1000)], reserveAllocatedCash: true }).length, 0);
check('free cash: allocated and reserved is detectBrokerCash\'s', detectFreeBrokerCash({ brokers: [bc(3000, 0, 500)], reserveAllocatedCash: true }).length, 0);

// Moves between portfolios: two buckets, 50/50 target, held 80/20
const goals = [{ id: 'g1', title: 'Safety', order: 1 }, { id: 'g2', title: 'Growth', order: 2 }] as unknown as Goal[];
const pA = { id: 'pa', name: 'Safe', allocations: { AAA: 100 }, goalId: 'g1' } as unknown as Portfolio;
const pB = { id: 'pb', name: 'Growth', allocations: { BBB: 100 }, goalId: 'g2' } as unknown as Portfolio;
const gtx = (pid: string, ticker: string, amount: number) => ({ ...tx(ticker, amount, 10), id: `${pid}-${ticker}`, portfolioId: pid });
const flowsIn = (targets: Record<string, number>, queued: { from: { kind: 'portfolio'; portfolioId: string }; to: { kind: 'portfolio'; portfolioId: string }; netAmount: number }[] = []) => detectGoalFlows({
    goals, portfolios: [pA, pB], transactions: [gtx('pa', 'AAA', 800), gtx('pb', 'BBB', 200)], brokers: [], assetSettings: [], marketData: prices,
    targets, portfolioStates: {}, queued,
});
const flows = flowsIn({ __liquidity__: 0, g1: 50, g2: 50 });
check('goal flows: one move Safe → Growth', flows.map(t => t.requests?.map(r => [r.from.kind === 'portfolio' && r.from.portfolioId, r.to.kind === 'portfolio' && r.to.portfolioId, r.netAmount])), [[['pa', 'pb', 3000]]]);
check('goal flows: wait for the queue', flowsIn({ __liquidity__: 0, g1: 50, g2: 50 }, [{ from: { kind: 'portfolio', portfolioId: 'pa' }, to: { kind: 'portfolio', portfolioId: 'pb' }, netAmount: 3000 }]).length, 0);
check('goal flows: on target', flowsIn({ __liquidity__: 0, g1: 80, g2: 20 }).length, 0);
check('goal flows: targets not set yet', flowsIn({}).length, 0);
check('relocation queue: listed', detectRelocationQueue({ queue: flows[0].requests!, portfolios: [pA, pB] }).map(t => t.title), ['Execute 1 queued move in Capital Allocation']);
check('relocation queue: empty', detectRelocationQueue({ queue: [], portfolios: [pA, pB] }).length, 0);

// Capex matching: €2,000 target on AAA, €1,000 held, €600 of cash at the broker
const amountPf = { id: 'am', name: 'Capex', targetMode: 'amount', allocations: { AAA: 100 }, liquidity: 5000, preferredBrokerId: 'b1' } as unknown as Portfolio;
const ygoal = { id: 'y1', name: 'Roof', targetAmount: 2000, targetDate: '2030-09-01' } as unknown as YnabGoal;
const yalloc = { id: 'a1', ynabGoalId: 'y1', portfolioId: 'am', amount: 2000, ticker: 'AAA' } as unknown as YnabGoalAllocation;
const match = (b: Broker) => detectCapexMatching({
    portfolios: [amountPf], transactions: [{ ...tx('AAA', 100, 10), portfolioId: 'am' }], assetSettings: [], marketData: prices, brokers: [b],
    goals: [ygoal], allocations: [yalloc], virtualBonds: [], now,
});
const funded = match({ id: 'b1', name: 'B', currentLiquidity: 600, liquidityAllocations: { am: 600 } } as unknown as Broker);
check('capex matching: buys what the real cash pays', funded.map(t => [t.urgency, t.orders?.map(o => [o.ticker, o.amount, o.brokerId])]), [['due', [['AAA', 60, 'b1']]]]);
check('capex matching: no cash, a notice', match({ id: 'b1', name: 'B', currentLiquidity: 0 } as unknown as Broker).map(t => [t.urgency, !!t.orders, t.view]), [['info', false, 'dashboard']]);

// Price history
const hist = { AAA: { points: [['2030-03-14', 10]], granularity: 'D' }, BBB: { points: [['2030-02-01', 10]], granularity: 'D' } } as never;
check('history: stale and missing', detectPriceHistory({ tickers: ['AAA', 'BBB', 'CCC'], history: hist, assetSettings: [], now }).map(t => t.detail.split(':')[1].trim()), ['BBB, CCC']);
check('history: CPRAM has none', detectPriceHistory({ tickers: ['CCC'], history: hist, assetSettings: [{ ticker: 'CCC', source: 'CPRAM' } as AssetDefinition], now }).length, 0);

// Bond maturities: matured → a Sell at par per broker; within 30 days → a notice
const bond = (maturityDate: string) => [{ ticker: 'IT0000000001', label: 'BTP 2030', source: 'MOT', assetClass: 'Bond', maturityDate } as AssetDefinition];
const bondTx = { ...tx('IT0000000001', 20, 99), portfolioId: 'pf' };
const bondPrices = { ...prices, IT0000000001: { price: 99.5, lastUpdated: hoursAgo(1) } };
check('bond: matured', detectBondMaturities({ portfolios: [pf], transactions: [bondTx], assetSettings: bond('2030-03-01'), marketData: bondPrices, now })
    .map(t => [t.urgency, t.orders?.map(o => [o.direction, o.amount, o.price, o.brokerId])]), [['overdue', [['Sell', 20, 100, 'b1']]]]);
check('bond: maturing soon', detectBondMaturities({ portfolios: [pf], transactions: [bondTx], assetSettings: bond('2030-04-01'), marketData: bondPrices, now }).map(t => [t.urgency, !!t.orders]), [['info', false]]);
check('bond: far away', detectBondMaturities({ portfolios: [pf], transactions: [bondTx], assetSettings: bond('2031-01-01'), marketData: bondPrices, now }).length, 0);
check('bond: redeemed already', detectBondMaturities({ portfolios: [pf], transactions: [bondTx, { ...bondTx, id: 's', direction: 'Sell' }], assetSettings: bond('2030-03-01'), marketData: bondPrices, now }).length, 0);

// Free-buy promotions
const promoBroker = { id: 'b1', name: 'Broker One' } as Broker;
check('free buy: last month only', detectFreeBuyPromos({ periods: [{ monthKey: '2030-02', brokerId: 'b1', isins: [] }], brokers: [promoBroker], now }).map(t => t.key), ['free-buy:2030-03']);
check('free buy: this month entered', detectFreeBuyPromos({ periods: [{ monthKey: '2030-02', brokerId: 'b1', isins: [] }, { monthKey: '2030-03', brokerId: 'b1', isins: [] }], brokers: [promoBroker], now }).length, 0);
check('free buy: never used', detectFreeBuyPromos({ periods: [], brokers: [promoBroker], now }).length, 0);

// Broker cash crossed with the cash plan: the wire before the investing.
{
    const mk = (id: string, name: string, liq: number, min: number, linked = true): Broker =>
        ({ id, name, currentLiquidity: liq, minLiquidityType: 'fixed', minLiquidityAmount: min, minLiquidityLinked: linked } as Broker);
    const account = (brokerId: string, items: { id: string; name: string; amount: number; reason: 'capex'; portfolioIds: string[] }[] = []) =>
        ({ brokerId, layers: [{ kind: 'in-transit', items }] });
    const planOf = (moves: unknown[], transit: Parameters<typeof account>[1] = []) =>
        ({ accounts: [account('a'), account('b', transit)], moves } as unknown as CashPlan);
    const run = (list: Broker[], plan: CashPlan | null) => crossBrokerCash(
        detectBrokerCash({ brokers: list, transactions: [], assetSettings: [], marketData: {}, reserveAllocatedCash: true }),
        { plan, brokers: list, portfolioName: id => (id === 'pf' ? 'Ladder' : undefined) },
    );
    const short = mk('a', 'Current', 1000, 2000);
    const rich = mk('b', 'Savings', 5000, 1000);
    const wire = { kind: 'wire', amount: 1000, fromBrokerId: 'b', toBrokerId: 'a', reason: 'cash Current has to hold' };

    const crossed = run([short, rich], planOf([wire]));
    check('cash plan: the short account is topped up from the free one',
        crossed.find(t => t.brokerId === 'a')!.transfer, { from: 'b', to: 'a', amount: 1000 });
    check('cash plan: and that cash is no longer proposed for investing',
        crossed.find(t => t.brokerId === 'b')!.title, 'You can invest €3,000 from Savings');
    check('cash plan: without a plan the to-dos are untouched', run([short, rich], null).map(t => t.amount), [-1000, 4000]);
    check('cash plan: a broker with a minimum typed by hand gives nothing away',
        run([short, mk('b', 'Savings', 5000, 1000, false)], planOf([wire])).map(t => [t.amount, t.transfer ?? null]), [[-1000, null], [4000, null]]);
    // All the free cash goes to the top-up: one to-do, on the account that is short.
    check('cash plan: a donor with nothing left has no to-do of its own',
        run([mk('a', 'Current', 1000, 5000), rich], planOf([{ ...wire, amount: 4000 }])).map(t => [t.brokerId, t.amount]), [['a', -4000]]);
    // The receiving account is in line: the wire is for a capex nothing covers.
    const forCapex = run([mk('a', 'Current', 2000, 2000), mk('b', 'Savings', 2000, 1000)], planOf([{ ...wire, reason: 'Car: not covered in time' }]));
    check('cash plan: a wire for a capex not covered is the donor\'s to-do',
        forCapex.map(t => [t.brokerId, t.amount, t.cashAction, t.title]), [['b', 0, 'transfer', 'Move €1,000 from Savings to Current']]);
    check('cash plan: cash in transit names where it goes',
        run([rich], planOf([], [{ id: 'house', name: 'House', amount: 2500, reason: 'capex', portfolioIds: ['pf'] }]))[0].detail.includes('in transit: House €2,500 → Ladder'), true);
}

// Cyclical capex: behind their line, or with the cycle over.
{
    const fund = (behind: number, ended = false) => ({ goalId: 'car', name: 'Car', target: 24000, covered: 12000, years: 10, quota: 2400, expected: 12000 + behind, behind, ended });
    const sink = (f: ReturnType<typeof fund>) => detectSinkingFunds({ summary: { funds: [f], annualQuota: 2400, behind: f.behind, setAside: 12000 } });
    check('sinking fund: behind its line', sink(fund(2400)).map(t => [t.key, t.title, t.amount]), [['sinking-fund:car', 'Car: €2,400 behind its line', -2400]]);
    check('sinking fund: under 5% of the target is not a to-do', sink(fund(1100)).length, 0);
    check('sinking fund: past its date it is a question of payment, not of saving', sink(fund(5000, true)).length, 0);
}
console.log('all operations queue checks passed');
