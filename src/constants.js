export const APP_VERSION = '3.6.0';
export const APP_NAME = 'Vinted BOT';

// Keys match the legacy searches.json "condition" values; ids are Vinted status ids.
export const CONDITIONS = {
  neuf_etiquette: { id: 6, label: 'Neuf avec étiquette' },
  neuf: { id: 1, label: 'Neuf sans étiquette' },
  tres_bon: { id: 2, label: 'Très bon état' },
  bon: { id: 3, label: 'Bon état' },
  satisfaisant: { id: 4, label: 'Satisfaisant' },
};

export const DOMAINS = [
  { value: 'www.vinted.fr', currency: 'EUR', label: 'France — vinted.fr' },
  { value: 'www.vinted.be', currency: 'EUR', label: 'Belgique — vinted.be' },
  { value: 'www.vinted.lu', currency: 'EUR', label: 'Luxembourg — vinted.lu' },
  { value: 'www.vinted.es', currency: 'EUR', label: 'Espagne — vinted.es' },
  { value: 'www.vinted.it', currency: 'EUR', label: 'Italie — vinted.it' },
  { value: 'www.vinted.de', currency: 'EUR', label: 'Allemagne — vinted.de' },
  { value: 'www.vinted.at', currency: 'EUR', label: 'Autriche — vinted.at' },
  { value: 'www.vinted.nl', currency: 'EUR', label: 'Pays-Bas — vinted.nl' },
  { value: 'www.vinted.pt', currency: 'EUR', label: 'Portugal — vinted.pt' },
  { value: 'www.vinted.co.uk', currency: 'GBP', label: 'Royaume-Uni — vinted.co.uk' },
  { value: 'www.vinted.ie', currency: 'EUR', label: 'Irlande — vinted.ie' },
  { value: 'www.vinted.pl', currency: 'PLN', label: 'Pologne — vinted.pl' },
  { value: 'www.vinted.cz', currency: 'CZK', label: 'Tchéquie — vinted.cz' },
  { value: 'www.vinted.sk', currency: 'EUR', label: 'Slovaquie — vinted.sk' },
  { value: 'www.vinted.lt', currency: 'EUR', label: 'Lituanie — vinted.lt' },
  { value: 'www.vinted.se', currency: 'SEK', label: 'Suède — vinted.se' },
  { value: 'www.vinted.fi', currency: 'EUR', label: 'Finlande — vinted.fi' },
  { value: 'www.vinted.dk', currency: 'DKK', label: 'Danemark — vinted.dk' },
  { value: 'www.vinted.ro', currency: 'RON', label: 'Roumanie — vinted.ro' },
  { value: 'www.vinted.hu', currency: 'HUF', label: 'Hongrie — vinted.hu' },
  { value: 'www.vinted.hr', currency: 'EUR', label: 'Croatie — vinted.hr' },
  { value: 'www.vinted.gr', currency: 'EUR', label: 'Grèce — vinted.gr' },
];

export const DEFAULT_DOMAIN = 'www.vinted.fr';

export function domainCurrency(domain) {
  return DOMAINS.find((d) => d.value === domain)?.currency ?? 'EUR';
}
export const INTERVAL_MIN = 15;
export const INTERVAL_MAX = 3600;
export const INTERVAL_DEFAULT = 45;

// View channel, send messages, embed links, read history, mention @here.
export const DISCORD_INVITE_PERMISSIONS = '216064';
