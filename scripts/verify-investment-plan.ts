// Known-answer and property checks for the investment plan. Invented data only.
// Run with: npx esbuild scripts/verify-investment-plan.ts --bundle --platform=node --format=esm | node --input-type=module
import type { Broker, PacPlan, Portfolio, YnabGoal } from '../src/types';
import {
    buildInvestmentPlan, crossInvestmentPlan, fundCashOf, investableByAccount, investmentPlanInput, pacsDue,
    type InvestmentPlan, type InvestmentPlanInput, type PlanCapex,
} from '../src/utils/investmentPlan';
import { buildSecurityBufferReport } from '../src/utils/securityBuffer';
import { visibleTodos, type OperationTodo } from '../src/utils/operationsQueue';
import type { CashPlan } from '../src/utils/cashPlan';

let checks = 0;
const eq = (label: string, actual: unknown, expected: unknown) => {
    const same = typeof actual === 'number' && typeof expected === 'number'
        ? Math.abs(actual - expected) < 0.011 : JSON.stringify(actual) === JSON.stringify(expected);
    if (!same) throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
    console.log(`ok ${label}`);
};

const NOW = new Date('2026-01-01T00:00:00Z');
const parent: Portfolio = { id: 'core', name: 'Core', order: 0, groupSharePercent: 80 };
const child: Portfolio = { id: 'buffer', name: 'Buffer', order: 1, parentId: 'core', groupSharePercent: 20 };
const capex = (over: Partial<PlanCapex> = {}): PlanCapex => ({
    goalId: 'car', name: 'Car', target: 10000, date: '2028-01-01', funded: 0, cash: 0, plannedBonds: 0, portfolioId: 'goals', ...over,
});
const base = (over: Partial<InvestmentPlanInput> = {}): InvestmentPlanInput => ({
    accounts: [{ brokerId: 'A', amount: 12000 }],
    protection: { target: 10000, portfolios: [{ id: 'fund', value: 10000 }], cash: 0 },
    pacs: [], capex: [],
    growth: [{ members: [{ portfolio: parent, value: 34000 }, { portfolio: child, value: 6000 }] }],
    now: NOW, ...over,
});
const into = (p: InvestmentPlan, id: string) => p.lines.filter(l => l.portfolioId === id).reduce((s, l) => s + l.amount, 0);
const run = (label: string, input: InvestmentPlanInput) => {
    const p = buildInvestmentPlan(input);
    // Every euro goes to exactly one line, and comes from exactly one account.
    eq(`${label}: adds up`, p.lines.reduce((s, l) => s + l.amount, 0) + p.unassigned, p.available);
    eq(`${label}: every line is sourced`, p.lines.every(l => Math.abs(l.from.reduce((s, f) => s + f.amount, 0) - l.amount) < 0.011), true);
    eq(`${label}: buys only`, p.lines.every(l => l.amount > 0), true);
    return p;
};
const pac = { planId: 'p1', name: 'PAC', dueDate: '2026-01-10', amount: 500, portfolioId: 'core', brokerId: 'A' };

// ── The whole cascade: 12,000 = 2,000 fund + 4,000 capex + 6,000 growth; the PAC takes nothing
{
    // Target 10,000 in 3 years over 5 = 40% by now.
    const p = run('cascade', base({
        protection: { target: 10000, portfolios: [{ id: 'fund', value: 7000 }], cash: 1000 },
        pacs: [pac], capex: [capex({ date: '2029-01-01' })],
    }));
    eq('cascade: protection is net of the fund cash', p.totals.protection, 2000);
    eq('cascade: PAC kept once protection is covered', p.pacs[0].status, 'kept');
    eq('cascade: capex quota', p.totals.security, 4000);
    eq('cascade: four lots', [p.capex[0].bondAmount, p.capex[0].toSearch, p.capex[0].keptCash], [4000, 4000, 0]);
    // 34,000 + 6,000 + 6,000 = 46,000 → 36,800 / 9,200.
    eq('cascade: parent toward its ratio, PAC not counted', into(p, 'core'), 2800);
    eq('cascade: child toward its ratio', into(p, 'buffer'), 3200);
}

// ── Protection compromised: everything goes there ────────
{
    const p = run('compromised', base({ protection: { target: 30000, portfolios: [{ id: 'fund', value: 5000 }], cash: 0 }, pacs: [pac], capex: [capex()] }));
    eq('compromised: all to protection', p.totals.protection, 12000);
    eq('compromised: PAC suspended', p.pacs[0].status, 'suspended');
    eq('compromised: what is still missing', p.protectionGapLeft, 13000);
    eq('compromised: nothing else', [p.totals.security, p.totals.growth], [0, 0]);
    const tight = run('tight', base({ accounts: [{ brokerId: 'A', amount: 2300 }], protection: { target: 10000, portfolios: [{ id: 'fund', value: 8000 }], cash: 0 }, pacs: [pac] }));
    eq('tight: protection covered, the PAC goes on and takes nothing', [tight.pacs[0].status, tight.totals.protection, tight.totals.growth], ['kept', 2000, 300]);
    const two = run('two funds', base({ protection: { target: 10000, portfolios: [{ id: 'f1', value: 5000 }, { id: 'f2', value: 2000 }], cash: 0 } }));
    eq('two funds: the light one is filled', [into(two, 'f1'), into(two, 'f2')], [0, 3000]);
}

// ── YNAB cash topped up to a lot ───────────────────────────────────────
{
    // 20,000 in 3 years → 8,000 by now; 7,300 invested + 700 cash: on schedule.
    const c = capex({ target: 20000, date: '2029-01-01', funded: 8000, cash: 700 });
    const p = run('top-up', base({ capex: [c] }));
    eq('top-up: on schedule, 300 added to reach the lot', [p.capex[0].quota, p.capex[0].boost, p.capex[0].amount], [0, 300, 300]);
    eq('top-up: one bond', [p.capex[0].bondAmount, p.capex[0].keptCash], [1000, 0]);
    // YNAB: 20,000 − 7,300 = 12,700 → 11,700 in 36 months.
    eq('top-up: YNAB target after', [p.capex[0].ynab.before, p.capex[0].ynab.target, p.capex[0].ynab.balance, p.capex[0].ynab.toSave, p.capex[0].ynab.monthly], [12700, 11700, 0, 11700, 325]);
    const why = (over: Partial<PlanCapex>, o: Partial<InvestmentPlanInput> = {}) => run('no top-up', base({ capex: [{ ...c, ...over }], ...o })).capex[0];
    eq('the nearest is topped up however much it misses', [why({ cash: 200 }).boost, why({ cash: 0 }).boost], [800, 1000]);
    eq('always to a multiple of the lot', [why({ cash: 2300 }).boost, why({ cash: 2300 }).bondAmount, why({ cash: 2000 }).boost], [700, 3000, 0]);
    const roof = { ...c, goalId: 'roof', name: 'Roof', date: '2036-01-01', cash: 900 };
    const two = (near: Partial<PlanCapex>, later: Partial<PlanCapex> = {}, o: Partial<InvestmentPlanInput> = {}) =>
        run('two capex', base({ capex: [{ ...roof, ...later }, { ...c, ...near }], ...o })).capex.map(x => [x.goalId, x.boost, x.noBoost ?? '']);
    eq('nearest first, with less cash', two({ cash: 200 }, {}, { accounts: [{ brokerId: 'A', amount: 1700 }] }), [['car', 800, ''], ['roof', 0, 'too-much-of-the-money']]);
    eq('the later one never passes in front', two({ cash: 200 }, {}, { accounts: [{ brokerId: 'A', amount: 1000 }] }), [['car', 0, 'too-much-of-the-money'], ['roof', 0, 'nearer-first']]);
    eq('money for both: the later one follows', two({ cash: 200 }), [['car', 800, ''], ['roof', 100, '']]);
    eq('the later one, far from its lot, waits', two({ cash: 200 }, { cash: 200 }), [['car', 800, ''], ['roof', 0, 'too-far']]);
    eq('a small capex does not hold the others back', two({ cash: 200, target: 2500, funded: 1000 }), [['car', 0, 'too-small'], ['roof', 100, '']]);
    eq('no top-up: capex too small', why({ target: 2500, funded: 1000 }).noBoost, 'too-small');
    eq('no top-up: it would pass the target', why({ target: 8100, funded: 8000 }).noBoost, 'over-target');
    eq('no top-up: too much of the money', why({}, { accounts: [{ brokerId: 'A', amount: 500 }] }).noBoost, 'too-much-of-the-money');
    eq('no top-up: not enough money', why({}, { accounts: [{ brokerId: 'A', amount: 100 }] }).noBoost, 'no-money');
    const idle = why({ cash: 1300 }, { accounts: [{ brokerId: 'A', amount: 500 }] });
    eq('cash beyond a lot is bought with no new money', [idle.amount, idle.bondAmount, idle.keptCash], [0, 1000, 300]);
    eq('its YNAB target drops by the lot, the balance stays', [idle.ynab.before - idle.ynab.target, idle.ynab.balance], [1000, 300]);
    const planned = why({ plannedBonds: 1000 });
    eq('a bond already planned: not searched twice, its cash still in YNAB', [planned.toSearch, planned.ynab.target, planned.ynab.balance], [0, 12700, 1000]);
    const soon = why({ date: '2026-07-01', funded: 19000, cash: 700 });
    eq('due soon: cash, no bond', [soon.form, soon.bondAmount, soon.amount, soon.keptCash], ['cash', 0, 1000, 1700]);
    const far = run('far', base({ capex: [capex({ date: '2034-01-01' })] }));
    eq('far with no cycle: nothing asked yet', far.totals.security, 0);
    eq('nearest but years away: only a small top-up', [why({ date: '2036-01-01', cash: 200 }).noBoost, why({ date: '2036-01-01', cash: 700 }).boost], ['too-far', 300]);
}

// ── Accounts and wires ─────────────────────────────────────────────────
{
    const p = run('wires', base({
        accounts: [{ brokerId: 'A', amount: 3000 }, { brokerId: 'B', amount: 1000 }],
        protection: { target: 10000, portfolios: [{ id: 'fund', value: 8000 }], cash: 0 },
        growth: [{ members: [{ portfolio: parent, value: 80000 }] }],
        brokerOf: id => id === 'fund' ? 'B' : 'A',
    }));
    eq('wires: only what the own account lacks', p.wires, [{ from: 'A', to: 'B', amount: 1000 }]);
    const none = run('no growth', base({ growth: [] }));
    eq('no growth portfolio: left over, and said', [none.unassigned, none.warnings[0].kind], [12000, 'no-growth-portfolio']);
    const r = run('ratio', base({ growth: [{ ...base().growth[0], suggestedChildShare: 25 }] }));
    eq('ratio: the configured one is used, the other flagged', r.warnings, [{ kind: 'ratio-differs', parentId: 'core', configured: 20, suggested: 25 }]);
}

// ── Inputs from the app's data ─────────────────────────────────────────
{
    const brokers: Broker[] = [
        { id: 'A', name: 'A', currentLiquidity: 10000, minLiquidityType: 'fixed', minLiquidityAmount: 4000 },
        { id: 'B', name: 'B', currentLiquidity: 2000, liquidityAllocations: { core: 500 } },
        { id: 'C', name: 'C', currentLiquidity: 100, minLiquidityType: 'fixed', minLiquidityAmount: 900 },
    ];
    const layer = (kind: string, covered: number, items: object[] = []) => ({ kind, amount: covered, covered, short: 0, hold: false, items });
    const plan = {
        accounts: [{ brokerId: 'A', layers: [layer('in-transit', 2500, [{ id: 'f', name: 'f', amount: 2000, reason: 'fund' }, { id: 'x', name: 'x', amount: 500, reason: 'invest' }])] }],
        moves: [
            { kind: 'invest', amount: 3000, fromBrokerId: 'A', reason: '' },
            { kind: 'place', amount: 500, fromBrokerId: 'A', portfolioIds: [], reason: '' },
            { kind: 'place', amount: 2000, fromBrokerId: 'A', portfolioIds: ['fund'], reason: '' },
        ],
    } as unknown as CashPlan;
    eq('investable: free + to invest, never the fund cash', investableByAccount({ brokers, investedOf: () => 0, cashPlan: plan, reserveAllocatedCash: true }),
        [{ brokerId: 'A', amount: 3500 }, { brokerId: 'B', amount: 1500 }]);
    eq('investable: no cash plan, the minimum alone', investableByAccount({ brokers, investedOf: () => 0, cashPlan: null, reserveAllocatedCash: true })[0].amount, 6000);
    eq('fund cash in transit', fundCashOf(plan), 2000);

    const p: PacPlan = {
        id: 'p1', name: 'PAC', ticker: 'X', portfolioId: 'core', brokerId: 'A', mode: 'amount', amount: 200, frequency: 'monthly',
        startDate: '2025-11-15', costMode: 'broker', costsIncluded: false, rounding: 'floor-carry', active: true, createdAt: '2025-11-01',
    } as PacPlan;
    const due = pacsDue({ plans: [p, { ...p, id: 'off', active: false }], executions: [{ planId: 'p1', dueDate: '2025-11-15', transactionId: 't' }], priceOf: () => 0, now: NOW, days: 30 });
    eq('PAC due: overdue and next, not the registered one', due.map(d => d.dueDate), ['2025-12-15', '2026-01-15']);

    const portfolios: Portfolio[] = [parent, child, { id: 'fund', name: 'F', order: 2 }, { id: 'goals', name: 'S', order: 3, targetMode: 'amount', preferredBrokerId: 'B' }];
    const values: Record<string, number> = { core: 34000, buffer: 6000, fund: 7000, goals: 7300 };
    const goals: YnabGoal[] = [{ id: 'car', ynabBudgetId: 'b', name: 'Car', targetAmount: 20000, targetDate: '2029-01-01', cashCoverage: 700, targetSource: 'ynab-goal', lastSyncedAt: '' }];
    const allocations = [{ id: 'a', portfolioId: 'goals', ynabGoalId: 'car', amount: 7300, createdAt: '', updatedAt: '' }];
    const report = buildSecurityBufferReport({
        portfolios, settings: { birthYear: 1986, riskFreePct: 2, riskFreeDate: '2025-12-01', minPct: 10, pyramidCredit: 0.5, roles: { core: 'growth', fund: 'emergency', goals: 'goal' } },
        valueOf: id => values[id] ?? 0, goals, allocations, coveredOf: a => a.amount, l1Target: 10000, now: NOW,
    });
    const built = investmentPlanInput({
        report, cashPlan: plan, fundPortfolioIds: ['goals'], accounts: [{ brokerId: 'A', amount: 12000 }], portfolios, valueOf: id => values[id] ?? 0,
        goals, allocations, virtualBonds: [], pacPlans: [], pacExecutions: [], priceOf: () => 0, now: NOW,
    });
    eq('app data: fund portfolios set in two places differ', built.warnings, [{ kind: 'fund-portfolios-differ', portfolioIds: ['fund', 'goals'] }]);
    const out = run('app data', built.input);
    eq('app data: fund net of its cash', out.totals.protection, 1000);
    eq('app data: capex topped up, in its portfolio', [out.capex[0].boost, out.capex[0].portfolioId], [300, 'goals']);
    eq('app data: [PRB] line first', out.capex[0].ynab.noteFirst, true);
    eq('app data: growth takes the rest', out.totals.growth, 10700);

    // The same capex, assigned to the growth portfolio instead.
    const assigned = (amount: number, cashCoverage: number) => {
        const g = goals.map(x => ({ ...x, cashCoverage }));
        const a = allocations.map(x => ({ ...x, portfolioId: 'core', amount }));
        const r = buildSecurityBufferReport({
            portfolios, settings: { minPct: 10, pyramidCredit: 0.5, roles: { core: 'growth', fund: 'emergency', goals: 'goal' } },
            valueOf: id => values[id] ?? 0, goals: g, allocations: a, coveredOf: x => x.amount, l1Target: 10000, now: NOW,
        });
        return run(`assigned elsewhere ${amount}`, investmentPlanInput({
            report: r, cashPlan: plan, fundPortfolioIds: [], accounts: [{ brokerId: 'A', amount: 12000 }], portfolios, valueOf: id => values[id] ?? 0,
            goals: g, allocations: a, virtualBonds: [], pacPlans: [], pacExecutions: [], priceOf: () => 0, now: NOW,
        }).input);
    };
    const full = assigned(20000, 0);
    eq('assigned elsewhere in full: no money, no bond', [full.totals.security, full.capex.length], [0, 0]);
    const saved = assigned(20000, 3000);
    eq('nor a bond with the cash it has saved', saved.capex.reduce((s, c) => s + c.bondAmount, 0), 0);
    const part = assigned(5000, 0);
    // 8,000 by now, 5,000 of it assigned elsewhere.
    eq('assigned elsewhere in part: only the rest', [part.capex[0].amount, part.capex[0].toSearch], [3000, 3000]);
}

// ── Beyond the horizon: no money, no bond, until the date gets near ─────
{
    // Every 12 years, so its saving has already started; 3,000 in cash.
    const far = (date: string, rules?: InvestmentPlanInput['rules']) =>
        run(`far ${date}`, base({ capex: [capex({ date, cycleYears: 12, funded: 3000, cash: 3000 })], rules }));
    const out = far('2036-01-01', { horizonYears: 7 });
    eq('10 years away: all to growth, no bond', [out.totals.security, out.totals.growth, out.capex.length], [0, 12000, 0]);
    eq('7 years away: bonds start', far('2033-01-01', { horizonYears: 7 }).capex[0].toSearch > 0, true);
    eq('no horizon: as before', far('2036-01-01').capex[0].toSearch > 0, true);
}

// ── Figures typed by hand ──────────────────────────────────────────────
{
    const c = capex({ date: '2029-01-01' });
    const low = { protection: { target: 10000, portfolios: [{ id: 'fund', value: 0 }], cash: 0 } };
    const p = run('typed protection', base({ ...low, pacs: [pac], capex: [c], overrides: { protection: 1000 } }));
    eq('typed protection: the rest goes on, the PAC should still wait', [p.totals.protection, p.pacs[0].status, p.totals.security, p.totals.growth], [1000, 'suspended', 4000, 7000]);
    const none = run('protection at zero', base({ ...low, overrides: { protection: 0 } }));
    eq('protection at zero: nothing there', [none.totals.protection, none.protectionGapLeft], [0, 10000]);
    const typed = run('typed capex', base({ capex: [c], overrides: { capex: { car: 1700 } } }));
    eq('typed capex: taken as is, no top-up', [typed.capex[0].amount, typed.capex[0].boost, typed.capex[0].bondAmount, typed.capex[0].keptCash], [1700, 0, 1000, 700]);
    const total = run('typed total', base({ accounts: [{ brokerId: 'A', amount: 3000 }, { brokerId: 'B', amount: 9000 }], overrides: { total: 10000 } }));
    eq('typed total', [total.available, total.lines.flatMap(l => l.from).filter(f => f.brokerId === 'A').reduce((s, f) => s + f.amount, 0)], [10000, 1000]);
}

// ── The YNAB cash on another account ───────────────────────────────────
{
    const c = capex({ target: 20000, date: '2029-01-01', funded: 8000, cash: 700, cashAt: 'BANK' });
    const p = run('cash elsewhere', base({ capex: [c], brokerOf: id => id === 'goals' ? 'B' : 'A' }));
    eq('cash elsewhere: both parts wired to the bond broker', [p.capex[0].brokerId, p.wires], ['B', [{ from: 'A', to: 'B', amount: 300 }, { from: 'BANK', to: 'B', amount: 700 }]]);
    const chosen = run('chosen broker', base({ capex: [{ ...c, brokerId: 'C' }], brokerOf: id => id === 'goals' ? 'B' : 'A' }));
    eq('chosen broker: the bond is bought and wired there', [chosen.capex[0].brokerId, chosen.wires], ['C', [{ from: 'A', to: 'C', amount: 300 }, { from: 'BANK', to: 'C', amount: 700 }]]);
    const untied = run('no broker', base({ accounts: [{ brokerId: 'A', amount: 3000 }, { brokerId: 'B', amount: 1000 }], growth: [{ members: [{ portfolio: parent, value: 1 }] }] }));
    eq('no broker: bought where most of the money is', [untied.lines[0].brokerId, untied.wires], ['A', [{ from: 'B', to: 'A', amount: 1000 }]]);
}

// ── In the operations queue ────────────────────────────────────────────
{
    const todo = (over: Partial<OperationTodo>): OperationTodo => ({ key: 'k', kind: 'prices', title: '', detail: '', urgency: 'due', ...over });
    const c = capex({ date: '2029-01-01' });
    const plan = buildInvestmentPlan(base({ capex: [c] }));
    const out = crossInvestmentPlan([
        todo({ key: 'late', urgency: 'overdue' }),
        todo({ key: 'broker-cash:A', kind: 'broker-cash', brokerId: 'A', amount: 12000 }),
        todo({ key: 'broker-cash:C', kind: 'broker-cash', brokerId: 'C', amount: -300 }),
        todo({ key: 'capex-match:goals', kind: 'capex-match' }),
        todo({ key: 'sinking-fund:car', kind: 'sinking-fund', goalId: 'car', amount: -200 }),
    ], plan);
    eq('queue: one plan replaces the single to-dos', out.map(t => t.key), ['invest-plan', 'late', 'broker-cash:C']);
    eq('queue: the plan is on top', visibleTodos(out, [], NOW)[0].key, 'invest-plan');
    const more = crossInvestmentPlan([todo({ key: 'broker-cash:A', kind: 'broker-cash', brokerId: 'A', amount: 14000 })], plan);
    eq('queue: cash bound elsewhere stays', more[1].amount, 2000);
    const wire = crossInvestmentPlan([todo({ key: 'broker-cash:A', kind: 'broker-cash', brokerId: 'A', amount: 12000, transfer: { from: 'A', to: 'C', amount: 500 } })], plan);
    eq('queue: a wire it owes stays', [wire[1].cashAction, wire[1].transfer?.amount], ['transfer', 500]);
    const susp = crossInvestmentPlan([todo({ key: 'pac:p1:2026-01-10', kind: 'pac', urgency: 'overdue' })], buildInvestmentPlan(base({ pacs: [pac], protection: { target: 90000, portfolios: [{ id: 'fund', value: 0 }], cash: 0 } })));
    eq('queue: a suspended PAC says so', [susp[1].urgency, susp[1].detail.startsWith('Suspended')], ['info', true]);
    const withPac = crossInvestmentPlan([todo({ key: 'pac:p1:2026-01-10', kind: 'pac' })], buildInvestmentPlan(base({ accounts: [{ brokerId: 'A', amount: 500 }], pacs: [pac] })));
    eq('queue: a PAC due leaves the plan whole, and its to-do as it was', [withPac[0].amount, withPac[0].detail, withPac[1].urgency], [500, 'growth €500', 'due']);
    eq('queue: no roles, a hint and the old to-dos', crossInvestmentPlan([todo({ key: 'broker-cash:A', kind: 'broker-cash', brokerId: 'A', amount: 12000 })], buildInvestmentPlan(base({ growth: [] }))).map(t => t.key), ['broker-cash:A', 'invest-plan:setup']);
}

console.log(`\n${checks} checks passed`);
