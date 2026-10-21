// What the server itself writes to people: notifications and push messages,
// in the reader's language (User.locale). The web app translates everything
// else. French and Swahili are first drafts: have a native speaker review
// them before relying on them (PROJECT.md tracks this).

export const LOCALES = ['en', 'fr', 'sw'] as const;
export type Locale = (typeof LOCALES)[number];

export function asLocale(value: string | null | undefined): Locale {
  return (LOCALES as readonly string[]).includes(value ?? '') ? (value as Locale) : 'en';
}

const STRINGS = {
  en: {
    newFor: 'New for {label}',
    newListings: 'New listings',
    labelIn: '{what} in {where}',
    priceDropTitle: 'Price drop: {title}',
    priceDropBody: 'Now {now}, was {was}.',
    soldToYouTitle: '{seller} marked “{title}” sold to you',
    soldToYouBody: 'How did it go? You can now leave a review, marked as a verified purchase.',
    pushOffer: '{name} offered {amount}',
    pushOfferAccepted: '{name} accepted your offer of {amount}',
    pushOfferDeclined: '{name} declined your offer of {amount}',
    pushMeetup: '{name} suggested meeting: {when}, {place}',
    pushMeetupAccepted: '{name} agreed to meet: {when}, {place}',
    pushMeetupDeclined: "{name} can't make the meet-up",
    pushTestTitle: 'Notifications are on',
    pushTestBody: "You'll hear about new messages, offers and saved searches here.",
  },
  fr: {
    newFor: 'Nouveau pour {label}',
    newListings: 'Nouvelles annonces',
    labelIn: '{what} à {where}',
    priceDropTitle: 'Baisse de prix : {title}',
    priceDropBody: 'Maintenant {now}, au lieu de {was}.',
    soldToYouTitle: '{seller} a indiqué vous avoir vendu « {title} »',
    soldToYouBody: "Comment ça s'est passé ? Vous pouvez laisser un avis, marqué comme achat vérifié.",
    pushOffer: '{name} propose {amount}',
    pushOfferAccepted: '{name} a accepté votre offre de {amount}',
    pushOfferDeclined: '{name} a refusé votre offre de {amount}',
    pushMeetup: '{name} propose un rendez-vous : {when}, {place}',
    pushMeetupAccepted: '{name} a accepté le rendez-vous : {when}, {place}',
    pushMeetupDeclined: '{name} ne peut pas venir au rendez-vous',
    pushTestTitle: 'Notifications activées',
    pushTestBody: 'Vous serez averti ici des nouveaux messages, offres et recherches enregistrées.',
  },
  sw: {
    newFor: 'Mpya kwa {label}',
    newListings: 'Matangazo mapya',
    labelIn: '{what} katika {where}',
    priceDropTitle: 'Bei imeshuka: {title}',
    priceDropBody: 'Sasa {now}, ilikuwa {was}.',
    soldToYouTitle: '{seller} amesema amekuuzia “{title}”',
    soldToYouBody: 'Ilikuwaje? Sasa unaweza kuacha maoni, yaliyowekwa alama ya ununuzi uliothibitishwa.',
    pushOffer: '{name} ametoa ofa ya {amount}',
    pushOfferAccepted: '{name} amekubali ofa yako ya {amount}',
    pushOfferDeclined: '{name} amekataa ofa yako ya {amount}',
    pushMeetup: '{name} amependekeza mkutano: {when}, {place}',
    pushMeetupAccepted: '{name} amekubali kukutana: {when}, {place}',
    pushMeetupDeclined: '{name} hataweza kufika kwenye mkutano',
    pushTestTitle: 'Arifa zimewashwa',
    pushTestBody: 'Utapata habari za ujumbe mpya, ofa na utafutaji uliohifadhiwa hapa.',
  },
} satisfies Record<Locale, Record<string, string>>;

export type StringKey = keyof (typeof STRINGS)['en'];

/** The string for `key` in `locale`, with {placeholders} filled in. */
export function t(locale: string | null | undefined, key: StringKey, vars: Record<string, string | number> = {}): string {
  const template: string = STRINGS[asLocale(locale)][key] ?? STRINGS.en[key];
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? `{${name}}`));
}

const CATEGORY_LABELS: Record<Locale, Record<string, string>> = {
  en: { FOR_SALE: 'For Sale', HOUSING: 'Housing', JOBS: 'Jobs', SERVICES: 'Services', GIGS: 'Gigs', COMMUNITY: 'Community' },
  fr: { FOR_SALE: 'À vendre', HOUSING: 'Immobilier', JOBS: 'Emplois', SERVICES: 'Services', GIGS: 'Petits boulots', COMMUNITY: 'Communauté' },
  sw: { FOR_SALE: 'Zinauzwa', HOUSING: 'Makazi', JOBS: 'Kazi', SERVICES: 'Huduma', GIGS: 'Vibarua', COMMUNITY: 'Jamii' },
};

export function categoryLabel(locale: string | null | undefined, category: string): string {
  return CATEGORY_LABELS[asLocale(locale)][category] ?? CATEGORY_LABELS.en[category] ?? category;
}

const ZONES: Record<string, string> = {
  Nigeria: 'Africa/Lagos',
  Ghana: 'Africa/Accra',
  Kenya: 'Africa/Nairobi',
  Uganda: 'Africa/Kampala',
  Tanzania: 'Africa/Dar_es_Salaam',
  Rwanda: 'Africa/Kigali',
  Senegal: 'Africa/Dakar',
  Cameroon: 'Africa/Douala',
};

/** The time zone people in this country read clock times in (meet-ups are local). */
export function zoneForCountry(country: string | null | undefined): string {
  return ZONES[country ?? ''] ?? 'Africa/Lagos';
}

/** Dates in the reader's language and a given time zone, e.g. "Sat 25 Oct, 14:00". */
export function formatWhen(date: Date, locale: string | null | undefined, timeZone = 'Africa/Lagos'): string {
  const tag = { en: 'en-GB', fr: 'fr-FR', sw: 'sw-KE' }[asLocale(locale)];
  return new Intl.DateTimeFormat(tag, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone }).format(date);
}
