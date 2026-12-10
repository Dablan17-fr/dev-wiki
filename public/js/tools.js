import { copyText, showToast } from './api.js';

// Encodage / décodage Base64 compatible UTF-8 (accents, émojis)
function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return btoa(binary);
}

function decodeBase64Utf8(b64) {
  const clean = b64.replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function decodeBase64UrlSegment(segment) {
  let b64 = segment.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) b64 += '=';
  return decodeBase64Utf8(b64);
}

// Tirage uniforme sans biais modulo via crypto.getRandomValues (fonctionne aussi en HTTP LAN)
function randomInt(max) {
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  let val = 0;
  do {
    crypto.getRandomValues(buf);
    val = buf[0];
  } while (val >= limit);
  return val % max;
}

// UUID v4 fiable même hors HTTPS (fallback si crypto.randomUUID est indisponible en HTTP LAN)
function generateUuidV4() {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function initTools() {
  const subTabs = document.querySelectorAll('#view-tools .sub-tab[data-tool]');
  const panels = document.querySelectorAll('#view-tools .tool-panel');

  function openTool(toolId) {
    subTabs.forEach((t) => t.classList.toggle('is-active', t.dataset.tool === toolId));
    panels.forEach((p) => {
      const active = p.id === toolId;
      p.classList.toggle('is-active', active);
      p.hidden = !active;
    });
  }

  subTabs.forEach((tab) => {
    tab.addEventListener('click', () => openTool(tab.dataset.tool));
  });

  // =========================================================================
  // OUTIL 1 : TESTEUR REGEX EN DIRECT
  // =========================================================================
  const regexPattern = document.getElementById('regex-pattern');
  const regexFlags = document.getElementById('regex-flags');
  const regexError = document.getElementById('regex-error');
  const regexInput = document.getElementById('regex-input');
  const regexCount = document.getElementById('regex-count');
  const regexHighlight = document.getElementById('regex-highlight');
  const regexMatches = document.getElementById('regex-matches');

  function runRegexTest() {
    const pattern = regexPattern.value;
    const rawFlags = regexFlags.value.replace(/[^dgimsuvy]/g, '');
    const text = regexInput.value;

    regexError.hidden = true;
    regexError.textContent = '';

    if (!pattern) {
      regexCount.textContent = '0 correspondance';
      regexHighlight.textContent = text;
      regexMatches.textContent = 'Saisis un motif ci-dessus.';
      return;
    }

    let re;
    try {
      re = new RegExp(pattern, rawFlags);
    } catch (err) {
      regexError.textContent = `Regex invalide : ${err.message}`;
      regexError.hidden = false;
      regexCount.textContent = 'Erreur';
      regexHighlight.textContent = text;
      regexMatches.textContent = '';
      return;
    }

    const matches = [];
    const isGlobal = re.flags.includes('g');
    let safety = 0;

    if (isGlobal) {
      let m;
      while ((m = re.exec(text)) !== null && safety < 500) {
        safety += 1;
        matches.push({ index: m.index, text: m[0], groups: m.slice(1) });
        // Évite toute boucle infinie sur les correspondances vides (ex. a*)
        if (m[0].length === 0) re.lastIndex += 1;
      }
    } else {
      const m = re.exec(text);
      if (m) matches.push({ index: m.index, text: m[0], groups: m.slice(1) });
    }

    // Construit l'aperçu surligné via DOM natif (zéro innerHTML)
    const frag = document.createDocumentFragment();
    let cursor = 0;
    matches.forEach((entry) => {
      if (entry.index > cursor) {
        frag.appendChild(document.createTextNode(text.slice(cursor, entry.index)));
      }
      if (entry.text.length > 0) {
        const mark = document.createElement('mark');
        mark.className = 'regex-mark';
        mark.textContent = entry.text;
        frag.appendChild(mark);
        cursor = entry.index + entry.text.length;
      }
    });
    if (cursor < text.length) {
      frag.appendChild(document.createTextNode(text.slice(cursor)));
    }
    regexHighlight.replaceChildren(frag);

    const suffix = safety >= 500 ? ' (limité à 500)' : '';
    regexCount.textContent = `${matches.length} correspondance${matches.length > 1 ? 's' : ''}${suffix}`;

    if (!matches.length) {
      regexMatches.textContent = 'Aucune correspondance.';
      return;
    }

    regexMatches.textContent = matches
      .slice(0, 50)
      .map((m, idx) => {
        const grp = m.groups.length ? ` | groupes: ${JSON.stringify(m.groups)}` : '';
        return `#${idx + 1} [pos ${m.index}] "${m.text}"${grp}`;
      })
      .join('\n');
  }

  [regexPattern, regexFlags, regexInput].forEach((el) => {
    el?.addEventListener('input', runRegexTest);
  });
  runRegexTest();

  // =========================================================================
  // OUTIL 2 : BASE64 / URL / DÉCODEUR JWT HORS-LIGNE
  // =========================================================================
  const codecInput = document.getElementById('codec-input');
  const codecOutput = document.getElementById('codec-output');

  document.getElementById('btn-b64-enc')?.addEventListener('click', () => {
    try {
      codecOutput.value = encodeBase64Utf8(codecInput.value);
    } catch (err) {
      codecOutput.value = `Erreur encodage Base64 : ${err.message}`;
    }
  });

  document.getElementById('btn-b64-dec')?.addEventListener('click', () => {
    try {
      codecOutput.value = decodeBase64Utf8(codecInput.value);
    } catch {
      codecOutput.value = 'Erreur : chaîne Base64 invalide.';
    }
  });

  document.getElementById('btn-url-enc')?.addEventListener('click', () => {
    codecOutput.value = encodeURIComponent(codecInput.value);
  });

  document.getElementById('btn-url-dec')?.addEventListener('click', () => {
    try {
      codecOutput.value = decodeURIComponent(codecInput.value);
    } catch {
      codecOutput.value = 'Erreur : séquence URL encodée invalide.';
    }
  });

  document.getElementById('btn-codec-copy')?.addEventListener('click', () => {
    if (!codecOutput.value) return;
    copyText(codecOutput.value, 'Résultat copié');
  });

  // Décodeur JWT local
  const jwtInput = document.getElementById('jwt-input');
  const jwtStatus = document.getElementById('jwt-status');
  const jwtHeader = document.getElementById('jwt-header');
  const jwtPayload = document.getElementById('jwt-payload');

  function decodeJwt() {
    const raw = jwtInput.value.trim();
    if (!raw) {
      jwtStatus.textContent = '';
      jwtHeader.textContent = '{}';
      jwtPayload.textContent = '{}';
      return;
    }

    const parts = raw.split('.');
    if (parts.length < 2 || parts.length > 3) {
      jwtStatus.textContent = 'Format JWT invalide (attendu : header.payload.signature).';
      jwtHeader.textContent = '{}';
      jwtPayload.textContent = '{}';
      return;
    }

    try {
      const headerObj = JSON.parse(decodeBase64UrlSegment(parts[0]));
      const payloadObj = JSON.parse(decodeBase64UrlSegment(parts[1]));
      jwtHeader.textContent = JSON.stringify(headerObj, null, 2);
      jwtPayload.textContent = JSON.stringify(payloadObj, null, 2);

      const notes = [`Algorithme : ${headerObj.alg || 'inconnu'}`];
      if (typeof payloadObj.exp === 'number') {
        const expDate = new Date(payloadObj.exp * 1000);
        const expired = Date.now() > expDate.getTime();
        notes.push(`Expiration : ${expDate.toLocaleString('fr-FR')} (${expired ? 'EXPIRÉ' : 'valide'})`);
      }
      jwtStatus.textContent = notes.join(' · ');
    } catch {
      jwtStatus.textContent = 'Impossible de décoder le JWT (Base64URL ou JSON invalide).';
      jwtHeader.textContent = '{}';
      jwtPayload.textContent = '{}';
    }
  }

  jwtInput?.addEventListener('input', decodeJwt);

  // =========================================================================
  // OUTIL 3 : GÉNÉRATEUR DE CLÉS & TOKENS SÉCURISÉS
  // =========================================================================
  const keyLen = document.getElementById('key-len');
  const valKeyLen = document.getElementById('val-key-len');
  const keyUpper = document.getElementById('key-upper');
  const keyLower = document.getElementById('key-lower');
  const keyDigits = document.getElementById('key-digits');
  const keySymbols = document.getElementById('key-symbols');
  const keyOutput = document.getElementById('key-output');
  const keyEntropy = document.getElementById('key-entropy');

  function generateSecret() {
    const len = Number(keyLen.value);
    valKeyLen.textContent = String(len);

    let charset = '';
    if (keyUpper.checked) charset += 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    if (keyLower.checked) charset += 'abcdefghijkmnopqrstuvwxyz';
    if (keyDigits.checked) charset += '23456789';
    if (keySymbols.checked) charset += '!@#$%^&*()-_=+[]{}';

    if (!charset) {
      showToast('Active au moins un jeu de caractères');
      return;
    }

    let out = '';
    for (let i = 0; i < len; i += 1) {
      out += charset[randomInt(charset.length)];
    }
    keyOutput.value = out;

    const bits = Math.round(len * Math.log2(charset.length));
    keyEntropy.textContent = `Entropie estimée : ~${bits} bits (${len} car. sur ${charset.length} symboles).`;
  }

  keyLen?.addEventListener('input', () => {
    valKeyLen.textContent = keyLen.value;
    generateSecret();
  });

  [keyUpper, keyLower, keyDigits, keySymbols].forEach((el) => {
    el?.addEventListener('change', generateSecret);
  });

  document.getElementById('btn-key-gen')?.addEventListener('click', generateSecret);

  document.getElementById('btn-key-hex')?.addEventListener('click', () => {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    keyOutput.value = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    keyEntropy.textContent = 'Clé hexadécimale aléatoire : 256 bits (32 octets).';
  });

  document.getElementById('btn-key-uuid')?.addEventListener('click', () => {
    keyOutput.value = generateUuidV4();
    keyEntropy.textContent = 'UUID v4 aléatoire : 122 bits d’entropie.';
  });

  document.getElementById('btn-key-copy')?.addEventListener('click', () => {
    if (keyOutput.value) copyText(keyOutput.value, 'Secret copié');
  });

  generateSecret();

  return { openTool };
}