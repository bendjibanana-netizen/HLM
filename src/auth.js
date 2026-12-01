import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createLogger } from './logger.js';

const log = createLogger('Connexion');

const COOKIE = 'hlm_session';
const SESSION_SECONDS = 30 * 24 * 3600;
const MAX_FAILURES = 10;
const BLOCK_MS = 15 * 60_000;
const PUBLIC_PATHS = new Set(['/login.html', '/login.js', '/style.css']);

const digest = (value) => createHash('sha256').update(String(value)).digest();
const sameSecret = (a, b) => timingSafeEqual(digest(a), digest(b));

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

// Login page + signed session cookie. Disabled (everything open) when no password is configured,
// which is the case for the local, localhost-only setup.
export function createAuth({ user, password, secret }) {
  const enabled = Boolean(password);
  // Changing the user name or password invalidates every existing session.
  const key = digest(`${secret}\n${user}\n${password}`);
  const sign = (payload) => createHmac('sha256', key).update(payload).digest('base64url');
  const failures = new Map();

  function issueToken() {
    const payload = Buffer.from(JSON.stringify({ u: user, exp: Date.now() + SESSION_SECONDS * 1000 })).toString('base64url');
    return `${payload}.${sign(payload)}`;
  }

  function validToken(token) {
    if (!token) return false;
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
    if (!sameSecret(parts[1], sign(parts[0]))) return false;
    try {
      const data = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      return data.u === user && Number.isFinite(data.exp) && data.exp > Date.now();
    } catch {
      return false;
    }
  }

  const sessionCookie = (req, value, maxAge) => (
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${req.secure ? '; Secure' : ''}`
  );

  function gate(req, res, next) {
    if (!enabled || PUBLIC_PATHS.has(req.path)) return next();
    if (req.path === '/api/login' && req.method === 'POST') return next();
    if (validToken(readCookie(req, COOKIE))) return next();
    if (req.path.startsWith('/api/')) {
      res.status(401).json({ error: 'Session expirée : reconnectez-vous', login: true });
      return;
    }
    res.redirect(302, '/login.html');
  }

  function login(req, res) {
    if (!enabled) {
      res.json({ ok: true });
      return;
    }
    const ip = req.socket.remoteAddress || 'inconnu';
    const now = Date.now();
    const entry = failures.get(ip);
    if (entry?.blockedUntil > now) {
      res.status(429).json({ error: 'Trop de tentatives : réessayez dans 15 minutes' });
      return;
    }

    const { username, password: given } = req.body ?? {};
    const userOk = typeof username === 'string' && sameSecret(username.trim().toLowerCase(), user.toLowerCase());
    const passwordOk = typeof given === 'string' && sameSecret(given, password);
    if (userOk && passwordOk) {
      failures.delete(ip);
      res.set('Set-Cookie', sessionCookie(req, issueToken(), SESSION_SECONDS));
      log.info(`Connexion au dashboard depuis ${ip}`);
      res.json({ ok: true });
      return;
    }

    if (failures.size > 1000) failures.clear();
    // A lockout that has expired starts a fresh count.
    const count = (entry && !entry.blockedUntil ? entry.count : 0) + 1;
    failures.set(ip, { count, blockedUntil: count >= MAX_FAILURES ? now + BLOCK_MS : 0 });
    if (count >= MAX_FAILURES) log.warn(`${count} connexions refusées depuis ${ip} : accès bloqué 15 minutes`);
    res.status(401).json({ error: 'Identifiant ou mot de passe incorrect' });
  }

  function logout(req, res) {
    res.set('Set-Cookie', sessionCookie(req, '', 0));
    res.status(204).end();
  }

  return { enabled, user, gate, login, logout };
}
