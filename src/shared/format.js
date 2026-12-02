// Numbers and dates written the way each language writes them, with the
// same locales as ftm.lv (lv-LV and en-GB): "949,8 milj. €" and "€949.8m",
// "20,0%" and "20.0%", "08.10.1991." and "8 Oct 1991". Latvian dates are
// numeric so that they read correctly in any sentence ("Izslēgts no reģistra
// 12.03.2015."; a spelt-out month would need the locative case).

const MINUS = '−';

/** Amounts below this are written in whole euros: a small company's "12 345 €" says more than "12,3 tūkst. €". */
export const EXACT_EUROS_BELOW = 1_000_000;

/**
 * @param {'lv'|'en'} lang
 */
export function createFormat(lang) {
  const locale = lang === 'lv' ? 'lv-LV' : 'en-GB';
  const exact = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0, minimumFractionDigits: 0 });
  const compact = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR', notation: 'compact', maximumFractionDigits: 1 });
  // Below ten of a unit, two decimals: 1 037 323 € is "1,04 milj. €", not "1 milj. €".
  const compactFine = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR', notation: 'compact', maximumFractionDigits: 2 });
  const percent = new Intl.NumberFormat(locale, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const ratio = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const integer = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const date = new Intl.DateTimeFormat(locale, lang === 'lv' ? { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' } : { dateStyle: 'medium', timeZone: 'UTC' });
  const time = new Intl.DateTimeFormat(locale, { timeStyle: 'short' });
  // When FTM detected a change: as the website writes it, in Riga time.
  const detected = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Riga' });
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });

  // Intl writes a hyphen for a negative number; a real minus sign is easier to see.
  const signed = (value, text) => (value < 0 ? text.replace('-', MINUS) : text);

  return {
    locale,
    /**
     * Euros: whole euros below a million; above, the language's short unit
     * with two decimals below ten of that unit and one above (1,04 milj. €,
     * 949,8 milj. €, 4,19 mljrd. €).
     */
    money(value) {
      if (!Number.isFinite(value)) return '';
      const size = Math.abs(value);
      const f = size < EXACT_EUROS_BELOW ? exact : size < 1e7 || (size >= 1e9 && size < 1e10) ? compactFine : compact;
      return signed(value, f.format(value));
    },
    /** A fraction as a percentage with one decimal (0.2003 → 20,0%). */
    percent(value) {
      return Number.isFinite(value) ? signed(value, percent.format(value)) : '';
    },
    /** A plain ratio with two decimals (the current ratio). */
    ratio(value) {
      return Number.isFinite(value) ? signed(value, ratio.format(value)) : '';
    },
    /** A count (employees). */
    integer(value) {
      return Number.isFinite(value) ? signed(value, integer.format(value)) : '';
    },
    /** A register date, YYYY-MM-DD, without a time zone shift. */
    date(iso) {
      if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
      const d = new Date(iso + 'T00:00:00Z');
      // No line break inside a date ("27 Nov 2004").
      return Number.isNaN(d.getTime()) ? '' : date.format(d).replace(/ /g, '\u00a0');
    },
    /** A clock time today, for "try again after 14:32". */
    time(ms) {
      return Number.isFinite(ms) ? time.format(new Date(ms)) : '';
    },
    /** "in 2 minutes" / "pēc 2 minūtēm", rounded up to whole minutes, or seconds below one minute. */
    after(ms, now = Date.now()) {
      const seconds = Math.max(1, Math.ceil((ms - now) / 1000));
      return seconds < 60 ? relative.format(seconds, 'second') : relative.format(Math.ceil(seconds / 60), 'minute');
    },
    /** A moment (ISO 8601) in Riga time, date and clock: "1 Dec 2026, 09:30" / "2026. gada 1. dec. 09:30". */
    detected(iso) {
      const t = Date.parse(iso);
      return Number.isFinite(t) ? detected.format(new Date(t)) : '';
    },
    /** A year is never grouped (2025, not 2 025). */
    year(value) {
      return Number.isInteger(value) ? String(value) : '';
    },
  };
}
