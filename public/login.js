'use strict';

const form = document.getElementById('login-form');
const user = document.getElementById('login-user');
const password = document.getElementById('login-password');
const error = document.getElementById('login-error');
const submit = document.getElementById('login-submit');

function showError(message) {
  error.textContent = message;
  error.classList.toggle('hidden', !message);
}

form.addEventListener('input', () => showError(''));

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!user.value.trim() || !password.value) {
    showError('Indiquez votre identifiant et votre mot de passe');
    return;
  }
  submit.disabled = true;
  submit.textContent = 'Connexion…';
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-HLM-Request': '1' },
      body: JSON.stringify({ username: user.value, password: password.value }),
    });
    if (res.ok) {
      window.location.replace('/');
      return;
    }
    const data = await res.json().catch(() => null);
    showError(data?.error || `Erreur ${res.status}`);
    password.value = '';
    password.focus();
  } catch {
    showError('Le serveur ne répond pas');
  } finally {
    submit.disabled = false;
    submit.textContent = 'Se connecter';
  }
});

user.focus();
