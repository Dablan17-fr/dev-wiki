// État partagé entre les modules ES (zéro dépendance)
export const appState = {
  index: [],
  ficheCache: new Map(),
  colors: [],
  prompts: [],
  userData: {
    theme: 'light',
    activeAccent: '#C45B3B',
    favorites: [],
    notes: {},
    lmStudioUrl: 'http://localhost:1235/v1/chat/completions',
    mobileCols: 2,
  },
  activeView: 'view-cards',
};

const STOP_WORDS = new Set([
  'le', 'la', 'les', 'un', 'une', 'des', 'de', 'du', 'd', 'en', 'a', 'au', 'aux',
  'pour', 'dans', 'sur', 'avec', 'sans', 'par', 'et', 'ou', 'comment', 'faire',
  'mettre', 'creer', 'utiliser', 'je', 'veux', 'mon', 'ma', 'mes', 'son', 'sa',
]);

let toastTimer = null;

const authState = {
  enabled: false,
  csrfToken: '',
};

export function isPasswordAuthEnabled() {
  return authState.enabled;
}

export async function logoutSession() {
  const headers = {};
  if (authState.csrfToken) {
    headers['X-CSRF-Token'] = authState.csrfToken;
  }
  try {
    await fetch('/api/auth/logout', { method: 'POST', headers });
  } catch {
    // Ignore une erreur réseau lors de la déconnexion
  }
  window.location.replace('/login');
}

// =========================================================================
// NOTIFICATIONS & PRESSE-PAPIERS (COMPATIBLE HTTP LAN)
// =========================================================================
export function showToast(message) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 2500);
}

export async function copyText(text, successMsg = 'Copié dans le presse-papiers') {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      document.body.removeChild(area);
    }
    showToast(successMsg);
    return true;
  } catch {
    showToast('Impossible de copier automatiquement');
    return false;
  }
}

// =========================================================================
// AUTHENTIFICATION (SESSION + CSRF OU TOKEN LOCAL) & APPELS API
// =========================================================================
export function getAuthToken() {
  try {
    return localStorage.getItem('wiki_token') || 'devwiki-local';
  } catch {
    return 'devwiki-local';
  }
}

export function setAuthToken(token) {
  try {
    localStorage.setItem('wiki_token', String(token || '').trim());
  } catch {
    // Ignore si localStorage est bloqué
  }
}

export function openTokenModal(statusMsg = '') {
  const modal = document.getElementById('token-modal');
  const input = document.getElementById('token-input');
  const status = document.getElementById('token-status');
  if (!modal || !input) return;
  input.value = getAuthToken();
  if (status) status.textContent = statusMsg;
  if (!modal.open) modal.showModal();
  input.focus();
  input.select();
}

export async function initTokenModal() {
  const modal = document.getElementById('token-modal');
  const form = document.getElementById('token-form');
  const input = document.getElementById('token-input');
  const status = document.getElementById('token-status');
  const openBtn = document.getElementById('btn-token');
  const closeBtn = document.getElementById('token-close');

  // Vérifie en priorité l'état de session serveur
  try {
    const res = await fetch('/api/auth/me', { cache: 'no-store' });
    const info = await res.json();
    if (info.authEnabled) {
      authState.enabled = true;
      authState.csrfToken = info.csrfToken || '';
      if (!info.authenticated) {
        window.location.replace('/login');
        return false;
      }
      if (openBtn) {
        openBtn.textContent = 'Déconnexion';
        openBtn.title = 'Fermer la session en cours';
      }
    }
  } catch {
    // Repli en mode local sans session
  }

  if (!modal || !form) return true;

  openBtn?.addEventListener('click', async () => {
    if (authState.enabled) {
      await logoutSession();
      return;
    }
    openTokenModal();
  });

  closeBtn?.addEventListener('click', () => modal.close());
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.close();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const candidate = input.value.trim();
    if (!candidate) {
      status.textContent = 'Saisis un token non vide.';
      return;
    }
    setAuthToken(candidate);
    status.textContent = 'Vérification...';
    try {
      const res = await fetch('/api/auth/check', {
        method: 'POST',
        headers: { 'X-Auth-Token': candidate },
      });
      if (res.ok) {
        status.textContent = '';
        modal.close();
        showToast('Token validé et enregistré');
      } else {
        status.textContent = 'Token refusé par le serveur (401).';
      }
    } catch {
      status.textContent = 'Serveur injoignable.';
    }
  });

  return true;
}

export async function apiGet(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (res.status === 401 && authState.enabled) {
    window.location.replace('/login');
    throw new Error('Session expirée');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Erreur HTTP ${res.status}`);
  }
  return data;
}

export async function apiPost(url, payload = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (authState.enabled) {
    headers['X-CSRF-Token'] = authState.csrfToken;
  } else {
    headers['X-Auth-Token'] = getAuthToken();
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    if (authState.enabled) {
      window.location.replace('/login');
    } else {
      openTokenModal('Token requis ou invalide pour enregistrer cette action.');
    }
    throw new Error(data.error || 'Non autorisé (401)');
  }
  if (!res.ok) {
    throw new Error(data.error || `Erreur HTTP ${res.status}`);
  }
  return data;
}

export async function saveUserData(patch = {}) {
  const next = { ...appState.userData, ...patch };
  appState.userData = next;
  try {
    const res = await apiPost('/api/user-data', next);
    if (res.userData) appState.userData = res.userData;
    return true;
  } catch (err) {
    showToast(err.message);
    return false;
  }
}

// =========================================================================
// HISTORIQUE UNDO / REDO APPLICATIF (CTRL+Z / CTRL+Y HORS CHAMPS TEXTE)
// =========================================================================
const undoStack = [];
const redoStack = [];
const MAX_HISTORY = 40;

export function updateHistoryButtons() {
  const undoBtn = document.getElementById('btn-undo');
  const redoBtn = document.getElementById('btn-redo');
  if (undoBtn) {
    undoBtn.disabled = undoStack.length === 0;
    undoBtn.title = undoStack.length
      ? `Annuler : ${undoStack[undoStack.length - 1].label} (Ctrl+Z)`
      : 'Annuler (Ctrl+Z)';
  }
  if (redoBtn) {
    redoBtn.disabled = redoStack.length === 0;
    redoBtn.title = redoStack.length
      ? `Rétablir : ${redoStack[redoStack.length - 1].label} (Ctrl+Y)`
      : 'Rétablir (Ctrl+Y)';
  }
}

export function pushHistory(label, undoFn, redoFn) {
  undoStack.push({ label, undoFn, redoFn });
  if (undoStack.length > MAX_HISTORY) undoStack.shift();
  redoStack.length = 0;
  updateHistoryButtons();
}

export async function runUndo() {
  const entry = undoStack.pop();
  if (!entry) return;
  await entry.undoFn();
  redoStack.push(entry);
  updateHistoryButtons();
  showToast(`Annulé : ${entry.label}`);
}

export async function runRedo() {
  const entry = redoStack.pop();
  if (!entry) return;
  await entry.redoFn();
  undoStack.push(entry);
  updateHistoryButtons();
  showToast(`Rétabli : ${entry.label}`);
}

// =========================================================================
// NORMALISATION TEXTE, RECHERCHE FLOUE & COULEURS / WCAG
// =========================================================================
export function normalizeText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9#+.\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenize(str) {
  return normalizeText(str)
    .split(' ')
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const matrix = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 0; j <= b.length; j += 1) matrix[0][j] = j;

  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + cost
      );
    }
  }
  return matrix[a.length][b.length];
}

export function normalizeHex(input) {
  let clean = String(input || '').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    clean = clean.split('').map((c) => c + c).join('');
  }
  return /^[0-9a-fA-F]{6}$/.test(clean) ? `#${clean.toUpperCase()}` : null;
}

export function hexToRgb(hex) {
  const valid = normalizeHex(hex);
  if (!valid) return null;
  const num = parseInt(valid.slice(1), 16);
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

export function rgbToHex(r, g, b) {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  return '#' + [clamp(r), clamp(g), clamp(b)]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

export function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn: h = (gn - bn) / d + (gn < bn ? 6 : 0); break;
      case gn: h = (bn - rn) / d + 2; break;
      default: h = (rn - gn) / d + 4; break;
    }
    h /= 6;
  }
  return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
}

export function hslToHex(h, s, l) {
  const hn = ((h % 360) + 360) % 360;
  const sn = Math.max(0, Math.min(100, s)) / 100;
  const ln = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = ln - c / 2;
  let r = 0; let g = 0; let b = 0;

  if (hn < 60) [r, g, b] = [c, x, 0];
  else if (hn < 120) [r, g, b] = [x, c, 0];
  else if (hn < 180) [r, g, b] = [0, c, x];
  else if (hn < 240) [r, g, b] = [0, x, c];
  else if (hn < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];

  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

export function relativeLuminance({ r, g, b }) {
  const linear = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

export function contrastRatio(hex1, hex2) {
  const rgb1 = hexToRgb(hex1);
  const rgb2 = hexToRgb(hex2);
  if (!rgb1 || !rgb2) return 1;
  const l1 = relativeLuminance(rgb1);
  const l2 = relativeLuminance(rgb2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export function applyGlobalTheme(theme) {
  const safe = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = safe;
  try { localStorage.setItem('wiki_theme', safe); } catch {}
  const btn = document.getElementById('btn-theme');
  if (btn) btn.textContent = safe === 'dark' ? 'Clair' : 'Sombre';
}

export function applyGlobalAccent(rawHex) {
  const hex = normalizeHex(rawHex);
  if (!hex) return;
  const rgb = hexToRgb(hex);
  const lum = relativeLuminance(rgb);
  const textOnAccent = lum > 0.36 ? '#22211F' : '#F7F4EF';

  document.documentElement.style.setProperty('--accent', hex);
  document.documentElement.style.setProperty('--accent-text', textOnAccent);

  const meta = document.getElementById('meta-theme-color');
  if (meta) meta.setAttribute('content', hex);
  try { localStorage.setItem('wiki_accent', hex); } catch {}
}

// =========================================================================
// COLORATION SYNTAXIQUE SOBRE (100 % DOM, ZÉRO innerHTML / ZÉRO XSS)
// =========================================================================
const SYNTAX_PATTERNS = {
  html: /<!--[\s\S]*?-->|<\/?[a-zA-Z0-9-]+|"[^"]*"|'[^']*'/g,
  css: /\/\*[\s\S]*?\*\/|"[^"]*"|'[^']*'|#[0-9a-fA-F]{3,8}\b|@[a-z-]+|\b\d+(?:\.\d+)?(?:px|rem|em|vw|vh|%|fr|s|ms|deg)\b/g,
  js: /\/\/[^\n]*|\/\*[\s\S]*?\*\/|`(?:\\.|[^`])*`|"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|\b(?:const|let|var|function|async|await|return|if|else|for|of|in|while|try|catch|finally|throw|new|class|import|export|from|default|switch|case|break|continue|true|false|null|undefined)\b|\b\d+(?:\.\d+)?\b/g,
  python: /#[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|\b(?:def|class|return|if|elif|else|for|in|while|try|except|finally|with|as|import|from|pass|break|continue|yield|async|await|match|case|raise|lambda|and|or|not|is|True|False|None)\b|\b\d+(?:\.\d+)?\b/g,
  json: /"(?:\\.|[^"])*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?\b/g,
};

function classifyToken(token, lang) {
  if (token.startsWith('<!--') || token.startsWith('//') || token.startsWith('/*') || (lang === 'python' && token.startsWith('#'))) {
    return 'tok-com';
  }
  if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) {
    return 'tok-str';
  }
  if (lang === 'html' && token.startsWith('<')) return 'tok-tag';
  if (/^-?\d/.test(token) || (lang === 'css' && token.startsWith('#'))) return 'tok-num';
  return 'tok-kw';
}

export function buildHighlightedCode(code, lang) {
  const frag = document.createDocumentFragment();
  const text = String(code || '');
  const regex = SYNTAX_PATTERNS[lang];
  if (!regex) {
    frag.appendChild(document.createTextNode(text));
    return frag;
  }

  regex.lastIndex = 0;
  let lastIndex = 0;
  let match;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      frag.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    const span = document.createElement('span');
    span.className = classifyToken(match[0], lang);
    span.textContent = match[0];
    frag.appendChild(span);
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < text.length) {
    frag.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
  return frag;
}