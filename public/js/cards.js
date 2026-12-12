import {
  apiGet,
  apiPost,
  appState,
  buildHighlightedCode,
  copyText,
  levenshtein,
  normalizeText,
  pushHistory,
  saveUserData,
  showToast,
  tokenize,
} from './api.js';

const PAGE_SIZE = 36;
const RECENT_KEY = 'wiki_recent_ids';

const viewState = {
  query: '',
  lang: 'all',
  sort: 'relevance',
  onlyFav: false,
  onlyNoted: false,
  onlyPreview: false,
  displayLimit: PAGE_SIZE,
  filtered: [],
  activeFiche: null,
  isEditing: false,
  noteTimer: null,
  searchTimer: null,
  recentIds: [],
};

// Correspondances automatiques entre une fiche et les outils / ateliers intégrés
const TOOL_SUGGESTIONS = [
  { label: 'Nuancier & WCAG', kind: 'view', target: 'view-colors', keywords: ['color', 'couleur', 'hex', 'rgb', 'hsl', 'wcag', 'contraste', 'palette', 'accent', 'theme', 'sombre', 'dark'] },
  { label: 'Atelier Box Model', kind: 'lab', target: 'lab-box', keywords: ['padding', 'margin', 'border', 'box-sizing', 'boite', 'marge'] },
  { label: 'Atelier Flexbox', kind: 'lab', target: 'lab-flex', keywords: ['flex', 'flexbox', 'centrer', 'justify', 'align'] },
  { label: 'Atelier CSS Grid', kind: 'lab', target: 'lab-grid', keywords: ['grid', 'grille', 'subgrid', 'minmax', 'template-columns', 'template-areas'] },
  { label: 'Atelier Ombres', kind: 'lab', target: 'lab-shadow', keywords: ['shadow', 'ombre', 'box-shadow'] },
  { label: 'Atelier Clamp()', kind: 'lab', target: 'lab-clamp', keywords: ['clamp', 'fluide', 'typographie', 'responsive'] },
  { label: 'Atelier Verre dépoli', kind: 'lab', target: 'lab-glass', keywords: ['backdrop', 'glass', 'flou', 'blur', 'depoli'] },
  { label: 'Testeur Regex', kind: 'tool', target: 'tool-regex', keywords: ['regex', 'regexp', 'pattern', 'expression reguliere'] },
  { label: 'Base64 / URL / JWT', kind: 'tool', target: 'tool-codec', keywords: ['base64', 'jwt', 'urlsearchparams', 'encode', 'decode'] },
  { label: 'Générateur Clés', kind: 'tool', target: 'tool-keygen', keywords: ['secrets', 'sha256', 'sha-256', 'uuid', 'crypto', 'hash', 'token', 'password'] },
  { label: 'Formateur JSON', kind: 'view', target: 'view-manage', langs: ['json'], keywords: ['json', 'schema', 'patch'] },
];

function loadRecentIds() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((x) => typeof x === 'string').slice(0, 8) : [];
  } catch {
    return [];
  }
}

// Surligne les termes recherchés dans un texte sans utiliser innerHTML (anti-XSS)
function buildHighlightedText(text, terms) {
  const frag = document.createDocumentFragment();
  const str = String(text || '');
  if (!terms.length) {
    frag.appendChild(document.createTextNode(str));
    return frag;
  }

  const escaped = terms
    .filter((t) => t.length >= 2)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!escaped.length) {
    frag.appendChild(document.createTextNode(str));
    return frag;
  }

  const re = new RegExp(`(${escaped.join('|')})`, 'gi');
  let lastIdx = 0;
  let match;
  while ((match = re.exec(str)) !== null) {
    if (match.index > lastIdx) {
      frag.appendChild(document.createTextNode(str.slice(lastIdx, match.index)));
    }
    const mark = document.createElement('mark');
    mark.className = 'hl';
    mark.textContent = match[0];
    frag.appendChild(mark);
    lastIdx = re.lastIndex;
  }
  if (lastIdx < str.length) {
    frag.appendChild(document.createTextNode(str.slice(lastIdx)));
  }
  return frag;
}

// Pré-calcule les chaînes normalisées une seule fois à la réception de /api/index
function prepareIndexItem(raw) {
  const intentsArr = Array.isArray(raw.intents) ? raw.intents : [];
  const titleNorm = normalizeText(raw.title);
  const intentsNorm = intentsArr.map(normalizeText);
  const intentsJoined = intentsNorm.join(' ');
  const summaryNorm = normalizeText(raw.summary);
  return {
    ...raw,
    _titleNorm: titleNorm,
    _intentsNorm: intentsNorm,
    _intentsJoined: intentsJoined,
    _summaryNorm: summaryNorm,
    _searchHay: `${titleNorm} ${intentsJoined} ${raw.lang || ''}`,
    _targetWords: tokenize(`${raw.title} ${intentsJoined}`),
  };
}

// Score de pertinence : correspondance exacte > intentions > titre > résumé > Levenshtein
function scoreCard(card, rawQuery, queryTokens) {
  if (!rawQuery) return 1;

  let score = 0;
  if (card._intentsNorm.some((intent) => intent === rawQuery)) score += 16;
  else if (card._intentsJoined.includes(rawQuery)) score += 10;

  if (card._titleNorm.includes(rawQuery)) score += 9;
  if (card._summaryNorm.includes(rawQuery)) score += 4;

  for (const token of queryTokens) {
    if (card._intentsJoined.includes(token)) {
      score += 5;
    } else if (card._titleNorm.includes(token)) {
      score += 4;
    } else if (card._summaryNorm.includes(token)) {
      score += 2;
    } else if (token.length >= 4) {
      const maxDist = token.length >= 7 ? 2 : 1;
      const hasFuzzy = card._targetWords.some(
        (w) => Math.abs(w.length - token.length) <= maxDist && levenshtein(token, w) <= maxDist
      );
      if (hasFuzzy) score += 3;
    }
  }
  return score;
}

function adaptPreviewForDark(html) {
  const paletteMap = {
    '#F7F4EF': '#141618',
    '#FCFBF9': '#202429',
    '#FDFBF7': '#202429',
    '#EFEAE1': '#1B1E22',
    '#DDD6C9': '#313740',
    '#D8D1C5': '#313740',
    '#D1C9BC': '#313740',
    '#4D4A45': '#9BA1AA',
    '#5F5B54': '#9BA1AA',
    '#5C564E': '#9BA1AA',
  };

  return String(html || '')
    .replace(/(background(?:-color)?\s*:\s*|fill\s*=\s*['"]?)#22211F\b/gi, '$1#2B3038')
    .replace(/#22211F\b/gi, '#E8E4DC')
    .replace(/#(?:F7F4EF|FCFBF9|FDFBF7|EFEAE1|DDD6C9|D8D1C5|D1C9BC|4D4A45|5F5B54|5C564E)\b/gi, (hex) => {
      return paletteMap[hex.toUpperCase()] || hex;
    });
}

function buildSandboxDocument(previewHtml) {
  const isDark = document.documentElement.dataset.theme === 'dark';
  const defaultBg = isDark ? '#141618' : '#F7F4EF';
  const defaultText = isDark ? '#E8E4DC' : '#22211F';
  const renderedHtml = isDark ? adaptPreviewForDark(previewHtml) : previewHtml;

  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8">
<style>
  @layer base {
    body {
      margin: 16px;
      font-family: system-ui, -apple-system, sans-serif;
      color: ${defaultText};
      background: ${defaultBg};
    }
  }
</style>
</head>
<body>${renderedHtml}</body>
</html>`;
}

function getRelatedTools(fiche) {
  const hay = normalizeText(`${fiche.title} ${(fiche.intents || []).join(' ')} ${fiche.summary} ${fiche.code}`);
  return TOOL_SUGGESTIONS
    .filter((tool) => {
      if (tool.langs?.includes(fiche.lang)) return true;
      return tool.keywords.some((kw) => hay.includes(kw));
    })
    .slice(0, 2);
}

function getRelatedCards(fiche) {
  const sourceWords = new Set(tokenize(`${fiche.title} ${(fiche.intents || []).join(' ')}`));
  const cssHasClassSelector = fiche.lang === 'css' && /\.[a-z_-][a-z0-9_-]*/i.test(fiche.code || '');

  return appState.index
    .filter((c) => c.id !== fiche.id)
    .map((candidate) => {
      let score = 0;
      for (const word of candidate._targetWords || []) {
        if (sourceWords.has(word)) score += 3;
      }
      if (candidate.lang === fiche.lang && score > 0) score += 1;

      if (cssHasClassSelector && candidate.lang === 'html') {
        if (candidate._searchHay?.includes('semantique') || candidate._searchHay?.includes('class')) {
          score += 2;
        }
      }
      return { card: candidate, score };
    })
    .filter((entry) => entry.score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map((entry) => entry.card);
}

export function initCards({ onDataChanged, onOpenTarget } = {}) {
  viewState.recentIds = loadRecentIds();

  // Sélecteurs de la vue Fiches
  const searchInput = document.getElementById('search-input');
  const clearBtn = document.getElementById('search-clear');
  const langChips = document.querySelectorAll('.chip[data-lang]');
  const favFilterBtn = document.getElementById('filter-fav');
  const notedFilterBtn = document.getElementById('filter-noted');
  const previewFilterBtn = document.getElementById('filter-preview');
  const sortSelect = document.getElementById('cards-sort');
  const mobileColsBtn = document.getElementById('mobile-cols-btn');
  const grid = document.getElementById('cards-grid');
  const emptyMsg = document.getElementById('cards-empty');
  const countEl = document.getElementById('results-count');
  const loadMoreWrap = document.getElementById('load-more-wrap');
  const loadMoreBtn = document.getElementById('load-more-btn');
  const recentSection = document.getElementById('recent-section');
  const recentList = document.getElementById('recent-list');

  // Sélecteurs de la modale de détail
  const modal = document.getElementById('card-modal');
  const modalLang = document.getElementById('modal-lang');
  const modalTitle = document.getElementById('modal-title');
  const modalFav = document.getElementById('modal-fav');
  const modalEditToggle = document.getElementById('modal-edit-toggle');
  const modalDelete = document.getElementById('modal-delete');
  const modalClose = document.getElementById('modal-close');
  const modalReadView = document.getElementById('modal-read-view');
  const modalSummary = document.getElementById('modal-summary');
  const modalIntents = document.getElementById('modal-intents');
  const modalCodePre = document.getElementById('modal-code-pre');
  const modalCode = document.getElementById('modal-code');
  const modalCopy = document.getElementById('modal-copy');
  const sandboxToggle = document.getElementById('modal-sandbox-toggle');
  const sandboxWrap = document.getElementById('modal-sandbox-wrap');
  const sandboxInput = document.getElementById('modal-sandbox-input');
  const sandboxReset = document.getElementById('modal-sandbox-reset');
  const previewWrap = document.getElementById('modal-preview-wrap');
  const previewFrame = document.getElementById('modal-preview');
  const noteInput = document.getElementById('modal-note-input');
  const noteStatus = document.getElementById('modal-note-status');
  const relatedWrap = document.getElementById('modal-related-wrap');
  const relatedList = document.getElementById('modal-related-list');

  // Sélecteurs du formulaire d'édition dans la modale
  const editForm = document.getElementById('modal-edit-form');
  const editLang = document.getElementById('edit-lang');
  const editTitle = document.getElementById('edit-title');
  const editIntents = document.getElementById('edit-intents');
  const editSummary = document.getElementById('edit-summary');
  const editCode = document.getElementById('edit-code');
  const editPreview = document.getElementById('edit-preview');
  const editCancel = document.getElementById('edit-cancel');

  function renderRecentBar() {
    if (!recentSection || !recentList) return;
    const byId = new Map(appState.index.map((c) => [c.id, c]));
    const items = viewState.recentIds.map((id) => byId.get(id)).filter(Boolean);

    if (!items.length) {
      recentSection.hidden = true;
      return;
    }

    recentSection.hidden = false;
    recentList.replaceChildren();
    items.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'recent-pill';
      btn.textContent = item.title;
      btn.addEventListener('click', () => openCardModalById(item.id));
      recentList.appendChild(btn);
    });
  }

  function saveRecentId(id) {
    viewState.recentIds = [id, ...viewState.recentIds.filter((x) => x !== id)].slice(0, 8);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(viewState.recentIds));
    } catch {
      // Ignore si localStorage est bloqué
    }
    renderRecentBar();
  }

  function applyMobileCols(cols) {
    const safeCols = cols === 1 ? 1 : 2;
    grid.classList.toggle('cols-mobile-2', safeCols === 2);
    grid.classList.toggle('cols-mobile-1', safeCols === 1);
    if (mobileColsBtn) {
      mobileColsBtn.textContent = safeCols === 2 ? '2 col.' : '1 col.';
    }
  }

  function renderCards(resetLimit = false) {
    if (resetLimit) viewState.displayLimit = PAGE_SIZE;

    const rawQuery = normalizeText(viewState.query);
    const queryTokens = tokenize(viewState.query);
    const favSet = new Set(appState.userData.favorites || []);
    const notesObj = appState.userData.notes || {};

    // Filtre par recherche + toggles avant comptage par langage
    const baseScored = appState.index
      .filter((card) => {
        if (viewState.onlyFav && !favSet.has(card.id)) return false;
        if (viewState.onlyNoted && !notesObj[card.id]) return false;
        if (viewState.onlyPreview && !card.hasPreview) return false;
        return true;
      })
      .map((card) => ({ card, score: scoreCard(card, rawQuery, queryTokens) }))
      .filter((entry) => entry.score > 0);

    // Compteurs dynamiques par langage
    const counts = { all: baseScored.length, html: 0, css: 0, js: 0, python: 0, json: 0 };
    baseScored.forEach(({ card }) => {
      if (Object.prototype.hasOwnProperty.call(counts, card.lang)) {
        counts[card.lang] += 1;
      }
    });
    document.querySelectorAll('.chip-count[data-count]').forEach((el) => {
      const key = el.dataset.count;
      el.textContent = String(counts[key] ?? 0);
    });

    // Filtre par langage + tri choisi
    const finalEntries = baseScored.filter(
      ({ card }) => viewState.lang === 'all' || card.lang === viewState.lang
    );

    if (viewState.sort === 'title') {
      finalEntries.sort((a, b) => a.card.title.localeCompare(b.card.title, 'fr'));
    } else if (viewState.sort === 'lang') {
      finalEntries.sort((a, b) => {
        const cmp = (a.card.lang || '').localeCompare(b.card.lang || '', 'fr');
        return cmp !== 0 ? cmp : a.card.title.localeCompare(b.card.title, 'fr');
      });
    } else if (rawQuery) {
      finalEntries.sort((a, b) => b.score - a.score);
    }

    viewState.filtered = finalEntries.map((e) => e.card);

    const total = viewState.filtered.length;
    const visible = viewState.filtered.slice(0, viewState.displayLimit);

    countEl.textContent = `${total} ${total > 1 ? 'fiches' : 'fiche'}`;
    emptyMsg.hidden = total > 0;
    loadMoreWrap.hidden = viewState.displayLimit >= total;

    const frag = document.createDocumentFragment();
    visible.forEach((card) => {
      const article = document.createElement('article');
      article.className = 'card-item';
      article.tabIndex = 0;

      const top = document.createElement('div');
      top.className = 'card-top';

      const badges = document.createElement('div');
      badges.className = 'card-badges';

      const langBadge = document.createElement('span');
      langBadge.className = 'lang-badge';
      langBadge.textContent = (card.lang || 'code').toUpperCase();
      badges.appendChild(langBadge);

      if (card.hasPreview) {
        const pv = document.createElement('span');
        pv.className = 'card-mini-flag';
        pv.textContent = 'Aperçu';
        badges.appendChild(pv);
      }
      if (notesObj[card.id]) {
        const nt = document.createElement('span');
        nt.className = 'card-mini-flag';
        nt.textContent = 'Note';
        badges.appendChild(nt);
      }

      top.appendChild(badges);

      if (favSet.has(card.id)) {
        const star = document.createElement('span');
        star.className = 'card-fav-indicator';
        star.textContent = '★';
        star.title = 'Favori';
        top.appendChild(star);
      }

      const title = document.createElement('h3');
      title.className = 'card-title';
      title.appendChild(buildHighlightedText(card.title || 'Sans titre', queryTokens));

      const summary = document.createElement('p');
      summary.className = 'card-summary';
      summary.textContent = card.summary || '';

      const intentsWrap = document.createElement('div');
      intentsWrap.className = 'card-intents';
      (card.intents || []).slice(0, 3).forEach((intent) => {
        const tag = document.createElement('span');
        tag.className = 'intent-tag';
        tag.textContent = intent;
        intentsWrap.appendChild(tag);
      });

      article.append(top, title, summary, intentsWrap);

      const open = () => openCardModalById(card.id);
      article.addEventListener('click', open);
      article.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      });

      frag.appendChild(article);
    });

    grid.replaceChildren(frag);
  }

  function setModalEditMode(editing) {
    viewState.isEditing = editing;
    modalReadView.hidden = editing;
    editForm.hidden = !editing;
    modalEditToggle.textContent = editing ? 'Voir la fiche' : 'Modifier';

    if (editing && viewState.activeFiche) {
      const f = viewState.activeFiche;
      editLang.value = f.lang || 'html';
      editTitle.value = f.title || '';
      editIntents.value = (f.intents || []).join(', ');
      editSummary.value = f.summary || '';
      editCode.value = f.code || '';
      editPreview.value = f.previewHtml || '';
    }
  }

  function renderModalContent(fiche) {
    viewState.activeFiche = fiche;
    setModalEditMode(false);

    modalLang.textContent = (fiche.lang || 'code').toUpperCase();
    modalTitle.textContent = fiche.title || '';
    modalSummary.textContent = fiche.summary || '';

    const isFav = (appState.userData.favorites || []).includes(fiche.id);
    modalFav.textContent = isFav ? '★ Favori' : '☆ Favori';

    // Intents cliquables pour rebondir sur une recherche associée
    modalIntents.replaceChildren();
    (fiche.intents || []).forEach((intent) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'intent-tag';
      btn.textContent = intent;
      btn.addEventListener('click', () => {
        modal.close();
        searchInput.value = intent;
        viewState.query = intent;
        clearBtn.hidden = false;
        renderCards(true);
      });
      modalIntents.appendChild(btn);
    });

    // Code avec coloration syntaxique sobre (DOM natif)
    modalCode.replaceChildren(buildHighlightedCode(fiche.code || '', fiche.lang));
    modalCodePre.hidden = false;
    sandboxWrap.hidden = true;
    sandboxToggle.textContent = 'Tester en live';

    // Aperçu iframe unique sandbox="" + bac à sable live HTML/CSS
    const rawPreview = String(fiche.previewHtml || '').trim();
    if (rawPreview) {
      previewWrap.hidden = false;
      sandboxToggle.hidden = false;
      sandboxInput.value = rawPreview;
      previewFrame.removeAttribute('srcdoc');
      requestAnimationFrame(() => {
        previewFrame.srcdoc = buildSandboxDocument(rawPreview);
      });
    } else {
      previewWrap.hidden = true;
      sandboxToggle.hidden = true;
      previewFrame.removeAttribute('srcdoc');
      sandboxInput.value = '';
    }

    // Notes perso synchronisées
    noteInput.value = (appState.userData.notes || {})[fiche.id] || '';
    noteStatus.textContent = '';

    // Liens associés (outils intégrés + fiches complémentaires)
    if (relatedWrap && relatedList) {
      relatedList.replaceChildren();
      const tools = getRelatedTools(fiche);
      const relatedCards = getRelatedCards(fiche);

      tools.forEach((tool) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'related-pill related-pill-tool';
        btn.textContent = `↗ ${tool.label}`;
        btn.addEventListener('click', () => {
          modal.close();
          onOpenTarget?.(tool);
        });
        relatedList.appendChild(btn);
      });

      relatedCards.forEach((rel) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'related-pill';

        const badge = document.createElement('span');
        badge.className = 'related-pill-lang';
        badge.textContent = (rel.lang || 'code').toUpperCase();

        btn.append(badge, document.createTextNode(rel.title));
        btn.addEventListener('click', () => openCardModalById(rel.id));
        relatedList.appendChild(btn);
      });

      relatedWrap.hidden = tools.length === 0 && relatedCards.length === 0;
    }
  }

  // Chargement complet d'une fiche UNIQUEMENT au clic (+ cache Map + lien direct #fiche=id)
  async function openCardModalById(id) {
    if (!id) return;
    let fiche = appState.ficheCache.get(id);
    if (!fiche) {
      try {
        fiche = await apiGet(`/api/fiche?id=${encodeURIComponent(id)}`);
        appState.ficheCache.set(id, fiche);
      } catch (err) {
        showToast(err.message);
        return;
      }
    }

    saveRecentId(fiche.id);
    const targetHash = `#fiche=${encodeURIComponent(fiche.id)}`;
    if (window.location.hash !== targetHash) {
      history.replaceState(null, '', targetHash);
    }
    if (!modal.open) modal.showModal();
    renderModalContent(fiche);
  }

  function openFromHash() {
    const hash = window.location.hash || '';
    if (!hash.startsWith('#fiche=')) return;
    const fid = decodeURIComponent(hash.slice('#fiche='.length)).trim();
    if (!fid) return;
    if (modal.open && viewState.activeFiche?.id === fid) return;
    openCardModalById(fid);
  }

  async function loadIndex(clearCache = false) {
    if (clearCache) appState.ficheCache.clear();
    try {
      const rawIndex = await apiGet('/api/index');
      appState.index = (Array.isArray(rawIndex) ? rawIndex : []).map(prepareIndexItem);
      renderRecentBar();
      renderCards(true);
    } catch (err) {
      showToast(`Erreur chargement index : ${err.message}`);
    }
  }

  // --- Événements recherche, filtres et tri ---
  searchInput?.addEventListener('input', () => {
    const val = searchInput.value;
    clearBtn.hidden = !val;
    clearTimeout(viewState.searchTimer);
    viewState.searchTimer = setTimeout(() => {
      viewState.query = val;
      renderCards(true);
    }, 120);
  });

  clearBtn?.addEventListener('click', () => {
    clearTimeout(viewState.searchTimer);
    searchInput.value = '';
    viewState.query = '';
    clearBtn.hidden = true;
    searchInput.focus();
    renderCards(true);
  });

  langChips.forEach((chip) => {
    chip.addEventListener('click', () => {
      langChips.forEach((c) => c.classList.toggle('is-active', c === chip));
      viewState.lang = chip.dataset.lang;
      renderCards(true);
    });
  });

  sortSelect?.addEventListener('change', () => {
    viewState.sort = sortSelect.value || 'relevance';
    renderCards(true);
  });

  function bindToggleChip(btn, prop) {
    btn?.addEventListener('click', () => {
      viewState[prop] = !viewState[prop];
      btn.classList.toggle('is-active', viewState[prop]);
      btn.setAttribute('aria-pressed', String(viewState[prop]));
      renderCards(true);
    });
  }

  bindToggleChip(favFilterBtn, 'onlyFav');
  bindToggleChip(notedFilterBtn, 'onlyNoted');
  bindToggleChip(previewFilterBtn, 'onlyPreview');

  loadMoreBtn?.addEventListener('click', () => {
    viewState.displayLimit += PAGE_SIZE;
    renderCards(false);
  });

  mobileColsBtn?.addEventListener('click', async () => {
    const next = appState.userData.mobileCols === 1 ? 2 : 1;
    applyMobileCols(next);
    await saveUserData({ mobileCols: next });
  });

  // --- Événements de la modale ---
  modalClose?.addEventListener('click', () => modal.close());
  modal?.addEventListener('close', () => {
    previewFrame.removeAttribute('srcdoc');
    if (window.location.hash.startsWith('#fiche=')) {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  });
  modal?.addEventListener('click', (e) => {
    if (e.target === modal) modal.close();
  });

  modalCopy?.addEventListener('click', () => {
    if (!viewState.activeFiche) return;
    const text = sandboxWrap.hidden ? (viewState.activeFiche.code || '') : sandboxInput.value;
    copyText(text, 'Code copié');
  });

  // Favori avec Undo / Redo
  modalFav?.addEventListener('click', async () => {
    const fiche = viewState.activeFiche;
    if (!fiche) return;

    const prevFavs = [...(appState.userData.favorites || [])];
    const set = new Set(prevFavs);
    const adding = !set.has(fiche.id);
    if (adding) set.add(fiche.id);
    else set.delete(fiche.id);
    const nextFavs = [...set];

    const applyFavs = async (list) => {
      const ok = await saveUserData({ favorites: list });
      if (ok) {
        if (viewState.activeFiche?.id === fiche.id) {
          modalFav.textContent = list.includes(fiche.id) ? '★ Favori' : '☆ Favori';
        }
        renderCards(false);
      }
      return ok;
    };

    if (await applyFavs(nextFavs)) {
      pushHistory(
        adding ? `Favori ajouté (${fiche.title})` : `Favori retiré (${fiche.title})`,
        () => applyFavs(prevFavs),
        () => applyFavs(nextFavs)
      );
    }
  });

  // Bac à sable HTML/CSS live
  sandboxToggle?.addEventListener('click', () => {
    const opening = sandboxWrap.hidden;
    sandboxWrap.hidden = !opening;
    modalCodePre.hidden = opening;
    sandboxToggle.textContent = opening ? 'Fermer le bac à sable' : 'Tester en live';
    if (opening) sandboxInput.focus();
  });

  sandboxInput?.addEventListener('input', () => {
    previewFrame.srcdoc = buildSandboxDocument(sandboxInput.value);
  });

  sandboxReset?.addEventListener('click', () => {
    if (!viewState.activeFiche) return;
    const original = viewState.activeFiche.previewHtml || '';
    sandboxInput.value = original;
    previewFrame.srcdoc = buildSandboxDocument(original);
    showToast('Aperçu réinitialisé');
  });

  // Notes perso auto-enregistrées (debounce 600 ms)
  noteInput?.addEventListener('input', () => {
    const fiche = viewState.activeFiche;
    if (!fiche) return;
    noteStatus.textContent = 'Enregistrement...';
    clearTimeout(viewState.noteTimer);
    viewState.noteTimer = setTimeout(async () => {
      const notes = { ...(appState.userData.notes || {}) };
      const val = noteInput.value.trim();
      if (val) notes[fiche.id] = noteInput.value;
      else delete notes[fiche.id];
      const ok = await saveUserData({ notes });
      noteStatus.textContent = ok ? 'Enregistré' : 'Erreur';
      if (ok) renderCards(false);
    }, 600);
  });

  // Édition & suppression de fiche
  modalEditToggle?.addEventListener('click', () => {
    setModalEditMode(!viewState.isEditing);
  });

  editCancel?.addEventListener('click', () => setModalEditMode(false));

  editForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fiche = viewState.activeFiche;
    if (!fiche) return;

    try {
      const res = await apiPost('/api/fiche/update', {
        id: fiche.id,
        lang: editLang.value,
        title: editTitle.value,
        intents: editIntents.value,
        summary: editSummary.value,
        code: editCode.value,
        previewHtml: editPreview.value,
      });
      appState.ficheCache.set(fiche.id, res.fiche);
      await loadIndex(false);
      renderModalContent(res.fiche);
      onDataChanged?.();
      showToast('Fiche mise à jour');
    } catch (err) {
      showToast(err.message);
    }
  });

  modalDelete?.addEventListener('click', async () => {
    const fiche = viewState.activeFiche;
    if (!fiche) return;
    if (!confirm(`Supprimer définitivement la fiche « ${fiche.title} » ?`)) return;

    try {
      await apiPost('/api/fiche/delete', { id: fiche.id });
      appState.ficheCache.delete(fiche.id);
      modal.close();
      await loadIndex(false);
      onDataChanged?.();
      showToast('Fiche supprimée');
    } catch (err) {
      showToast(err.message);
    }
  });

  return {
    loadIndex,
    openCardModalById,
    openFromHash,
    renderCards,
    applyMobileCols,
    focusSearch() {
      searchInput?.focus();
      searchInput?.select();
    },
    clearSearchIfFocused() {
      if (document.activeElement === searchInput && searchInput.value) {
        clearTimeout(viewState.searchTimer);
        searchInput.value = '';
        viewState.query = '';
        clearBtn.hidden = true;
        renderCards(true);
        searchInput.blur();
        return true;
      }
      return false;
    },
  };
}