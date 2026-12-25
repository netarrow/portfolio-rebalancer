import { DEEP_DIP_PCT, NEAR_HIGH_PCT, type PurchaseTier } from '../../utils/purchaseTiming';

/** How each tier looks, shared by the chart markers and the panel below it. */
export const TIER_STYLE: Record<PurchaseTier, { label: string; hint: string; color: string; shape: 'circle' | 'square' | 'triangle' | 'diamond'; glyph: string }> = {
    high: { label: 'Near the high', hint: `less than ${NEAR_HIGH_PCT}% below`, color: '#d98a0b', shape: 'square', glyph: '■' },
    dip: { label: 'On a dip', hint: `${NEAR_HIGH_PCT}–${DEEP_DIP_PCT}% below`, color: '#9b7bf0', shape: 'circle', glyph: '●' },
    deep: { label: 'On a deep dip', hint: `${DEEP_DIP_PCT}% or more below`, color: '#10b981', shape: 'triangle', glyph: '▲' },
    unknown: { label: 'Not classified', hint: 'too little price history', color: '#94a3b8', shape: 'diamond', glyph: '◆' },
};
