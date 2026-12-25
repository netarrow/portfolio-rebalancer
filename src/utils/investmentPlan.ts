/**
 * The investment plan: one answer to "I have this cash to invest, where does
 * every euro go". It decides nothing new about the single pieces — it chains
 * the ones the app already has:
 *
 *  1. PROTECTION — the emergency fund (Security Buffer's L1) up to its target,
 *     net of the fund cash already waiting on the accounts. While it is not
 *     covered it takes everything.
 *  2. SECURITY   — each dated capex up to what its saving plan asks for by now,
 *     nearest date first; the ones past the cash horizon are bought as bonds,
 *     in whole lots. One due beyond the Goal Pyramid horizon (7 years) waits:
 *     its money belongs to growth until the date gets near.
 *  3. GROWTH     — the rest, over the growth groups, parent and children
 *     brought toward the configured ratio on the value AFTER the purchase.
 *
 * The PAC are not part of it: monthly income pays them, while this places the
 * cash left over (at the end of the year, say). They are only told to wait, and
 * feed the emergency fund, while protection stays short after the plan.
 *
 * A capex is part invested, part cash saved up in its YNAB category, and bonds
 * come in lots of €1,000: the cash (with the quota it just got) aims at the next
 * multiple of the lot. The date decides who is topped up, not who is closest to
 * a lot: the nearest capex first, whatever it misses if its saving
 * years have started; a later one only once the
 * nearer ones have theirs, and when little is missing. Always for a capex large
 * enough, never past its target, and while the capex altogether do not take more
 * than a share of the money. What is below the lot stays cash in the category.
 *
 * Once bought, the category has less to save: each capex comes with the YNAB
 * target to set after the purchase. That is YNAB's own cash goal only — the
 * [PRB] line in the note keeps the whole target, invested part included.
 *
 * Buys only, never a sale. Pure: nothing is recorded here.
 * See scripts/verify-investment-plan.ts.
 */
import type { Broker, PacExecution, PacPlan, Portfolio, VirtualBond, YnabGoal, YnabGoalAllocation } from '../types';
import { getVirtualBondId, isVirtualBondTicker } from '../types';
import { BOND_LOT_NOMINAL } from './amountTargets';
import { brokerLiquidityStatus } from './brokerLiquidity';
import type { CashPlan } from './cashPlan';
import { configuredShares, mergedRatio } from './mergedGroup';
import type { OperationTodo } from './operationsQueue';
import { splitGroupAmount } from './mergedPortfolioView';
import { generateInstalments } from './pacSchedule';
import { parsePrbLine } from './ynabGoalParser';
import { goalRequirement, type SecurityBufferReport } from './securityBuffer';
import { withinHorizon } from './wealthPyramid';

export interface InvestmentPlanRules {
    /** Years over which a capex with no cycle is saved up: nothing is asked for before. */
    savingYears: number;
    /** A capex due within this many months stays cash: no bond. */
    cashMonths: number;
    /** A capex due beyond this many years gets no money nor bond yet; absent = any date. */
    horizonYears?: number;
    /** Bond lot, €. */
    lot: number;
    /** Past the nearest capex (or before its saving years), top the cash up to a whole lot only when at most this much is missing, €. */
    boostMaxGap: number;
    /** Top up only a capex whose target is at least this, €… */
    boostMinTarget: number;
    /** …and while the capex take at most this share (0..1) of the money left after protection. */
    boostMaxShare: number;
    /** PAC instalments due within this many days are looked at. */
    pacDays: number;
}

export const DEFAULT_INVESTMENT_RULES: InvestmentPlanRules = {
    savingYears: 5,
    cashMonths: 12,
    lot: BOND_LOT_NOMINAL,
    boostMaxGap: 500,
    boostMinTarget: 3000,
    boostMaxShare: 0.5,
    pacDays: 30,
};

export interface PlanAccount { brokerId: string; amount: number }

export interface PlanPac {
    planId: string;
    name: string;
    dueDate: string;
    amount: number;
    portfolioId: string;
    brokerId: string;
}

export interface PlanCapex {
    goalId: string;
    name: string;
    target: number;
    date: string;
    cycleYears?: number;
    /** Set aside so far: invested + cash. */
    funded: number;
    /** Of `funded`, the cash not invested yet. */
    cash: number;
    /** Virtual bonds already planned for it and not bought. */
    plannedBonds: number;
    /** Account its YNAB cash sits on. */
    cashAt?: string;
    portfolioId?: string;
    /** Account to buy its bond on, when chosen by hand. */
    brokerId?: string;
    /** Its target is read off YNAB's own goal: lowering that would lower the capex itself. */
    targetFromYnabGoal?: boolean;
}

export interface PlanGrowthGroup {
    /** Parent first. */
    members: { portfolio: Portfolio; value: number }[];
    /** Children share the Security Buffer asks for, %. */
    suggestedChildShare?: number | null;
}

export interface InvestmentPlanInput {
    accounts: PlanAccount[];
    protection: {
        target: number;
        portfolios: { id: string; value: number }[];
        /** Fund cash already on the accounts, bound for those portfolios. */
        cash: number;
    };
    pacs: PlanPac[];
    capex: PlanCapex[];
    growth: PlanGrowthGroup[];
    /** Broker each portfolio trades through, when it has one. */
    brokerOf?: (portfolioId: string) => string | undefined;
    now: Date;
    rules?: Partial<InvestmentPlanRules>;
    overrides?: InvestmentPlanOverrides;
}

/** Figures typed by hand: they replace the computed ones, what follows adapts. */
export interface InvestmentPlanOverrides {
    /** Invest at most this much of the money. */
    total?: number;
    protection?: number;
    /** goalId → new money. */
    capex?: Record<string, number>;
}

export const pacKey = (p: { planId: string; dueDate: string }): string => `${p.planId}:${p.dueDate}`;

export type PlanLevel = 'protection' | 'security' | 'growth';

export interface PlanLine {
    level: PlanLevel;
    /** Absent = no portfolio to put it in: it stays cash for that purpose. */
    portfolioId?: string;
    label: string;
    amount: number;
    goalId?: string;
    dueDate?: string;
    /** Account the orders go to: the portfolio's own, else the one with most of the money. */
    brokerId?: string;
    /** Accounts the money comes from. */
    from: PlanAccount[];
}

/** Why the cash of a capex was not topped up to a whole lot. 'too-far' = too much missing to it. */
export type NoBoostReason = 'nearer-first' | 'too-far' | 'too-small' | 'over-target' | 'too-much-of-the-money' | 'no-money';

/** What to set on the YNAB category once the plan is executed. */
export interface YnabTargetAfter {
    /** YNAB cash goal before and after: the capex target less what is invested. */
    before: number;
    target: number;
    date: string;
    /** Cash left in the category. */
    balance: number;
    /** target − balance, and the monthly amount that gets there by the date. */
    toSave: number;
    monthly: number;
    /** Write the [PRB] line first, or the next sync takes the lower target as the whole one. */
    noteFirst: boolean;
}

export interface CapexPlan {
    goalId: string;
    name: string;
    date: string;
    portfolioId?: string;
    /** Account the bond is bought on. */
    brokerId?: string;
    /** What it asks for by now, on top of what is set aside. */
    quota: number;
    /** New money it gets: quota (as far as the money goes) + boost. */
    amount: number;
    /** Of `amount`, what was added to reach a whole lot. */
    boost: number;
    noBoost?: NoBoostReason;
    /** 'cash' = due too soon for a bond. */
    form: 'bond' | 'cash';
    /** € of nominal to buy, whole lots; paid by the new money and the cash it already had. */
    bondAmount: number;
    /** Of `bondAmount`, not covered by a virtual bond already planned: what to search for. */
    toSearch: number;
    /** Left in cash for it: below a lot, or due soon. */
    keptCash: number;
    ynab: YnabTargetAfter;
}

export interface PlanWire { from: string; to: string; amount: number }

export type InvestmentPlanWarning =
    | { kind: 'no-protection-target' }
    | { kind: 'no-protection-portfolio' }
    | { kind: 'fund-portfolios-differ'; portfolioIds: string[] }
    | { kind: 'no-growth-portfolio'; amount: number }
    | { kind: 'ratio-differs'; parentId: string; configured: number; suggested: number };

export interface InvestmentPlan {
    available: number;
    lines: PlanLine[];
    totals: Record<PlanLevel, number>;
    /** Protection still missing after the plan. */
    protectionGapLeft: number;
    /** 'suspended' = its money goes to protection first; 'short' = not enough cash. */
    pacs: (PlanPac & { status: 'kept' | 'suspended' })[];
    capex: CapexPlan[];
    /** Between the account holding the money and the one the portfolio trades through. */
    wires: PlanWire[];
    /** Money no level takes. */
    unassigned: number;
    warnings: InvestmentPlanWarning[];
}

const round = (x: number) => Math.round(x * 100) / 100;
const EPS = 0.005;

export const buildInvestmentPlan = (input: InvestmentPlanInput): InvestmentPlan => {
    const rules = { ...DEFAULT_INVESTMENT_RULES, ...input.rules };
    const over = input.overrides ?? {};
    // A lower total leaves the smallest accounts out first.
    let cap = over.total === undefined ? Infinity : Math.max(0, over.total);
    const accounts = [...input.accounts].sort((a, b) => b.amount - a.amount).map(a => {
        const amount = round(Math.min(cap, Math.max(0, a.amount)));
        cap = round(cap - amount);
        return { ...a, amount };
    });
    const available = round(accounts.reduce((s, a) => s + a.amount, 0));
    const warnings: InvestmentPlanWarning[] = [];
    const lines: Omit<PlanLine, 'from'>[] = [];
    let left = available;
    const spend = (line: Omit<PlanLine, 'from'>) => {
        const amount = round(Math.min(left, line.amount));
        if (amount <= EPS) return 0;
        lines.push({ ...line, amount });
        left = round(left - amount);
        return amount;
    };

    // ── 1. Protection ──────────────────────────────────────────────────
    const { protection } = input;
    if (!(protection.target > 0)) warnings.push({ kind: 'no-protection-target' });
    const held = protection.portfolios.reduce((s, p) => s + Math.max(0, p.value), 0) + Math.max(0, protection.cash);
    let protectionGap = round(Math.max(0, protection.target - held));
    const hadGap = protectionGap > EPS;
    if (hadGap && over.protection !== 0) {
        const amount = Math.min(left, Math.max(0, over.protection ?? protectionGap));
        if (protection.portfolios.length === 0) {
            warnings.push({ kind: 'no-protection-portfolio' });
            protectionGap = round(protectionGap - spend({ level: 'protection', label: 'Emergency fund', amount }));
        } else {
            // Equal targets, as Expense Planning shares the fund: whoever is lightest first.
            const n = protection.portfolios.length;
            const legs = splitGroupAmount({
                memberIds: protection.portfolios.map(p => p.id),
                members: protection.portfolios.map(p => ({ portfolioId: p.id, name: p.id, share: 1 / n })),
                valueByMember: Object.fromEntries(protection.portfolios.map(p => [p.id, p.value])),
            }, round(amount));
            legs.forEach(l => { protectionGap = round(protectionGap - spend({ level: 'protection', label: 'Emergency fund', portfolioId: l.portfolioId, amount: l.amount })); });
        }
    }

    // The PAC take nothing from this cash: income pays them. While protection is
    // still short, though, their money should go there too.
    const pacs = [...input.pacs].sort((a, b) => a.dueDate.localeCompare(b.dueDate))
        .map(p => ({ ...p, status: protectionGap > EPS ? 'suspended' as const : 'kept' as const }));

    // ── 2. Security ────────────────────────────────────────────────────
    const base = left;
    const open = input.capex.filter(c => c.target > 0 && c.date
        && (rules.horizonYears === undefined || withinHorizon(c.date, input.now, rules.horizonYears))).map(c => {
        const req = goalRequirement({ id: c.goalId, name: c.name, amount: c.target, targetDate: c.date, cycleYears: c.cycleYears ?? rules.savingYears, funded: c.funded }, input.now);
        const form: CapexPlan['form'] = req.yearsLeft * 12 <= rules.cashMonths ? 'cash' : 'bond';
        return { c, yearsLeft: req.yearsLeft, form, quota: round(Math.max(0, req.required - c.funded)), given: 0, boost: 0, noBoost: undefined as NoBoostReason | undefined };
    }).sort((a, b) => a.yearsLeft - b.yearsLeft);
    let capexLeft = base;
    // One capex at a time, nearest first: its quota, then the lot worth
    // completing. Nobody completes a lot while a nearer capex is short of its own.
    let nearest = true;
    let waiting = false;
    open.forEach(o => {
        const typed = over.capex?.[o.c.goalId];
        o.given = round(Math.min(capexLeft, Math.max(0, typed ?? o.quota)));
        capexLeft = round(capexLeft - o.given);
        const missing = round(o.c.target - o.c.funded - o.given);
        if (o.form !== 'bond' || typed !== undefined || missing <= EPS) return;
        const cash = round(Math.max(0, o.c.cash) + o.given);
        const partial = round(cash % rules.lot);
        const whole = partial <= EPS || rules.lot - partial <= EPS;
        const boost = whole ? rules.lot : round(rules.lot - partial);
        // These never take a lot: they do not hold the later ones back.
        if (o.c.target < rules.boostMinTarget || boost > missing + EPS) {
            if (!whole) o.noBoost = o.c.target < rules.boostMinTarget ? 'too-small' : 'over-target';
            return;
        }
        // Due in 2036, its saving has not even started: no rush, only a small top-up.
        const first = nearest && o.yearsLeft <= (o.c.cycleYears ?? rules.savingYears) + EPS;
        nearest = false;
        // Whole lots already, one at least: nothing to complete.
        if (whole && cash >= rules.lot - EPS) return;
        const reason: NoBoostReason | undefined = waiting ? 'nearer-first'
            : !first && boost > rules.boostMaxGap + EPS ? 'too-far'
            : boost > capexLeft + EPS ? 'no-money'
            : base - capexLeft + boost > base * rules.boostMaxShare + EPS ? 'too-much-of-the-money'
            : undefined;
        if (reason) {
            waiting = true;
            if (!whole) o.noBoost = reason;
            return;
        }
        o.boost = boost;
        capexLeft = round(capexLeft - boost);
    });
    const capex: CapexPlan[] = open.map(o => {
        const amount = round(o.given + o.boost);
        spend({ level: 'security', label: o.c.name, portfolioId: o.form === 'bond' ? o.c.portfolioId : undefined, goalId: o.c.goalId, dueDate: o.c.date, amount });
        const cash = round(Math.max(0, o.c.cash) + amount);
        const investedBefore = Math.max(0, o.c.funded - Math.max(0, o.c.cash));
        const before = round(Math.max(0, o.c.target - investedBefore));
        // Never bonds for what is already invested for it, wherever that is.
        const bondAmount = o.form === 'bond' ? Math.floor((Math.min(cash, before) + EPS) / rules.lot) * rules.lot : 0;
        // Bonds planned earlier keep their cash in YNAB until they are bought.
        const toSearch = round(Math.max(0, bondAmount - Math.max(0, o.c.plannedBonds)));
        const target = round(Math.max(0, before - toSearch));
        const balance = round(cash - toSearch);
        const toSave = round(Math.max(0, target - balance));
        const months = Math.max(1, Math.ceil(o.yearsLeft * 12 - 1e-6));
        return {
            ynab: { before, target, date: o.c.date, balance, toSave, monthly: round(toSave / months), noteFirst: !!o.c.targetFromYnabGoal },
            goalId: o.c.goalId, name: o.c.name, date: o.c.date, portfolioId: o.c.portfolioId,
            quota: o.quota, amount, boost: o.boost, ...(o.noBoost ? { noBoost: o.noBoost } : {}), form: o.form,
            bondAmount, toSearch, keptCash: round(cash - bondAmount),
        };
    }).filter(c => c.amount > EPS || c.quota > EPS || c.bondAmount > 0 || !!c.noBoost || over.capex?.[c.goalId] !== undefined);

    // ── 3. Growth ──────────────────────────────────────────────────────
    const groups = input.growth.filter(g => g.members.length > 0).map(g => {
        const members = g.members.map(m => ({ ...m, value: Math.max(0, m.value) }));
        return { ...g, members, value: members.reduce((s, m) => s + m.value, 0) };
    });
    const allGrowth = groups.reduce((s, g) => s + g.value, 0);
    const rest = left;
    if (groups.length === 0 && rest > EPS) warnings.push({ kind: 'no-growth-portfolio', amount: rest });
    groups.forEach((g, i) => {
        const shares = configuredShares(g.members.map(m => m.portfolio));
        const ratio = mergedRatio(g.members.map(m => ({ portfolio: m.portfolio, totalValue: m.value, valueByTicker: {}, quantityByTicker: {} })), shares);
        const parentId = g.members[0].portfolio.id;
        if (ratio.ratioSource === 'config' && g.members.length > 1 && g.suggestedChildShare != null) {
            const configured = round(100 * ratio.members.filter(m => m.portfolioId !== parentId).reduce((s, m) => s + m.share, 0));
            if (Math.abs(configured - g.suggestedChildShare) >= 1) warnings.push({ kind: 'ratio-differs', parentId, configured, suggested: g.suggestedChildShare });
        }
        // Several groups: in proportion to what they hold; the last takes the rounding.
        const amount = i === groups.length - 1 ? left : round(rest * (allGrowth > 0 ? g.value / allGrowth : 1 / groups.length));
        splitGroupAmount({
            memberIds: g.members.map(m => m.portfolio.id),
            members: ratio.members,
            valueByMember: Object.fromEntries(g.members.map(m => [m.portfolio.id, m.value])),
        }, amount).forEach(l => spend({
            level: 'growth', portfolioId: l.portfolioId, amount: l.amount,
            label: g.members.find(m => m.portfolio.id === l.portfolioId)!.portfolio.name,
        }));
    });

    // ── Where the money comes from, and the wires it takes ─────────────
    const pots = new Map<string, number>();
    accounts.forEach(a => { if (a.amount > EPS) pots.set(a.brokerId, round((pots.get(a.brokerId) ?? 0) + a.amount)); });
    const brokerFor = (l: Omit<PlanLine, 'from'>) =>
        (l.goalId && l.portfolioId ? input.capex.find(c => c.goalId === l.goalId)?.brokerId : undefined)
            ?? (l.portfolioId ? input.brokerOf?.(l.portfolioId) : undefined);
    const need = lines.map(l => ({ line: l, to: brokerFor(l), left: l.amount, from: [] as PlanAccount[] }));
    const draw = (n: typeof need[number], brokerId: string) => {
        const used = round(Math.min(pots.get(brokerId) ?? 0, n.left));
        if (used <= EPS) return;
        pots.set(brokerId, round(pots.get(brokerId)! - used));
        n.left = round(n.left - used);
        n.from.push({ brokerId, amount: used });
    };
    // Each line first takes what its own broker holds, so only the rest is
    // wired; then the lines tied to no broker leave nothing stranded.
    need.forEach(n => { if (n.to) draw(n, n.to); });
    const wires = new Map<string, PlanWire>();
    const wire = (from: string, to: string, amount: number) => {
        const key = `${from}>${to}`;
        const w = wires.get(key) ?? { from, to, amount: 0 };
        w.amount = round(w.amount + amount);
        wires.set(key, w);
    };
    need.forEach(n => [...pots.entries()].sort((a, b) => b[1] - a[1]).forEach(([id]) => {
        const before = n.left;
        draw(n, id);
        const moved = round(before - n.left);
        if (moved <= EPS) return;
        // A portfolio with no broker of its own buys where most of its money is.
        if (!n.to && n.line.portfolioId) n.to = id;
        if (n.to && n.to !== id) wire(id, n.to, moved);
    }));
    // The YNAB cash a bond is bought with may sit on another account.
    capex.filter(c => c.bondAmount > 0).forEach(c => {
        const own = input.capex.find(x => x.goalId === c.goalId)!;
        c.brokerId = own.brokerId ?? need.find(n => n.line.goalId === c.goalId)?.to ?? (c.portfolioId ? input.brokerOf?.(c.portfolioId) : undefined) ?? own.cashAt;
        const saved = round(c.toSearch - c.amount);
        if (c.brokerId && own.cashAt && own.cashAt !== c.brokerId && saved > EPS) wire(own.cashAt, c.brokerId, saved);
    });

    const total = (level: PlanLevel) => round(lines.filter(l => l.level === level).reduce((s, l) => s + l.amount, 0));
    return {
        available,
        lines: need.map(n => ({ ...n.line, ...(n.to ? { brokerId: n.to } : {}), from: n.from })),
        totals: { protection: total('protection'), security: total('security'), growth: total('growth') },
        protectionGapLeft: Math.max(0, protectionGap),
        pacs, capex, wires: [...wires.values()], unassigned: left, warnings,
    };
};

// ── The input, from the app's data ──────────────────────────────────

/**
 * Cash each account can invest. With the cash plan: what is free once the
 * accounts that are short are topped up, plus the cash of the "investments"
 * categories; money bound for a capex or the fund is not free. Never more than
 * the account has above its own minimum (and the cash allocated to portfolios,
 * when that is reserved): an account outside the plan has only that rule.
 */
export const investableByAccount = (input: {
    brokers: Broker[];
    investedOf: (brokerId: string) => number;
    cashPlan: CashPlan | null;
    reserveAllocatedCash: boolean;
}): PlanAccount[] => input.brokers.flatMap(b => {
    const above = Math.max(0, brokerLiquidityStatus(b, input.investedOf(b.id), input.reserveAllocatedCash).deviation);
    const planned = input.cashPlan?.accounts.some(a => a.brokerId === b.id)
        ? input.cashPlan.moves
            .filter(m => m.fromBrokerId === b.id && (m.kind === 'invest' || (m.kind === 'place' && (m.portfolioIds ?? []).length === 0)))
            .reduce((s, m) => s + m.amount, 0)
        : Infinity;
    const amount = round(Math.min(above, planned));
    return amount > EPS ? [{ brokerId: b.id, amount }] : [];
});

/** Emergency-fund cash the accounts really hold, on its way to the fund portfolios or kept there. */
export const fundCashOf = (plan: CashPlan | null): number => round((plan?.accounts ?? []).reduce((s, a) => {
    const emergency = a.layers.find(l => l.kind === 'emergency')?.covered ?? 0;
    const transit = a.layers.find(l => l.kind === 'in-transit');
    let reach = transit?.covered ?? 0;
    let fund = 0;
    transit?.items.forEach(i => {
        const got = Math.min(reach, i.amount);
        reach -= got;
        if (i.reason === 'fund') fund += got;
    });
    return s + emergency + fund;
}, 0));

/** Instalments of the active plans overdue or due within `days`, not registered nor skipped. */
export const pacsDue = (input: {
    plans: PacPlan[];
    executions: PacExecution[];
    priceOf: (ticker: string) => number;
    now: Date;
    days: number;
}): PlanPac[] => {
    const through = new Date(input.now.getTime() + input.days * 86_400_000).toISOString().slice(0, 10);
    return input.plans.filter(p => p.active !== false).flatMap(p => {
        const amount = round(p.mode === 'quantity' ? (p.quantity ?? 0) * input.priceOf(p.ticker) : p.amount ?? 0);
        if (amount <= EPS) return [];
        return generateInstalments(p, through, 0)
            .filter(d => !p.createdAt || d >= p.createdAt.slice(0, 10))
            .filter(d => !input.executions.some(e => e.planId === p.id && e.dueDate === d && (e.skipped || e.transactionId)))
            .map(dueDate => ({ planId: p.id, name: p.name || p.ticker, dueDate, amount, portfolioId: p.portfolioId, brokerId: p.brokerId }));
    });
};

/** The plan's input from the Security Buffer report, the cash plan and the stored data. */
export const investmentPlanInput = (input: {
    report: SecurityBufferReport;
    cashPlan: CashPlan | null;
    /** Emergency fund portfolios set in Expense Planning, to compare with the roles. */
    fundPortfolioIds: string[];
    accounts: PlanAccount[];
    portfolios: Portfolio[];
    valueOf: (portfolioId: string) => number;
    goals: YnabGoal[];
    allocations: YnabGoalAllocation[];
    virtualBonds: VirtualBond[];
    /** € parked on each unresolved virtual bond (by ticker). */
    parkedOf?: (ticker: string) => number;
    pacPlans: PacPlan[];
    pacExecutions: PacExecution[];
    priceOf: (ticker: string) => number;
    now: Date;
    rules?: Partial<InvestmentPlanRules>;
}): { input: InvestmentPlanInput; warnings: InvestmentPlanWarning[] } => {
    const { report, portfolios, valueOf, allocations } = input;
    const byId = new Map(portfolios.map(p => [p.id, p]));
    const goalById = new Map(input.goals.map(g => [g.id, g]));
    const roleIds = report.l1PortfolioIds;
    const differ = [...new Set([...roleIds, ...input.fundPortfolioIds])].filter(id => roleIds.includes(id) !== input.fundPortfolioIds.includes(id));
    // The account each capex' cash is on, as the cash plan locates it.
    const cashAt = new Map<string, string>();
    input.cashPlan?.accounts.forEach(a => a.layers.forEach(l => l.items.forEach(i => cashAt.set(i.id, a.brokerId))));
    const goalPortfolios = portfolios.filter(p => report.roleOf[p.id] === 'goal');
    // The report counts GOAL portfolios only; here a capex assigned to another
    // portfolio is paid by it, and asks for no money nor bond for that part.
    const elsewhere = new Map(report.warnings.flatMap(w => w.kind === 'funding-outside-goal-portfolios' ? [[w.goalId, w.amount] as const] : []));

    return {
        warnings: differ.length > 0 && input.fundPortfolioIds.length > 0 ? [{ kind: 'fund-portfolios-differ', portfolioIds: differ }] : [],
        input: {
            accounts: input.accounts,
            protection: { target: report.l1Target, portfolios: roleIds.map(id => ({ id, value: valueOf(id) })), cash: fundCashOf(input.cashPlan) },
            pacs: pacsDue({ plans: input.pacPlans, executions: input.pacExecutions, priceOf: input.priceOf, now: input.now, days: input.rules?.pacDays ?? DEFAULT_INVESTMENT_RULES.pacDays }),
            capex: report.goals.goals.map(r => {
                const own = allocations.filter(a => a.ynabGoalId === r.id);
                const planned = own.filter(a => a.ticker && isVirtualBondTicker(a.ticker)
                    && input.virtualBonds.some(v => v.id === getVirtualBondId(a.ticker!) && !v.resolvedIsin));
                // Where its bonds go: a GOAL portfolio it already uses, else the
                // first with € targets (the only ones a bond can be planned in).
                // Cash parked on a planned bond is spoken for, and must not count
                // twice (in YNAB and in the portfolio).
                const cash = Math.max(0, goalById.get(r.id)?.cashCoverage || 0);
                const spoken = Math.min(cash, planned.reduce((s, a) => s + Math.min(a.amount, input.parkedOf?.(a.ticker!) ?? 0), 0));
                const used = goalPortfolios.filter(p => own.some(a => a.portfolioId === p.id));
                const portfolio = used.find(p => p.targetMode === 'amount') ?? goalPortfolios.find(p => p.targetMode === 'amount') ?? used[0] ?? goalPortfolios[0];
                return {
                    goalId: r.id, name: r.name, target: r.amount, date: r.targetDate.slice(0, 10), cycleYears: r.cycleYears, funded: round(r.funded + (elsewhere.get(r.id) ?? 0) - spoken),
                    cash: round(cash - spoken),
                    plannedBonds: round(Math.max(0, planned.reduce((s, a) => s + a.amount, 0) - spoken)),
                    ...(cashAt.has(r.id) ? { cashAt: cashAt.get(r.id) } : {}),
                    portfolioId: portfolio?.id,
                    targetFromYnabGoal: goalById.get(r.id)?.targetSource === 'ynab-goal' && !parsePrbLine(goalById.get(r.id)?.ynabNote),
                };
            }),
            growth: report.groups.map(g => ({
                members: [g.parentId, ...g.childIds].flatMap(id => byId.has(id) ? [{ portfolio: byId.get(id)!, value: valueOf(id) }] : []),
                suggestedChildShare: g.childIds.length > 0 ? g.childShareTarget : null,
            })),
            brokerOf: id => byId.get(id)?.preferredBrokerId,
            now: input.now,
            rules: input.rules,
        },
    };
};

// ── The plan in the operations queue ────────────────────────────────

export const INVEST_PLAN_KEY = 'invest-plan';
/** Below this (€) the money is not worth a plan. */
export const INVEST_PLAN_MIN = 100;

/** Anything in the plan to act on: money placed, or a bond to buy with cash already saved. */
export const planIsActionable = (plan: InvestmentPlan): boolean =>
    plan.totals.protection + plan.totals.security + plan.totals.growth >= INVEST_PLAN_MIN || plan.capex.some(c => c.toSearch > 0);

/**
 * The queue with the plan on top. The plan replaces the to-dos that asked the
 * same money one by one: the cash it places comes off "You can invest" (what
 * is left there is cash bound elsewhere, or that no level takes), a capex it
 * funds is no longer "behind its line", and "Add cash for the € targets" is
 * the plan's own job. A PAC it suspends says so.
 */
export const crossInvestmentPlan = (todos: OperationTodo[], plan: InvestmentPlan | null, nameOf: (brokerId: string) => string = id => id, cashPlan: CashPlan | null = null): OperationTodo[] => {
    if (!plan) return todos;
    const actionable = planIsActionable(plan);
    if (!actionable && plan.warnings.some(w => w.kind === 'no-growth-portfolio' && w.amount >= INVEST_PLAN_MIN)) {
        return [...todos, {
            key: 'invest-plan:setup', kind: 'invest-plan', urgency: 'info', view: 'portfolios',
            title: 'Set the pyramid roles to get one investment plan',
            detail: 'Portfolios → Security Buffer target: which portfolio is protection, goals and growth',
        }];
    }
    const eur = (v: number) => `€${Math.round(v).toLocaleString('en-IE')}`;
    const placed = new Map<string, number>();
    plan.lines.forEach(l => l.from.forEach(f => placed.set(f.brokerId, (placed.get(f.brokerId) ?? 0) + f.amount)));
    const funded = new Set(plan.capex.filter(c => c.amount > EPS).map(c => c.goalId));
    const suspended = new Set(plan.pacs.filter(p => p.status === 'suspended').map(p => `pac:${pacKey(p)}`));

    const rest = todos.flatMap((t): OperationTodo[] => {
        if (t.kind === 'broker-cash' && (t.amount ?? 0) > 0 && t.cashAction !== 'transfer' && t.brokerId) {
            const amount = round(t.amount! - (placed.get(t.brokerId) ?? 0));
            if (amount >= INVEST_PLAN_MIN) {
                // Why the plan leaves it: the cash plan has another use for it.
                const uses = (cashPlan?.moves ?? []).filter(m => m.fromBrokerId === t.brokerId && (m.kind === 'wire' || (m.kind === 'place' && (m.portfolioIds ?? []).length > 0)))
                    .map(m => `${eur(m.amount)} for ${m.reason}`);
                return [{
                    ...t, amount, title: `${eur(amount)} more on ${nameOf(t.brokerId)}, outside the investment plan`,
                    detail: uses.length > 0 ? `kept by the cash plan: ${uses.join(', ')} · ${t.detail}` : t.detail,
                }];
            }
            // Its cash is in the plan, but a wire it owes to another account stays.
            return t.transfer && t.transfer.from === t.brokerId
                ? [{ ...t, amount: 0, cashAction: 'transfer', title: `Move ${eur(t.transfer.amount)} from ${nameOf(t.brokerId)} to ${nameOf(t.transfer.to)}` }] : [];
        }
        if (t.kind === 'capex-match' && !t.orders) return [];
        if (t.kind === 'sinking-fund' && t.goalId && funded.has(t.goalId) && (t.amount ?? 0) < 0) return [];
        if (suspended.has(t.key)) return [{ ...t, urgency: 'info', detail: `Suspended: its money goes to the emergency fund first (see the investment plan) · ${t.detail}` }];
        return [t];
    });

    if (!actionable) return rest;
    const parts = [
        plan.totals.protection > 0 ? `protection ${eur(plan.totals.protection)}` : '',
        plan.totals.security > 0 ? `capex ${eur(plan.totals.security)}` : '',
        plan.totals.growth > 0 ? `growth ${eur(plan.totals.growth)}` : '',
    ].filter(Boolean);
    const bonds = plan.capex.filter(c => c.toSearch > 0);
    if (bonds.length > 0) parts.push(`bonds to buy: ${bonds.map(c => `${c.name} ${eur(c.toSearch)}`).join(', ')}`);
    if (plan.protectionGapLeft > EPS) parts.push(`the emergency fund still misses ${eur(plan.protectionGapLeft)}`);
    return [{
        key: INVEST_PLAN_KEY, kind: 'invest-plan', urgency: 'due', amount: plan.available,
        title: plan.available >= INVEST_PLAN_MIN ? `Invest ${eur(plan.available)}: one plan` : 'Buy bonds with the cash saved for your capex',
        detail: parts.join(' · '),
    }, ...rest];
};
