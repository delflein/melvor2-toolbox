/**
 * Site operator details for the Impressum (§ 5 DDG, § 18 Abs. 1 MStV) and the privacy policy.
 * Until `name` and `email` are filled in, the Impressum/Datenschutz pages show a notice instead of
 * the operator block. The address must be one that can receive legal mail (a c/o Impressum service is fine).
 */
export const OPERATOR = {
  name: 'Dominik Elflein',
  /** Street + number, postcode + city (one entry per line). Empty: not listed (non-commercial hobby site). */
  address: [] as string[],
  country: 'Deutschland',
  email: 'dominik.elflein+melvor2@gmail.com',
};

export const operatorComplete = (): boolean => !!OPERATOR.name && !!OPERATOR.email;

export const REPO_URL = 'https://github.com/delflein/melvor2-toolbox';
/** Public address of the website; the desktop app builds shareable links on it. */
export const SITE_URL = 'https://delflein.github.io/melvor2-toolbox/';
