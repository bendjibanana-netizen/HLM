import { readFileSync, existsSync, copyFileSync } from 'node:fs';
import { VintedClient } from './src/vinted.js';
import { DiscordBot } from './src/bot.js';
import { Monitor } from './src/monitor.js';

const CONFIG_PATH = 'config.json';

if (!existsSync(CONFIG_PATH)) {
  if (existsSync('config.example.json')) {
    copyFileSync('config.example.json', CONFIG_PATH);
  }
  console.error('Fichier config.json introuvable.');
  console.error('1. Copiez config.example.json en config.json');
  console.error('2. Remplissez vos tokens Discord et cookie Vinted');
  process.exit(1);
}

const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf-8'));

if (!config.discord?.token || config.discord.token === 'VOTRE_TOKEN_DISCORD') {
  console.error('Token Discord non configuré dans config.json');
  process.exit(1);
}

const vintedConfig = {
  domain: config.vinted?.domain || 'www.vinted.fr',
  cookie: config.vinted?.cookie || '',
};

const vinted = new VintedClient(vintedConfig);
const bot = new DiscordBot({ ...config.discord, autoMessage: config.vinted?.autoMessage }, vinted);
const monitor = new Monitor(vinted, bot, {
  intervalSeconds: config.vinted?.intervalSeconds || 30,
});

async function main() {
  console.log('=== HLM - Bot Vinted ===');
  console.log(`Domaine: ${vintedConfig.domain}`);
  console.log(`Intervalle: ${config.vinted?.intervalSeconds || 30}s`);
  console.log(`Cookie auth: ${vintedConfig.cookie ? 'Oui' : 'Non (recherche uniquement)'}`);
  console.log('');

  await bot.start();
  monitor.start();
}

process.on('SIGINT', async () => {
  console.log('\nArrêt en cours...');
  monitor.stop();
  await bot.destroy();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  monitor.stop();
  await bot.destroy();
  process.exit(0);
});

main().catch(err => {
  console.error('Erreur fatale:', err);
  process.exit(1);
});
