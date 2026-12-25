// Known-answer checks for the capex ↔ bond match: an allocation pinned to a
// bond (real or virtual) is matched by its maturity; anything else needs a
// bond search for what no on-time bond covers.
// Run with: npx esbuild scripts/verify-capex-bond-match.ts --bundle --format=esm | node --input-type=module
import { capexBondMatch, capexBondPortfolioIds } from '../src/utils/capexBondMatch';
import { buildMaturityLadder } from '../src/utils/maturityLadder';
import type { AssetDefinition, VirtualBond, YnabGoal, YnabGoalAllocation } from '../src/types';

const check = (label: string, actual: unknown, expected: unknown) => {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
    console.log(`ok ${label} = ${a}`);
};

const goal = (id: string, target: number, date: string | undefined, cash = 0): YnabGoal => ({
    id, ynabBudgetId: 'b', name: id, targetAmount: target, targetDate: date, cashCoverage: cash, targetSource: 'parsed-name', lastSyncedAt: '',
});
const alloc = (goalId: string, amount: number, ticker?: string): YnabGoalAllocation => ({
    id: `${goalId}-${ticker ?? 'p'}`, ynabGoalId: goalId, portfolioId: 'p', amount, ...(ticker ? { ticker } : {}), createdAt: '', updatedAt: '',
});
const defs: AssetDefinition[] = [
    { ticker: 'IT0000000017', label: 'BTP 01/06/2027 2%', assetClass: 'Bond', source: 'MOT' },
    { ticker: 'IT0000000025', label: 'BTP Long', assetClass: 'Bond', source: 'MOT', maturityDate: '2031-01-01' },
    { ticker: 'IE0000000001', label: 'Bond ETF', assetClass: 'Bond', source: 'ETF' },
];
const vbs: VirtualBond[] = [{ id: 'v1', label: 'BTP ~2028', targetMaturityDate: '2028-03-01', universe: 'IT', minMonthsBefore: 1, maxMonthsBefore: 6, createdAt: '' }];

const generic = capexBondMatch(goal('A', 5000, '2027-09-01', 1000), [alloc('A', 4000)], defs, vbs);
check('on the portfolio as a whole: search for target − cash', [generic.needsSearch, generic.toMatch, generic.generic], [true, 4000, 4000]);

const tied = capexBondMatch(goal('B', 5000, '2027-09-01'), [alloc('B', 5000, 'IT0000000017')], defs, vbs);
check('tied to a bond maturing in time (date read from its name): nothing to search', [tied.needsSearch, tied.bonds[0].maturityDate, tied.bonds[0].late], [false, '2027-06-01', false]);

const late = capexBondMatch(goal('C', 5000, '2027-09-01'), [alloc('C', 5000, 'IT0000000025')], defs, vbs);
check('tied to a bond maturing too late: still to search', [late.needsSearch, late.toMatch, late.bonds[0].late], [true, 5000, true]);

const mixed = capexBondMatch(goal('D', 6000, '2028-06-01'), [alloc('D', 4000, '_VBOND_v1'), alloc('D', 2000, 'IE0000000001')], defs, vbs);
check('a planned virtual bond counts; an ETF is a product already chosen', [mixed.bonds[0].planned, mixed.pinned, mixed.toMatch, mixed.needsSearch], [true, 2000, 0, false]);
const onEtf = capexBondMatch(goal('I', 5000, '2028-06-01'), [alloc('I', 5000, 'IE0000000001')], defs, vbs);
check('pinned to an ETF: no bond search', [onEtf.pinned, onEtf.needsSearch], [5000, false]);
const onGroup = capexBondMatch(goal('J', 5000, '2028-06-01'), [alloc('J', 3000, '_GRP_x1')], defs, vbs);
check('on a group of tickers: still to tie to a product', [onGroup.generic, onGroup.toMatch, onGroup.needsSearch], [3000, 3000, true]);

const undated = capexBondMatch(goal('E', 3000, undefined), [alloc('E', 3000)], defs, vbs);
check('no date: no search flag', undated.needsSearch, false);

// What is not invested yet waits: the bond is searched for the invested part only.
const saving = capexBondMatch(goal('F', 6000, '2028-09-01', 2000), [], defs, vbs);
check('only cash saved in YNAB: no search yet', [saving.needsSearch, saving.toMatch, saving.uncovered], [false, 0, 4000]);
const partly = capexBondMatch(goal('G', 6000, '2028-09-01', 2000), [alloc('G', 1500)], defs, vbs);
check('partly invested: search for the invested part', [partly.needsSearch, partly.toMatch, partly.uncovered], [true, 1500, 4000]);
const over = capexBondMatch(goal('H', 6000, '2028-09-01', 5000), [alloc('H', 3000)], defs, vbs);
check('invested beyond the gap: capped to what is uncovered', [over.toMatch, over.uncovered], [1000, 1000]);


// On the portfolio as a whole, with the maturity ladder: a bond maturing before
// the date and the portfolio's cash already pay it, no search.
const carGoal = goal('K', 25000, '2027-09-01', 9000);
const carAlloc = [alloc('K', 6000)];
const ladderOf = (holdings: Parameters<typeof buildMaturityLadder>[0]['portfolios'][number]['holdings']) =>
    buildMaturityLadder({ portfolios: [{ id: 'p', name: 'Safe', holdings }], goals: [carGoal], allocations: carAlloc }).goals.get('K');
const paid = capexBondMatch(carGoal, carAlloc, defs, vbs, ladderOf([
    { key: 'IT0000000017', label: 'BTP 01/06/2027 2%', value: 4000, kind: 'bond', maturityDate: '2027-06-01' },
    { key: '_CASH_', label: 'Cash', value: 2500, kind: 'cash' },
]));
check('ladder: maturing bond + cash pay it', [paid.needsSearch, paid.toMatch, paid.readyInTime], [false, 0, 6000]);
const partly2 = capexBondMatch(carGoal, carAlloc, defs, vbs, ladderOf([
    { key: 'IT0000000017', label: 'BTP 01/06/2027 2%', value: 4000, kind: 'bond', maturityDate: '2027-06-01' },
    { key: 'ETF', label: 'World ETF', value: 10000, kind: 'liquid' },
]));
check('ladder: the part to sell still needs a bond', [partly2.needsSearch, partly2.toMatch, partly2.readyInTime], [true, 2000, 4000]);
const lateOnly = capexBondMatch(carGoal, carAlloc, defs, vbs, ladderOf([
    { key: 'IT0000000025', label: 'BTP Long', value: 8000, kind: 'bond', maturityDate: '2031-01-01' },
]));
check('ladder: a bond maturing too late does not pay it', [lateOnly.needsSearch, lateOnly.toMatch], [true, 6000]);

// Assigned to a portfolio that is not for capex bonds: it pays it, no search.
const bondHomes = capexBondPortfolioIds([{ id: 'p', name: 'Bonds' }, { id: 'eur', name: 'Targets', targetMode: 'amount' }, { id: 'core', name: 'Core' }], { p: 'goal', core: 'growth' });
check('bond portfolios: GOAL role or € targets', [...bondHomes!], ['p', 'eur']);
check('none set: any portfolio', capexBondPortfolioIds([{ id: 'core', name: 'Core' }], { core: 'growth' }), undefined);
const inCore = (goalId: string, amount: number, ticker?: string) => ({ ...alloc(goalId, amount, ticker), id: `${goalId}-core`, portfolioId: 'core' });
const away = capexBondMatch(goal('L', 5000, '2028-06-01'), [inCore('L', 5000)], defs, vbs, undefined, { portfolioIds: bondHomes });
check('assigned to another portfolio: no search', [away.elsewhere, away.generic, away.toMatch, away.needsSearch], [5000, 0, 0, false]);
const both = capexBondMatch(goal('M', 5000, '2028-06-01'), [inCore('M', 3000), alloc('M', 4000)], defs, vbs, undefined, { portfolioIds: bondHomes });
check('partly elsewhere: only the rest', [both.elsewhere, both.toMatch], [3000, 2000]);
const etf = (id: string) => ({ id, name: id, holdings: [{ key: 'ETF', label: 'World ETF', value: 10000, kind: 'liquid' as const }] });
const laddered = (goalId: string, allocations: YnabGoalAllocation[]) => {
    const g = goal(goalId, 5000, '2028-06-01');
    return capexBondMatch(g, allocations, defs, vbs, buildMaturityLadder({ portfolios: [etf('p'), etf('core')], goals: [g], allocations }).goals.get(goalId), { portfolioIds: bondHomes });
};
check('ladder: to sell in another portfolio, still no search', laddered('N', [inCore('N', 5000)]).needsSearch, false);
check('ladder: only what the bond portfolio would sell', laddered('O', [inCore('O', 3000), alloc('O', 2000)]).toMatch, 2000);
check('a late bond is still flagged, wherever it is', laddered('P', [inCore('P', 5000, 'IT0000000025')]).needsSearch, true);

// Beyond the horizon: no bond yet, wherever and however much is assigned.
const at = (date: string, amount: number, ticker?: string) =>
    capexBondMatch(goal('Q', 5000, date), [alloc('Q', amount, ticker)], defs, vbs, undefined, { portfolioIds: bondHomes, horizonYears: 7, now: new Date(2026, 0, 15) });
check('10 years away: no search, in full or in part', [at('2036-01-01', 5000).needsSearch, at('2036-01-01', 2000).needsSearch], [false, false]);
check('7 years: it starts; a month more: not yet', [at('2033-01-01', 5000).needsSearch, at('2033-02-01', 5000).needsSearch], [true, false]);
const farLate = at('2030-06-01', 5000, 'IT0000000025');
check('within the horizon a late bond is still flagged', farLate.needsSearch, true);
console.log('verify-capex-bond-match: all checks passed');
