import {
  apiGet,
  apiPost,
  appState,
  applyGlobalAccent,
  contrastRatio,
  copyText,
  hexToRgb,
  hslToHex,
  normalizeHex,
  pushHistory,
  rgbToHsl,
  saveUserData,
  showToast,
} from './api.js';

function slugifyColorName(name) {
  return String(name || 'color')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'color';
}

export function initColors() {
  const nativePicker = document.getElementById('color-native');
  const swatch = document.getElementById('color-swatch');
  const hexInput = document.getElementById('color-hex');
  const rgbInput = document.getElementById('color-rgb');
  const hslInput = document.getElementById('color-hsl');
  const favNameInput = document.getElementById('color-fav-name');
  const saveFavBtn = document.getElementById('color-save-fav');
  const applyAccentBtn = document.getElementById('color-apply-accent');
  const contrastWarning = document.getElementById('accent-contrast-warning');
  const favGrid = document.getElementById('fav-colors-grid');
  const exportCssBtn = document.getElementById('btn-export-colors-css');
  const paletteMode = document.getElementById('palette-mode');
  const paletteGrid = document.getElementById('palette-grid');

  // WCAG
  const fgPicker = document.getElementById('wcag-fg');
  const fgHex = document.getElementById('wcag-fg-hex');
  const bgPicker = document.getElementById('wcag-bg');
  const bgHex = document.getElementById('wcag-bg-hex');

  function checkAccentWarning(hex) {
    if (!contrastWarning) return;
    const isDark = document.documentElement.dataset.theme === 'dark';
    const refBg = isDark ? '#141618' : '#F7F4EF';
    const ratio = contrastRatio(hex, refBg);
    if (ratio < 3.5) {
      contrastWarning.textContent = `Attention : contraste faible sur le fond actuel (${ratio.toFixed(2)}:1, recommandé >= 3.5:1).`;
      contrastWarning.hidden = false;
    } else {
      contrastWarning.hidden = true;
    }
  }

  function renderPalette(baseHex) {
    const rgb = hexToRgb(baseHex);
    if (!rgb || !paletteGrid) return;
    const { h, s, l } = rgbToHsl(rgb.r, rgb.g, rgb.b);
    const mode = paletteMode.value;
    let colors = [];

    if (mode === 'analogous') {
      colors = [-30, -15, 0, 15, 30].map((offset) => hslToHex(h + offset, s, l));
    } else if (mode === 'complementary') {
      colors = [
        hslToHex(h, s, Math.min(88, l + 22)),
        baseHex,
        hslToHex(h, s, Math.max(15, l - 20)),
        hslToHex(h + 180, s, l),
        hslToHex(h + 180, s, Math.min(88, l + 20)),
      ];
    } else if (mode === 'triadic') {
      colors = [
        baseHex,
        hslToHex(h + 120, s, l),
        hslToHex(h + 240, s, l),
        hslToHex(h + 120, s, Math.min(86, l + 18)),
        hslToHex(h + 240, s, Math.max(18, l - 16)),
      ];
    } else {
      colors = [88, 70, l, Math.max(22, l - 18), 14].map((lum) => hslToHex(h, s, lum));
    }

    paletteGrid.replaceChildren();
    colors.forEach((hex) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'palette-swatch';

      const colorBox = document.createElement('div');
      colorBox.className = 'palette-color';
      colorBox.style.backgroundColor = hex;

      const label = document.createElement('span');
      label.className = 'palette-label';
      label.textContent = hex;

      item.append(colorBox, label);
      item.addEventListener('click', () => copyText(hex, `Couleur ${hex} copiée`));
      paletteGrid.appendChild(item);
    });
  }

  function applyMainColor(rawHex) {
    const hex = normalizeHex(rawHex);
    if (!hex) return;
    const rgb = hexToRgb(hex);
    const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);

    nativePicker.value = hex;
    hexInput.value = hex;
    swatch.style.backgroundColor = hex;
    rgbInput.value = `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`;
    hslInput.value = `hsl(${hsl.h}, ${hsl.s}%, ${hsl.l}%)`;
    checkAccentWarning(hex);
    renderPalette(hex);
  }

  async function setSiteAccentWithHistory(nextHex) {
    const valid = normalizeHex(nextHex);
    if (!valid) return;
    const prevHex = appState.userData.activeAccent || '#C45B3B';
    if (prevHex === valid) {
      applyGlobalAccent(valid);
      showToast(`Accent déjà actif (${valid})`);
      return;
    }

    const doApply = async (hex) => {
      applyGlobalAccent(hex);
      const ok = await saveUserData({ activeAccent: hex });
      if (ok) renderFavColors();
      return ok;
    };

    if (await doApply(valid)) {
      pushHistory(
        `Accent ${valid}`,
        () => doApply(prevHex),
        () => doApply(valid)
      );
      showToast(`Accent du site appliqué : ${valid}`);
    }
  }

  function renderFavColors() {
    if (!favGrid) return;
    favGrid.replaceChildren();
    const activeAccent = (appState.userData.activeAccent || '#C45B3B').toUpperCase();

    if (!appState.colors.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'Aucune couleur enregistrée pour le moment.';
      favGrid.appendChild(empty);
      return;
    }

    appState.colors.forEach((entry) => {
      const card = document.createElement('div');
      card.className = 'fav-swatch-card' + (entry.hex.toUpperCase() === activeAccent ? ' is-current' : '');

      const preview = document.createElement('div');
      preview.className = 'fav-swatch-preview';
      preview.style.backgroundColor = entry.hex;
      preview.title = 'Charger dans le sélecteur';
      preview.addEventListener('click', () => {
        applyMainColor(entry.hex);
        showToast(`Couleur ${entry.name} chargée`);
      });

      const meta = document.createElement('div');
      meta.className = 'fav-swatch-meta';

      const nameEl = document.createElement('span');
      nameEl.className = 'fav-swatch-name';
      nameEl.textContent = entry.name;

      const hexEl = document.createElement('code');
      hexEl.textContent = entry.hex;
      meta.append(nameEl, hexEl);

      const actions = document.createElement('div');
      actions.className = 'fav-swatch-actions';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn-small';
      copyBtn.textContent = 'Copier';
      copyBtn.addEventListener('click', () => copyText(entry.hex, `${entry.hex} copié`));

      const useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.className = 'btn btn-small';
      useBtn.textContent = entry.hex.toUpperCase() === activeAccent ? 'Actif' : 'Accent';
      useBtn.addEventListener('click', () => setSiteAccentWithHistory(entry.hex));

      actions.append(copyBtn, useBtn);

      if (!entry.locked) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-danger-outline btn-small';
        delBtn.textContent = '×';
        delBtn.title = 'Supprimer cette couleur';
        delBtn.addEventListener('click', async () => {
          const nextList = appState.colors.filter((c) => c.id !== entry.id);
          try {
            const res = await apiPost('/api/colors', nextList);
            appState.colors = res.colors || nextList;
            renderFavColors();
            showToast(`Couleur « ${entry.name} » supprimée`);
          } catch (err) {
            showToast(err.message);
          }
        });
        actions.appendChild(delBtn);
      }

      card.append(preview, meta, actions);
      favGrid.appendChild(card);
    });
  }

  async function loadColors() {
    try {
      const list = await apiGet('/api/colors');
      appState.colors = Array.isArray(list) ? list : [];
      renderFavColors();
    } catch (err) {
      showToast(`Erreur couleurs : ${err.message}`);
    }
  }

  // Événements sélecteur & favoris
  nativePicker?.addEventListener('input', () => applyMainColor(nativePicker.value));
  hexInput?.addEventListener('input', () => {
    const valid = normalizeHex(hexInput.value);
    if (valid) applyMainColor(valid);
  });
  paletteMode?.addEventListener('change', () => applyMainColor(nativePicker.value));

  document.querySelectorAll('#view-colors .copy-value').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.input);
      if (input) copyText(input.value, `${input.value} copié`);
    });
  });

  saveFavBtn?.addEventListener('click', async () => {
    const hex = normalizeHex(hexInput.value);
    if (!hex) {
      showToast('Code HEX invalide (ex. #3B5B7A)');
      return;
    }
    const name = favNameInput.value.trim() || hex;
    const entry = {
      id: `col-${slugifyColorName(name)}-${Date.now().toString(36)}`,
      name: name.slice(0, 40),
      hex,
      locked: false,
    };
    const nextList = [...appState.colors, entry];
    try {
      const res = await apiPost('/api/colors', nextList);
      appState.colors = res.colors || nextList;
      favNameInput.value = '';
      renderFavColors();
      showToast(`Couleur « ${entry.name} » ajoutée aux favoris`);
    } catch (err) {
      showToast(err.message);
    }
  });

  applyAccentBtn?.addEventListener('click', () => {
    setSiteAccentWithHistory(hexInput.value);
  });

  exportCssBtn?.addEventListener('click', () => {
    const lines = [':root {'];
    appState.colors.forEach((c) => {
      lines.push(`  --color-${slugifyColorName(c.name)}: ${c.hex};`);
    });
    lines.push('}');
    copyText(lines.join('\n'), 'Variables CSS :root copiées');
  });

  // --- Contraste WCAG ---
  function setBadge(id, pass, label) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = `${pass ? '✓' : '✕'} ${label}`;
    el.classList.toggle('is-pass', pass);
    el.classList.toggle('is-fail', !pass);
  }

  function updateWcag(fgRaw, bgRaw) {
    const fg = normalizeHex(fgRaw) || fgPicker.value;
    const bg = normalizeHex(bgRaw) || bgPicker.value;

    fgPicker.value = fg;
    fgHex.value = fg;
    bgPicker.value = bg;
    bgHex.value = bg;

    const preview = document.getElementById('wcag-preview');
    preview.style.color = fg;
    preview.style.backgroundColor = bg;

    const ratio = contrastRatio(fg, bg);
    document.getElementById('wcag-ratio-val').textContent = `${ratio.toFixed(2)}:1`;
    setBadge('badge-aa-normal', ratio >= 4.5, 'AA Normal (>=4.5)');
    setBadge('badge-aa-large', ratio >= 3.0, 'AA Grand (>=3.0)');
    setBadge('badge-aaa-normal', ratio >= 7.0, 'AAA Normal (>=7.0)');
  }

  fgPicker?.addEventListener('input', () => updateWcag(fgPicker.value, bgPicker.value));
  bgPicker?.addEventListener('input', () => updateWcag(fgPicker.value, bgPicker.value));
  fgHex?.addEventListener('input', () => {
    const v = normalizeHex(fgHex.value);
    if (v) updateWcag(v, bgPicker.value);
  });
  bgHex?.addEventListener('input', () => {
    const v = normalizeHex(bgHex.value);
    if (v) updateWcag(fgPicker.value, v);
  });

  document.getElementById('wcag-swap')?.addEventListener('click', () => {
    updateWcag(bgPicker.value, fgPicker.value);
  });

function syncTheme() {
    const isDark = document.documentElement.dataset.theme === 'dark';
    updateWcag(isDark ? '#E8E4DC' : '#22211F', isDark ? '#141618' : '#F7F4EF');
    checkAccentWarning(hexInput.value);
  }

  applyMainColor(appState.userData.activeAccent || '#C45B3B');
  syncTheme();

  return { loadColors, renderFavColors, applyMainColor, syncTheme };
}