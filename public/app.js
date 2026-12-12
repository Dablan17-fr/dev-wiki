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

const VIEW_IDS = [
  'view-cards',
  'view-labs',
  'view-colors',
  'view-tools',
  'view-prompts',
  'view-manage',
];

function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Ignore hors HTTPS / localhost
    });
  }
}

async function bootstrap() {
  // 1. Vérifie d'abord la session / mode auth avant tout appel API
  const canProceed = await initTokenModal();
  if (!canProceed) return;

  registerServiceWorker();

  const navBtns = document.querySelectorAll('.main-nav .nav-btn[data-view]');
  const views = document.querySelectorAll('main .view');
  const themeBtn = document.getElementById('btn-theme');
  const undoBtn = document.getElementById('btn-undo');
  const redoBtn = document.getElementById('btn-redo');

  // 2. Initialise tous les modules fonctionnels
  const labsApi = initLabs();
  const colorsApi = initColors();
  const toolsApi = initTools();
  const promptsApi = initPrompts();

  let manageApi = null;
  const cardsApi = initCards({
    onDataChanged: () => {
      promptsApi.updateIdsInfo();
      if (appState.activeView === 'view-manage') {
        manageApi?.loadStats();
      }
    },
    onOpenTarget: ({ kind, target }) => {
      if (kind === 'lab') {
        switchView('view-labs');
        labsApi.openLab(target);
      } else if (kind === 'tool') {
        switchView('view-tools');
        toolsApi.openTool(target);
      } else if (kind === 'view') {
        switchView(target);
      }
    },
  });

  manageApi = initManage({
    onCardsUpdated: async () => {
      await cardsApi.loadIndex(true);
      promptsApi.updateIdsInfo();
    },
  });

  // 3. Navigation entre les 6 vues principales
  function switchView(viewId, recordHistory = true) {
    if (!VIEW_IDS.includes(viewId) || appState.activeView === viewId) return;
    const prevView = appState.activeView;
    appState.activeView = viewId;

    navBtns.forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.view === viewId);
    });
    views.forEach((sec) => {
      const active = sec.id === viewId;
      sec.classList.toggle('is-active', active);
      sec.hidden = !active;
    });

    if (viewId === 'view-prompts') promptsApi.updateIdsInfo();
    if (viewId === 'view-manage') manageApi.loadManageData();

    if (recordHistory) {
      pushHistory(
        `Navigation (${viewId.replace('view-', '')})`,
        () => switchView(prevView, false),
        () => switchView(viewId, false)
      );
    }
  }

  navBtns.forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  // 4. Bascule thème clair / sombre synchronisée
  async function toggleTheme() {
    const prev = appState.userData.theme === 'dark' ? 'dark' : 'light';
    const next = prev === 'dark' ? 'light' : 'dark';

    const applyThemeChoice = async (theme) => {
      applyGlobalTheme(theme);
      colorsApi.syncTheme();
      return saveUserData({ theme });
    };

    if (await applyThemeChoice(next)) {
      pushHistory(
        `Thème ${next === 'dark' ? 'sombre' : 'clair'}`,
        () => applyThemeChoice(prev),
        () => applyThemeChoice(next)
      );
    }
  }
  themeBtn?.addEventListener('click', toggleTheme);
  document.getElementById('btn-brand-reload')?.addEventListener('click', (e) => {
    e.preventDefault();
    window.location.reload();
  });
  undoBtn?.addEventListener('click', runUndo);
  redoBtn?.addEventListener('click', runRedo);
  updateHistoryButtons();

  // 5. Palette de commandes (Ctrl+K) et modale raccourcis (?)
  const paletteApi = initPaletteAndShortcuts({
    toggleTheme,
    createBackup: () => manageApi.createBackupNow(),
    openToken: () => openTokenModal(),
    switchView: (id) => switchView(id),
    openLab: (labId) => {
      switchView('view-labs');
      labsApi.openLab(labId);
    },
    openTool: (toolId) => {
      switchView('view-tools');
      toolsApi.openTool(toolId);
    },
    openPrompt: (promptId) => {
      switchView('view-prompts');
      promptsApi.selectPrompt(promptId);
    },
    openFiche: (ficheId) => {
      switchView('view-cards');
      cardsApi.openCardModalById(ficheId);
    },
  });

  // 6. Raccourcis clavier globaux
  document.addEventListener('keydown', (e) => {
    const key = e.key.toLowerCase();
    const mod = e.ctrlKey || e.metaKey;

    if (mod && key === 'k') {
      e.preventDefault();
      paletteApi.openPalette();
      return;
    }

    if (e.altKey && !mod && /^[1-6]$/.test(e.key)) {
      e.preventDefault();
      switchView(VIEW_IDS[Number(e.key) - 1]);
      return;
    }

    if (isTypingTarget(document.activeElement)) {
      if (e.key === 'Escape') {
        cardsApi.clearSearchIfFocused();
      }
      return;
    }

    if (mod && key === 'z' && !e.shiftKey) {
      e.preventDefault();
      runUndo();
      return;
    }

    if ((mod && key === 'y') || (mod && e.shiftKey && key === 'z')) {
      e.preventDefault();
      runRedo();
      return;
    }

    if (document.querySelector('dialog[open]')) return;

    if (e.key === '/') {
      e.preventDefault();
      switchView('view-cards');
      cardsApi.focusSearch();
    } else if (e.key === '?') {
      e.preventDefault();
      paletteApi.openHelpModal();
    }
  });

  // 7. Ouverture directe d'une fiche via lien #fiche=<id>
  window.addEventListener('hashchange', () => {
    if (window.location.hash.startsWith('#fiche=')) {
      switchView('view-cards', false);
      cardsApi.openFromHash();
    }
  });

  // 8. Chargement initial des préférences et données depuis le serveur
  try {
    const userData = await apiGet('/api/user-data');
    appState.userData = { ...appState.userData, ...userData };
  } catch (err) {
    showToast(`Préférences par défaut : ${err.message}`);
  }

  applyGlobalTheme(appState.userData.theme);
  applyGlobalAccent(appState.userData.activeAccent);
  cardsApi.applyMobileCols(appState.userData.mobileCols);
  colorsApi.applyMainColor(appState.userData.activeAccent);
  colorsApi.syncTheme();

  await Promise.all([
    cardsApi.loadIndex(false),
    colorsApi.loadColors(),
    promptsApi.loadPrompts(),
    manageApi.loadManageData(),
  ]);
  promptsApi.updateIdsInfo();
  cardsApi.openFromHash();
}

bootstrap();