import React, { createContext, useContext, useEffect, useState } from 'react';
import { THEMES, DEFAULT_THEME, applyTheme } from '../utils/themes';
import { useAuthContext } from './AuthContext';
import { updateUserProfile } from '../services/firestore.service';

const ThemeContext = createContext(null);

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside <ThemeProvider>');
  return ctx;
}

export function ThemeProvider({ children }) {
  const { profile } = useAuthContext();
  const [themeId, setThemeId] = useState(DEFAULT_THEME);

  // Sync theme from user profile whenever it changes
  useEffect(() => {
    const id = profile?.currentTheme ?? DEFAULT_THEME;
    setThemeId(id);
    applyTheme(id);
  }, [profile?.currentTheme]);

  // Apply on first mount in case profile hasn't loaded yet
  useEffect(() => {
    applyTheme(themeId);
  }, []);

  async function changeTheme(newThemeId) {
    if (!THEMES[newThemeId]) return;
    setThemeId(newThemeId);
    applyTheme(newThemeId);
    if (profile?.uid) {
      await updateUserProfile(profile.uid, { currentTheme: newThemeId });
    }
  }

  const unlockedThemes = profile?.unlockedThemes ?? [DEFAULT_THEME, 'light-default'];

  return (
    <ThemeContext.Provider
      value={{
        themeId,
        theme:          THEMES[themeId] ?? THEMES[DEFAULT_THEME],
        themes:         THEMES,
        unlockedThemes,
        changeTheme,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}
