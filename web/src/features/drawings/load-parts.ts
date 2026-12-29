export type Parts = typeof import('./parts')

export const loadParts = () => import('./parts')
