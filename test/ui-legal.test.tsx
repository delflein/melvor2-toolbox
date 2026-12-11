import { describe, expect, it } from 'vitest';
import { renderToString } from 'preact-render-to-string';
import { ImpressumPage, PrivacyPage } from '../src/ui/pages/LegalPage.tsx';
import { parseHash } from '../src/ui/state/router.ts';

describe('legal pages', () => {
  it('render without app context', () => {
    const imp = renderToString(<ImpressumPage initialLang="de" />);
    expect(imp).toContain('Dominik Elflein');
    expect(imp).toContain('mailto:');
    expect(imp).toContain('Jagex');
    const impEn = renderToString(<ImpressumPage initialLang="en" />);
    expect(impEn).toContain('Legal notice');
    const dp = renderToString(<PrivacyPage initialLang="de" />);
    expect(dp).toContain('Datenschutzerklärung');
    expect(dp).toContain('IndexedDB');
    const dpEn = renderToString(<PrivacyPage initialLang="en" />);
    expect(dpEn).toContain('Privacy policy');
    expect(dpEn).toContain('GitHub Pages');
    for (const h of [imp, impEn, dp, dpEn]) expect(h).not.toMatch(/undefined|NaN/);
  });
  it('routes', () => {
    expect(parseHash('#/impressum').name).toBe('impressum');
    expect(parseHash('#/datenschutz').name).toBe('privacy');
  });
});
