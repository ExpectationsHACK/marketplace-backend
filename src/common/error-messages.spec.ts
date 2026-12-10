import { ERROR_MESSAGES, translateError } from './error-messages.js';
import { fromAcceptLanguage, localeFromHeaders, requestLocale, withLocale } from './request-locale.js';

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('ERROR_MESSAGES', () => {
  it('has French and Swahili for every message, with the same placeholders', () => {
    for (const [english, { fr, sw }] of Object.entries(ERROR_MESSAGES)) {
      expect(fr.trim(), english).not.toBe('');
      expect(sw.trim(), english).not.toBe('');
      expect(placeholders(fr), english).toEqual(placeholders(english));
      expect(placeholders(sw), english).toEqual(placeholders(english));
    }
  });
});

describe('translateError', () => {
  it('translates exact messages', () => {
    expect(translateError('Listing not found', 'fr')).toBe('Annonce introuvable');
    expect(translateError('That code is not right', 'sw')).toBe('Msimbo huo si sahihi');
  });

  it('fills templated messages with the original values', () => {
    expect(translateError('Wait 30 seconds before asking for another code', 'fr')).toBe('Attendez 30 secondes avant de demander un autre code');
    expect(translateError('You can save up to 20 searches. Remove one first.', 'sw')).toBe('Unaweza kuhifadhi hadi utafutaji 20. Ondoa mmoja kwanza.');
  });

  it('leaves English, and messages it has no translation for, alone', () => {
    expect(translateError('Listing not found', 'en')).toBe('Listing not found');
    expect(translateError('title must be longer than or equal to 3 characters', 'fr')).toBe('title must be longer than or equal to 3 characters');
  });
});

describe('request locale', () => {
  it('reads Accept-Language by preference, ignoring languages Sokoni lacks', () => {
    expect(fromAcceptLanguage('de-DE,fr;q=0.8,en;q=0.5')).toBe('fr');
    expect(fromAcceptLanguage('en;q=0.4, sw-KE;q=0.9')).toBe('sw');
    expect(fromAcceptLanguage('de, pt')).toBeNull();
    expect(fromAcceptLanguage('fr;q=0')).toBeNull();
    expect(fromAcceptLanguage(undefined)).toBeNull();
  });

  it('lets the explicit header win over Accept-Language', () => {
    expect(localeFromHeaders({ 'x-sokoni-locale': 'sw', 'accept-language': 'fr' })).toEqual({ locale: 'sw', explicit: true });
    expect(localeFromHeaders({ 'x-sokoni-locale': 'xx', 'accept-language': 'fr' })).toEqual({ locale: 'fr', explicit: false });
    expect(localeFromHeaders({})).toEqual({ locale: 'en', explicit: false });
  });

  it('is English outside a request', () => {
    expect(requestLocale()).toBe('en');
    expect(withLocale('fr', () => requestLocale())).toBe('fr');
  });
});
