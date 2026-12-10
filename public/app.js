import {
  apiGet,
  appState,
  applyGlobalAccent,
  applyGlobalTheme,
  initTokenModal,
  openTokenModal,
  pushHistory,
  runRedo,
  runUndo,
  saveUserData,
  showToast,
  updateHistoryButtons,
} from './js/api.js';
import { initCards } from './js/cards.js';
import { initColors } from './js/colors.js';
import { initLabs } from './js/labs.js';
import { initManage } from './js/manage.js';
import { initPaletteAndShortcuts } from './js/palette.js';
import { initPrompts } from './js/prompts.js';
import { initTools } from './js/tools.js';

const VIEW_ORDER = [
  'view-cards',
  'view-labs',
  'view-colors',
  'view-tools',
  'view-prompts',
  'view-manage',
];

const VIEW_LABELS = {
  'view-cards': 'Fiches',
  'view-labs': 'Ateliers CSS',
  'view-colors': 'Nuancier',
  'view-tools': 'Outils Dev',
  'view-prompts': 'Prompts',
  'view-manage': 'Gestion & Scripts',
};

function isTypingInField(target) {
  if (!target) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

function hasOpenDialog() {
  return Boolean(document.querySelector('dialog[open]'));
}

async function bootstrap() {
  initTokenModal();

  // Initialisation des modules métier
  let manageApi;
  let promptsApi;

  const cardsApi = initCards({
    onDataChanged: () => {
      manageApi?.loadStats();
      promptsApi?.updateIdsInfo();
    },
  });

  const labsApi = initLabs();
  const colorsApi = initColors();
  const toolsApi = initTools();
  promptsApi = initPrompts();

  manageApi = initManage({
    onCardsUpdated: async () => {
      await cardsApi.loadIndex(true);
      promptsApi.updateIdsInfo();
    },
  });

  // Navigation principale entre les 6 vues (avec historique Undo/Redo)
  const navButtons = document.querySelectorAll('.main-nav .nav-btn[data-view]');
  const views = document.querySelectorAll('main > .view');

  function applyView(viewId) {
    if (!VIEW_ORDER.includes(viewId)) return;
    appState.activeView = viewId;

    navButtons.forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.view === viewId);
    });
    views.forEach((sec) => {
      const active = sec.id === viewId;
      sec.classList.toggle('is-active', active);
      sec.hidden = !active;
    });

    if (viewId === 'view-manage') {
      manageApi.loadManageData();
    } else if (viewId === 'view-prompts') {
      promptsApi.updateIdsInfo();
    }
  }

  function switchView(viewId, recordHistory = true) {
    const prev = appState.activeView;
    if (prev === viewId) return;
    applyView(viewId);

    if (recordHistory) {
      const label = VIEW_LABELS[viewId] || viewId;
      pushHistory(
        `Vue ${label}`,
        () => applyView(prev),
        () => applyView(viewId)
      );
    }
  }

  navButtons.forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view, true));
  });

  // Bascule thème clair / sombre synchronisée sur tous les appareils
  async function setThemeWithSync(nextTheme) {
    applyGlobalTheme(nextTheme);
    const ok = await saveUserData({ theme: nextTheme });
    const hexInput = document.getElementById('color-hex');
    colorsApi.applyMainColor(hexInput?.value || appState.userData.activeAccent);
    return ok;
  }

  async function toggleTheme() {
    const prev = appState.userData.theme === 'dark' ? 'dark' : 'light';
    const next = prev === 'dark' ? 'light' : 'dark';
    if (await setThemeWithSync(next)) {
      pushHistory(
        next === 'dark' ? 'Mode sombre' : 'Mode clair',
        () => setThemeWithSync(prev),
        () => setThemeWithSync(next)
      );
      showToast(next === 'dark' ? 'Mode sombre activé' : 'Mode clair activé');
    }
  }

  document.getElementById('btn-theme')?.addEventListener('click', toggleTheme);
  document.getElementById('btn-undo')?.addEventListener('click', () => runUndo());
  document.getElementById('btn-redo')?.addEventListener('click', () => runRedo());
  updateHistoryButtons();

  // Palette globale (Ctrl+K) et modale d'aide (?)
  const paletteApi = initPaletteAndShortcuts({
    toggleTheme,
    createBackup: () => manageApi.createBackupNow(),
    openToken: () => openTokenModal(),
    switchView: (id) => switchView(id, true),
    openLab: (labId) => {
      switchView('view-labs', true);
      labsApi.openLab(labId);
    },
    openTool: (toolId) => {
      switchView('view-tools', true);
      toolsApi.openTool(toolId);
    },
    openPrompt: (promptId) => {
      switchView('view-prompts', true);
      promptsApi.selectPrompt(promptId);
    },
    openFiche: (ficheId) => {
      switchView('view-cards', false);
      cardsApi.openCardModalById(ficheId);
    },
  });

  // Raccourcis clavier globaux (n'interfèrent jamais avec la saisie dans un champ texte)
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();

    // Ctrl+K : Palette de commandes (fonctionne partout)
    if (mod && key === 'k') {
      e.preventDefault();
      paletteApi.openPalette();
      return;
    }

    // Échap : vide la recherche si le champ est focalisé
    if (e.key === 'Escape' && !hasOpenDialog()) {
      cardsApi.clearSearchIfFocused();
      return;
    }

    // Ne bloque jamais les raccourcis natifs dans un input/textarea/select
    if (isTypingInField(e.target)) return;

    // Ctrl+Z / Ctrl+Y : Undo / Redo interface (hors champs texte)
    if (mod && !e.altKey && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) runRedo();
      else runUndo();
      return;
    }
    if (mod && !e.altKey && key === 'y') {
      e.preventDefault();
      runRedo();
      return;
    }

    if (hasOpenDialog()) return;

    // Alt + 1 à 6 : changement direct d'onglet
    if (e.altKey && !mod && e.key >= '1' && e.key <= '6') {
      e.preventDefault();
      const idx = Number(e.key) - 1;
      if (VIEW_ORDER[idx]) switchView(VIEW_ORDER[idx], true);
      return;
    }

    // / : focus recherche des fiches
    if (e.key === '/' && !mod && !e.altKey) {
      e.preventDefault();
      switchView('view-cards', false);
      cardsApi.focusSearch();
      return;
    }

    // ? : aide des raccourcis
    if (e.key === '?' && !mod && !e.altKey) {
      e.preventDefault();
      paletteApi.openHelpModal();
    }
  });

  // 1. Charge d'abord les préférences synchronisées (thème, accent, favoris, notes, URL LM Studio)
  try {
    const userData = await apiGet('/api/user-data');
    appState.userData = { ...appState.userData, ...userData };
  } catch (err) {
    showToast(`Préférences par défaut utilisées (${err.message})`);
  }

  applyGlobalTheme(appState.userData.theme);
  applyGlobalAccent(appState.userData.activeAccent);
  cardsApi.applyMobileCols(appState.userData.mobileCols);
  colorsApi.applyMainColor(appState.userData.activeAccent);
  manageApi.syncLmStudioUrlInput();

  // 2. Charge en parallèle l'index léger des fiches, les couleurs, les prompts et les stats
  await Promise.all([
    cardsApi.loadIndex(false),
    colorsApi.loadColors(),
    promptsApi.loadPrompts(),
    manageApi.loadManageData(),
  ]);
  promptsApi.updateIdsInfo();

  // Ouvre directement une fiche si son ID est présent dans l'URL (#id-de-fiche)
  const hashId = decodeURIComponent(location.hash.replace(/^#/, ''));
  if (hashId && appState.index.some((c) => c.id === hashId)) {
    cardsApi.openCardModalById(hashId);
  }
}

document.addEventListener('DOMContentLoaded', bootstrap);