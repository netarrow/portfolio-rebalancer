// Known-answer checks for the YNAB target of a capex category: the capex target
// less what is invested, by its date; never shrinking at the next sync, never a
// total on a target that repeats, always possible to put back.
// Run with: npx esbuild scripts/verify-capex-targets.ts --bundle --format=esm --platform=node | node --input-type=module
import { categoryTargetKind, categoryTargetPatch, readCategoryTarget, restoreTargetPatch, targetTaken, wantedCategoryTarget } from '../src/utils/ynabCategoryTarget';
import { buildCapexNoteRows, capexNotesOutOfDate, type CapexCoverage } from '../src/utils/ynabCapexNotes';
import { nativeGoalTarget, parseGoalDescriptor } from '../src/utils/ynabGoalParser';
import { resolveGoalTarget } from '../src/utils/ynabGoalSync';
import type { YnabCategoryTarget, YnabGoal } from '../src/types';

const check = (label: string, actual: unknown, expected: unknown) => {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
    console.log(`ok ${label} = ${a}`);
};

const today = '2026-12-15';
const car = { targetAmount: 12000, targetDate: '2028-06-30' };
const noCash = { balance: 0, assigned: 0 };
const byDate = (amount: number, date?: string): YnabCategoryTarget => ({ type: 'NEED', amount, cadence: 0, needsWholeAmount: false, ...(date ? { date } : {}) });
const mf = (amount: number): YnabCategoryTarget => ({ type: 'MF', amount });
const want = (current: YnabCategoryTarget | null, invested: number, cash = noCash, goal: { targetAmount?: number; targetDate?: string } = car) =>
    wantedCategoryTarget(goal, current, invested, cash, today);

// Kinds
check('kinds', [null, byDate(1), { type: 'TB', amount: 1 }, { type: 'TBD', amount: 1 }, mf(1), { type: 'DEBT', amount: 1 }].map(t => categoryTargetKind(t as YnabCategoryTarget | null)),
    ['none', 'by-date', 'by-date', 'by-date', 'monthly', 'other']);
check('NEED monthly set aside', categoryTargetKind({ type: 'NEED', amount: 1, cadence: 1, cadenceFrequency: 1, needsWholeAmount: true }), 'monthly');
check('NEED monthly refill', categoryTargetKind({ type: 'NEED', amount: 1, cadence: 1, needsWholeAmount: false }), 'other');
check('NEED yearly', categoryTargetKind({ type: 'NEED', amount: 1, cadence: 13, needsWholeAmount: true }), 'other');

// By date
check('created, invested off', want(null, 5000), { amount: 7000, date: '2028-06-30' });
check('nothing invested', want(null, 0), { amount: 12000, date: '2028-06-30' });
check('updated', want(byDate(12000, '2028-06-30'), 5000), { amount: 7000, date: '2028-06-30' });
check('in line', want(byDate(7000, '2028-06-01'), 5000), null);
check('small market move let go', want(byDate(7000, '2028-06-30'), 5100), null);
check('bigger move', want(byDate(7000, '2028-06-30'), 5200), { amount: 6800, date: '2028-06-30' });
check('date moved', want(byDate(7000, '2029-06-30'), 5000), { amount: 7000, date: '2028-06-30' });
check('cash does not lower it: YNAB counts it', want(null, 5000, { balance: 3000, assigned: 0 }), { amount: 7000, date: '2028-06-30' });
check('fully invested', want(byDate(7000, '2028-06-30'), 12500), { amount: null });
check('fully invested, none there', want(null, 12000), null);
check('undated target, fully invested', want({ type: 'TB', amount: 12000 }, 12000), null);
check('no date', want(null, 0, noCash, { targetAmount: 100 }), null);
check('no amount', want(null, 0, noCash, { targetDate: '2028-01-01' }), null);
check('gone by', want(null, 0, noCash, { targetAmount: 100, targetDate: '2026-11-30' }), null);
check('due this month', want(null, 0, noCash, { targetAmount: 100, targetDate: '2026-12-31' }), { amount: 100, date: '2026-12-31' });
check('recurring left alone', want({ type: 'NEED', amount: 50, cadence: 13 }, 5000), null);

// Monthly: Dec 2026 → Jun 2028 = 19 months
check('monthly', want(mf(1000), 5000), { amount: 369 });
check('monthly, cash counted', want(mf(1000), 5000, { balance: 3200, assigned: 0 }), { amount: 200 });
check('monthly, steady once assigned', want(mf(200), 5000, { balance: 3400, assigned: 200 }), null);
check('monthly, done', want(mf(200), 12000), { amount: null });

// Patches
check('patch create', categoryTargetPatch(null, { amount: 7000, date: '2028-06-30' }), { goal_target: 7000000, goal_target_date: '2028-06-30', goal_needs_whole_amount: false });
check('patch update', categoryTargetPatch(byDate(1), { amount: 7000, date: '2028-06-30' }), { goal_target: 7000000, goal_target_date: '2028-06-30' });
check('patch monthly', categoryTargetPatch(mf(1), { amount: 200 }), { goal_target: 200000 });
check('patch remove', categoryTargetPatch(byDate(1), { amount: null }), { goal_target: null });
check('restore none', restoreTargetPatch(null, { amount: 7000 }), { goal_target: null });
check('restore by date', restoreTargetPatch(byDate(12000, '2028-06-30'), { amount: 7000 }), { goal_target: 12000000, goal_target_date: '2028-06-30' });
check('restore undated', restoreTargetPatch({ type: 'TB', amount: 5 }, { amount: 7 }), { goal_target: 5000, goal_target_date: null });
check('restore removed monthly', restoreTargetPatch(mf(200), { amount: null }), { goal_target: 200000, goal_frequency: 'monthly', goal_needs_whole_amount: true });

// What YNAB saved
check('taken', targetTaken({ amount: 7000, date: '2028-06-30' }, byDate(7000, '2028-06-30')), true);
check('made monthly: refused', targetTaken({ amount: 7000, date: '2028-06-30' }, { ...byDate(7000, '2028-06-30'), cadence: 1 }), false);
check('date dropped: refused', targetTaken({ amount: 7000, date: '2028-06-30' }, byDate(7000)), false);
check('removed', [targetTaken({ amount: null }, null), targetTaken({ amount: null }, byDate(1))], [true, false]);
check('read', readCategoryTarget({ goal_type: 'NEED', goal_target: 7000000, goal_target_date: '2028-06-30', goal_target_month: null, goal_cadence: 0, goal_needs_whole_amount: false }),
    { type: 'NEED', amount: 7000, date: '2028-06-30', cadence: 0, needsWholeAmount: false });
check('read none', readCategoryTarget({ goal_type: null, goal_target: 0 }), null);

// Rows
const goal: YnabGoal = { id: 'C', ynabBudgetId: 'b', name: 'Car', cashCoverage: 0, targetSource: 'ynab-goal', lastSyncedAt: '', ...car };
const cov: CapexCoverage = { tagOf: () => true, investedOf: () => 5000 };
const state = (target: YnabCategoryTarget | null) => ({ target, ...noCash });
const [row] = buildCapexNoteRows([goal], new Map([['C', { note: null, rawName: 'Car', targetState: state(byDate(12000, '2028-06-30')) }]]), cov, today);
check('row', [row.status, row.after, row.nameAfter, row.targetAfter], ['write', '[PRB] target: 12000€ · due: 2028-06-30', 'Car [Invested]', { amount: 7000, date: '2028-06-30' }]);

// The next sync still reads the whole capex, not what is left.
const back = resolveGoalTarget(parseGoalDescriptor('Car', row.after), nativeGoalTarget({ goalType: 'NEED', goalTargetMilliunits: 7000000, goalTargetMonth: '2028-06-30', goalCadence: 0 }), goal);
check('next sync keeps the total', [back.amount, back.date], [12000, '2028-06-30']);
const note = row.after!;
const settled: YnabGoal = { ...goal, ynabNote: note, ynabInvestedTag: true, ynabTargetState: state(byDate(7000, '2028-06-30')) };
check('settled', capexNotesOutOfDate([settled], cov, today).length, 0);
check('invested more: out of date', capexNotesOutOfDate([settled], { ...cov, investedOf: () => 8000 }, today).length, 1);
check('target never read: not judged', capexNotesOutOfDate([{ ...settled, ynabTargetState: undefined }], cov, today).length, 0);
const edited = buildCapexNoteRows([settled], new Map([['C', { note: '[PRB] target: 9000€ · due: 2028-06-30', rawName: 'Car [Invested]', targetState: state(byDate(12000, '2028-06-30')) }]]), cov, today);
check('line edited in YNAB: target waits for the sync', edited.map(r => [r.status, r.targetAfter]), [['changed-in-ynab', null]]);
const yearly = buildCapexNoteRows([settled], new Map([['C', { note, rawName: 'Car [Invested]', targetState: state({ type: 'NEED', amount: 50, cadence: 13 }) }]]), cov, today);
check('recurring shown, not written', yearly.map(r => [r.status, r.targetAfter]), [['recurring-target', null]]);
console.log('all capex target checks passed');
