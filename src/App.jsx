import React, { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { collection, query, where, onSnapshot } from 'firebase/firestore';
import { AuthProvider, useAuthContext } from './contexts/AuthContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { PresenceProvider } from './contexts/PresenceContext';
import AuthPage from './pages/AuthPage';
import ChatPage from './pages/ChatPage';
import Spinner from './components/ui/Spinner';
import { db } from './firebase';

function LoadingScreen({ message }) {
  return (
    <div className="flex items-center justify-center h-screen" style={{ background: 'var(--bg-primary)' }}>
      <div className="flex flex-col items-center gap-4">
        <div
          className="w-14 h-14 rounded-2xl flex items-center justify-center text-2xl font-black text-white"
          style={{ background: 'var(--accent)' }}
        >
          N
        </div>
        <Spinner size="md" />
        {message && <p className="text-sm text-[var(--text-muted)]">{message}</p>}
      </div>
    </div>
  );
}

// ── Single-server router ─────────────────────────────────────────────────────
// One server per deployment, keyed by hostname.
// The first user to register auto-creates the server (see auth.service.js).
function DomainRouter() {
  const { user, loading: authLoading } = useAuthContext();
  const [server,    setServer]    = useState(undefined); // undefined = resolving
  const [resolving, setResolving] = useState(true);

  // Live listener — reacts the moment the first user registers and creates the server
  useEffect(() => {
    const domain = window.location.hostname;
    const q      = query(collection(db, 'servers'), where('domain', '==', domain));
    const unsub  = onSnapshot(
      q,
      (snap) => {
        setServer(snap.empty ? null : { serverId: snap.docs[0].id, ...snap.docs[0].data() });
        setResolving(false);
      },
      () => { setServer(null); setResolving(false); },
    );
    return unsub;
  }, []);

  if (authLoading || resolving) return <LoadingScreen />;

  if (!server) {
    // User is logged in but server isn't written yet (race between register + snapshot)
    if (user) return <LoadingScreen message="Setting up your server…" />;
    return <AuthPage />;
  }

  return (
    <Routes>
      <Route path="/auth" element={user ? <Navigate to="/" replace /> : <AuthPage />} />
      <Route path="/*"    element={user ? <ChatPage server={server} /> : <Navigate to="/auth" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ThemeProvider>
          <PresenceProvider>
            <DomainRouter />
            <Toaster
              position="top-right"
              gutter={8}
              toastOptions={{
                duration: 4000,
                style: {
                  background:   'var(--bg-card)',
                  color:        'var(--text-primary)',
                  border:       '1px solid var(--border)',
                  borderRadius: '12px',
                  fontSize:     '14px',
                },
                success: { iconTheme: { primary: 'var(--online)', secondary: 'var(--bg-card)' } },
                error:   { iconTheme: { primary: 'var(--danger)', secondary: 'var(--bg-card)' } },
              }}
            />
          </PresenceProvider>
        </ThemeProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
