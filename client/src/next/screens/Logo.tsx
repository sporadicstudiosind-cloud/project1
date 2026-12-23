export interface LogoProps { size?: number; className?: string; title?: string }

/** The SillyChat mark: a real 3D render (glossy speech bubble with a puffy S). Same picture as the app icon. */
export function Logo({ size = 64, className, title }: LogoProps) {
  return <img className={className} src="/logo-3d.webp" width={size} height={size} alt={title ?? ''} aria-hidden={title ? undefined : true} draggable={false} decoding="async" />
}
