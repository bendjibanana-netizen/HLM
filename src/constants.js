export const APP_VERSION = '3.4.1';

// Keys match the legacy searches.json "condition" values; ids are Vinted status ids.
export const CONDITIONS = {
  neuf_etiquette: { id: 6, label: 'Neuf avec étiquette' },
  neuf: { id: 1, label: 'Neuf sans étiquette' },
  tres_bon: { id: 2, label: 'Très bon état' },
  bon: { id: 3, label: 'Bon état' },
  satisfaisant: { id: 4, label: 'Satisfaisant' },
};

export const DOMAINS = [
  { value: 'www.vinted.fr', label: 'France — vinted.fr' },
  { value: 'www.vinted.be', label: 'Belgique — vinted.be' },
  { value: 'www.vinted.lu', label: 'Luxembourg — vinted.lu' },
  { value: 'www.vinted.es', label: 'Espagne — vinted.es' },
  { value: 'www.vinted.it', label: 'Italie — vinted.it' },
  { value: 'www.vinted.de', label: 'Allemagne — vinted.de' },
  { value: 'www.vinted.at', label: 'Autriche — vinted.at' },
  { value: 'www.vinted.nl', label: 'Pays-Bas — vinted.nl' },
  { value: 'www.vinted.pt', label: 'Portugal — vinted.pt' },
  { value: 'www.vinted.co.uk', label: 'Royaume-Uni — vinted.co.uk' },
  { value: 'www.vinted.ie', label: 'Irlande — vinted.ie' },
  { value: 'www.vinted.pl', label: 'Pologne — vinted.pl' },
  { value: 'www.vinted.cz', label: 'Tchéquie — vinted.cz' },
  { value: 'www.vinted.sk', label: 'Slovaquie — vinted.sk' },
  { value: 'www.vinted.lt', label: 'Lituanie — vinted.lt' },
  { value: 'www.vinted.se', label: 'Suède — vinted.se' },
  { value: 'www.vinted.fi', label: 'Finlande — vinted.fi' },
  { value: 'www.vinted.dk', label: 'Danemark — vinted.dk' },
  { value: 'www.vinted.ro', label: 'Roumanie — vinted.ro' },
  { value: 'www.vinted.hu', label: 'Hongrie — vinted.hu' },
  { value: 'www.vinted.hr', label: 'Croatie — vinted.hr' },
  { value: 'www.vinted.gr', label: 'Grèce — vinted.gr' },
];

export const DEFAULT_DOMAIN = 'www.vinted.fr';
export const INTERVAL_MIN = 15;
export const INTERVAL_MAX = 3600;
export const INTERVAL_DEFAULT = 45;

// View channel, send messages, embed links, read history, mention @here.
export const DISCORD_INVITE_PERMISSIONS = '216064';
