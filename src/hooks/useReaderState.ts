import { useCallback, useEffect, useState } from 'react';
import type { PredictionItem } from '../types/prediction';

const READ_KEY = 'signalwire.readIds';
const SAVED_KEY = 'signalwire.savedItems';
const THEME_KEY = 'signalwire.theme';

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function useReaderState() {
  const [readIds, setReadIds] = useState<string[]>(() => {
    const list = loadJson<string[]>(READ_KEY, []);
    return Array.isArray(list) ? list.slice(-500) : [];
  });

  const [savedItems, setSavedItems] = useState<PredictionItem[]>(() => {
    const list = loadJson<PredictionItem[]>(SAVED_KEY, []);
    return Array.isArray(list) ? list : [];
  });

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof document === 'undefined') return 'light';
    return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
  });

  useEffect(() => {
    try {
      localStorage.setItem(READ_KEY, JSON.stringify(readIds.slice(-500)));
    } catch {
      // Ignore storage quota issues
    }
  }, [readIds]);

  useEffect(() => {
    try {
      localStorage.setItem(SAVED_KEY, JSON.stringify(savedItems.slice(0, 100)));
    } catch {
      // Ignore storage quota issues
    }
  }, [savedItems]);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Ignore
    }
  }, [theme]);

  const readSet = new Set(readIds);
  const savedSet = new Set(savedItems.map((i) => i.id));

  const markRead = useCallback((id: string) => {
    setReadIds((prev) => (prev.includes(id) ? prev : [...prev.slice(-499), id]));
  }, []);

  const toggleRead = useCallback((id: string) => {
    setReadIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev.slice(-499), id]));
  }, []);

  const markAllRead = useCallback((ids: string[]) => {
    setReadIds((prev) => {
      const merged = new Set([...prev, ...ids]);
      return [...merged].slice(-500);
    });
  }, []);

  const toggleSaved = useCallback((item: PredictionItem) => {
    setSavedItems((prev) => {
      const exists = prev.some((x) => x.id === item.id);
      if (exists) return prev.filter((x) => x.id !== item.id);
      return [item, ...prev.slice(0, 99)];
    });
  }, []);

  const clearSaved = useCallback(() => {
    setSavedItems([]);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  }, []);

  return {
    readSet,
    savedItems,
    savedSet,
    theme,
    markRead,
    toggleRead,
    markAllRead,
    toggleSaved,
    clearSaved,
    toggleTheme,
  };
}
