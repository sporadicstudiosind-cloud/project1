import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  ref,
  set,
  onValue,
  onDisconnect,
  serverTimestamp,
} from 'firebase/database';
import { rtdb } from '../firebase';
import { useAuthContext } from './AuthContext';

const PresenceContext = createContext(null);

export function usePresenceContext() {
  const ctx = useContext(PresenceContext);
  if (!ctx) throw new Error('usePresenceContext must be inside <PresenceProvider>');
  return ctx;
}

export function PresenceProvider({ children }) {
  const { user }                       = useAuthContext();
  const [onlineUids, setOnlineUids]    = useState(new Set());

  useEffect(() => {
    if (!user) {
      setOnlineUids(new Set());
      return;
    }

    const presenceRef = ref(rtdb, `presence/${user.uid}`);

    // Mark self as online
    set(presenceRef, { online: true, lastSeen: serverTimestamp() });

    // RTDB automatically fires this when the connection is lost —
    // works for tab close, network drop, browser crash.
    onDisconnect(presenceRef).set({ online: false, lastSeen: serverTimestamp() });

    // Subscribe to the full presence map
    const allRef  = ref(rtdb, 'presence');
    const unsub   = onValue(allRef, (snapshot) => {
      const data = snapshot.val() ?? {};
      const online = new Set(
        Object.entries(data)
          .filter(([, v]) => v?.online === true)
          .map(([uid]) => uid),
      );
      setOnlineUids(online);
    });

    return () => {
      // Mark offline synchronously on React cleanup (page navigation, hot-reload)
      set(presenceRef, { online: false, lastSeen: serverTimestamp() }).catch(() => {});
      unsub();
    };
  }, [user?.uid]);

  function isOnline(uid) {
    return onlineUids.has(uid);
  }

  // Build a flat array of online user objects for UserList
  // (We only have UIDs here; UserList fetches profiles separately)
  const onlineUsers = [...onlineUids].map((uid) => ({ uid, isOnline: true }));

  return (
    <PresenceContext.Provider value={{ onlineUsers, onlineUids, isOnline }}>
      {children}
    </PresenceContext.Provider>
  );
}
