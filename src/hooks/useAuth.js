import { useAuthContext } from '../contexts/AuthContext';
import {
  loginWithEmail,
  registerWithEmail,
  logout,
  resetPassword,
} from '../services/auth.service';

/**
 * Convenience hook that merges auth state with auth actions.
 */
export function useAuth() {
  const { user, profile, loading } = useAuthContext();

  return {
    user,
    profile,
    loading,
    isAuthenticated: !!user,
    login:           loginWithEmail,
    register:        registerWithEmail,
    logout,
    resetPassword,
  };
}
