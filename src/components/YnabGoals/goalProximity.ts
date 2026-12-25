import type { YnabGoal } from '../../types';
import { withinHorizon } from '../../utils/wealthPyramid';

/** Where a capex stands in time: the same horizon that splits Security from Growth in the Goal Pyramid. */
export type ProximityBand = 'near' | 'far' | 'undated' | 'closed';
export const PROXIMITY_BANDS: ProximityBand[] = ['near', 'far', 'undated', 'closed'];

export interface GoalProximity {
    band: ProximityBand;
    /** "in 8 months", "in 3y 2m", "overdue"; null without a date. */
    text: string | null;
    overdue: boolean;
    /** How strongly its colour shows, 35-100 %: the closer in its band, the stronger. */
    strength: number;
}

const WEAKEST = 35;

export const goalProximity = (goal: Pick<YnabGoal, 'targetDate' | 'archived'>, now: Date, horizonYears: number): GoalProximity => {
    const date = goal.targetDate?.slice(0, 10);
    if (goal.archived) return { band: 'closed', text: null, overdue: false, strength: WEAKEST };
    if (!date) return { band: 'undated', text: null, overdue: false, strength: WEAKEST };
    const near = withinHorizon(date, now, horizonYears);
    const months = Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1 - (now.getFullYear() * 12 + now.getMonth());
    const overdue = date < now.toLocaleDateString('sv-SE');
    // Beyond the horizon the colour keeps fading for as long again.
    const span = Math.max(1, horizonYears * 12);
    const far = Math.min(1, Math.max(0, near ? months : months - span) / span);
    const y = Math.floor(months / 12), m = months % 12;
    const text = overdue ? 'overdue'
        : months <= 0 ? 'this month'
        : months < 12 ? `in ${months} month${months === 1 ? '' : 's'}`
        : `in ${y}y${m ? ` ${m}m` : ''}`;
    return { band: near ? 'near' : 'far', text, overdue, strength: Math.round(100 - (100 - WEAKEST) * far) };
};
