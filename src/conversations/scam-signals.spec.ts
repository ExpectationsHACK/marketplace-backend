import { scamSignals } from './scam-signals.js';

describe('scamSignals', () => {
  it('spots money asked for before anyone has seen the item', () => {
    expect(scamSignals('Send a deposit of 20k to hold it for you')).toEqual(['UPFRONT_PAYMENT']);
    expect(scamSignals('Pay the delivery fee first then I dispatch')).toContain('UPFRONT_PAYMENT');
    expect(scamSignals('kindly transfer before I come')).toEqual(['UPFRONT_PAYMENT']);
  });

  it('spots requests for codes and PINs', () => {
    expect(scamSignals('Send me the 6-digit code you just received')).toContain('CODE_REQUEST');
    expect(scamSignals('what is your BVN?')).toEqual(['CODE_REQUEST']);
    expect(scamSignals('just share your pin and I confirm')).toEqual(['CODE_REQUEST']);
  });

  it('spots off-platform payment and links', () => {
    expect(scamSignals('I only accept gift cards or USDT')).toEqual(['OFF_PLATFORM_PAYMENT']);
    expect(scamSignals('Pay here: https://pay-sokoni.example/x')).toEqual(['LINK']);
    expect(scamSignals('check bit.ly/abc123')).toEqual(['LINK']);
  });

  it('leaves ordinary chat alone', () => {
    for (const ok of [
      'Is it still available?',
      'Yes, all 12 available. I can deliver to your Lagos shop this week.',
      'Can we meet at the mall on Saturday? I will pay when I see it.',
      'The price is fixed, sorry',
    ]) {
      expect(scamSignals(ok), ok).toEqual([]);
    }
  });
});
