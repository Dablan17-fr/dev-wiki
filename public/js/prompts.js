import {
  apiGet,
  apiPost,
  appState,
  copyText,
  normalizeText,
  showToast,
} from './api.js';

export function initPrompts() {
  const newBtn = document.getElementById('btn-prompt-new');
  const searchInput = document.getElementById('prompt-search');
  const listEl = document.getElementById('prompts-list');
  const idsInfo = document.getElementById('prompt-ids-info');
  const varCount = document.getElementById('prompt-var-count');
  const varThemes = document.getElementById('prompt-var-themes');
  const catInput = document.getElementById('prompt-category');
  const titleInput = document.getElementById('prompt-title');
  const descInput = document.getElementById('prompt-desc');
  const contentInput = document.getElementById('prompt-content');
  const copyReadyBtn = document.getElementById('btn-prompt-copy-ready');
  const copyRawBtn = document.getElementById('btn-prompt-copy-raw');
  const saveBtn = document.getElementById('btn-prompt-save');
  const deleteBtn = document.getElementById('btn-prompt-delete');
  const statusEl = document.getElementById('prompt-status');

  let activePromptId = null;

  function updateIdsInfo() {
    if (!idsInfo) return;
    const total = appState.index.length;
    idsInfo.textContent = `${total} ID${total > 1 ? 's' : ''} injecté${total > 1 ? 's' : ''} via {{EXISTING_IDS}}`;
  }

  function renderPromptList() {
    if (!listEl) return;
    const q = normalizeText(searchInput?.value || '');
    listEl.replaceChildren();

    const filtered = appState.prompts.filter((p) => {
      if (!q) return true;
      const hay = normalizeText(`${p.title} ${p.category} ${p.description}`);
      return hay.includes(q);
    });

    if (!filtered.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'Aucun prompt trouvé.';
      listEl.appendChild(empty);
      return;
    }

    filtered.forEach((p) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'prompt-item' + (p.id === activePromptId ? ' is-active' : '');

      const cat = document.createElement('span');
      cat.className = 'prompt-item-cat';
      cat.textContent = p.category || 'Général';

      const title = document.createElement('span');
      title.className = 'prompt-item-title';
      title.textContent = p.title;

      btn.append(cat, title);
      btn.addEventListener('click', () => selectPrompt(p.id));
      listEl.appendChild(btn);
    });
  }

  function selectPrompt(id) {
    const found = appState.prompts.find((p) => p.id === id);
    if (!found) return;
    activePromptId = found.id;
    catInput.value = found.category || '';
    titleInput.value = found.title || '';
    descInput.value = found.description || '';
    contentInput.value = found.content || '';
    deleteBtn.disabled = Boolean(found.locked);
    deleteBtn.title = found.locked ? 'Prompt principal verrouillé (modifiable mais non supprimable)' : 'Supprimer ce prompt';
    statusEl.textContent = '';
    renderPromptList();
  }

  function startNewPrompt() {
    activePromptId = null;
    catInput.value = 'Dev';
    titleInput.value = '';
    descInput.value = '';
    contentInput.value = '';
    deleteBtn.disabled = true;
    statusEl.textContent = 'Nouveau prompt — remplis les champs puis clique sur Enregistrer.';
    renderPromptList();
    titleInput.focus();
  }

  // Remplace les variables dynamiques {{EXISTING_IDS}}, {{COUNT}} et {{THEMES}}
  function renderReadyContent(rawText) {
    const existingIds = appState.index.map((c) => c.id).join(', ');
    const countVal = String(Math.max(1, Number(varCount?.value) || 20));
    const themesVal = (varThemes?.value || '').trim() || '(libre, varié et complémentaire aux IDs existants)';

    return String(rawText || '')
      .replaceAll('{{EXISTING_IDS}}', existingIds)
      .replaceAll('{{COUNT}}', countVal)
      .replaceAll('{{THEMES}}', themesVal);
  }

  async function loadPrompts() {
    try {
      const list = await apiGet('/api/prompts');
      appState.prompts = Array.isArray(list) ? list : [];
      updateIdsInfo();
      if (appState.prompts.length && !appState.prompts.some((p) => p.id === activePromptId)) {
        selectPrompt(appState.prompts[0].id);
      } else {
        renderPromptList();
      }
    } catch (err) {
      showToast(`Erreur prompts : ${err.message}`);
    }
  }

  // Événements
  newBtn?.addEventListener('click', startNewPrompt);
  searchInput?.addEventListener('input', renderPromptList);

  copyReadyBtn?.addEventListener('click', () => {
    const ready = renderReadyContent(contentInput.value);
    if (!ready.trim()) {
      showToast('Le contenu du prompt est vide');
      return;
    }
    copyText(ready, `Prompt prêt à l'emploi copié (${appState.index.length} IDs injectés)`);
  });

  copyRawBtn?.addEventListener('click', () => {
    if (!contentInput.value.trim()) return;
    copyText(contentInput.value, 'Modèle brut copié');
  });

  saveBtn?.addEventListener('click', async () => {
    const title = titleInput.value.trim();
    const content = contentInput.value.trim();
    if (!title || !content) {
      statusEl.textContent = 'Le titre et le contenu sont obligatoires.';
      return;
    }

    const category = catInput.value.trim() || 'Général';
    const description = descInput.value.trim();
    let nextList;
    let savedId = activePromptId;

    if (activePromptId) {
      nextList = appState.prompts.map((p) =>
        p.id === activePromptId
          ? { ...p, title, category, description, content }
          : p
      );
    } else {
      savedId = `prompt-${Date.now().toString(36)}`;
      nextList = [
        ...appState.prompts,
        { id: savedId, title, category, description, content, locked: false },
      ];
    }

    try {
      const res = await apiPost('/api/prompts', nextList);
      appState.prompts = res.prompts || nextList;
      activePromptId = savedId;
      selectPrompt(savedId);
      statusEl.textContent = 'Prompt enregistré dans data/prompts.json.';
      showToast('Prompt enregistré');
    } catch (err) {
      statusEl.textContent = err.message;
    }
  });

  deleteBtn?.addEventListener('click', async () => {
    if (!activePromptId) return;
    const current = appState.prompts.find((p) => p.id === activePromptId);
    if (!current || current.locked) return;
    if (!confirm(`Supprimer le prompt « ${current.title} » ?`)) return;

    const nextList = appState.prompts.filter((p) => p.id !== activePromptId);
    try {
      const res = await apiPost('/api/prompts', nextList);
      appState.prompts = res.prompts || nextList;
      activePromptId = null;
      if (appState.prompts.length) {
        selectPrompt(appState.prompts[0].id);
      } else {
        startNewPrompt();
      }
      showToast('Prompt supprimé');
    } catch (err) {
      statusEl.textContent = err.message;
    }
  });

  return { loadPrompts, selectPrompt, updateIdsInfo };
}