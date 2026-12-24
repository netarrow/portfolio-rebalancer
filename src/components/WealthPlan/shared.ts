import type { WealthLevel } from '../../types';
import { wealthMonthLabel, type WealthNeed } from '../../utils/wealthPyramid';

export const LEVEL_COLOR: Record<WealthLevel, string> = { protection: '#e8705f', security: '#4b93e8', growth: '#c98a12' };

export const eur = (v: number) => `€${Math.round(v).toLocaleString('en-IE')}`;

export const statusText = (n: WealthNeed): { text: string; tone: 'good' | 'bad' | 'plain'; icon: string } => {
    const when = n.readyMonth ? wealthMonthLabel(n.readyMonth) : '';
    switch (n.status) {
        case 'ready': return { text: 'Set aside', tone: 'good', icon: '✓' };
        case 'on-time': return { text: `On time · ready ${when}`, tone: 'good', icon: '✓' };
        case 'within-flex': return { text: `Within its flexibility · ready ${when}`, tone: 'plain', icon: '≈' };
        case 'late': return { text: `Late · ready ${when}`, tone: 'bad', icon: '⚠' };
        case 'no-date': return { text: `Ready ${when}`, tone: 'plain', icon: '→' };
        case 'never': return { text: 'Not reached at this pace', tone: 'bad', icon: '⚠' };
    }
};
