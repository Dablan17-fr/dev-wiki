import {
  appState,
  isPasswordAuthEnabled,
  logoutSession,
  normalizeText,
  runRedo,
  runUndo,
} from './api.js';

// Liste officielle des raccourcis et commandes (affichée dans Outils Dev et la modale ?)
export const SHORTCUTS_LIST = [
  { keys: 'Ctrl + K', action: 'Ouvrir la palette de commandes globale (fiches, outils, prompts, actions)' },
  { keys: '/', action: 'Mettre le curseur dans la barre de recherche des fiches' },
  { keys: 'Échap', action: 'Fermer une fenêtre ouverte ou vider la recherche en cours' },
  { keys: 'Ctrl + Z', action: 'Annuler la dernière action interface (thème, accent, favori, navigation)' },
  { keys: 'Ctrl + Y', action: 'Rétablir une action annulée (hors champs texte)' },
  { keys: '?', action: 'Afficher ou fermer ce mémo des raccourcis' },
  { keys: 'Alt + 1 à 6', action: 'Aller directement vers l’onglet 1 (Fiches) à 6 (Gestion & Scripts)' },
  { keys: '↑ / ↓ / Entrée', action: 'Naviguer et valider un résultat dans la palette Ctrl+K' },
];

export function renderShortcutsTable(container) {
  if (!container) return;
  const table = document.createElement('table');
  table.className = 'shortcuts-table';

  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  ['Raccourci', 'Description'].forEach((label) => {
    const th = document.createElement('th');
    th.textContent = label;
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);

  const tbody = document.createElement('tbody');
  SHORTCUTS_LIST.forEach((item) => {
    const tr = document.createElement('tr');
    const tdKey = document.createElement('td');
    const kbd = document.createElement('kbd');
    kbd.textContent = item.keys;
    tdKey.appendChild(kbd);

    const tdDesc = document.createElement('td');
    tdDesc.textContent = item.action;

    tr.append(tdKey, tdDesc);
    tbody.appendChild(tr);
  });

  table.append(thead, tbody);
  container.replaceChildren(table);
}

export function initPaletteAndShortcuts(actions) {
  const paletteModal = document.getElementById('palette-modal');
  const paletteInput = document.getElementById('palette-input');
  const paletteResults = document.getElementById('palette-results');
  const paletteBtn = document.getElementById('btn-palette');

  const helpModal = document.getElementById('shortcuts-modal');
  const helpBtn = document.getElementById('btn-help');
  const helpClose = document.getElementById('shortcuts-close');

  // Remplit les deux tableaux de raccourcis (onglet Outils Dev + modale ?)
  renderShortcutsTable(document.getElementById('shortcuts-table-wrap'));
  renderShortcutsTable(document.getElementById('shortcuts-modal-body'));

  let currentItems = [];
  let selectedIdx = 0;

  function buildCatalog() {
    // Adapte la commande d'authentification selon le mode actif (session vs token local)
    const authCommand = isPasswordAuthEnabled()
      ? {
          type: 'Action',
          title: 'Se déconnecter',
          sub: 'Fermer la session en cours et revenir à la page de connexion',
          keywords: 'deconnexion logout session quitter auth securite',
          run: () => logoutSession(),
        }
      : {
          type: 'Action',
          title: 'Configurer le token d’écriture',
          sub: 'Définir X-Auth-Token pour ce navigateur',
          keywords: 'token cle auth securite',
          run: () => actions.openToken(),
        };

    const staticCommands = [
      { type: 'Action', title: 'Basculer mode clair / sombre', sub: 'Synchronisé sur tous tes appareils', keywords: 'theme dark light nuit sombre clair', run: () => actions.toggleTheme() },
      { type: 'Action', title: 'Créer une sauvegarde de fiches.json', sub: 'Enregistre un instantané dans data/backups/', keywords: 'backup sauvegarde export', run: () => actions.createBackup() },
      authCommand,
      { type: 'Action', title: 'Afficher les raccourcis clavier', sub: 'Liste des commandes rapides (?)', keywords: 'aide raccourcis shortcuts commandes', run: () => openHelpModal() },
      { type: 'Action', title: 'Annuler dernière action (Ctrl+Z)', sub: 'Historique interface', keywords: 'undo annuler retour', run: () => runUndo() },
      { type: 'Action', title: 'Rétablir dernière action (Ctrl+Y)', sub: 'Historique interface', keywords: 'redo retablir', run: () => runRedo() },

      { type: 'Vue', title: 'Fiches techniques', sub: 'Recherche rapide par intention', keywords: 'fiches accueil recherche', run: () => actions.switchView('view-cards') },
      { type: 'Atelier', title: 'Atelier CSS : Box Model', sub: 'Margin, border, padding, box-sizing', keywords: 'css box model margin padding', run: () => actions.openLab('lab-box') },
      { type: 'Atelier', title: 'Atelier CSS : Flexbox', sub: 'Alignement et disposition flexible', keywords: 'css flex flexbox centrer', run: () => actions.openLab('lab-flex') },
      { type: 'Atelier', title: 'Atelier CSS : CSS Grid', sub: 'Colonnes, gap et alignement grille', keywords: 'css grid grille', run: () => actions.openLab('lab-grid') },
      { type: 'Atelier', title: 'Atelier CSS : Ombres (box-shadow)', sub: 'Générateur d’ombres douces', keywords: 'css ombre shadow box-shadow', run: () => actions.openLab('lab-shadow') },
      { type: 'Atelier', title: 'Atelier CSS : Tailles fluides clamp()', sub: 'Typographie fluide sans media query', keywords: 'css clamp responsive typo', run: () => actions.openLab('lab-clamp') },
      { type: 'Atelier', title: 'Atelier CSS : Verre dépoli (Glassmorphism)', sub: 'backdrop-filter blur et transparence', keywords: 'css glass backdrop blur verre', run: () => actions.openLab('lab-glass') },

      { type: 'Vue', title: 'Nuancier, Favoris & WCAG', sub: 'HEX/RGB/HSL, couleurs favorites, contraste', keywords: 'couleurs nuancier wcag contraste palette', run: () => actions.switchView('view-colors') },
      { type: 'Outil', title: 'Testeur Regex en direct', sub: 'Surlignage et groupes de capture', keywords: 'regex regexp expression reguliere', run: () => actions.openTool('tool-regex') },
      { type: 'Outil', title: 'Encodeur Base64 / URL & Décodeur JWT', sub: 'Conversions 100 % hors-ligne', keywords: 'base64 url jwt decodeur encodeur', run: () => actions.openTool('tool-codec') },
      { type: 'Outil', title: 'Générateur de clés & tokens sécurisés', sub: 'crypto.getRandomValues + UUID v4', keywords: 'keygen password token secret uuid', run: () => actions.openTool('tool-keygen') },
      { type: 'Outil', title: 'Raccourcis & Commandes', sub: 'Documentation complète des raccourcis', keywords: 'raccourcis clavier commandes', run: () => actions.openTool('tool-shortcuts') },

      { type: 'Vue', title: 'Prompts & Templates IA', sub: 'Bibliothèque et injection auto des IDs', keywords: 'prompt ia qwen template', run: () => actions.switchView('view-prompts') },
      { type: 'Vue', title: 'Gestion, Scripts, Import JSON & Polices', sub: 'Console scripts, backups, formateur JSON', keywords: 'gestion scripts generate clean audit json import polices fonts', run: () => actions.switchView('view-manage') },
    ];

    const promptCommands = (appState.prompts || []).map((p) => ({
      type: 'Prompt',
      title: p.title,
      sub: p.category || 'Prompt',
      keywords: `${p.title} ${p.category || ''} ${p.description || ''}`,
      run: () => actions.openPrompt(p.id),
    }));

    return [...staticCommands, ...promptCommands];
  }

  function renderResults(rawQuery) {
    const q = normalizeText(rawQuery);
    const terms = q ? q.split(' ').filter(Boolean) : [];
    const catalog = buildCatalog();

    const matchedCommands = catalog.filter((entry) => {
      if (terms.length === 0) return true;
      const hay = normalizeText(`${entry.title} ${entry.sub} ${entry.keywords}`);
      return terms.every((t) => hay.includes(t));
    });

    // Ajoute les fiches correspondantes quand une recherche est tapée
    let matchedCards = [];
    if (terms.length > 0) {
      matchedCards = appState.index
        .filter((card) => {
          const hay = card._searchHay || normalizeText(`${card.title} ${(card.intents || []).join(' ')} ${card.lang}`);
          return terms.every((t) => hay.includes(t));
        })
        .slice(0, 14)
        .map((card) => ({
          type: (card.lang || 'fiche').toUpperCase(),
          title: card.title,
          sub: (card.intents || []).slice(0, 3).join(' · '),
          run: () => actions.openFiche(card.id),
        }));
    }

    currentItems = [...matchedCommands.slice(0, 10), ...matchedCards].slice(0, 20);
    selectedIdx = 0;
    paintList();
  }

  function paintList() {
    paletteResults.replaceChildren();
    if (currentItems.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'palette-empty';
      empty.textContent = 'Aucun résultat pour cette commande.';
      paletteResults.appendChild(empty);
      return;
    }

    currentItems.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'palette-item' + (idx === selectedIdx ? ' is-selected' : '');

      const left = document.createElement('div');
      left.className = 'palette-item-left';

      const title = document.createElement('span');
      title.className = 'palette-item-title';
      title.textContent = item.title;

      const sub = document.createElement('span');
      sub.className = 'palette-item-sub';
      sub.textContent = item.sub || '';

      left.append(title, sub);

      const badge = document.createElement('span');
      badge.className = 'palette-item-type';
      badge.textContent = item.type;

      btn.append(left, badge);
      btn.addEventListener('click', () => executeItem(idx));
      paletteResults.appendChild(btn);
    });
  }

  function executeItem(idx) {
    const item = currentItems[idx];
    if (!item) return;
    paletteModal.close();
    item.run();
  }

  function openPalette() {
    if (!paletteModal) return;
    paletteInput.value = '';
    renderResults('');
    if (!paletteModal.open) paletteModal.showModal();
    paletteInput.focus();
  }

  function openHelpModal() {
    if (!helpModal) return;
    if (helpModal.open) helpModal.close();
    else helpModal.showModal();
  }

  paletteBtn?.addEventListener('click', openPalette);
  paletteModal?.addEventListener('click', (e) => {
    if (e.target === paletteModal) paletteModal.close();
  });

  paletteInput?.addEventListener('input', () => renderResults(paletteInput.value));
  paletteInput?.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (currentItems.length) {
        selectedIdx = (selectedIdx + 1) % currentItems.length;
        paintList();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (currentItems.length) {
        selectedIdx = (selectedIdx - 1 + currentItems.length) % currentItems.length;
        paintList();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      executeItem(selectedIdx);
    }
  });

  helpBtn?.addEventListener('click', openHelpModal);
  helpClose?.addEventListener('click', () => helpModal.close());
  helpModal?.addEventListener('click', (e) => {
    if (e.target === helpModal) helpModal.close();
  });

  return { openPalette, openHelpModal };
}