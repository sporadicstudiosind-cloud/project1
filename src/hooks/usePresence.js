import { usePresenceContext } from '../contexts/PresenceContext';

/**
 * Convenience re-export so components don't need to know about the context
 * file path.
 */
export function usePresence() {
  return usePresenceContext();
}
