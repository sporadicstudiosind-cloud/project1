import './wealth.css'

/** Name tag for people who held (or were given) a lot of credits. Bronze, gold from 10,000, diamond from a million. */
export function WealthTag({ wealth }: { wealth?: { name: string; level: number } | null }) {
  if (!wealth) return null
  return <span className="wealth-tag" data-look={wealth.level >= 6 ? 'diamond' : wealth.level >= 4 ? 'gold' : 'bronze'} data-testid="wealth-tag">{wealth.name}</span>
}
