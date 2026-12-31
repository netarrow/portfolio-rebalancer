import type { YnabCategoryTargetState, YnabCategoryTargetWrite, YnabGoal } from '../types';
import { categoryTargetKind, wantedCategoryTarget } from './ynabCategoryTarget';
import { formatPrbLine, parsePrbLine, upsertPrbLine, withInvestedTag, type PrbLine } from './ynabGoalParser';

/**
 * What the YNAB Writeback keeps on each capex category:
 *  - in its note, the [PRB] line with the target set in the tool. A line
 *    edited in YNAB wins: it is not overwritten, the next sync takes it;
 *  - on its name, the "[Invested]" postfix while part of the capex is
 *    invested and its YNAB cash alone does not cover it;
 *  - in its YNAB target, what is left to set aside in cash by its date, the
 *    invested part taken off (see utils/ynabCategoryTarget). Only next to an
 *    up-to-date [PRB] line: without it the next sync would read what is left
 *    as the whole cost of the capex.
 */
export type CapexNoteStatus = 'write' | 'changed-in-ynab' | 'recurring-target' | 'missing';

/** How each capex is held today. */
export interface CapexCoverage {
    /** Wants the "[Invested]" postfix. */
    tagOf: (goalId: string) => boolean;
    /** What is invested for it, €. */
    investedOf: (goalId: string) => number;
}

export interface CapexNoteRow {
    goalId: string;
    name: string;
    /** The note now, and what it becomes; `after` null = left as it is. */
    before: string | null;
    after: string | null;
    /** The name now, and what it becomes; `nameAfter` null = left as it is. */
    nameBefore: string;
    nameAfter: string | null;
    /** The [PRB] line was edited in YNAB since the last sync. */
    noteEditedInYnab: boolean;
    /** The YNAB target now (absent = not read), and what it becomes; null = left as it is. */
    targetBefore?: YnabCategoryTargetState;
    targetAfter: YnabCategoryTargetWrite | null;
    /** It repeats in a way the tool cannot adjust: left to be changed in YNAB. */
    targetRecurring: boolean;
    /** What is invested, taken off the target. */
    invested: number;
    status: CapexNoteStatus;
}

/** Category as just read from YNAB: its note and its name as YNAB has it. */
export interface FreshCapexCategory {
    note: string | null;
    rawName: string;
    targetState?: YnabCategoryTargetState;
}

/** Wants the "[Invested]" postfix: partly invested, and cash alone falls short. */
export const wantsInvestedTag = (row: { invested: number; cash: number; target: number }): boolean =>
    row.invested > 0.5 && !(row.target > 0 && row.cash >= row.target);

const samePrb = (a: PrbLine | null, b: PrbLine | null) =>
    (a?.amount ?? null) === (b?.amount ?? null) && (a?.date ?? null) === (b?.date ?? null);

const goalPrb = (g: YnabGoal): PrbLine => ({ amount: g.targetAmount ?? null, date: g.targetDate?.slice(0, 10) ?? null });

const hasTarget = (g: YnabGoal) => g.targetAmount != null || !!g.targetDate;

const localToday = () => new Date().toLocaleDateString('sv-SE');

const targetChange = (g: YnabGoal, state: YnabCategoryTargetState | undefined, coverage: CapexCoverage, today: string) =>
    state ? wantedCategoryTarget(g, state.target, coverage.investedOf(g.id), state, today) : null;

/** Capex of the goals group, still active. */
const candidates = (goals: YnabGoal[]) => goals.filter(g => !g.archived && g.origin !== 'category' && g.origin !== 'tool');

/** What the stored notes and names say is out of date: no reading of YNAB needed. */
export const capexNotesOutOfDate = (goals: YnabGoal[], coverage: CapexCoverage, today: string = localToday()): YnabGoal[] =>
    candidates(goals).filter(g =>
        (hasTarget(g) && !samePrb(parsePrbLine(g.ynabNote), goalPrb(g)))
        || !!g.ynabInvestedTag !== coverage.tagOf(g.id)
        || targetChange(g, g.ynabTargetState, coverage, today) !== null);

/**
 * What to write, from the categories just read from YNAB (absent = the
 * category is gone from the capex group).
 */
export const buildCapexNoteRows = (
    goals: YnabGoal[],
    fresh: Map<string, FreshCapexCategory>,
    coverage: CapexCoverage,
    today: string = localToday(),
): CapexNoteRow[] =>
    candidates(goals).flatMap((g): CapexNoteRow[] => {
        const cat = fresh.get(g.id);
        if (!cat) {
            const touches = hasTarget(g) || coverage.tagOf(g.id);
            return touches ? [{ goalId: g.id, name: g.name, before: g.ynabNote ?? null, after: null, nameBefore: g.name, nameAfter: null, noteEditedInYnab: false, targetAfter: null, targetRecurring: false, invested: coverage.investedOf(g.id), status: 'missing' }] : [];
        }
        const before = cat.note;
        const now = parsePrbLine(before);
        const target = goalPrb(g);
        let after: string | null = null;
        let noteEditedInYnab = false;
        if (hasTarget(g) && !samePrb(now, target)) {
            if (now && !samePrb(now, parsePrbLine(g.ynabNote))) noteEditedInYnab = true;
            else after = upsertPrbLine(before, formatPrbLine(target.amount, target.date));
        }
        const wanted = withInvestedTag(cat.rawName, coverage.tagOf(g.id));
        const nameAfter = wanted !== cat.rawName ? wanted : null;
        const targetAfter = noteEditedInYnab ? null : targetChange(g, cat.targetState, coverage, today);
        const targetRecurring = !noteEditedInYnab && g.targetAmount != null && !!g.targetDate
            && categoryTargetKind(cat.targetState?.target ?? null) === 'other';
        const writes = after !== null || nameAfter !== null || targetAfter !== null;
        if (!writes && !noteEditedInYnab && !targetRecurring) return [];
        const status: CapexNoteStatus = writes ? 'write' : noteEditedInYnab ? 'changed-in-ynab' : 'recurring-target';
        return [{ goalId: g.id, name: g.name, before, after, nameBefore: cat.rawName, nameAfter, noteEditedInYnab, targetBefore: cat.targetState, targetAfter, targetRecurring, invested: coverage.investedOf(g.id), status }];
    });
