import { EventEmitter } from 'node:events';

const MAX_ENTRIES = 500;
const BOOT_ID = Date.now().toString(36);
const entries = [];
let sequence = 0;

export const logEvents = new EventEmitter();
logEvents.setMaxListeners(0);

const CONSOLE = { info: console.log, success: console.log, warn: console.warn, error: console.error };
const TAG = { info: 'INFO', success: ' OK ', warn: 'WARN', error: 'ERR ' };

function write(level, scope, message) {
  const entry = {
    id: ++sequence,
    boot: BOOT_ID,
    time: new Date().toISOString(),
    level,
    scope,
    message: String(message),
  };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries.shift();

  const clock = entry.time.slice(11, 19);
  CONSOLE[level](`${clock} ${TAG[level]} [${scope}] ${entry.message}`);
  logEvents.emit('entry', entry);
}

export function createLogger(scope) {
  return {
    info: (message) => write('info', scope, message),
    success: (message) => write('success', scope, message),
    warn: (message) => write('warn', scope, message),
    error: (message) => write('error', scope, message),
  };
}

export function recentLogs(limit = 150) {
  return entries.slice(-limit);
}

export function errorMessage(err) {
  if (err instanceof Error) return err.message;
  return String(err);
}
