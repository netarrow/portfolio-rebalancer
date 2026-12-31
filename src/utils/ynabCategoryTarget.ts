import type { YnabCategoryTarget, YnabCategoryTargetWrite, YnabGoal } from '../types';

/**
 * The YNAB target of a capex category: what is still to set aside in cash,
 * i.e. the capex target less what is already invested for it, by its date.
 * YNAB then works out the monthly amount, counting the cash already there.
 *
 *  - no target, or one with a single due date: amount and date are set;
 *  - a monthly target (a fixed sum every month): its amount IS the monthly
 *    figure, so it gets what is left divided by the months to go;
 *  - any other recurring target is left alone: there the amount means
 *    something else, and writing a total would ask for it at every turn.
 */
export type CategoryTargetKind = 'none' | 'by-date' | 'monthly' | 'other';

/** The goal fields of PATCH /categories/{id}. */
export interface CategoryTargetPatch {
    goal_target?: number | null;
    goal_target_date?: string | null;
    goal_needs_whole_amount?: boolean;
    goal_frequency?: 'monthly';
}

export const categoryTargetKind = (t: YnabCategoryTarget | null): CategoryTargetKind => {
    if (!t) return 'none';
    if (t.type === 'TB' || t.type === 'TBD') return 'by-date';
    if (t.type === 'MF') return 'monthly';
    if (t.type !== 'NEED') return 'other';
    if (!t.cadence) return 'by-date';
    return t.cadence === 1 && (t.cadenceFrequency ?? 1) === 1 && t.needsWholeAmount === true ? 'monthly' : 'other';
};

/** Reads the target off a category as YNAB returns it; null = it has none. */
export const readCategoryTarget = (c: Record<string, unknown>): YnabCategoryTarget | null => {
    if (typeof c.goal_type !== 'string' || !c.goal_type) return null;
    // goal_target_month is deprecated in favour of goal_target_date.
    const date = c.goal_target_date ?? c.goal_target_month;
    return {
        type: c.goal_type,
        amount: typeof c.goal_target === 'number' ? c.goal_target / 1000 : 0,
        ...(typeof date === 'string' && date ? { date: date.slice(0, 10) } : {}),
        ...(typeof c.goal_cadence === 'number' ? { cadence: c.goal_cadence } : {}),
        ...(typeof c.goal_cadence_frequency === 'number' ? { cadenceFrequency: c.goal_cadence_frequency } : {}),
        ...(typeof c.goal_needs_whole_amount === 'boolean' ? { needsWholeAmount: c.goal_needs_whole_amount } : {}),
    };
};

const monthOf = (iso: string | undefined) => iso?.slice(0, 7);

/** Months left to set money aside, this one and the due one included. */
const monthsToFund = (due: string, today: string): number =>
    (Number(due.slice(0, 4)) - Number(today.slice(0, 4))) * 12 + Number(due.slice(5, 7)) - Number(today.slice(5, 7)) + 1;

export interface CategoryCash {
    /** Available in the category, € */
    balance: number;
    /** Of which assigned this month, €: the monthly figure must not drop as soon as it is assigned. */
    assigned: number;
}

/**
 * What to write, null = already in line (or nothing to say: no amount, no
 * date, a date gone by). Investments move every day: a small drift is let go,
 * or the target would be out of date at every price update.
 */
export const wantedCategoryTarget = (
    goal: Pick<YnabGoal, 'targetAmount' | 'targetDate'>,
    current: YnabCategoryTarget | null,
    invested: number,
    cash: CategoryCash,
    today: string,
): YnabCategoryTargetWrite | null => {
    const total = goal.targetAmount ?? 0;
    const date = goal.targetDate?.slice(0, 10);
    const kind = categoryTargetKind(current);
    if (total <= 0 || !date || kind === 'other') return null;
    const months = monthsToFund(date, today);
    if (months < 1) return null;

    const tolerance = Math.max(10, total * 0.01);
    const left = total - Math.max(0, invested);
    // Whole euros, up: never short of the capex.
    const remaining = left < tolerance ? 0 : Math.ceil(left - 1e-6);

    if (kind === 'monthly') {
        const toFund = Math.max(0, remaining - (cash.balance - cash.assigned));
        const monthly = Math.ceil(toFund / months - 1e-6);
        if (monthly <= 0) return { amount: null };
        return Math.abs(current!.amount - monthly) > Math.max(1, monthly * 0.1) ? { amount: monthly } : null;
    }
    if (remaining === 0) {
        // Nothing left to set aside. A target with no date asks for no monthly amount as it is.
        return current?.date ? { amount: null } : null;
    }
    const inLine = !!current && Math.abs(current.amount - remaining) <= tolerance && monthOf(current.date) === monthOf(date);
    return inLine ? null : { amount: remaining, date };
};

const milli = (eur: number) => Math.round(eur * 1000);

export const categoryTargetPatch = (before: YnabCategoryTarget | null, write: YnabCategoryTargetWrite): CategoryTargetPatch => {
    if (write.amount === null) return { goal_target: null };
    return {
        goal_target: milli(write.amount),
        ...(write.date ? { goal_target_date: write.date } : {}),
        // A new one counts the cash already in the category ("refill up to").
        ...(before ? {} : { goal_needs_whole_amount: false }),
    };
};

/** Puts back the target a write replaced. */
export const restoreTargetPatch = (before: YnabCategoryTarget | null, write: YnabCategoryTargetWrite): CategoryTargetPatch => {
    if (!before) return { goal_target: null };
    const monthly = categoryTargetKind(before) === 'monthly';
    const patch: CategoryTargetPatch = { goal_target: milli(before.amount), ...(monthly ? {} : { goal_target_date: before.date ?? null }) };
    if (write.amount !== null) return patch;
    // The write had removed it: it is created again, of the same kind.
    return monthly
        ? { ...patch, goal_frequency: 'monthly', goal_needs_whole_amount: true }
        : { ...patch, goal_needs_whole_amount: before.needsWholeAmount ?? false };
};

/** Whether YNAB took the target as asked: a total must never end up repeating every month. */
export const targetTaken = (write: YnabCategoryTargetWrite, saved: YnabCategoryTarget | null): boolean => {
    if (write.amount === null) return saved === null;
    if (!saved || milli(saved.amount) !== milli(write.amount)) return false;
    return !write.date || (categoryTargetKind(saved) === 'by-date' && monthOf(saved.date) === monthOf(write.date));
};
