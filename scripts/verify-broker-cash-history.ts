// Net worth with the brokers' real past cash (YNAB movements), and the return curve.
// Run with: npx tsx scripts/verify-broker-cash-history.ts
import type { BrokerCashHistory, PriceHistoryMap, Transaction, YnabTrackingConfig, YnabWriteLogEntry } from '../src/types';
import { brokerCashOf, brokerCashSources, cashTimeline, type BrokerCash } from '../src/utils/brokerCashHistory';
import { getExcludedBrokerIds } from '../src/utils/assetScope';
import { computeTWR, getCashFlowsByDate, getNetWorthSeries, getPortfolioValueSeries, getReturnSeries } from '../src/utils/performanceCalculations';

let failures = 0;
const none: YnabTrackingConfig = { brokerSources: {}, destinationAccounts: {} };
const sourcesOf = (history: BrokerCashHistory, links: Record<string, { budgetId: string; accountId: string }>, tracking = none, writeLog: YnabWriteLogEntry[] = []) =>
    brokerCashSources({ history, mappings: links, tracking, writeLog, budgetId: 'x' });
const check = (name: string, actual: unknown, expected: unknown) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (!ok) failures++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `: ${JSON.stringify(actual)} ≠ ${JSON.stringify(expected)}`}`);
};
const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
const tx = (ticker: string, amount: number, price: number, date: string, direction = 'Buy', brokerId = 'b1') =>
    ({ id: `${ticker}${date}${direction}`, ticker, amount, price, date, direction, brokerId, portfolioId: 'p' }) as Transaction;
const flat = (price: number) => ({ granularity: 'D' as const, points: Array.from({ length: 101 }, (_, i) => [day(100 - i), price] as [string, number]) });
const prices: PriceHistoryMap = { OLD: flat(100), AAA: flat(90), BBB: flat(90) };
const old = tx('OLD', 150, 100, day(90));
const buys = [tx('AAA', 10, 90, day(20)), tx('BBB', 10, 90, day(20))];
const values = (txs: Transaction[], cash: BrokerCash[]) =>
    [...new Set(getNetWorthSeries(txs, prices, { cash }).map(p => Math.round(p.value * 100) / 100))];
const opening: [string, number] = [day(95), 20000];
const paidOld: [string, number] = [day(90), -15000];

check('buys already in YNAB: flat', values([old, ...buys], [{ brokerId: 'b1', current: 3200, movements: [opening, paidOld, [day(20), -900], [day(20), -900]] }]), [20000]);
check('settled two days later: still flat', values([old, ...buys], [{ brokerId: 'b1', current: 3200, movements: [opening, paidOld, [day(18), -900], [day(18), -900]] }]), [20000]);
check('recorded as one movement: flat', values([old, ...buys], [{ brokerId: 'b1', current: 3200, movements: [opening, paidOld, [day(18), -1800]] }]), [20000]);
check('not in YNAB yet: flat', values([old, ...buys], [{ brokerId: 'b1', current: 3200, movements: [opening, paidOld] }]), [20000]);
check('all cash spent, none left today: flat', values([old, ...buys], [{ brokerId: 'b1', current: 0, movements: [[day(95), 16800], paidOld, [day(20), -1800]] }]), [16800]);
check('a fee is a real loss', values([old, ...buys], [{ brokerId: 'b1', current: 3190, movements: [opening, paidOld, [day(20), -905], [day(20), -905]] }]), [20000, 19990]);
check('a deposit is a step on its own day',
    getNetWorthSeries([old], prices, { cash: [{ brokerId: 'b1', current: 1500, movements: [[day(95), 15000], paidOld, [day(40), 1500]] }] }).filter((p, i, a) => i > 0 && p.value !== a[i - 1].value).map(p => p.date), [day(40)]);
check('balance changed by hand shifts the line, no last-day step', values([old], [{ brokerId: 'b1', current: 5100, movements: [opening, paidOld] }]), [20100]);
check('unrelated spending of another size is not taken for a trade',
    cashTimeline({ brokerId: 'b1', current: 0, movements: [[day(30), 1000], [day(19), -1000]] }, [tx('AAA', 1, 90, day(20))], day(0)), [[day(30), 1000], [day(19), 0]]);

// A broker without movements keeps the estimate, next to one that has them.
const other = [tx('AAA', 10, 90, day(50), 'Buy', 'b2'), tx('AAA', 10, 90, day(30), 'Sell', 'b2'), tx('BBB', 10, 90, day(10), 'Buy', 'b2')];
check('mixed brokers', values([old, ...other], [{ brokerId: 'b1', current: 5000, movements: [opening, paidOld] }, { brokerId: 'b2', current: 50 }]), [20050, 20950]);
check('no movements at all = the previous estimate',
    getNetWorthSeries([old, ...other], prices, { cash: [{ brokerId: 'b1', current: 70 }, { brokerId: 'b2', current: 0 }] }), getNetWorthSeries([old, ...other], prices, { liquidity: 70 }));
check('a history from another account is ignored',
    brokerCashOf([{ id: 'b1', name: 'B', currentLiquidity: 5 }], sourcesOf({ b1: { account: 'x:old', onBudget: true, movements: [opening], fetchedAt: '' } }, { b1: { budgetId: 'x', accountId: 'new' } })), [{ brokerId: 'b1', current: 5 }]);

// Which cash counts, and the scope chips.
const people = [
    { id: 'b1', name: 'Anna', ownerId: 'anna', currentLiquidity: 3200 },
    { id: 'b2', name: 'Luca', ownerId: 'luca', currentLiquidity: 500 },
    { id: 'b3', name: 'Tracking', ownerId: 'anna', currentLiquidity: 9000 },
    { id: 'b4', name: 'Not linked', currentLiquidity: 70 },
];
const links = Object.fromEntries(['b1', 'b2', 'b3'].map(id => [id, { budgetId: 'x', accountId: id }]));
const read = {
    b1: { account: 'x:b1', onBudget: true, movements: [opening, paidOld, [day(18), -1800]] as Array<[string, number]>, fetchedAt: '' },
    b2: { account: 'x:b2', onBudget: true, movements: [[day(95), 500]] as Array<[string, number]>, fetchedAt: '' },
    b3: { account: 'x:b3', onBudget: false, movements: [], fetchedAt: '' },
};
const goalB3: YnabTrackingConfig = { brokerSources: {}, destinationAccounts: { 'goal:g1': 'b3' } };
const chips = (excludedPersonIds: string[]) => {
    const out = getExcludedBrokerIds(people, { includeFamily: true, includeIlliquid: true, excludedPersonIds });
    return brokerCashOf(people.filter(b => !out.has(b.id)), sourcesOf(read, links, goalB3)).map(c => c.brokerId);
};
check('a goal account and a broker not linked do not count', chips([]), ['b1', 'b2']);
check('a person off: their cash is gone', chips(['luca']), ['b1']);
check('the other person off', chips(['anna']), ['b2']);
check('person off: line still flat on a buy', values([old, ...buys], brokerCashOf([people[0]], sourcesOf(read, links, goalB3))), [20000]);
check('linked but not read yet: today\'s figure', brokerCashOf([people[1]], sourcesOf({}, links)), [{ brokerId: 'b2', current: 500 }]);

// Off budget.
const hist: Array<[string, number]> = [[day(95), 9000], [day(60), -900], [day(50), 900]];
const off = (tracking: YnabTrackingConfig, log: YnabWriteLogEntry[] = []) =>
    brokerCashOf([people[2]], sourcesOf({ b3: { account: 'x:b3', onBudget: false, movements: hist, fetchedAt: '' } }, links, tracking, log));
const log = (status: string) => [{ kind: 'migration', budgetId: 'x', brokerId: 'b3', date: day(55), status, transactions: [{ accountId: 'b3' }] }] as unknown as YnabWriteLogEntry[];
const own: YnabTrackingConfig = { brokerSources: { b3: 'b3' }, destinationAccounts: { 'cash:b3': 'b3' } };
const today = { brokerId: 'b3', current: 9000 };
check('off budget, not a goal: counts with its movements', off(none), [{ ...today, movements: hist }]);
check('the same, as the broker cash account', off({ brokerSources: {}, destinationAccounts: { 'cash:b3': 'b3' } }), [{ ...today, movements: hist }]);
check('off budget, a goal: left out', off(goalB3), []);
check('a goal is known before its account is read', brokerCashOf([people[2]], sourcesOf({}, links, goalB3)), []);
check('a portfolio account holds securities: today only', off({ brokerSources: {}, destinationAccounts: { 'portfolio:p': 'b3' } }), [today]);
check('securities still in it: today only', off(own), [today]);
check('migrated: the movements since', off(own, log('applied')), [{ ...today, movements: [[day(55), 8100], [day(50), 900]] }]);
check('migration rolled back: today only', off(own, log('rolled-back')), [today]);
check('on budget wins over any use', sourcesOf(read, links, { brokerSources: {}, destinationAccounts: { 'goal:g': 'b1' } }).b1.counted, true);
check('no link at all: every broker counts', brokerCashOf(people, {}).length, 4);
check('sales of a broker left out do not feed the estimate',
    values([old, tx('AAA', 10, 90, day(60), 'Buy', 'b3'), tx('AAA', 10, 90, day(50), 'Sell', 'b3')], [{ brokerId: 'b1', current: 100 }]), [15100, 16000]);

const base = getPortfolioValueSeries([old, ...buys], prices, { portfolioId: 'p' });
check('value goes up on a buy', base[base.length - 1].value - base[0].value, 1800);
check('return does not', [...new Set(getReturnSeries(base, getCashFlowsByDate([old, ...buys], 'p')).map(p => p.value))], [0]);
const moving: PriceHistoryMap = { ...prices, OLD: { granularity: 'D', points: [[day(90), 100], [day(50), 95], [day(5), 104]] } };
const s = getPortfolioValueSeries([old, ...buys], moving), f = getCashFlowsByDate([old, ...buys]);
check('return curve ends on the TWR', getReturnSeries(s, f).at(-1)!.value.toFixed(9), computeTWR(s, f).toFixed(9));

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
if (failures) process.exit(1);
