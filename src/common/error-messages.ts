import type { Locale } from './i18n.js';

// French and Swahili for the error messages people read. English stays where
// it's written, at the throw; this table is keyed by that English text, and
// LocalizedExceptionFilter swaps it for the reader's language on the way out.
// {n}-style placeholders match the variable parts of a message.
//
// A message missing here goes out in English: fine for developer-facing text
// (malformed requests, staff tools, which stay English by design). When you
// add a people-facing message at a throw, add it here too; error-messages.spec.ts
// checks that every entry has both languages and the same placeholders.
//
// French and Swahili are first drafts: have a native speaker review them
// before relying on them (PROJECT.md tracks this).

type Translations = Record<Exclude<Locale, 'en'>, string>;

export const ERROR_MESSAGES: Record<string, Translations> = {
  // Signing in and sessions
  'Enter the full number with country code': {
    fr: "Saisissez le numéro complet avec l'indicatif du pays",
    sw: 'Andika namba kamili pamoja na msimbo wa nchi',
  },
  'New here? Tell us your name to create your account.': {
    fr: 'Nouveau ici ? Indiquez votre nom pour créer votre compte.',
    sw: 'Mgeni hapa? Tuambie jina lako ili kufungua akaunti yako.',
  },
  "You've asked for {n} confirmation codes today. Try again tomorrow.": {
    fr: "Vous avez demandé {n} codes de confirmation aujourd'hui. Réessayez demain.",
    sw: 'Umeomba misimbo {n} ya uthibitisho leo. Jaribu tena kesho.',
  },
  'Wait {n} seconds before asking for another code': {
    fr: 'Attendez {n} secondes avant de demander un autre code',
    sw: 'Subiri sekunde {n} kabla ya kuomba msimbo mwingine',
  },
  'Too many codes for this number. Try again in an hour.': {
    fr: 'Trop de codes pour ce numéro. Réessayez dans une heure.',
    sw: 'Misimbo mingi mno kwa namba hii. Jaribu tena baada ya saa moja.',
  },
  'Code expired or not requested. Ask for a new one.': {
    fr: "Code expiré ou jamais demandé. Demandez-en un nouveau.",
    sw: 'Msimbo umeisha muda au haukuombwa. Omba mpya.',
  },
  'Too many wrong codes. Ask for a new one.': {
    fr: 'Trop de codes erronés. Demandez-en un nouveau.',
    sw: 'Misimbo mingi isiyo sahihi. Omba mpya.',
  },
  'That code is not right': { fr: "Ce code n'est pas le bon", sw: 'Msimbo huo si sahihi' },
  'Signed out. Sign in again.': { fr: 'Session terminée. Reconnectez-vous.', sw: 'Umetolewa. Ingia tena.' },
  'This sign-in was used somewhere else, so we signed it out. Sign in again.': {
    fr: 'Cette connexion a été utilisée ailleurs, nous l’avons donc fermée. Reconnectez-vous.',
    sw: 'Uingiaji huu ulitumika mahali pengine, kwa hiyo tumeufunga. Ingia tena.',
  },
  'Session not found': { fr: 'Appareil introuvable', sw: 'Kifaa hakijapatikana' },
  'Invalid or expired token': { fr: 'Session expirée. Reconnectez-vous.', sw: 'Muda wa kuingia umeisha. Ingia tena.' },
  'Account no longer exists': { fr: "Ce compte n'existe plus", sw: 'Akaunti hii haipo tena' },
  'Signed out everywhere. Sign in again.': {
    fr: 'Déconnecté de partout. Reconnectez-vous.',
    sw: 'Umetolewa kila mahali. Ingia tena.',
  },
  'This device was signed out. Sign in again.': {
    fr: 'Cet appareil a été déconnecté. Reconnectez-vous.',
    sw: 'Kifaa hiki kimetolewa. Ingia tena.',
  },
  'Sign in to do this': { fr: 'Connectez-vous pour faire ceci', sw: 'Ingia ili kufanya hivi' },
  'Not allowed': { fr: 'Action non autorisée', sw: 'Hairuhusiwi' },
  "We can’t send codes right now. Try again later.": {
    fr: 'Impossible d’envoyer des codes pour le moment. Réessayez plus tard.',
    sw: 'Hatuwezi kutuma misimbo kwa sasa. Jaribu tena baadaye.',
  },
  "We couldn't send a text to that number. Check it and try again.": {
    fr: "Impossible d'envoyer un SMS à ce numéro. Vérifiez-le et réessayez.",
    sw: 'Hatukuweza kutuma ujumbe kwa namba hiyo. Iangalie na ujaribu tena.',
  },
  'ThrottlerException: Too Many Requests': {
    fr: 'Trop de demandes. Patientez un instant et réessayez.',
    sw: 'Maombi mengi mno. Subiri kidogo kisha ujaribu tena.',
  },

  // Your account
  'Type DELETE to confirm': { fr: 'Tapez DELETE pour confirmer', sw: 'Andika DELETE kuthibitisha' },
  'Staff accounts can’t be deleted. Ask an admin to change your role to member first.': {
    fr: 'Les comptes du personnel ne peuvent pas être supprimés. Demandez d’abord à un administrateur de vous repasser membre.',
    sw: 'Akaunti za wafanyakazi haziwezi kufutwa. Kwanza muombe msimamizi abadilishe nafasi yako kuwa mwanachama.',
  },
  'That email is already used by another account': {
    fr: 'Cette adresse e-mail est déjà utilisée par un autre compte',
    sw: 'Barua pepe hiyo tayari inatumiwa na akaunti nyingine',
  },
  'That push address isn’t one we can deliver to': {
    fr: 'Impossible d’envoyer des notifications à cet appareil',
    sw: 'Hatuwezi kutuma arifa kwa kifaa hiki',
  },
  'Too many live connections for this account. Close a tab or two.': {
    fr: 'Trop de connexions en direct pour ce compte. Fermez un ou deux onglets.',
    sw: 'Miunganisho mingi mno ya moja kwa moja kwa akaunti hii. Funga kichupo kimoja au viwili.',
  },

  // Saved searches
  'Add some words, a category or a city to save a search': {
    fr: 'Ajoutez des mots, une catégorie ou une ville pour enregistrer une recherche',
    sw: 'Ongeza maneno, aina au mji ili kuhifadhi utafutaji',
  },
  'You can save up to {n} searches. Remove one first.': {
    fr: "Vous pouvez enregistrer jusqu'à {n} recherches. Supprimez-en une d'abord.",
    sw: 'Unaweza kuhifadhi hadi utafutaji {n}. Ondoa mmoja kwanza.',
  },
  'Saved search not found': { fr: 'Recherche enregistrée introuvable', sw: 'Utafutaji uliohifadhiwa haujapatikana' },

  // Chat, offers, meet-ups, blocking
  'This person deleted their account': { fr: 'Cette personne a supprimé son compte', sw: 'Mtu huyu amefuta akaunti yake' },
  'You blocked this person. Unblock them to send messages.': {
    fr: 'Vous avez bloqué cette personne. Débloquez-la pour lui écrire.',
    sw: 'Umemzuia mtu huyu. Mfungulie ili kutuma ujumbe.',
  },
  "You can't message this person": { fr: 'Vous ne pouvez pas écrire à cette personne', sw: 'Huwezi kumtumia mtu huyu ujumbe' },
  "You can't message yourself": { fr: 'Vous ne pouvez pas vous écrire à vous-même', sw: 'Huwezi kujitumia ujumbe' },
  'That listing belongs to someone else': { fr: 'Cette annonce appartient à quelqu’un d’autre', sw: 'Tangazo hilo ni la mtu mwingine' },
  'Conversation not found': { fr: 'Conversation introuvable', sw: 'Mazungumzo hayajapatikana' },
  'Not your conversation': { fr: "Cette conversation n'est pas la vôtre", sw: 'Haya si mazungumzo yako' },
  'Write a message first': { fr: "Écrivez d'abord un message", sw: 'Andika ujumbe kwanza' },
  'Offers are for chats about a listing': {
    fr: 'Les offres se font dans une discussion sur une annonce',
    sw: 'Ofa ni kwa mazungumzo kuhusu tangazo',
  },
  "This listing isn't available any more": { fr: "Cette annonce n'est plus disponible", sw: 'Tangazo hili halipatikani tena' },
  'Offer not found': { fr: 'Offre introuvable', sw: 'Ofa haijapatikana' },
  'This offer has already been answered': { fr: 'Cette offre a déjà reçu une réponse', sw: 'Ofa hii tayari imejibiwa' },
  'Only the person who made an offer can withdraw it': {
    fr: "Seule la personne qui a fait l'offre peut la retirer",
    sw: 'Ni aliyetoa ofa pekee anayeweza kuiondoa',
  },
  "You can't answer your own offer": { fr: 'Vous ne pouvez pas répondre à votre propre offre', sw: 'Huwezi kujibu ofa yako mwenyewe' },
  'Pick a time at least 15 minutes from now': {
    fr: "Choisissez une heure dans au moins 15 minutes",
    sw: 'Chagua muda angalau dakika 15 kuanzia sasa',
  },
  'Pick a time within the next 60 days': { fr: 'Choisissez une date dans les 60 prochains jours', sw: 'Chagua muda ndani ya siku 60 zijazo' },
  'Say where to meet': { fr: 'Indiquez le lieu du rendez-vous', sw: 'Sema mahali pa kukutana' },
  'Meet-up not found': { fr: 'Rendez-vous introuvable', sw: 'Mkutano haujapatikana' },
  'This meet-up is no longer on': { fr: "Ce rendez-vous n'est plus prévu", sw: 'Mkutano huu haupo tena' },
  "You can't answer your own suggestion": {
    fr: 'Vous ne pouvez pas répondre à votre propre proposition',
    sw: 'Huwezi kujibu pendekezo lako mwenyewe',
  },
  'This meet-up has already been answered': { fr: 'Ce rendez-vous a déjà reçu une réponse', sw: 'Mkutano huu tayari umejibiwa' },
  "You can't block yourself": { fr: 'Vous ne pouvez pas vous bloquer vous-même', sw: 'Huwezi kujizuia mwenyewe' },

  // Listings
  'User not found': { fr: 'Personne introuvable', sw: 'Mtu huyu hajapatikana' },
  'Listing not found': { fr: 'Annonce introuvable', sw: 'Tangazo halijapatikana' },
  'Send both lat and lng': { fr: 'Envoyez la latitude et la longitude', sw: 'Tuma latitudo na longitudo zote mbili' },
  'Sorting by distance needs lat and lng': {
    fr: 'Le tri par distance nécessite votre position',
    sw: 'Kupanga kwa umbali kunahitaji mahali ulipo',
  },
  "Sokoni's trust team took this listing down, so it can't be changed or relisted": {
    fr: "L'équipe de confiance de Sokoni a retiré cette annonce : elle ne peut être ni modifiée ni republiée",
    sw: 'Timu ya uaminifu ya Sokoni imeliondoa tangazo hili, kwa hiyo haliwezi kubadilishwa wala kuwekwa tena',
  },
  'Only the seller can change this listing': { fr: 'Seul le vendeur peut modifier cette annonce', sw: 'Ni muuzaji pekee anayeweza kubadilisha tangazo hili' },
  'Only the seller can see this': { fr: 'Seul le vendeur peut voir ceci', sw: 'Ni muuzaji pekee anayeweza kuona hili' },
  'Only the seller can mark this sold': { fr: 'Seul le vendeur peut indiquer que c’est vendu', sw: 'Ni muuzaji pekee anayeweza kuweka kuwa imeuzwa' },
  'Pick someone who chatted with you about this listing': {
    fr: 'Choisissez une personne qui a discuté avec vous de cette annonce',
    sw: 'Chagua mtu aliyezungumza nawe kuhusu tangazo hili',
  },
  'Only the seller can renew this listing': { fr: 'Seul le vendeur peut renouveler cette annonce', sw: 'Ni muuzaji pekee anayeweza kufanya upya tangazo hili' },
  "You can't report your own listing": { fr: 'Vous ne pouvez pas signaler votre propre annonce', sw: 'Huwezi kuripoti tangazo lako mwenyewe' },
  'You already reported this listing': { fr: 'Vous avez déjà signalé cette annonce', sw: 'Tayari umeripoti tangazo hili' },
  'Each image must be a path returned by POST /uploads': {
    fr: 'Ajoutez les photos depuis votre appareil, puis réessayez',
    sw: 'Ongeza picha kutoka kwenye kifaa chako, kisha ujaribu tena',
  },

  // Shops and products
  "You haven't opened a shop yet": { fr: "Vous n'avez pas encore ouvert de boutique", sw: 'Bado hujafungua duka' },
  'Shop not found': { fr: 'Boutique introuvable', sw: 'Duka halijapatikana' },
  "You can't follow your own shop": { fr: 'Vous ne pouvez pas suivre votre propre boutique', sw: 'Huwezi kufuata duka lako mwenyewe' },
  'Only the shop owner can see its stats': {
    fr: 'Seul le propriétaire de la boutique peut voir ses statistiques',
    sw: 'Ni mwenye duka pekee anayeweza kuona takwimu zake',
  },
  'You already have a shop': { fr: 'Vous avez déjà une boutique', sw: 'Tayari una duka' },
  'That shop is already being created. Refresh to see it.': {
    fr: 'Cette boutique est déjà en cours de création. Actualisez pour la voir.',
    sw: 'Duka hilo tayari linafunguliwa. Onyesha upya ili kuliona.',
  },
  'Only the shop owner can do this': { fr: 'Seul le propriétaire de la boutique peut faire ceci', sw: 'Ni mwenye duka pekee anayeweza kufanya hivi' },
  'This number is already confirmed: save it directly.': {
    fr: 'Ce numéro est déjà confirmé : enregistrez-le directement.',
    sw: 'Namba hii tayari imethibitishwa: ihifadhi moja kwa moja.',
  },
  'Confirm the new WhatsApp number with a code first (POST /storefronts/:id/whatsapp/request).': {
    fr: "Confirmez d'abord le nouveau numéro WhatsApp avec un code.",
    sw: 'Thibitisha kwanza namba mpya ya WhatsApp kwa msimbo.',
  },
  'Enter the full WhatsApp number with country code': {
    fr: "Saisissez le numéro WhatsApp complet avec l'indicatif du pays",
    sw: 'Andika namba kamili ya WhatsApp pamoja na msimbo wa nchi',
  },
  'The logo must be a path returned by POST /uploads': {
    fr: 'Ajoutez le logo depuis votre appareil, puis réessayez',
    sw: 'Ongeza nembo kutoka kwenye kifaa chako, kisha ujaribu tena',
  },
  'The cover must be a path returned by POST /uploads': {
    fr: "Ajoutez l'image de couverture depuis votre appareil, puis réessayez",
    sw: 'Ongeza picha ya jalada kutoka kwenye kifaa chako, kisha ujaribu tena',
  },
  'Enter a domain like yourshop.com': { fr: 'Saisissez un domaine comme maboutique.com', sw: 'Andika kikoa kama dukalako.com' },
  'That domain is already reserved by another shop': {
    fr: 'Ce domaine est déjà réservé par une autre boutique',
    sw: 'Kikoa hicho tayari kimehifadhiwa na duka jingine',
  },
  'Product not found': { fr: 'Produit introuvable', sw: 'Bidhaa haijapatikana' },

  // Photos and files
  'Upload a JPEG, PNG or WebP photo': { fr: 'Envoyez une photo JPEG, PNG ou WebP', sw: 'Pakia picha ya JPEG, PNG au WebP' },
  'Upload a JPEG, PNG or WebP photo, or a PDF': {
    fr: 'Envoyez une photo JPEG, PNG ou WebP, ou un PDF',
    sw: 'Pakia picha ya JPEG, PNG au WebP, au PDF',
  },
  'File not found': { fr: 'Fichier introuvable', sw: 'Faili halijapatikana' },
  'avatarUrl must be a path returned by POST /uploads': {
    fr: 'Ajoutez la photo depuis votre appareil, puis réessayez',
    sw: 'Ongeza picha kutoka kwenye kifaa chako, kisha ujaribu tena',
  },

  // People and reviews
  'This person has no shop': { fr: "Cette personne n'a pas de boutique", sw: 'Mtu huyu hana duka' },
  'Review not found': { fr: 'Avis introuvable', sw: 'Maoni hayajapatikana' },
  'Only the person reviewed can reply': {
    fr: 'Seule la personne évaluée peut répondre',
    sw: 'Ni aliyepewa maoni pekee anayeweza kujibu',
  },
  "You can't review yourself": { fr: 'Vous ne pouvez pas vous évaluer vous-même', sw: 'Huwezi kujipa maoni mwenyewe' },
  "You can review someone once you've chatted with them about a deal": {
    fr: 'Vous pourrez évaluer cette personne après avoir discuté avec elle d’une affaire',
    sw: 'Unaweza kumpa mtu maoni baada ya kuzungumza naye kuhusu biashara',
  },
  'You have already reviewed this seller': { fr: 'Vous avez déjà évalué ce vendeur', sw: 'Tayari umempa muuzaji huyu maoni' },

  // ID verification
  'You are already verified': { fr: 'Vous êtes déjà vérifié', sw: 'Tayari umethibitishwa' },
  'Your documents are being reviewed': { fr: 'Vos documents sont en cours de vérification', sw: 'Nyaraka zako zinakaguliwa' },
  'Confirm your phone number first': { fr: "Confirmez d'abord votre numéro de téléphone", sw: 'Thibitisha namba yako ya simu kwanza' },
  'Upload your ID and a selfie first': {
    fr: "Envoyez d'abord votre pièce d'identité et un selfie",
    sw: 'Pakia kitambulisho chako na picha yako kwanza',
  },
};

interface Compiled {
  pattern: RegExp;
  names: string[];
  translations: Translations;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Exact messages by text; templated ones as patterns, tried in order. */
const EXACT = new Map<string, Translations>();
const TEMPLATES: Compiled[] = [];
for (const [english, translations] of Object.entries(ERROR_MESSAGES)) {
  const names = [...english.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  if (names.length === 0) {
    EXACT.set(english, translations);
    continue;
  }
  const source = english
    .split(/\{\w+\}/)
    .map(escape)
    .join('(.+?)');
  TEMPLATES.push({ pattern: new RegExp(`^${source}$`), names, translations });
}

/** `message` in `locale`, or unchanged when there's no translation for it. */
export function translateError(message: string, locale: Locale): string {
  if (locale === 'en') return message;
  const exact = EXACT.get(message);
  if (exact) return exact[locale];
  for (const { pattern, names, translations } of TEMPLATES) {
    const match = pattern.exec(message);
    if (!match) continue;
    return translations[locale].replace(/\{(\w+)\}/g, (whole, name: string) => {
      const index = names.indexOf(name);
      return index >= 0 ? match[index + 1] : whole;
    });
  }
  return message;
}
