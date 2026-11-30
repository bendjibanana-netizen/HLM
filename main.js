import { exec } from 'node:child_process';
import { createDashboard } from './src/dashboard.js';

const PORT = process.env.PORT || 3000;

async function main() {
  console.log('=== HLM - Bot Vinted ===');
  console.log('');

  await createDashboard(PORT);

  const url = `http://localhost:${PORT}`;
  console.log(`Dashboard : ${url}`);
  console.log('');
  console.log('Ouvrez le dashboard pour configurer et démarrer le bot.');

  const cmd = process.platform === 'win32' ? `start ${url}`
    : process.platform === 'darwin' ? `open ${url}`
    : `xdg-open ${url}`;
  exec(cmd, () => {});
}

main().catch(err => {
  console.error('Erreur fatale:', err);
  process.exit(1);
});
