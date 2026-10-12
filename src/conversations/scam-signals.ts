// Patterns that show up in marketplace scams, checked on every message. A
// match never blocks a message (plenty of honest sellers ask for a deposit);
// it attaches a warning code so the reader's chat shows a calm caution.

export type ScamSignal = 'UPFRONT_PAYMENT' | 'CODE_REQUEST' | 'OFF_PLATFORM_PAYMENT' | 'LINK';

const RULES: { signal: ScamSignal; patterns: RegExp[] }[] = [
  {
    signal: 'UPFRONT_PAYMENT',
    patterns: [
      /\b(deposit|down ?payment|advance (payment|fee)|holding fee|booking fee|reservation fee|commitment fee|delivery fee first)\b/i,
      /\b(pay|send|transfer)\b.{0,30}\b(first|before|upfront|in advance)\b/i,
    ],
  },
  {
    signal: 'CODE_REQUEST',
    patterns: [
      /\b(otp|one[- ]time (code|password)|verification code|confirmation code|6[- ]digit code)\b/i,
      /\b(send|give|share|tell|forward)\b.{0,20}\b(the |your |me (the|your) )?(code|pin)\b/i,
      /\b(bvn|card pin|atm pin|cvv)\b/i,
    ],
  },
  {
    signal: 'OFF_PLATFORM_PAYMENT',
    patterns: [/\b(gift ?cards?|itunes card|western union|moneygram|crypto|bitcoin|usdt)\b/i],
  },
  {
    signal: 'LINK',
    patterns: [/\bhttps?:\/\/\S+/i, /\bwww\.\S+\.\S+/i, /\b(bit\.ly|tinyurl\.com|t\.co|cutt\.ly)\/\S+/i],
  },
];

export function scamSignals(body: string): ScamSignal[] {
  return RULES.filter((r) => r.patterns.some((p) => p.test(body))).map((r) => r.signal);
}
