/**
 * Known-answer checks for how purchases are classified against the high.
 * npx esbuild scripts/verify-purchase-timing.ts --bundle --platform=node --format=esm | node --input-type=module
 */
import { analyzePurchases, groupPurchasesByDay, highWindowStart, totalsByTier } from '../src/utils/purchaseTiming';
import type { PriceHistoryMap, PricePoint, Transaction } from '../src/types';

let failures = 0;
const check = (name: string, actual: unknown, expected: unknown) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (!ok) failures++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${JSON.stringify(actual)}${ok ? '' : ` expected ${JSON.stringify(expected)}`}`);
};
let id = 0;
const buy = (ticker: string, date: string, amount: number, price: number, extra: Partial<Transaction> = {}): Transaction =>
    ({ id: String(id++), ticker, date, amount, price, direction: 'Buy', ...extra });

const points: PricePoint[] = [
    ['2023-06-01', 500], // more than a year before every buy but the first: must not count
    ['2024-01-02', 90], ['2024-06-03', 100], ['2024-07-01', 98.5],
    ['2024-08-01', 98], ['2024-09-02', 95], ['2024-10-01', 90], ['2024-11-04', 80], ['2024-12-02', 110],
];
const history: PriceHistoryMap = { A: { points, granularity: 'D' }, NEW: { points: [['2024-10-01', 10], ['2024-11-04', 9]], granularity: 'D' } };
const tierAt = (date: string, ticker = 'A') => analyzePurchases([buy(ticker, date, 1, 1)], history)[0].tier;

check('1.5% below is near the high', tierAt('2024-07-01'), 'high');
check('exactly 2% below is a dip', tierAt('2024-08-01'), 'dip');
check('5% below is a dip', tierAt('2024-09-02'), 'dip');
check('exactly 10% below is a deep dip', tierAt('2024-10-01'), 'deep');
check('a new high is near the high', tierAt('2024-12-02'), 'high');
check('later prices do not count', analyzePurchases([buy('A', '2024-11-04', 1, 1)], history)[0].fromHighPct?.toFixed(2), '-20.00');
check('weekend buy uses the last close', tierAt('2024-09-07'), 'dip');
check('stale close is unknown', tierAt('2024-10-25'), 'unknown');
check('short history is unknown', tierAt('2024-11-04', 'NEW'), 'unknown');
check('no history is unknown', tierAt('2024-11-04', 'NONE'), 'unknown');
check('window starts a year earlier', highWindowStart('2025-03-01'), '2024-03-01');

const mixed = [
    buy('A', '2024-07-01', 10, 100), buy('a', '2024-10-01', 30, 100), buy('NONE', '2024-10-01', 10, 100),
    buy('A', '2024-10-01', 5, 100, { direction: 'Sell' }), buy('A', '2024-10-01', 5, 100, { direction: 'Dividend' }),
    buy('_CASH_x', '2024-10-01', 5, 100), buy('_VBOND_x', '2024-10-01', 5, 100), buy('A', '', 5, 100),
];
const purchases = analyzePurchases(mixed, history);
check('only real buys count', purchases.length, 3);
check('totals', totalsByTier(purchases).map(t => [t.tier, t.cost, t.pct, t.count]), [['high', 1000, 20, 1], ['deep', 3000, 60, 1], ['unknown', 1000, 20, 1]]);
check('day takes the tier most money went into', groupPurchasesByDay(purchases).map(d => [d.date, d.cost, d.tier]), [['2024-07-01', 1000, 'high'], ['2024-10-01', 4000, 'deep']]);
check('nothing bought', [totalsByTier([]), groupPurchasesByDay([])], [[], []]);

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('All checks passed');
