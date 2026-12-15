import type { Project } from '@tellcut/engine';

/** Imported media alone does not make a film. Keep checking gaps on every populated timeline. */
export const emptyTimeline = (p: Project) => p.tracks.every(track => track.items.length === 0);
