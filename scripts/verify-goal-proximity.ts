// Known-answer checks for how near a planned capex is.
// Run with: npx esbuild scripts/verify-goal-proximity.ts --bundle --platform=node --format=esm | node --input-type=module
import { goalProximity } from '../src/components/YnabGoals/goalProximity';

let checks = 0;
const NOW = new Date(2030, 0, 15);
const eq = (label: string, goal: { targetDate?: string; archived?: boolean }, expected: unknown[]) => {
    const p = goalProximity(goal, NOW, 7);
    const a = JSON.stringify([p.band, p.text, p.overdue, p.strength]), e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
    checks++;
    console.log(`ok ${label}`);
};
eq('overdue', { targetDate: '2029-11-01' }, ['near', 'overdue', true, 100]);
eq('overdue earlier this month', { targetDate: '2030-01-10' }, ['near', 'overdue', true, 100]);
eq('this month', { targetDate: '2030-01-31' }, ['near', 'this month', false, 100]);
eq('one month', { targetDate: '2030-02-01' }, ['near', 'in 1 month', false, 99]);
eq('halfway', { targetDate: '2033-07-01' }, ['near', 'in 3y 6m', false, 68]);
eq('last month of the horizon', { targetDate: '2037-01-31' }, ['near', 'in 7y', false, 35]);
eq('just beyond', { targetDate: '2037-02-01' }, ['far', 'in 7y 1m', false, 99]);
eq('very far', { targetDate: '2060-01-01' }, ['far', 'in 30y', false, 35]);
eq('no date', {}, ['undated', null, false, 35]);
eq('closed', { targetDate: '2031-01-01', archived: true }, ['closed', null, false, 35]);
console.log(`\n${checks} checks passed`);
