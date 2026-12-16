import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import enDict from './en.json';
import nlDict from './nl.json';

export type Locale = 'en' | 'nl';
export type TranslationDict = typeof enDict;

const DICTS: Record<Locale, TranslationDict> = {
  en: enDict,
  nl: nlDict,
};

interface I18nContextValue {
  locale: Locale;
  setLocale: (loc: Locale) => void;
  t: TranslationDict;
}

const I18nContext = createContext<I18nContextValue>({
  locale: 'en',
  setLocale: () => undefined,
  t: enDict,
});

const STORAGE_KEY = 'aaa_locale';

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      return saved === 'nl' ? 'nl' : 'en';
    } catch {
      return 'en';
    }
  });

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  const value = useMemo(
    () => ({
      locale,
      setLocale,
      t: DICTS[locale],
    }),
    [locale, setLocale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
