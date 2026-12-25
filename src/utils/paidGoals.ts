import type { PlannedForecastExpense, YnabGoal, YnabGoalAllocation, YnabMonthSnapshot } from '../types';
import { addYears, cycleStart, nextCycle } from './sinkingFunds';
import type { SpendingAnalysis } from './spendingAnalysis';

/**
 * A goal that has been paid. Its money is gone from the accounts already, so
 * asking for it again (the plan) or taking it out again (the Forecast) would
 * count it twice. Paid = archived, which every reader leaves out, plus the date
 * it was paid: that is what keeps a YNAB sync from bringing it back.
 *
 * A cyclical capex is not closed: paid, it is emptied and starts again, toward
 * its next target N years after the payment (sinkingFunds).
 */

const round = (x: number) => Math.round(x * 100) / 100;

/** What was invested for it is no longer spoken for; kept on the goal, to undo. */
export const payGoal = (goal: YnabGoal, allocations: YnabGoalAllocation[], paidAt: string, expense?: PlannedForecastExpense): YnabGoal => {
    const own = allocations.filter(a => a.ynabGoalId === goal.id);
    const next = nextCycle(goal, paidAt);
    if (!next) return { ...goal, archived: true, paidAt, releasedAllocations: own, ...(expense ? { releasedExpense: expense } : {}) };
    return {
        ...goal, archived: false, targetSource: 'manual-override', targetDate: next.targetDate, cycle: next.cycle,
        ...(next.targetAmount ? { targetAmount: next.targetAmount } : {}),
        lastPayment: { paidAt, targetAmount: goal.targetAmount, targetDate: goal.targetDate, targetSource: goal.targetSource, cycle: goal.cycle!, allocations: own },
    };
};

/** Undoes the payment: a closed goal opens, a cyclical one goes back to the cycle it was in. */
export const reopenGoal = (goal: YnabGoal): YnabGoal => {
    const next: YnabGoal = { ...goal, archived: false };
    delete next.paidAt;
    delete next.releasedAllocations;
    delete next.releasedExpense;
    return next;
};
export const undoPayment = (goal: YnabGoal): { goal: YnabGoal; allocations: YnabGoalAllocation[]; expense?: PlannedForecastExpense } => {
    if (goal.paidAt) return { goal: reopenGoal(goal), allocations: goal.releasedAllocations ?? [], expense: goal.releasedExpense };
    const last = goal.lastPayment;
    if (!last) return { goal, allocations: [] };
    const before: YnabGoal = { ...goal, cycle: last.cycle, targetSource: last.targetSource };
    delete before.lastPayment;
    if (last.targetAmount) before.targetAmount = last.targetAmount; else delete before.targetAmount;
    if (last.targetDate) before.targetDate = last.targetDate; else delete before.targetDate;
    return { goal: before, allocations: last.allocations };
};

/** A new date after a payment is a new expense on the same category: it starts again. */
export const staysPaid = (existing: YnabGoal | null, date: string | null): boolean =>
    !!existing?.paidAt && !(date && date > existing.paidAt && date !== existing.targetDate);

/** € that left a goal's YNAB category over the stored months, refunds taken off. */
export const goalSpending = (history: YnabMonthSnapshot[], goalId: string): number =>
    round(Math.max(0, history.reduce((s, m) => s - (m.categories.find(c => c.categoryId === goalId)?.activityMilliunits ?? 0) / 1000, 0)));

/** Months after a recorded payment in which its money may still leave the category (a card, a late entry). */
const PAYMENT_LAG_MONTHS = 1;
/** With no payment recorded, how late the previous purchase may be on its date (at most a quarter of the cycle). */
const LATE_PURCHASE_MONTHS = 3;

/**
 * The months that can hold the purchase of the current cycle. A cyclical goal
 * may have moved on without its payment being recorded (its date edited, here
 * or in YNAB): what was spent around the start of the cycle paid the one before.
 */
const monthsOfCycle = (history: YnabMonthSnapshot[], goal: YnabGoal) => {
    const paid = goal.lastPayment?.paidAt.slice(0, 10);
    // The date less the cycle too: a stored start stays behind when only the date is moved on.
    const start = [cycleStart(goal), cycleStart({ targetDate: goal.targetDate, cycle: goal.cycle && { ...goal.cycle, startDate: undefined } }), paid]
        .filter((d): d is string => !!d).sort().at(-1);
    if (!start) return history;
    const lag = start === paid ? PAYMENT_LAG_MONTHS : Math.min(LATE_PURCHASE_MONTHS, Math.floor((goal.cycle?.years ?? 0) * 3));
    const last = addYears(start, lag / 12).slice(0, 7);
    return history.filter(m => m.month.slice(0, 7) > last);
};

/** Share of the target that, once out of the category, reads as the purchase. */
export const PAID_SHARE = 0.9;

export type PaidHint = { goal: YnabGoal; reason: 'spent'; spent: number } | { goal: YnabGoal; reason: 'date-passed' };

/**
 * Goals that look paid: most of the target left the YNAB category (money moved
 * to investments leaves it too, and is not a purchase), or the date has passed.
 * Only a question for the user: nothing is closed by itself.
 */
export const paidHints = (input: {
    goals: YnabGoal[];
    allocations: YnabGoalAllocation[];
    historyOf: (budgetId: string) => YnabMonthSnapshot[];
    today: string;
}): PaidHint[] => input.goals
    .filter(g => !g.archived && (g.targetAmount ?? 0) > 0)
    .flatMap((goal): PaidHint[] => {
        const invested = input.allocations.filter(a => a.ynabGoalId === goal.id).reduce((s, a) => s + a.amount, 0);
        const spent = round(goalSpending(monthsOfCycle(input.historyOf(goal.ynabBudgetId), goal), goal.id) - invested);
        if (spent >= goal.targetAmount! * PAID_SHARE) return [{ goal, reason: 'spent', spent }];
        return goal.targetDate && goal.targetDate.slice(0, 10) < input.today ? [{ goal, reason: 'date-passed' }] : [];
    });

/**
 * The monthly savings the plan can place. "Savings from income" takes off what
 * was assigned to a goal and spent on it within the window; for the plan that
 * money WAS saved — it is what filled the goal — so it is added back.
 */
export const planSavings = (analysis: SpendingAnalysis, goalIds: Set<string>): { monthly: number; onGoals: number } => {
    const months = Math.max(1, analysis.monthsCount);
    const spending = [
        ...analysis.macros.structural.categories, ...analysis.macros.variable.categories,
        ...analysis.macros.compressible.categories, ...analysis.macros.sinking.categories, ...analysis.unmappedCategories,
    ];
    const onGoals = spending.filter(c => goalIds.has(c.categoryId))
        .reduce((s, c) => s + Math.min(Math.max(0, c.totalOutflow), Math.max(0, c.totalBudgeted)), 0) / months;
    return { monthly: round(Math.max(0, analysis.savingsFromIncome / months + onGoals)), onGoals: round(onGoals) };
};
