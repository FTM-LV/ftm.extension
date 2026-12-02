// Messages in the language the person chose in the panel. The texts live in
// _locales/<lang>/messages.json (Chrome's format, so the manifest and the
// right-click menu use the same files); chrome.i18n.getMessage() can only
// answer in the browser's own language, so the extension reads the files
// itself and substitutes named placeholders here.

export const LANGUAGES = Object.freeze(['lv', 'en']);

/** The language to use when the person has not chosen one: Latvian for a Latvian browser, English otherwise. */
export function defaultLanguage(uiLanguage) {
  return typeof uiLanguage === 'string' && uiLanguage.toLowerCase().startsWith('lv') ? 'lv' : 'en';
}

/** The chosen language if it is one of ours, otherwise the default for the browser language. */
export function effectiveLanguage(chosen, uiLanguage) {
  return LANGUAGES.includes(chosen) ? chosen : defaultLanguage(uiLanguage);
}

/**
 * A translator over one messages.json table.
 *
 * `t(key, values)` replaces `$NAME$` with `values.name` for every placeholder
 * the message declares (Chrome's syntax; the placeholder's `content` is only
 * used by chrome.i18n). `$$` is a literal dollar sign. A missing key returns
 * the key itself, so a gap shows up in tests and screenshots instead of an
 * empty string.
 *
 * `t.plural(key, count, values)` picks `key_one` or `key_other` with the
 * language's plural rules (Latvian: 1, 21, 31 … but not 11 take the
 * singular) and passes `count` formatted for the language.
 *
 * @param {'lv'|'en'} lang
 * @param {Record<string, {message: string, placeholders?: object}>} table
 */
export function createTranslator(lang, table) {
  const messages = table && typeof table === 'object' ? table : {};
  const plurals = new Intl.PluralRules(lang === 'lv' ? 'lv' : 'en');
  const numbers = new Intl.NumberFormat(lang === 'lv' ? 'lv-LV' : 'en-GB');

  function t(key, values) {
    const entry = messages[key];
    if (!entry || typeof entry.message !== 'string') return key;
    const names = entry.placeholders ? Object.keys(entry.placeholders) : [];
    return entry.message.replace(/\$\$|\$([A-Za-z0-9_@]+)\$/g, (whole, name) => {
      if (whole === '$$') return '$';
      const lower = name.toLowerCase();
      if (!names.includes(lower)) return whole;
      const value = values ? values[lower] : undefined;
      return value === undefined || value === null ? '' : String(value);
    });
  }

  t.plural = (key, count, values) => {
    const form = plurals.select(count) === 'one' ? 'one' : 'other';
    return t(`${key}_${form}`, { ...values, count: numbers.format(count) });
  };
  t.lang = lang;
  t.has = (key) => Boolean(messages[key]);
  return t;
}
