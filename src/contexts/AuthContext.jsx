import React, { createContext, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth } from '../firebase';
import { subscribeToUserProfile, updatePresence } from '../services/firestore.service';

const AuthContext = createContext(null);

export function useAuthContext() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuthContext must be used inside <AuthProvider>');
  return ctx;
}

export function AuthProvider({ children }) {
  const [user,    setUser]    = useState(undefined); // undefined = still loading
  const [profile, setProfile] = useState(null);

  useEffect(() => {
    let profileUnsub = null;

    const authUnsub = onAuthStateChanged(auth, (firebaseUser) => {
      // Clean up previous profile subscription
      if (profileUnsub) { profileUnsub(); profileUnsub = null; }

      if (firebaseUser) {
        setUser(firebaseUser);
        // Real-time profile subscription
        profileUnsub = subscribeToUserProfile(firebaseUser.uid, (p) => {
          setProfile(p);
        });
      } else {
        setUser(null);
        setProfile(null);
      }
    });

    // Mark offline on tab/window close
    const handleUnload = () => {
      if (auth.currentUser) {
        updatePresence(auth.currentUser.uid, false).catch(() => {});
      }
    };
    window.addEventListener('beforeunload', handleUnload);

    return () => {
      authUnsub();
      if (profileUnsub) profileUnsub();
      window.removeEventListener('beforeunload', handleUnload);
    };
  }, []);

  const loading = user === undefined;

  return (
    <AuthContext.Provider value={{ user, profile, loading }}>
      {children}
    </AuthContext.Provider>
  );
}
