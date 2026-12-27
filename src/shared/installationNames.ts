/**
 * One-click installation name generator for the Admin Console branding panel.
 * Curated, neutral word pairs drawn from architecture, craft, and operations vocabulary.
 */

export const INSTALLATION_NAME_PREFIXES: readonly string[] = [
  'North', 'Summit', 'Harbor', 'Granite', 'Cedar', 'Ironwood', 'Slate', 'Copper', 'Timber', 'Stone',
  'Atlas', 'Keystone', 'Cornerstone', 'Beacon', 'Meridian', 'Foundry', 'Workshop', 'Drafting', 'Blueprint', 'Lattice',
  'Arch', 'Column', 'Plinth', 'Lintel', 'Gable', 'Atrium', 'Terrace', 'Quarry', 'Forge', 'Anvil',
  'Compass', 'Sextant', 'Transit', 'Datum', 'Benchmark', 'Contour', 'Ridge', 'Valley', 'Prairie', 'Canyon',
  'Aspen', 'Birch', 'Maple', 'Oak', 'Walnut', 'Hickory', 'Juniper', 'Sequoia', 'Willow', 'Alder',
  'Sterling', 'Cobalt', 'Onyx', 'Marble', 'Basalt', 'Flint', 'Ember', 'Lantern', 'Signal', 'Pioneer',
]

export const INSTALLATION_NAME_SUFFIXES: readonly string[] = [
  'Works', 'Studio', 'Workshop', 'Office', 'Operations', 'Projects', 'Program', 'Planning', 'Build', 'Builders',
  'Collective', 'Group', 'Partners', 'Guild', 'Crew', 'Team', 'Desk', 'Lab', 'Labs', 'Yard',
  'House', 'Hall', 'Loft', 'Depot', 'Station', 'Exchange', 'Assembly', 'Division', 'Unit', 'Bureau',
  'Practice', 'Atelier', 'Foundry', 'Mill', 'Joinery', 'Bench', 'Drafting Room', 'Drawing Office', 'Field Office', 'Site Office',
]

/** Generates a fresh installation name that differs from the current label. */
export function generateInstallationName(current?: string | null, random: () => number = Math.random): string {
  const avoid = (current ?? '').trim().toLowerCase()
  const pick = <T,>(list: readonly T[]) => list[Math.min(list.length - 1, Math.floor(random() * list.length))]
  for (let i = 0; i < 50; i++) {
    const a = pick(INSTALLATION_NAME_PREFIXES)
    const b = pick(INSTALLATION_NAME_SUFFIXES)
    if (a.toLowerCase() === b.toLowerCase()) continue
    const name = a + ' ' + b
    if (name.toLowerCase() !== avoid) return name
  }
  return 'Keystone Works'.toLowerCase() === avoid ? 'Summit Studio' : 'Keystone Works'
}
