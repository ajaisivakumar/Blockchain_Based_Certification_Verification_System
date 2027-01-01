import type { CSSProperties } from 'react';

export const FIXED_CHART_TOOLTIP_PROPS: {
  isAnimationActive: boolean;
  wrapperStyle: CSSProperties;
  contentStyle: CSSProperties;
  labelStyle: CSSProperties;
} = {
  isAnimationActive: false,
  wrapperStyle: {
    position: 'absolute',
    top: 4,
    right: 8,
    left: 'auto',
    transform: 'none',
    transition: 'none',
    pointerEvents: 'none',
    zIndex: 10,
  },
  contentStyle: {
    backgroundColor: 'rgba(255, 255, 255, 0.96)',
    border: '1px solid #cbd5e1',
    borderRadius: '0.5rem',
    boxShadow: '0 4px 12px rgba(15, 23, 42, 0.08)',
    fontSize: '12px',
    padding: '8px 12px',
  },
  labelStyle: {
    fontWeight: 600,
    color: '#0b1733',
    marginBottom: '2px',
  },
};
