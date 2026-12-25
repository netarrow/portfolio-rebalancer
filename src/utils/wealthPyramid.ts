/**
 * The Goal Pyramid: which holding pays for which goal, and what to do to stay
 * on plan. Three levels, each with what it must hold and what sits on it:
 *
 *  - PROTECTION — the emergency fund;
 *  - SECURITY   — the goals due within the horizon (7 years by default) and
 *                 the psychological buffer of the Security Buffer target;
 *  - GROWTH     — the goals further out.
 *
 * Every holding is placed on one level (by the role of its portfolio, or by
 * hand). Inside a level the money goes first to the goals it is already
 * allocated to, then to the others, nearest date first. What a level has
 * beyond its needs goes up to the next one, never down.
 *
 * From there the monthly savings fill one level at a time, bottom up, month by
 * month: that says when each goal is ready, and what to fund in which period.
 *
 * Pure: nothing is recorded here. See scripts/verify-wealth-pyramid.ts.
 */
import type {
    AssetClass, SinkingCycle, WealthGoalMeta, WealthGoalPriority, WealthLevel, WealthPlace, WealthPlanSettings,
} from '../types';
import { DEFAULT_WEALTH_PLAN_SETTINGS } from '../types';
import { nextCycle } from './sinkingFunds';
import type { OperationTodo } from './operationsQueue';

export const WEALTH_LEVELS: WealthLevel[] = ['protection', 'security', 'growth'];
export const WEALTH_LEVEL_LABEL: Record<WealthLevel, string> = { protection: 'Protection', security: 'Security', growth: 'Growth' };
const RANK: Record<WealthLevel, number> = { protection: 0, security: 1, growth: 2 };

export const FUND_GOAL_ID = '__fund__';
export const BUFFER_GOAL_ID = '__buffer__';

/** Differences below this (€) are not worth an operation. */
export const WEALTH_TOLERANCE = 100;
const MAX_MONTHS = 600;
const EPS = 0.005;
const round = (x: number) => Math.round(x * 100) / 100;
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

// ── Settings ────────────────────────────────────────────────────────

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const PLACES = new Set<unknown>(['protection', 'security', 'growth', 'outside', 'tray']);
const positive = (v: unknown): number | undefined => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;

/** Stored or restored settings, whatever their shape: unreadable parts fall back to the defaults. */
export function normalizeWealthPlanSettings(raw: unknown): WealthPlanSettings {
    const d = DEFAULT_WEALTH_PLAN_SETTINGS;
    if (!isObject(raw)) return d;
    const returns = isObject(raw.returns) ? raw.returns : {};
    const rate = (l: WealthLevel) => typeof returns[l] === 'number' && Number.isFinite(returns[l]) ? returns[l] as number : d.returns[l];
    const emergencyTarget = positive(raw.emergencyTarget);
    return {
        horizonYears: positive(raw.horizonYears) || d.horizonYears,
        ...(emergencyTarget !== undefined ? { emergencyTarget } : {}),
        returns: { protection: rate('protection'), security: rate('security'), growth: rate('growth') },
        placements: isObject(raw.placements)
            ? Object.fromEntries(Object.entries(raw.placements).filter(([, v]) => PLACES.has(v))) as Record<string, WealthPlace> : {},
        goalMeta: isObject(raw.goalMeta)
            ? Object.fromEntries(Object.entries(raw.goalMeta).filter(([, v]) => isObject(v))) as Record<string, WealthGoalMeta> : {},
    };
}

/** The plan drives to-dos only once the user has set something in it. */
export const isWealthPlanInUse = (s: WealthPlanSettings): boolean =>
    Object.keys(s.placements).length > 0 || Object.keys(s.goalMeta).length > 0 || s.emergencyTarget !== undefined;

// ── Input ───────────────────────────────────────────────────────────

export interface WealthHolding {
    key: string;
    kind: 'asset' | 'cash';
    label: string;
    value: number;
    /** Portfolio, or account for cash. */
    where: string;
    assetClass?: AssetClass;
    quantity?: number;
    price?: number;
    gain?: number;
    gainPercent?: number;
    /** Where it goes unless placed by hand: 'tray' when nothing says so. */
    defaultPlace: WealthPlace;
}

/** Money already allocated to a goal, on one of these holdings. */
export interface WealthEarmark { goalId: string; amount: number; keys: string[] }

export interface WealthGoalInput {
    id: string;
    name: string;
    amount: number;
    targetDate?: string;
    source: 'fund' | 'buffer' | 'capex' | 'tool';
    /** It comes back: once paid it is emptied and saved for again. */
    cycle?: SinkingCycle;
}

export interface WealthPac { planId: string; name: string; monthly: number; level: WealthLevel | null }

export interface WealthPyramidInput {
    holdings: WealthHolding[];
    goals: WealthGoalInput[];
    emergencyTarget: number;
    /** Psychological buffer: money kept in Security and never spent. */
    bufferTarget?: number;
    earmarks: WealthEarmark[];
    monthlySavings: number;
    pacs?: WealthPac[];
    settings: WealthPlanSettings;
    now: Date;
}

// ── Output ──────────────────────────────────────────────────────────

export type WealthGoalStatus = 'ready' | 'on-time' | 'within-flex' | 'late' | 'no-date' | 'never';

export interface WealthNeed extends WealthGoalInput {
    level: WealthLevel;
    priority?: WealthGoalPriority;
    flexYears: number;
    why?: string;
    /** Of the target, what is set aside today, once the surpluses have been moved up. */
    funded: number;
    /** Of which, by the level the money sits on today. */
    fundedFrom: Record<WealthLevel, number>;
    gap: number;
    /** 'YYYY-MM' it is fully set aside; null = never at this pace. */
    readyMonth: string | null;
    status: WealthGoalStatus;
}

export interface WealthLevelReport {
    level: WealthLevel;
    value: number;
    need: number;
    /** max(0, need − value). */
    missing: number;
    percent: number;
    needs: WealthNeed[];
    holdings: WealthHolding[];
}

/** A stretch of months whose savings go (mostly) to one level. */
export interface WealthPhase {
    from: string;
    /** null = from there on. */
    to: string | null;
    level: WealthLevel;
    goals: { id: string; name: string }[];
    monthly: number;
    /** After every goal: what the ones that come back keep asking for, a month. */
    cyclical?: { monthly: number; names: string[] };
}

export type WealthOperation =
    | { kind: 'place'; amount: number; count: number }
    | { kind: 'surplus'; from: WealthLevel; to: WealthLevel; amount: number }
    | { kind: 'derisk'; goalId: string; name: string; amount: number }
    | { kind: 'pac'; amount: number; level: WealthLevel; plans: { id: string; name: string }[] }
    | { kind: 'late'; goalId: string; name: string; readyMonth: string | null; targetDate: string };

/** Later: the month a goal gets within the horizon, and its money moves to Security. */
export interface WealthCrossing { goalId: string; name: string; month: string }

export interface WealthPyramid {
    levels: Record<WealthLevel, WealthLevelReport>;
    tray: WealthHolding[];
    outside: WealthHolding[];
    placeOf: Record<string, WealthPlace>;
    needs: WealthNeed[];
    total: number;
    /** Money on a level that no goal asks for. */
    free: Record<WealthLevel, number>;
    phases: WealthPhase[];
    operations: WealthOperation[];
    crossings: WealthCrossing[];
    monthlySavings: number;
}

// ── Dates, in whole months ──────────────────────────────────────────

const monthIndex = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1;
const monthOf = (index: number) => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;

/** The usual level of an instrument, by its nature. */
export const suggestedPlace = (h: Pick<WealthHolding, 'kind' | 'assetClass'>): WealthPlace => {
    if (h.kind === 'cash' || h.assetClass === 'Cash') return 'protection';
    if (h.assetClass === 'Bond') return 'security';
    if (h.assetClass === 'PensionFund') return 'outside';
    return 'growth';
};

const levelAt = (targetDate: string | undefined, month: number, horizonYears: number): WealthLevel =>
    targetDate && monthIndex(targetDate) - month <= horizonYears * 12 ? 'security' : 'growth';

/** Due soon enough to be kept on Security. */
export const withinHorizon = (targetDate: string | undefined, now: Date, horizonYears: number): boolean =>
    levelAt(targetDate, now.getFullYear() * 12 + now.getMonth(), horizonYears) === 'security';

/** Bottom up; the buffer after the dated goals of Security; then by date, essential first. */
const compareNeeds = (a: Orderable, b: Orderable): number =>
    RANK[a.level] - RANK[b.level]
    || Number(a.source === 'buffer') - Number(b.source === 'buffer')
    || (a.targetDate ?? '9999').localeCompare(b.targetDate ?? '9999')
    || Number(a.priority === 'enhancement') - Number(b.priority === 'enhancement')
    || a.name.localeCompare(b.name);
type Orderable = Pick<WealthNeed, 'level' | 'source' | 'targetDate' | 'priority' | 'name'>;

// ── Engine ──────────────────────────────────────────────────────────

export function buildWealthPyramid(input: WealthPyramidInput): WealthPyramid {
    const { settings } = input;
    const start = input.now.getFullYear() * 12 + input.now.getMonth();
    const monthlySavings = Math.max(0, input.monthlySavings);

    // Where every holding sits.
    const holdings = input.holdings.filter(h => h.value > EPS);
    const placeOf = Object.fromEntries(holdings.map(h => [h.key, settings.placements[h.key] ?? h.defaultPlace]));
    const at = (p: WealthPlace) => holdings.filter(h => placeOf[h.key] === p).sort((a, b) => b.value - a.value);
    const valueOf = (l: WealthLevel) => sum(at(l).map(h => h.value));

    // What the money is for.
    const need = (g: WealthGoalInput, level: WealthLevel): WealthNeed => {
        const meta = settings.goalMeta[g.id] ?? {};
        return {
            ...g, level, priority: meta.priority, flexYears: Math.max(0, meta.flexYears ?? 0), why: meta.why,
            funded: 0, fundedFrom: { protection: 0, security: 0, growth: 0 }, gap: g.amount, readyMonth: null, status: 'never',
        };
    };
    const needs = input.goals.filter(g => g.amount > EPS).map(g => need(g, levelAt(g.targetDate, start, settings.horizonYears)));
    if (input.emergencyTarget > EPS) needs.push(need({ id: FUND_GOAL_ID, name: 'Emergency fund', amount: input.emergencyTarget, source: 'fund' }, 'protection'));
    if ((input.bufferTarget ?? 0) > EPS) needs.push(need({ id: BUFFER_GOAL_ID, name: 'Psychological buffer', amount: input.bufferTarget!, source: 'buffer' }, 'security'));
    needs.sort(compareNeeds);

    // 1. Allocated money, on the holdings it was allocated on. The emergency
    //    fund comes first: only what Protection has beyond it can serve a goal.
    const left = new Map(holdings.map(h => [h.key, h.value]));
    let protectionSpare = Math.max(0, valueOf('protection') - Math.max(0, input.emergencyTarget));
    const give = (n: WealthNeed, level: WealthLevel, amount: number) => {
        n.funded += amount;
        n.fundedFrom[level] += amount;
        n.gap = Math.max(0, n.amount - n.funded);
    };
    needs.forEach(n => input.earmarks.filter(e => e.goalId === n.id).forEach(e => {
        let ask = Math.min(Math.max(0, e.amount), n.gap);
        // An allocation on a whole portfolio is read on the goal's own level first, then on the safer ones.
        const order = (key: string) => {
            const l = placeOf[key] as WealthLevel;
            return l === n.level ? 0 : RANK[l] < RANK[n.level] ? 1 : 2;
        };
        [...new Set(e.keys)]
            .filter(k => left.has(k) && (WEALTH_LEVELS as WealthPlace[]).includes(placeOf[k]))
            .sort((a, b) => order(a) - order(b))
            .forEach(k => {
                const level = placeOf[k] as WealthLevel;
                const used = Math.min(ask, left.get(k)!, level === 'protection' ? protectionSpare : Infinity);
                if (used <= 0) return;
                if (level === 'protection') protectionSpare -= used;
                left.set(k, left.get(k)! - used);
                ask -= used;
                give(n, level, used);
            });
    }));

    // 2. The rest of each level, to its own needs in order…
    const pool = Object.fromEntries(WEALTH_LEVELS.map(l => [l, sum(at(l).map(h => left.get(h.key)!))])) as Record<WealthLevel, number>;
    const pour = (from: WealthLevel, to: WealthLevel): number => {
        let moved = 0;
        needs.filter(n => n.level === to).forEach(n => {
            const used = Math.min(pool[from], n.gap);
            if (used <= 0) return;
            pool[from] -= used;
            moved += used;
            give(n, from, used);
        });
        return moved;
    };
    WEALTH_LEVELS.forEach(l => pour(l, l));
    // 3. …and what it has beyond them to the levels above, never below.
    const operations: WealthOperation[] = [];
    ([['protection', 'security'], ['protection', 'growth'], ['security', 'growth']] as [WealthLevel, WealthLevel][]).forEach(([from, to]) => {
        const amount = round(pour(from, to));
        if (amount >= WEALTH_TOLERANCE) operations.push({ kind: 'surplus', from, to, amount });
    });

    // Money allocated to a goal due soon, but still on Growth.
    needs.filter(n => n.level === 'security' && n.source !== 'buffer' && n.fundedFrom.growth >= WEALTH_TOLERANCE)
        .forEach(n => operations.push({ kind: 'derisk', goalId: n.id, name: n.name, amount: round(n.fundedFrom.growth) }));

    const phases = project(needs, start, monthlySavings, settings);

    needs.forEach(n => {
        n.funded = round(n.funded);
        n.gap = round(n.gap);
        WEALTH_LEVELS.forEach(l => { n.fundedFrom[l] = round(n.fundedFrom[l]); });
        if (n.readyMonth === null) n.status = 'never';
        else if (monthIndex(n.readyMonth) <= start) n.status = 'ready';
        else if (!n.targetDate) n.status = 'no-date';
        else {
            const late = monthIndex(n.readyMonth) - monthIndex(n.targetDate);
            n.status = late <= 0 ? 'on-time' : late <= n.flexYears * 12 ? 'within-flex' : 'late';
        }
    });

    // PAC that feed a higher level than the one the plan is filling now.
    if (phases.length > 0) {
        const off = (input.pacs ?? []).filter(p => p.level && p.monthly > EPS && RANK[p.level] > RANK[phases[0].level]);
        if (off.length > 0) operations.push({
            kind: 'pac', level: phases[0].level, amount: round(sum(off.map(p => p.monthly))), plans: off.map(p => ({ id: p.planId, name: p.name })),
        });
    }
    needs.filter(n => n.targetDate && (n.status === 'late' || n.status === 'never'))
        .forEach(n => operations.push({ kind: 'late', goalId: n.id, name: n.name, readyMonth: n.readyMonth, targetDate: n.targetDate! }));

    const tray = at('tray');
    if (tray.length > 0) operations.unshift({ kind: 'place', count: tray.length, amount: round(sum(tray.map(h => h.value))) });

    const levels = Object.fromEntries(WEALTH_LEVELS.map(level => {
        const own = needs.filter(n => n.level === level);
        const value = round(valueOf(level));
        const total = round(sum(own.map(n => n.amount)));
        return [level, {
            level, value, need: total, missing: round(Math.max(0, total - value)),
            percent: total > 0 ? Math.min(100, value / total * 100) : 100, needs: own, holdings: at(level),
        }];
    })) as Record<WealthLevel, WealthLevelReport>;

    return {
        levels, tray, outside: at('outside'), placeOf, needs,
        total: round(sum(needs.map(n => n.amount))),
        free: { protection: round(pool.protection), security: round(pool.security), growth: round(pool.growth) },
        phases, operations, monthlySavings,
        crossings: needs.filter(n => n.level === 'growth' && n.targetDate)
            .map(n => ({ goalId: n.id, name: n.name, month: monthOf(monthIndex(n.targetDate!) - Math.floor(settings.horizonYears * 12)) })),
    };
}

/**
 * Month by month from the next one: every balance earns the return of the
 * level it sits on, then the savings fill the needs in order. A goal within the
 * horizon moves to Security with its money; one that is ready and due is spent,
 * and when it is cyclical it starts again, empty, toward its next target: from
 * then on it takes its turn like the others.
 * Sets `readyMonth` on the needs and returns the phases.
 */
function project(needs: WealthNeed[], start: number, monthly: number, settings: WealthPlanSettings): WealthPhase[] {
    const rate = Object.fromEntries(WEALTH_LEVELS.map(l => [l, Math.pow(1 + Math.max(-99, settings.returns[l]) / 100, 1 / 12) - 1])) as Record<WealthLevel, number>;
    const rows = needs.map(n => ({ n, level: n.level, balance: n.funded, amount: n.amount, targetDate: n.targetDate, cycle: n.cycle, spent: false }));
    const markReady = (month: number) => rows.forEach(r => {
        if (r.n.readyMonth === null && r.balance >= r.amount - 0.5) r.n.readyMonth = monthOf(month);
    });
    markReady(start);

    const phases: WealthPhase[] = [];
    for (let m = start + 1; m <= start + MAX_MONTHS && rows.some(r => r.n.readyMonth === null); m++) {
        // Paid last month: ready, and due by then.
        rows.filter(r => !r.spent && r.targetDate && monthIndex(r.targetDate) < m && r.balance >= r.amount - 0.5 && r.n.readyMonth !== null).forEach(r => {
            // On its date, or as soon as it was ready when that came later.
            const paidAt = monthIndex(r.targetDate!) === m - 1 ? r.targetDate! : `${monthOf(m - 1)}-01`;
            const next = nextCycle({ targetAmount: r.amount, targetDate: r.targetDate, cycle: r.cycle }, paidAt);
            if (!next) { r.spent = true; return; }
            r.balance = 0;
            r.amount = next.targetAmount ?? r.amount;
            r.targetDate = next.targetDate;
            r.cycle = next.cycle;
        });
        const active = rows.filter(r => !r.spent);
        let released = 0;
        active.forEach(r => {
            if (r.n.source === 'capex' || r.n.source === 'tool') r.level = levelAt(r.targetDate, m, settings.horizonYears);
            r.balance *= 1 + rate[r.level];
            // What it earns beyond the target serves the next ones.
            if (r.balance > r.amount) { released += r.balance - r.amount; r.balance = r.amount; }
        });
        const queue = [...active].sort((a, b) => compareNeeds({ ...a.n, level: a.level, targetDate: a.targetDate }, { ...b.n, level: b.level, targetDate: b.targetDate }));
        const fill = (amount: number, onFill?: (r: typeof queue[number], used: number) => void) => {
            queue.forEach(r => {
                const used = Math.min(amount, r.amount - r.balance);
                if (used <= EPS) return;
                r.balance += used;
                amount -= used;
                onFill?.(r, used);
            });
        };
        const byLevel: Record<WealthLevel, number> = { protection: 0, security: 0, growth: 0 };
        const filled: { id: string; name: string; level: WealthLevel }[] = [];
        fill(monthly, (r, used) => { byLevel[r.level] += used; filled.push({ id: r.n.id, name: r.n.name, level: r.level }); });
        fill(released);
        markReady(m);

        if (filled.length === 0) continue;
        const level = WEALTH_LEVELS.reduce((best, l) => byLevel[l] > byLevel[best] + EPS ? l : best, WEALTH_LEVELS[0]);
        let phase = phases[phases.length - 1];
        if (!phase || phase.level !== level) {
            phase = { from: monthOf(m), to: null, level, goals: [], monthly };
            phases.push(phase);
        }
        phase.to = monthOf(m);
        filled.filter(f => f.level === level && !phase.goals.some(g => g.id === f.id)).forEach(f => phase.goals.push({ id: f.id, name: f.name }));
    }
    // Every goal is set aside: from there on the savings are free to grow.
    if (monthly > 0 && rows.every(r => r.n.readyMonth !== null)) {
        const last = phases[phases.length - 1];
        const back = rows.filter(r => (r.cycle?.years ?? 0) > 0);
        phases.push({
            from: last?.to ? monthOf(monthIndex(last.to) + 1) : monthOf(start + 1), to: null, level: 'growth', goals: [], monthly,
            ...(back.length > 0 ? { cyclical: { monthly: round(sum(back.map(r => r.amount / r.cycle!.years / 12))), names: back.map(r => r.n.name) } } : {}),
        });
    }
    return phases;
}

// ── Execute → Operations ────────────────────────────────────────────

const eur = (v: number) => `€${Math.round(v).toLocaleString('en-IE')}`;
export const wealthMonthLabel = (month: string) =>
    new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1).toLocaleDateString('en-IE', { month: 'short', year: 'numeric' });

/** An operation in words, the same on the plan and in the queue. */
export const describeWealthOperation = (op: WealthOperation): { key: string; title: string; detail: string; urgency: 'due' | 'info' } => {
    switch (op.kind) {
        case 'place': return {
            key: 'place', urgency: 'due', title: `Place ${op.count} holding${op.count === 1 ? '' : 's'} on the pyramid (${eur(op.amount)})`,
            detail: 'Until they are on a level they pay for no goal',
        };
        case 'surplus': return {
            key: `surplus:${op.from}:${op.to}`, urgency: 'due', title: `Move ${eur(op.amount)} from ${WEALTH_LEVEL_LABEL[op.from]} to ${WEALTH_LEVEL_LABEL[op.to]}`,
            detail: `${WEALTH_LEVEL_LABEL[op.from]} holds more than it needs; ${WEALTH_LEVEL_LABEL[op.to]} is short`,
        };
        case 'derisk': return {
            key: `derisk:${op.goalId}`, urgency: 'due', title: `Move ${eur(op.amount)} for ${op.name} from Growth to Security`,
            detail: 'The goal is within the horizon, its money is still on Growth',
        };
        case 'pac': return {
            key: 'pac', urgency: 'info', title: `Point ${eur(op.amount)} a month of PAC to ${WEALTH_LEVEL_LABEL[op.level]}`,
            detail: `The plan fills ${WEALTH_LEVEL_LABEL[op.level]} first; feeding a higher level now: ${op.plans.map(p => p.name).join(', ')}`,
        };
        case 'late': return {
            key: `late:${op.goalId}`, urgency: 'info', title: `${op.name} is behind its date`,
            detail: `Due ${wealthMonthLabel(op.targetDate)}, ${op.readyMonth ? `ready ${wealthMonthLabel(op.readyMonth)}` : 'never ready'} at this pace: save more, or change the date or the amount`,
        };
    }
};

/**
 * The plan's operations as to-dos. While the investment plan has cash to
 * place, the surplus of Protection is left to it: it is the same money.
 */
export const detectWealthPlan = (input: { pyramid: WealthPyramid; settings: WealthPlanSettings; investing: boolean }): OperationTodo[] => {
    if (!isWealthPlanInUse(input.settings) && !input.pyramid.needs.some(n => n.source === 'tool')) return [];
    return input.pyramid.operations
        .filter(op => !(op.kind === 'surplus' && op.from === 'protection' && input.investing))
        .map(op => {
            const { key, ...text } = describeWealthOperation(op);
            return { key: `wealth-plan:${key}`, kind: 'wealth-plan', view: 'wealthPlan', ...text } as OperationTodo;
        });
};
