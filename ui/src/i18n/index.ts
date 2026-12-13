import { ref } from 'vue';
import { enMessages } from './en';
import { zhCnMessages } from './zh-cn';
import type { MessageKey } from './zh-cn';

export type Locale = 'zh-cn' | 'en';

const LOCALE_STORAGE_KEY = 'agy_wallpaper_locale';

const dictionaries: Record<Locale, Record<MessageKey, string>> = {
  'zh-cn': zhCnMessages,
  en: enMessages,
};

function detectInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (saved === 'zh-cn' || saved === 'en') {
      return saved;
    }
  } catch {
    // Ignore storage access errors in restricted webviews.
  }

  const browserLang = (navigator.language || '').toLowerCase();
  return browserLang.startsWith('zh') ? 'zh-cn' : 'en';
}

export const currentLocale = ref<Locale>(detectInitialLocale());

export function toggleLocale(): void {
  const next: Locale = currentLocale.value === 'zh-cn' ? 'en' : 'zh-cn';
  currentLocale.value = next;

  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, next);
  } catch {
    // Ignore storage access errors.
  }
}

export function t(key: MessageKey, params?: Record<string, string | number>): string {
  const template = dictionaries[currentLocale.value][key];
  if (!params) {
    return template;
  }

  return template.replace(/\{(\w+)\}/g, (_, token: string) => {
    const value = params[token];
    return value === undefined ? `{${token}}` : String(value);
  });
}
