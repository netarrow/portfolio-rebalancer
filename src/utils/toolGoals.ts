import type {
    PlannedForecastExpense, Portfolio, WealthGoalMeta, YnabGoal, YnabGoalAllocation,
} from '../types';
import { reopenGoal } from './paidGoals';
import { buildPlannedForecastExpenses, isForecastableYnabGoal } from './plannedForecastExpenses';

/**
 * Goals created in the tool live in the same list as the planned capex read
 * from YNAB, so everything that reads those (Forecast, Expense Planning,
 * Security Buffer, investment plan, amount targets…) reads them too. What
 * tells them apart is `origin: 'tool'`: YNAB has no category for them, so a
 * sync never drops them and nothing about them is ever written to YNAB.
 */
export const isToolGoal = (g: Pick<YnabGoal, 'origin'>): boolean => g.origin === 'tool';

/** Goals of a budget, plus the ones that belong to none because they were created here. */
export const goalInBudget = (g: YnabGoal, budgetId: string | undefined): boolean => isToolGoal(g) || g.ynabBudgetId === budgetId;

export const makeToolGoal = (input: { id: string; name: string; amount: number; targetDate?: string }, now = new Date().toISOString()): YnabGoal => ({
    id: input.id, ynabBudgetId: '', name: input.name, targetAmount: input.amount,
    ...(input.targetDate ? { targetDate: input.targetDate } : {}),
    cashCoverage: 0, targetSource: 'manual-override', lastSyncedAt: now, origin: 'tool',
});

/**
 * The Forecast's planned expenses after the goals changed. An expense follows
 * its goal's name, amount and date and goes away with it; a goal that is new,
 * or has just got a date and an amount, comes in. One the user removed from the
 * Forecast stays out, and every other choice made there is kept.
 */
export function followGoalsInForecast(
    expenses: PlannedForecastExpense[],
    before: YnabGoal[],
    after: YnabGoal[],
    allocations: YnabGoalAllocation[],
    portfolios: Portfolio[],
): PlannedForecastExpense[] {
    const was = new Map(before.map(g => [g.id, g]));
    const is = new Map(after.map(g => [g.id, g]));
    const kept = expenses.flatMap((e): PlannedForecastExpense[] => {
        const g = is.get(e.ynabGoalId);
        if (!g) return was.has(e.ynabGoalId) ? [] : [e];
        if (!isForecastableYnabGoal(g)) return [];
        return e.description === g.name && e.amount === g.targetAmount && e.targetDate === g.targetDate
            ? [e] : [{ ...e, description: g.name, amount: g.targetAmount!, targetDate: g.targetDate! }];
    });
    const have = new Set(kept.map(e => e.ynabGoalId));
    const incoming = after.filter(g => {
        const old = was.get(g.id);
        return !have.has(g.id) && (!old || !isForecastableYnabGoal(old));
    });
    return [...kept, ...buildPlannedForecastExpenses(incoming, allocations, portfolios)]
        .sort((a, b) => a.targetDate.localeCompare(b.targetDate));
}

/**
 * Expenses left behind by goals changed before the Forecast followed them (an
 * older version, a restored backup): name, amount and date are brought up to
 * date, nothing is added or removed. The same list when all is in step.
 */
export function alignForecastWithGoals(expenses: PlannedForecastExpense[], goals: YnabGoal[]): PlannedForecastExpense[] {
    const byId = new Map(goals.filter(isForecastableYnabGoal).map(g => [g.id, g]));
    let changed = false;
    const next = expenses.map(e => {
        const g = byId.get(e.ynabGoalId);
        if (!g || (e.description === g.name && e.amount === g.targetAmount && e.targetDate === g.targetDate)) return e;
        changed = true;
        return { ...e, description: g.name, amount: g.targetAmount!, targetDate: g.targetDate! };
    });
    return changed ? next.sort((a, b) => a.targetDate.localeCompare(b.targetDate)) : expenses;
}

export interface GoalLinkState {
    goals: YnabGoal[];
    allocations: YnabGoalAllocation[];
    expenses: PlannedForecastExpense[] | null;
    goalMeta: Record<string, WealthGoalMeta>;
}

/**
 * A goal created here turns out to have a YNAB category: the two become one,
 * under the category's id. YNAB's name, cash and target win (the goal fills
 * what is missing); investments, Forecast choices and notes move over.
 */
export function linkGoalToCategory(state: GoalLinkState, goalId: string, category: YnabGoal): GoalLinkState {
    const goal = state.goals.find(g => g.id === goalId);
    if (!goal || !isToolGoal(goal) || category.id === goalId) return state;
    const amount = category.targetAmount ?? goal.targetAmount;
    const date = category.targetDate ?? goal.targetDate;
    const cycle = category.cycle ?? goal.cycle;
    const filled = amount !== category.targetAmount || date !== category.targetDate;
    const merged: YnabGoal = {
        ...reopenGoal(category),
        ...(amount !== undefined ? { targetAmount: amount } : {}), ...(date ? { targetDate: date } : {}), ...(cycle ? { cycle } : {}),
        ...(filled ? { targetSource: 'manual-override' as const } : {}),
    };
    const goalMeta = { ...state.goalMeta };
    const meta = { ...goalMeta[goalId], ...goalMeta[category.id] };
    delete goalMeta[goalId];
    if (Object.keys(meta).length > 0) goalMeta[category.id] = meta;

    const own = state.expenses?.find(e => e.ynabGoalId === goalId);
    const theirs = state.expenses?.some(e => e.ynabGoalId === category.id);
    return {
        goals: [...state.goals.filter(g => g.id !== goalId && g.id !== category.id), merged],
        allocations: state.allocations.map(a => a.ynabGoalId === goalId ? { ...a, ynabGoalId: category.id } : a),
        expenses: state.expenses && [
            ...state.expenses.filter(e => e.ynabGoalId !== goalId),
            ...(own && !theirs && isForecastableYnabGoal(merged)
                ? [{ ...own, id: merged.id, ynabGoalId: merged.id, description: merged.name, amount: merged.targetAmount!, targetDate: merged.targetDate! }] : []),
        ].sort((a, b) => a.targetDate.localeCompare(b.targetDate)),
        goalMeta,
    };
}
