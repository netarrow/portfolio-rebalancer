// Known-answer and property checks for the Goal Pyramid.
// Invented data only: no real tickers, goals or amounts.
// Run with: npx esbuild scripts/verify-wealth-pyramid.ts --bundle --platform=node --format=esm | node --input-type=module
import { DEFAULT_WEALTH_PLAN_SETTINGS, type WealthPlace, type WealthPlanSettings } from '../src/types';
import {
    BUFFER_GOAL_ID, buildWealthPyramid, detectWealthPlan, FUND_GOAL_ID, normalizeWealthPlanSettings, suggestedPlace,
    type WealthGoalInput, type WealthHolding, type WealthPyramidInput,
} from '../src/utils/wealthPyramid';

let checks = 0;
const eq = (label: string, actual: unknown, expected: unknown) => {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
    checks++;
    console.log(`ok ${label}`);
};

const NOW = new Date(2030, 0, 15);
const settings = (over: Partial<WealthPlanSettings> = {}): WealthPlanSettings =>
    ({ ...DEFAULT_WEALTH_PLAN_SETTINGS, returns: { protection: 0, security: 0, growth: 0 }, ...over });
const holding = (key: string, value: number, defaultPlace: WealthPlace): WealthHolding =>
    ({ key, value, defaultPlace, kind: 'asset', label: key, where: 'P' });
const goal = (id: string, amount: number, targetDate?: string): WealthGoalInput => ({ id, name: id, amount, targetDate, source: 'tool' });
const build = (over: Partial<WealthPyramidInput>) => buildWealthPyramid({
    holdings: [], goals: [], emergencyTarget: 0, earmarks: [], monthlySavings: 0, settings: settings(), now: NOW, ...over,
});
const needOf = (p: ReturnType<typeof build>, id: string) => p.needs.find(n => n.id === id)!;

// ── Levels, waterfall, surplus moved up ──
{
    const p = build({
        holdings: [holding('mm', 12000, 'protection'), holding('bond', 9000, 'security'), holding('world', 30000, 'growth'), holding('new', 700, 'tray'), holding('pension', 5000, 'outside')],
        goals: [goal('roof', 3000, '2031-06-01'), goal('van', 16000, '2034-01-01'), goal('boat', 20000, '2040-01-01'), goal('studies', 40000, '2044-01-01')],
        emergencyTarget: 10000, monthlySavings: 1000,
    });
    eq('level by date', p.needs.map(n => [n.id, n.level]), [[FUND_GOAL_ID, 'protection'], ['roof', 'security'], ['van', 'security'], ['boat', 'growth'], ['studies', 'growth']]);
    eq('level values', [p.levels.protection.value, p.levels.security.value, p.levels.growth.value], [12000, 9000, 30000]);
    eq('level missing', [p.levels.protection.missing, p.levels.security.missing, p.levels.growth.missing], [0, 10000, 30000]);
    eq('nearest first, surplus included', needOf(p, 'van').funded, 8000);
    eq('of which from Protection', needOf(p, 'van').fundedFrom.protection, 2000);
    eq('growth in date order', [needOf(p, 'boat').funded, needOf(p, 'studies').funded], [20000, 10000]);
    eq('operations', p.operations.map(o => o.kind), ['place', 'surplus']);
    eq('surplus', p.operations[1], { kind: 'surplus', from: 'protection', to: 'security', amount: 2000 });
    eq('tray and outside are on no level', [p.tray.length, p.outside.length], [1, 1]);
    // 8,000 missing for the van at 1,000 a month: Sep 2030; then 30,000: Mar 2033.
    eq('van ready', [needOf(p, 'van').readyMonth, needOf(p, 'van').status], ['2030-09', 'on-time']);
    eq('studies ready', needOf(p, 'studies').readyMonth, '2033-03');
    eq('already set aside', needOf(p, 'roof').status, 'ready');
    eq('phases', p.phases.map(x => [x.from, x.to, x.level, x.goals.map(g => g.id)]), [
        ['2030-02', '2030-09', 'security', ['van']], ['2030-10', '2033-03', 'growth', ['studies']], ['2033-04', null, 'growth', []],
    ]);
    eq('crossing into the horizon', p.crossings.map(c => c.month), ['2033-01', '2037-01']);
    // Every euro on a level is on a goal or free, once.
    const onLevels = p.levels.protection.value + p.levels.security.value + p.levels.growth.value;
    eq('money conserved', p.needs.reduce((s, n) => s + n.funded, 0) + p.free.protection + p.free.security + p.free.growth, onLevels);
}

// ── Allocations ──
{
    const base = {
        holdings: [holding('mm', 5000, 'protection'), holding('bond', 6000, 'security'), holding('world', 9000, 'growth')],
        goals: [goal('near', 4000, '2031-01-01'), goal('later', 6000, '2033-01-01')],
        emergencyTarget: 5000,
    };
    const p = build({ ...base, earmarks: [{ goalId: 'later', amount: 5000, keys: ['bond'] }] });
    eq('allocated money stays with its goal', [needOf(p, 'later').funded, needOf(p, 'near').funded], [5000, 1000]);
    const g = build({ ...base, earmarks: [{ goalId: 'near', amount: 3000, keys: ['world'] }] });
    eq('near goal on Growth: de-risk', g.operations.filter(o => o.kind === 'derisk'), [{ kind: 'derisk', goalId: 'near', name: 'near', amount: 3000 }]);
    const f = build({ ...base, earmarks: [{ goalId: 'near', amount: 4000, keys: ['mm'] }] });
    eq('the fund is never given to a goal', [needOf(f, FUND_GOAL_ID).funded, needOf(f, 'near').fundedFrom.protection], [5000, 0]);
    const over = build({ ...base, earmarks: [{ goalId: 'near', amount: 99999, keys: ['bond'] }] });
    eq('never past the target', needOf(over, 'near').funded, 4000);
    const moved = build({ ...base, settings: settings({ placements: { world: 'security' } }) });
    eq('a placement by hand wins', [moved.levels.security.value, moved.levels.growth.value], [15000, 0]);
}

// ── Buffer, status, PAC ──
{
    const p = build({ holdings: [holding('bond', 5000, 'security')], goals: [goal('roof', 3000, '2031-01-01')], bufferTarget: 4000, monthlySavings: 100 });
    eq('the buffer comes after the dated goals', [needOf(p, 'roof').funded, needOf(p, BUFFER_GOAL_ID).funded], [3000, 2000]);
    const late = build({ goals: [goal('roof', 2400, '2031-01-01')], monthlySavings: 100 });
    eq('late', [needOf(late, 'roof').readyMonth, needOf(late, 'roof').status], ['2032-01', 'late']);
    const flex = build({ goals: [goal('roof', 2400, '2031-01-01')], monthlySavings: 100, settings: settings({ goalMeta: { roof: { flexYears: 1 } } }) });
    eq('within the flexibility', [needOf(flex, 'roof').status, flex.operations.length], ['within-flex', 0]);
    const none = build({ goals: [goal('roof', 2400, '2031-01-01')] });
    eq('no savings: never', [needOf(none, 'roof').status, none.phases.length], ['never', 0]);
    const pac = build({ emergencyTarget: 1000, monthlySavings: 100, pacs: [{ planId: 'a', name: 'A', monthly: 80, level: 'growth' }, { planId: 'b', name: 'B', monthly: 20, level: 'protection' }] });
    eq('PAC above the level to fill', pac.operations, [{ kind: 'pac', level: 'protection', amount: 80, plans: [{ id: 'a', name: 'A' }] }]);
    const earning = build({ holdings: [holding('w', 1000, 'growth')], goals: [goal('far', 2000, '2055-01-01')], settings: settings({ returns: { protection: 0, security: 0, growth: 7.18 } }) });
    // 1,000 at 7.18% doubles in ten years.
    eq('returns alone', needOf(earning, 'far').readyMonth, '2040-01');
    eq('empty', build({}).operations, []);
}

// ── Queue and settings ──
{
    const base = { holdings: [holding('mm', 3000, 'protection')], emergencyTarget: 1000 };
    const p = build({ ...base, goals: [{ ...goal('roof', 3000, '2031-01-01'), source: 'capex' as const }] });
    const mine = build({ ...base, goals: [goal('roof', 3000, '2031-01-01')] });
    eq('a goal created in the tool puts the plan in use', detectWealthPlan({ pyramid: mine, settings: settings(), investing: false }).length, 2);
    const kinds = (s: WealthPlanSettings, investing = false) => detectWealthPlan({ pyramid: p, settings: s, investing }).map(t => t.key);
    eq('silent until used', kinds(settings()), []);
    eq('to-dos', kinds(settings({ goalMeta: { roof: {} } })), ['wealth-plan:surplus:protection:security', 'wealth-plan:late:roof']);
    eq('the investment plan places that cash', kinds(settings({ goalMeta: { roof: {} } }), true), ['wealth-plan:late:roof']);
    eq('settings from garbage', normalizeWealthPlanSettings('x'), DEFAULT_WEALTH_PLAN_SETTINGS);
    eq('bad fields dropped', normalizeWealthPlanSettings({ horizonYears: 5, placements: { a: 'growth', b: 'moon' }, goals: 3, returns: { growth: 6 } }),
        { ...DEFAULT_WEALTH_PLAN_SETTINGS, horizonYears: 5, returns: { ...DEFAULT_WEALTH_PLAN_SETTINGS.returns, growth: 6 }, placements: { a: 'growth' } });
    eq('usual levels', [suggestedPlace({ kind: 'cash' }), suggestedPlace({ kind: 'asset', assetClass: 'Bond' }), suggestedPlace({ kind: 'asset', assetClass: 'Stock' })], ['protection', 'security', 'growth']);
}
console.log(`\n${checks} checks passed`);
