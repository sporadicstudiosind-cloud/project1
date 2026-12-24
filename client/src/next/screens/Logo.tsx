export interface LogoProps { size?: number; className?: string; title?: string }

/** The SillyChat mark: a frosted glass speech bubble with a white S. Same picture as the app icon. */
export function Logo({ size = 64, className, title }: LogoProps) {
  return <img className={className} src="/logo-glass.webp" width={size} height={size} alt={title ?? ''} aria-hidden={title ? undefined : true} draggable={false} decoding="async" />
}
