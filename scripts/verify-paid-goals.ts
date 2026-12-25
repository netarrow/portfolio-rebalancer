// Known-answer checks for a planned expense once it has been made: counted once,
// before the payment by the plan and the Forecast, after it by the accounts only.
// Invented data only.
// Run with: npx esbuild scripts/verify-paid-goals.ts --bundle --platform=node --format=esm | node --input-type=module
import { DEFAULT_WEALTH_PLAN_SETTINGS, type Broker, type YnabGoal, type YnabGoalAllocation, type YnabGoalSyncCandidate, type YnabMonthSnapshot } from '../src/types';
import { goalSpending, paidHints, payGoal, planSavings, reopenGoal, undoPayment } from '../src/utils/paidGoals';
import { followGoalsInForecast } from '../src/utils/toolGoals';
import { forecastYearForDate } from '../src/utils/plannedForecastExpenses';
import { calculateForecastWithState } from '../src/utils/forecastCalculations';
import { buildWealthPyramid } from '../src/utils/wealthPyramid';
import { laterPurchases } from '../src/utils/sinkingFunds';
import { mergeYnabGoalsFromCandidates, resolveGoalTarget } from '../src/utils/ynabGoalSync';
import { detectPaidCapex } from '../src/utils/operationsQueue';
import { analyzeSpending } from '../src/utils/spendingAnalysis';

let checks = 0;
const eq = (label: string, actual: unknown, expected: unknown) => {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
    checks++;
    console.log(`ok ${label}`);
};
const NOW = new Date(2030, 5, 15), TODAY = '2030-06-15';
const goal = (over: Partial<YnabGoal> = {}): YnabGoal => ({
    id: 'roof', ynabBudgetId: 'bud', name: 'Roof', targetAmount: 10000, targetDate: '2030-05-01', cashCoverage: 10000, targetSource: 'parsed-name', lastSyncedAt: '', ...over,
});
const alloc: YnabGoalAllocation = { id: 'a1', portfolioId: 'p1', ynabGoalId: 'roof', amount: 4000, createdAt: '', updatedAt: '' };
const month = (m: string, budgeted: number, spent: number): YnabMonthSnapshot => ({
    month: m, incomeMilliunits: 3_000_000, budgetedMilliunits: 0, activityMilliunits: 0, syncedAt: '',
    categories: [
        { categoryId: 'food', name: 'Food', groupId: 'g', groupName: 'G', budgetedMilliunits: 1_000_000, activityMilliunits: -1_000_000 },
        { categoryId: 'roof', name: 'Roof', groupId: 'c', groupName: 'C', budgetedMilliunits: budgeted * 1000, activityMilliunits: -spent * 1000 },
    ],
});

// ── The same wealth, before and after paying ──
{
    const year1 = (goals: YnabGoal[], cash: number) => {
        const expenses = followGoalsInForecast([], [], goals, [], []);
        const end = calculateForecastWithState([{ id: 'p', name: 'P', currentValue: 0 } as never], [{ id: 'b', name: 'B', currentLiquidity: cash } as Broker], 500, 0, 1, {},
            expenses.map(e => ({ year: forecastYearForDate(e.targetDate, NOW), amount: e.amount, erosionAllowed: true }))).at(-1)!;
        return Math.round(end.totalValue);
    };
    const paid = payGoal(goal({ cashCoverage: 0 }), [alloc], TODAY);
    const before = year1([goal()], 30000);
    eq('forecast: paid from 30,000', before, 30000 + 12 * 500 - 10000);
    eq('forecast: same end once paid', year1([paid], 20000), before);
    eq('forecast: an unmarked payment is counted twice', year1([goal({ cashCoverage: 0 })], 20000), before - 10000);

    const plan = (goals: YnabGoal[]) => buildWealthPyramid({
        holdings: [], emergencyTarget: 0, earmarks: [], monthlySavings: 500, settings: DEFAULT_WEALTH_PLAN_SETTINGS, now: NOW,
        goals: goals.filter(g => !g.archived).map(g => ({ id: g.id, name: g.name, amount: g.targetAmount!, targetDate: g.targetDate, source: 'capex' as const })),
    });
    eq('plan: unmarked it reads as late', plan([goal({ cashCoverage: 0 })]).operations.map(o => o.kind), ['late']);
    eq('plan: paid, nothing is asked', [plan([paid]).needs.length, plan([paid]).operations.length], [0, 0]);

    const others = followGoalsInForecast([], [], [goal(), goal({ id: 'van', name: 'Van' })], [], []);
    const after = followGoalsInForecast(others, [goal()], [paid], [], []);
    eq('its forecast expense goes, the others stay', after.map(e => e.ynabGoalId), ['van']);
    eq('reopened, it is back', followGoalsInForecast(after, [paid], [reopenGoal(paid)], [], []).map(e => e.ynabGoalId).sort(), ['roof', 'van']);
    const off = { ...others[0], enabled: false, erosionAllowed: true };
    eq('its forecast choices are kept to undo', undoPayment(payGoal(goal(), [], TODAY, off)), { goal: reopenGoal(payGoal(goal(), [], TODAY)), allocations: [], expense: off });
    eq('its investments are kept to undo', [paid.releasedAllocations, reopenGoal(paid).releasedAllocations ?? null], [[alloc], null]);
}

// ── A sync does not bring it back ──
{
    const paid = payGoal(goal(), [], TODAY);
    const sync = (date: string | null) => mergeYnabGoalsFromCandidates([paid], [{
        ynabCategoryId: 'roof', ynabCategoryName: 'Roof', parsedName: 'Roof', parsedAmount: 10000, parsedDate: date, parsedSource: 'parsed-name', cashCoverage: 0, action: 'update',
    } as YnabGoalSyncCandidate], { budgetId: 'bud', allocations: [], now: '' }).goals[0];
    eq('same date: still paid', [sync('2030-05-01').archived, sync('2030-05-01').paidAt], [true, TODAY]);
    eq('no date: still paid', sync(null).archived, true);
    eq('a new date: a new expense', [sync('2036-05-01').archived, sync('2036-05-01').paidAt ?? null], [false, null]);
}

// ── Asked, never assumed ──
{
    const hints = (g: YnabGoal, history: YnabMonthSnapshot[], allocations: YnabGoalAllocation[] = []) =>
        paidHints({ goals: [g], allocations, historyOf: () => history, today: TODAY });
    const history = [month('2030-04-01', 500, 0), month('2030-05-01', 500, 9500)];
    eq('spending of the category', goalSpending(history, 'roof'), 9500);
    const found = hints(goal(), history);
    eq('spent: asked', [found[0].reason, detectPaidCapex({ hints: found })[0].urgency], ['spent', 'due']);
    eq('money moved to investments is not a purchase', hints(goal({ targetDate: '2031-01-01' }), history, [alloc]), []);
    eq('date passed: asked', hints(goal(), [])[0].reason, 'date-passed');
    eq('still to come: silent', hints(goal({ targetDate: '2031-01-01' }), []), []);
    eq('cyclical: asked too', hints(goal({ cycle: { years: 5 } }), history)[0].reason, 'spent');
    eq('already paid: silent', hints(payGoal(goal(), [], TODAY), history), []);
}

// ── Cyclical: paid, emptied, starts again toward a target N years later ──
{
    const boiler = goal({ id: 'roof', name: 'Boiler', targetAmount: 6000, targetDate: '2030-08-01', cycle: { years: 5, inflationPercent: 2 } });
    const next = payGoal(boiler, [alloc], TODAY);
    eq('stays open, target N years after the payment', [next.archived, next.paidAt ?? null, next.targetDate, next.targetAmount, next.cycle!.startDate], [false, null, '2035-06-15', 6624, TODAY]);
    eq('undo: exactly the goal it was', { ...undoPayment(next).goal, archived: undefined }, { ...boiler, targetAmount: undefined, targetDate: undefined, ...boiler, archived: undefined });
    eq('undo: back to its cycle and its investments', [undoPayment(next).goal.targetDate, undoPayment(next).goal.targetAmount, undoPayment(next).goal.cycle, undoPayment(next).allocations.length], ['2030-08-01', 6000, boiler.cycle, 1]);

    const fc = followGoalsInForecast(followGoalsInForecast([], [], [boiler], [], []), [boiler], [next], [], []);
    eq('forecast: the next purchase only', fc.map(e => [e.targetDate, e.amount]), [['2035-06-15', 6624]]);
    eq('forecast: and the ones after it', laterPurchases(fc[0], next.cycle, 2045).map(x => x.targetDate), ['2040-06-15', '2045-06-15']);

    // YNAB still carries the old date until its note is updated.
    const read = (amount: number | null, date: string | null) => resolveGoalTarget({ amount, date, name: null, source: 'parsed-name', confidence: 'high' } as never, { amount: null, date: null }, next);
    eq('sync: the cycle that is over does not come back', [read(6000, '2030-08-01').date, read(6000, '2030-08-01').amount], ['2035-06-15', 6624]);
    eq('sync: a date changed in YNAB does', read(7000, '2036-01-01').date, '2036-01-01');

    const spentHistory = [month('2030-06-01', 0, 6000)];
    const ask = (g: YnabGoal, h: YnabMonthSnapshot[]) => paidHints({ goals: [g], allocations: [], historyOf: () => h, today: TODAY }).length;
    eq('asked once: that payment is not read again', [ask(boiler, spentHistory), ask(next, spentHistory)], [1, 0]);
    // Moved on to the next cycle with no payment recorded (its date edited, or renewed).
    const rolled = { ...boiler, targetDate: '2035-05-01' };
    eq('rolled by its date alone: the old purchase is not read again', ask(rolled, [month('2030-05-01', 0, 6500)]), 0);
    eq('renewed, start of the cycle stored: same', ask({ ...rolled, cycle: { ...boiler.cycle!, startDate: '2030-05-01' } }, [month('2030-04-01', 0, 6500)]), 0);
    eq('an older start or payment stored, then the date moved on: same', [
        ask({ ...rolled, cycle: { ...boiler.cycle!, startDate: '2025-05-01' } }, [month('2030-05-01', 0, 6500)]),
        ask({ ...rolled, lastPayment: { paidAt: '2025-05-01', targetSource: 'parsed-name', cycle: boiler.cycle!, allocations: [] } }, [month('2030-05-01', 0, 6500)]),
    ], [0, 0]);
    eq('bought up to three months late: still the old one', ask(rolled, [month('2030-08-01', 0, 6500)]), 0);
    eq('later than that: the new one', ask(rolled, [month('2030-09-01', 0, 6500)]), 1);
    eq('paid one month, out of YNAB the next: not asked again', ask(next, [month('2030-07-01', 0, 6500)]), 0);
    eq('the next payment is', ask(next, [...spentHistory, month('2030-09-01', 0, 6500)]), 1);

    // Plan: 6,000 due Dec 2030, back every 2 years; 20,000 far away; 1,000 a month.
    const plan = (cycle?: { years: number }) => buildWealthPyramid({
        holdings: [], emergencyTarget: 0, earmarks: [], monthlySavings: 1000, now: NOW,
        settings: { ...DEFAULT_WEALTH_PLAN_SETTINGS, returns: { protection: 0, security: 0, growth: 0 } },
        goals: [{ id: 'b', name: 'Boiler', amount: 6000, targetDate: '2030-12-01', source: 'capex', cycle }, { id: 'far', name: 'Far', amount: 20000, targetDate: '2045-01-01', source: 'tool' }],
    });
    const readyOf = (p: ReturnType<typeof plan>, id: string) => p.needs.find(n => n.id === id)!.readyMonth;
    eq('plan: one-off, then the far goal', [readyOf(plan(), 'b'), readyOf(plan(), 'far')], ['2030-12', '2032-08']);
    // Refilled Jan–Jun 2031 for Dec 2032: the far goal waits six more months, then six again in 2033.
    eq('plan: it is saved for again, the far goal waits', [readyOf(plan({ years: 2 }), 'b'), readyOf(plan({ years: 2 }), 'far')], ['2030-12', '2033-08']);
    eq('plan: what it keeps asking for', plan({ years: 2 }).phases.at(-1)!.cyclical, { monthly: 250, names: ['Boiler'] });
}

// ── Monthly savings ──
{
    // 3,000 in, 1,000 of food, 500 a month to the roof; 9,500 paid in May, 8,500 of it saved before.
    const analysis = analyzeSpending([month('2030-04-01', 500, 0), month('2030-05-01', 500, 9500)], { groups: { g: 'variable', c: 'sinking' }, categories: {} });
    eq('income − food − what May took of the 1,000 assigned', analysis.savingsFromIncome / 2, 1500);
    eq('the plan counts that 500 a month as saved', planSavings(analysis, new Set(['roof'])), { monthly: 2000, onGoals: 500 });
    eq('no goal: as Expense Planning says', planSavings(analysis, new Set()), { monthly: 1500, onGoals: 0 });
}
console.log(`\n${checks} checks passed`);
