// Known-answer checks for the bond form's search: maturity window, filters, order.
// Run with: npx esbuild scripts/verify-bond-search.ts --bundle --platform=node --packages=external --format=esm --outfile=node_modules/.verify-bond-search.mjs && node node_modules/.verify-bond-search.mjs
import { bondSearchWindow, defaultBondSearch, filterBonds, searchOfVirtualBond, shiftMonths, virtualBondWindow, type BondSearch } from '../src/utils/bondSearch';
import { filterByMaturityWindow } from '../server/bondMonitor.js';
import type { BondProposal } from '../src/types';

let checks = 0;
const eq = (label: string, actual: unknown, expected: unknown) => {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
    checks++;
    console.log(`ok ${label}`);
};

eq('months: end of month kept inside', [shiftMonths('2029-08-31', -6), shiftMonths('2030-01-15', -1)], ['2029-02-28', '2029-12-15']);
const s = defaultBondSearch('2029-06-30');
eq('default: Italy, 1 to 6 months before', [s.market, s.from, s.to], ['IT', '2028-12-30', '2029-05-30']);
eq('window: dates the wrong way round', bondSearchWindow({ from: '2029-05-01', to: '2029-01-01' }), null);

const bond = (isin: string, maturityDate: string, over: Partial<BondProposal> = {}): BondProposal =>
    ({ isin, name: isin, maturityDate, universe: 'IT', currency: 'EUR', price: 98, coupon: 2, yield: 2.5, calcType: 'Fisso', ...over });
const all = [
    bond('IT1', '2028-12-30'), bond('IT2', '2029-05-30', { price: 103, yield: 3 }), bond('IT3', '2028-12-29'), bond('IT4', '2029-05-31'),
    bond('IT5', '2029-03-01', { zeroCoupon: true, coupon: 0, price: 92, yield: 2.8 }), bond('IT6', '2029-03-01', { calcType: 'Minimo', yield: undefined }),
    bond('FR1', '2029-02-01', { yield: 2.6, coupon: 1 }), bond('FR1', '2029-02-01', { yield: 2.6, coupon: 1 }),
];
// The server must return at least what the exact dates keep.
for (const [from, to] of [['2028-12-30', '2029-05-30'], ['2029-03-31', '2029-04-01'], ['2029-02-01', '2029-02-01'], ['2027-01-31', '2032-02-29']]) {
    const w = bondSearchWindow({ from, to })!;
    const days = Array.from({ length: 2200 }, (_, i) => new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10)).filter(d => d >= from && d <= to);
    eq(`window ${from} → ${to}: the server leaves nothing out`, filterByMaturityWindow(days.map(d => bond(d, d)), w.targetDate, w.minMonthsBefore, w.maxMonthsBefore).length, days.length);
}
const isins = (over: Partial<BondSearch>) => filterBonds(all, { ...s, ...over }).map(r => r.bond.isin);
eq('exact dates, one per ISIN, best fit first', isins({}), ['FR1', 'IT1', 'IT2', 'IT5', 'IT6']);
eq('type: zero coupon', isins({ type: 'zero' }), ['IT5']);
eq('type: inflation-linked', isins({ type: 'linked' }), ['IT6']);
eq('country', isins({ country: 'FR' }), ['FR1']);
eq('least yield: unknown yields left out', isins({ minYield: 2.6 }), ['FR1', 'IT2', 'IT5']);
eq('sort: yield', isins({ sort: 'yield' }), ['IT2', 'IT5', 'FR1', 'IT1', 'IT6']);
eq('sort: maturity', isins({ sort: 'maturity' })[0], 'IT1');
eq('sort: price', isins({ sort: 'price' })[0], 'IT5');
// A virtual bond keeps the search it was planned with
const back = (over: Partial<BondSearch>, date = '2029-06-30') => { const r = searchOfVirtualBond(virtualBondWindow({ ...s, ...over }, date)); return [r.market, r.from, r.to]; };
eq('virtual bond: same window back', back({}), ['IT', s.from, s.to]);
eq('virtual bond: odd dates covered by whole months', back({ market: 'EU', from: '2028-01-10', to: '2029-04-10' }), ['EU', '2027-12-30', '2029-04-30']);
eq('virtual bond: never past the capex date', back({ to: '2029-12-31' })[2], '2029-06-30');
eq('virtual bond: dates left empty, the usual window', back({ from: '', to: '' }), ['IT', s.from, s.to]);
const picked = virtualBondWindow(s, '2029-06-30', all[6]);
eq('virtual bond: a picked one is found again', filterBonds(all, searchOfVirtualBond(picked)).map(r => r.bond.isin).includes('FR1'), true);
console.log(`\n${checks} checks passed`);
