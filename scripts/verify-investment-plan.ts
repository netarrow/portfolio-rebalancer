// Known-answer and property checks for the investment plan. Invented data only.
// Run with: npx esbuild scripts/verify-investment-plan.ts --bundle --platform=node --format=esm | node --input-type=module
import type { Broker, PacPlan, Portfolio, YnabGoal } from '../src/types';
import {
    buildInvestmentPlan, fundCashOf, investableByAccount, investmentPlanInput, pacsDue,
    type InvestmentPlan, type InvestmentPlanInput, type PlanCapex,
} from '../src/utils/investmentPlan';
import { buildSecurityBufferReport } from '../src/utils/securityBuffer';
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

// ── The whole cascade: 12,000 = 2,000 fund + 500 PAC + 4,000 capex + 5,500 growth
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
    // 34,500 + 6,000 + 5,500 = 46,000 → 36,800 / 9,200.
    eq('cascade: parent toward its ratio, PAC counted', p.lines.find(l => l.level === 'growth' && l.portfolioId === 'core')!.amount, 2300);
    eq('cascade: child toward its ratio', into(p, 'buffer'), 3200);
}

// ── Protection compromised: everything goes there, PAC included ────────
{
    const p = run('compromised', base({ protection: { target: 30000, portfolios: [{ id: 'fund', value: 5000 }], cash: 0 }, pacs: [pac], capex: [capex()] }));
    eq('compromised: all to protection', p.totals.protection, 12000);
    eq('compromised: PAC suspended', p.pacs[0].status, 'suspended');
    eq('compromised: what is still missing', p.protectionGapLeft, 13000);
    eq('compromised: nothing else', [p.totals.pac, p.totals.security, p.totals.growth], [0, 0, 0]);
    const tight = run('tight', base({ accounts: [{ brokerId: 'A', amount: 2300 }], protection: { target: 10000, portfolios: [{ id: 'fund', value: 8000 }], cash: 0 }, pacs: [pac] }));
    eq('tight: PAC money used by protection', [tight.pacs[0].status, tight.totals.protection], ['suspended', 2000]);
    const short = run('short', base({ accounts: [{ brokerId: 'A', amount: 300 }], pacs: [pac] }));
    eq('short: protection fine, cash is not enough', short.pacs[0].status, 'short');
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
    eq('no top-up: too far from the lot', why({ cash: 200 }).noBoost, 'too-far');
    eq('no top-up: capex too small', why({ target: 2500, funded: 1000 }).noBoost, 'too-small');
    eq('no top-up: it would pass the target', why({ target: 8100, funded: 8000 }).noBoost, 'over-target');
    eq('no top-up: too much of the money', why({}, { accounts: [{ brokerId: 'A', amount: 500 }] }).noBoost, 'too-much-of-the-money');
    eq('no top-up: not enough money', why({}, { accounts: [{ brokerId: 'A', amount: 100 }] }).noBoost, 'no-money');
    const idle = why({ cash: 1300 });
    eq('cash beyond a lot is bought with no new money', [idle.amount, idle.bondAmount, idle.keptCash], [0, 1000, 300]);
    eq('its YNAB target drops by the lot, the balance stays', [idle.ynab.before - idle.ynab.target, idle.ynab.balance], [1000, 300]);
    eq('a bond already planned is not searched twice', why({ plannedBonds: 1000 }).toSearch, 0);
    const soon = why({ date: '2026-07-01', funded: 19000, cash: 700 });
    eq('due soon: cash, no bond', [soon.form, soon.bondAmount, soon.amount, soon.keptCash], ['cash', 0, 1000, 1700]);
    const far = run('far', base({ capex: [capex({ date: '2034-01-01' })] }));
    eq('far with no cycle: nothing asked yet', far.totals.security, 0);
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
}

console.log(`\n${checks} checks passed`);
