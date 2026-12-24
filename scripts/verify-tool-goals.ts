// Known-answer checks for the goals created in the tool: one list with the YNAB
// capex, never touched by a sync, never written to YNAB, followed by the Forecast.
// Invented data only.
// Run with: npx esbuild scripts/verify-tool-goals.ts --bundle --platform=node --format=esm | node --input-type=module
import type { PlannedForecastExpense, YnabGoal, YnabGoalAllocation, YnabGoalSyncCandidate } from '../src/types';
import { alignForecastWithGoals, followGoalsInForecast, goalInBudget, linkGoalToCategory, makeToolGoal } from '../src/utils/toolGoals';
import { mergeYnabGoalsFromCandidates } from '../src/utils/ynabGoalSync';
import { capexNotesOutOfDate } from '../src/utils/ynabCapexNotes';

let checks = 0;
const eq = (label: string, actual: unknown, expected: unknown) => {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
    checks++;
    console.log(`ok ${label}`);
};
const NOW = '2030-01-01T00:00:00Z';
const boat = makeToolGoal({ id: 'tg-boat', name: 'Boat', amount: 9000, targetDate: '2036-05-01' }, NOW);
const roof: YnabGoal = { id: 'cat-roof', ynabBudgetId: 'bud', name: 'Roof', targetAmount: 5000, targetDate: '2032-01-01', cashCoverage: 700, targetSource: 'parsed-name', lastSyncedAt: NOW };
const alloc = (goalId: string): YnabGoalAllocation => ({ id: `a-${goalId}`, portfolioId: 'p1', ynabGoalId: goalId, amount: 1000, createdAt: NOW, updatedAt: NOW });
const portfolios = [{ id: 'p1', name: 'P', order: 0, goalId: 'bucket' }];
const short = (es: PlannedForecastExpense[]) => es.map(e => [e.ynabGoalId, e.description, e.amount, e.targetDate, e.enabled]);

// ── Sync and write-back leave it alone ──
{
    const candidate = { ynabCategoryId: 'cat-roof', ynabCategoryName: 'Roof', parsedName: 'Roof', parsedAmount: 5500, parsedDate: '2032-01-01', parsedSource: 'parsed-name', cashCoverage: 900, action: 'update' } as YnabGoalSyncCandidate;
    const { goals, report } = mergeYnabGoalsFromCandidates([roof, boat], [candidate], { budgetId: 'bud', allocations: [], now: NOW });
    eq('a sync keeps it as it is', goals.find(g => g.id === 'tg-boat'), boat);
    eq('neither archived nor deleted', [report.archived, report.deleted], [0, 0]);
    eq('no YNAB note is asked for it', capexNotesOutOfDate([boat, roof], () => true).map(g => g.id), ['cat-roof']);
    eq('counted with any budget', [goalInBudget(boat, 'bud'), goalInBudget(roof, 'bud'), goalInBudget(roof, 'other')], [true, true, false]);
}

// ── The Forecast follows the goals ──
{
    const first = followGoalsInForecast([], [], [roof, boat], [alloc('tg-boat')], portfolios);
    eq('new goals come in, by date', short(first), [['cat-roof', 'Roof', 5000, '2032-01-01', true], ['tg-boat', 'Boat', 9000, '2036-05-01', true]]);
    eq('funded by the bucket of its portfolio', first[1].allowedGoalIds, ['bucket']);
    const off = first.map(e => ({ ...e, enabled: false, erosionAllowed: true }));
    const edited = { ...boat, name: 'Bigger boat', targetAmount: 12000, targetDate: '2031-05-01' };
    const next = followGoalsInForecast(off, [roof, boat], [roof, edited], [], portfolios);
    eq('an edit is followed, choices kept', short(next), [['tg-boat', 'Bigger boat', 12000, '2031-05-01', false], ['cat-roof', 'Roof', 5000, '2032-01-01', false]]);
    eq('untouched expense kept as is', next[1] === off[0], true);
    eq('one removed by hand stays out', short(followGoalsInForecast([], [boat], [edited], [], portfolios)), []);
    eq('no date: out', short(followGoalsInForecast(first, [roof, boat], [roof, { ...boat, targetDate: undefined }], [], portfolios)).length, 1);
    eq('date set: in', short(followGoalsInForecast([], [{ ...boat, targetDate: undefined }], [boat], [], portfolios)).length, 1);
    eq('deleted: out', short(followGoalsInForecast(first, [roof, boat], [roof], [], portfolios)).map(e => e[0]), ['cat-roof']);
    const stale = off.map(e => e.ynabGoalId === 'tg-boat' ? { ...e, description: 'Old name', amount: 1, targetDate: '2031-01-01' } : e);
    eq('stale expenses are brought up to date, choices kept', short(alignForecastWithGoals(stale, [roof, boat])), short(off));
    eq('in step: the very same list', alignForecastWithGoals(off, [roof, boat]) === off, true);
    eq('nothing added, nothing removed', alignForecastWithGoals([off[0]], [boat]).length, 1);
    const stray = { ...first[0], id: 'x', ynabGoalId: 'x' };
    eq('an expense of a goal never known is kept', followGoalsInForecast([stray], [], [], [], portfolios), [stray]);
}

// ── Link to a YNAB category ──
{
    const state = {
        goals: [roof, boat], allocations: [alloc('tg-boat'), alloc('cat-roof')],
        expenses: followGoalsInForecast([], [], [boat], [], portfolios).map(e => ({ ...e, enabled: false })),
        goalMeta: { 'tg-boat': { priority: 'essential' as const, why: 'Sea' } },
    };
    const bare: YnabGoal = { id: 'cat-boat', ynabBudgetId: 'bud', name: 'Boat fund', cashCoverage: 300, targetSource: 'manual-override', lastSyncedAt: NOW, origin: 'category' };
    const l = linkGoalToCategory(state, 'tg-boat', bare);
    const g = l.goals.find(x => x.id === 'cat-boat')!;
    eq('one goal, on the category', [l.goals.length, l.goals.some(x => x.id === 'tg-boat')], [2, false]);
    eq('YNAB name and cash, missing target filled', [g.name, g.cashCoverage, g.targetAmount, g.targetDate, g.origin], ['Boat fund', 300, 9000, '2036-05-01', 'category']);
    eq('investments move', l.allocations.map(a => a.ynabGoalId), ['cat-boat', 'cat-roof']);
    eq('forecast moves, still disabled', short(l.expenses!), [['cat-boat', 'Boat fund', 9000, '2036-05-01', false]]);
    eq('notes move', l.goalMeta, { 'cat-boat': { priority: 'essential', why: 'Sea' } });
    const own = linkGoalToCategory({ ...state, expenses: null }, 'tg-boat', roof);
    eq('a capex with its own target keeps it', [own.goals.length, own.goals[0].targetAmount, own.goals[0].targetSource, own.expenses], [1, 5000, 'parsed-name', null]);
    eq('a YNAB goal is never linked away', linkGoalToCategory(state, 'cat-roof', bare) === state, true);
}
console.log(`\n${checks} checks passed`);
