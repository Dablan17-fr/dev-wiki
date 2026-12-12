import {
  apiGet,
  apiPost,
  appState,
  copyText,
  saveUserData,
  showToast,
} from './api.js';

export function initManage({ onCardsUpdated } = {}) {
  // Stats
  const statsBar = document.getElementById('stats-bar');

  // Scripts & Console live
  const scriptStatusEl = document.getElementById('script-status');
  const lmUrlInput = document.getElementById('script-lm-url');
  const saveLmUrlBtn = document.getElementById('btn-save-lm-url');
  const scriptCountInput = document.getElementById('script-count');
  const scriptApplyFlag = document.getElementById('script-apply-flag');
  const scriptRunBtns = document.querySelectorAll('.script-run-btn[data-script]');
  const scriptStopBtn = document.getElementById('btn-script-stop');
  const scriptClearBtn = document.getElementById('btn-script-clear');
  const scriptConsole = document.getElementById('script-console');

  // Formulaire nouvelle fiche
  const cardForm = document.getElementById('card-form');

  // Import / Export & Formateur JSON
  const importArea = document.getElementById('import-json');
  const importStatus = document.getElementById('import-status');
  const btnJsonFormat = document.getElementById('btn-json-format');
  const btnJsonMinify = document.getElementById('btn-json-minify');
  const btnJsonValidate = document.getElementById('btn-json-validate');
  const btnJsonCopy = document.getElementById('btn-json-copy');
  const btnImport = document.getElementById('btn-import');
  const btnExport = document.getElementById('btn-export');

  // Backups & Polices locales
  const btnCreateBackup = document.getElementById('btn-create-backup');
  const backupsList = document.getElementById('backups-list');
  const fontQueryInput = document.getElementById('font-query');
  const fontWeightsInput = document.getElementById('font-weights');
  const btnInstallFont = document.getElementById('btn-install-font');
  const fontStatus = document.getElementById('font-status');
  const fontsList = document.getElementById('fonts-list');

  // Synchronisation GitHub
  const gitBadge = document.getElementById('git-badge');
  const gitCommitMsg = document.getElementById('git-commit-msg');
  const btnGitStatus = document.getElementById('btn-git-status');
  const btnGitPush = document.getElementById('btn-git-push');
  const gitOutput = document.getElementById('git-output');

  let logOffset = 0;
  let pollTimer = null;
  let wasRunning = false;

  // =========================================================================
  // 1. STATISTIQUES DE LA BASE
  // =========================================================================
  async function loadStats() {
    if (!statsBar) return;
    try {
      const s = await apiGet('/api/stats');
      const byLang = s.byLang || {};
      const items = [
        { label: 'Total fiches', val: s.total ?? 0 },
        { label: 'HTML / CSS', val: `${byLang.html || 0} / ${byLang.css || 0}` },
        { label: 'JS / Py / JSON', val: `${byLang.js || 0} / ${byLang.python || 0} / ${byLang.json || 0}` },
        { label: 'Avec aperçu', val: s.withPreview ?? 0 },
        { label: 'File nuit', val: s.nuitCount ?? 0 },
        { label: 'Backups / Polices', val: `${s.backupsCount ?? 0} / ${s.fontsCount ?? 0}` },
      ];

      statsBar.replaceChildren();
      items.forEach((entry) => {
        const card = document.createElement('div');
        card.className = 'stat-card';

        const valEl = document.createElement('span');
        valEl.className = 'stat-val';
        valEl.textContent = String(entry.val);

        const lblEl = document.createElement('span');
        lblEl.className = 'stat-label';
        lblEl.textContent = entry.label;

        card.append(valEl, lblEl);
        statsBar.appendChild(card);
      });
    } catch (err) {
      showToast(`Erreur stats : ${err.message}`);
    }
  }

  // =========================================================================
  // 2. SCRIPTS PYTHON & CONSOLE EN DIRECT
  // =========================================================================
  function syncLmStudioUrlInput() {
    if (lmUrlInput && appState.userData.lmStudioUrl) {
      lmUrlInput.value = appState.userData.lmStudioUrl;
    }
  }

  function setScriptButtonsRunning(running) {
    scriptRunBtns.forEach((btn) => {
      btn.disabled = running;
    });
    if (scriptStopBtn) scriptStopBtn.disabled = !running;
  }

  function updateScriptBadge(data) {
    if (!scriptStatusEl) return;
    scriptStatusEl.classList.remove('is-running', 'is-ok', 'is-err');

    if (data.running) {
      scriptStatusEl.textContent = `En cours : ${data.scriptId} (depuis ${data.startedAt || '...'})`;
      scriptStatusEl.classList.add('is-running');
    } else if (data.scriptId) {
      const ok = data.returnCode === 0;
      scriptStatusEl.textContent = ok
        ? `Terminé : ${data.scriptId} (${data.finishedAt || ''})`
        : `Arrêté / Erreur (${data.returnCode}) : ${data.scriptId}`;
      scriptStatusEl.classList.add(ok ? 'is-ok' : 'is-err');
    } else {
      scriptStatusEl.textContent = 'Inactif';
    }
  }

  async function pollScriptStatus() {
    try {
      const data = await apiGet(`/api/scripts/status?since=${logOffset}`);
      updateScriptBadge(data);
      setScriptButtonsRunning(Boolean(data.running));

      if (Array.isArray(data.lines) && data.lines.length > 0) {
        if (logOffset === 0) {
          scriptConsole.textContent = data.lines.join('\n');
        } else {
          const prefix = scriptConsole.textContent ? '\n' : '';
          scriptConsole.textContent += prefix + data.lines.join('\n');
        }
        scriptConsole.scrollTop = scriptConsole.scrollHeight;
      }
      logOffset = Number(data.nextOffset) || logOffset;

      if (data.running) {
        wasRunning = true;
        clearTimeout(pollTimer);
        pollTimer = setTimeout(pollScriptStatus, 1000);
      } else {
        clearTimeout(pollTimer);
        pollTimer = null;
        if (wasRunning) {
          wasRunning = false;
          await loadStats();
          await loadBackups();
          await onCardsUpdated?.();
        }
      }
    } catch {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  saveLmUrlBtn?.addEventListener('click', async () => {
    const url = lmUrlInput.value.trim();
    if (!/^https?:\/\/.+/.test(url)) {
      showToast('URL LM Studio invalide (doit commencer par http:// ou https://)');
      return;
    }
    const ok = await saveUserData({ lmStudioUrl: url });
    if (ok) showToast('URL LM Studio sauvegardée');
  });

  scriptRunBtns.forEach((btn) => {
    btn.addEventListener('click', async () => {
      const scriptId = btn.dataset.script;
      const apply = Boolean(scriptApplyFlag?.checked);
      const count = Math.max(1, Math.min(200, Number(scriptCountInput?.value) || 10));
      const lmStudioUrl = lmUrlInput?.value.trim() || appState.userData.lmStudioUrl;

      if (apply && (scriptId === 'clean_fiches' || scriptId === 'clean_nuit' || scriptId === 'audit_nuit')) {
        const confirmed = confirm(
          `Lancer ${scriptId} en mode ÉCRITURE RÉELLE (--apply / --merge) ?`
        );
        if (!confirmed) return;
      }

      try {
        logOffset = 0;
        scriptConsole.textContent = '';
        await apiPost('/api/scripts/run', { scriptId, count, apply, lmStudioUrl });
        wasRunning = true;
        showToast(`Script ${scriptId} lancé`);
        pollScriptStatus();
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  scriptStopBtn?.addEventListener('click', async () => {
    try {
      const res = await apiPost('/api/scripts/stop', {});
      showToast(res.message || 'Arrêt demandé');
    } catch (err) {
      showToast(err.message);
    }
  });

  scriptClearBtn?.addEventListener('click', () => {
    scriptConsole.textContent = 'Console vidée.';
  });

  // =========================================================================
  // 3. NOUVELLE FICHE UNITAIRE (POST /api/cards/add)
  // =========================================================================
  cardForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      lang: document.getElementById('form-lang').value,
      title: document.getElementById('form-title').value,
      intents: document.getElementById('form-intents').value,
      summary: document.getElementById('form-summary').value,
      code: document.getElementById('form-code').value,
      previewHtml: document.getElementById('form-preview').value,
    };

    try {
      const res = await apiPost('/api/cards/add', payload);
      cardForm.reset();
      await loadStats();
      await onCardsUpdated?.();
      showToast(`Fiche enregistrée (total : ${res.total})`);
    } catch (err) {
      showToast(err.message);
    }
  });

  // =========================================================================
  // 4. FORMATEUR / VALIDATEUR JSON + IMPORT EN LOT / EXPORT
  // =========================================================================
  function parseImportJson() {
    const raw = importArea.value.trim();
    if (!raw) {
      importStatus.textContent = 'Colle d’abord du JSON dans la zone ci-dessus.';
      return null;
    }
    try {
      return JSON.parse(raw);
    } catch (err) {
      importStatus.textContent = `JSON invalide : ${err.message}`;
      return null;
    }
  }

  btnJsonFormat?.addEventListener('click', () => {
    const parsed = parseImportJson();
    if (parsed === null) return;
    importArea.value = JSON.stringify(parsed, null, 2);
    importStatus.textContent = 'JSON valide et formaté (2 espaces).';
  });

  btnJsonMinify?.addEventListener('click', () => {
    const parsed = parseImportJson();
    if (parsed === null) return;
    importArea.value = JSON.stringify(parsed);
    importStatus.textContent = 'JSON valide et minifié.';
  });

  btnJsonValidate?.addEventListener('click', () => {
    const parsed = parseImportJson();
    if (parsed === null) return;
    const countInfo = Array.isArray(parsed)
      ? `tableau de ${parsed.length} élément(s)`
      : `objet (${Object.keys(parsed).length} clé(s))`;
    importStatus.textContent = `JSON valide : ${countInfo}.`;
  });

  btnJsonCopy?.addEventListener('click', () => {
    if (!importArea.value.trim()) return;
    copyText(importArea.value, 'JSON copié');
  });

  btnImport?.addEventListener('click', async () => {
    const parsed = parseImportJson();
    if (parsed === null) return;
    const list = Array.isArray(parsed) ? parsed : [parsed];
    if (!list.length) {
      importStatus.textContent = 'Le tableau JSON est vide.';
      return;
    }

    try {
      const res = await apiPost('/api/cards/add', list);
      importArea.value = '';
      importStatus.textContent = `${res.added} fiche(s) ajoutée(s), ${res.skipped} doublon(s) ignoré(s) — total : ${res.total}.`;
      await loadStats();
      await onCardsUpdated?.();
      showToast(`${res.added} fiche(s) importée(s)`);
    } catch (err) {
      importStatus.textContent = `Erreur d'import : ${err.message}`;
    }
  });

  btnExport?.addEventListener('click', () => {
    const link = document.createElement('a');
    link.href = '/api/export';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast('Export fiches.json lancé');
  });

  // =========================================================================
  // 5. SAUVEGARDES & RESTAURATION EN 1 CLIC (data/backups/)
  // =========================================================================
  function renderBackups(list) {
    if (!backupsList) return;
    backupsList.replaceChildren();

    if (!list.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'Aucune sauvegarde manuelle dans data/backups/.';
      backupsList.appendChild(empty);
      return;
    }

    list.forEach((b) => {
      const row = document.createElement('div');
      row.className = 'simple-list-item';

      const meta = document.createElement('div');
      meta.className = 'simple-list-meta';

      const name = document.createElement('strong');
      name.textContent = b.name;

      const sub = document.createElement('span');
      sub.className = 'muted';
      sub.textContent = `${b.createdAt} · ${b.sizeKb} Ko`;

      meta.append(name, sub);

      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'btn btn-secondary btn-small';
      restoreBtn.textContent = 'Restaurer';
      restoreBtn.addEventListener('click', async () => {
        const okConfirm = confirm(
          `Restaurer « ${b.name} » ? Une sauvegarde de sécurité de la base actuelle sera créée avant remplacement.`
        );
        if (!okConfirm) return;

        restoreBtn.disabled = true;
        try {
          const res = await apiPost('/api/backups/restore', { name: b.name });
          renderBackups(res.backups || []);
          await loadStats();
          await onCardsUpdated?.();
          showToast(res.message || 'Sauvegarde restaurée');
        } catch (err) {
          showToast(err.message);
        } finally {
          restoreBtn.disabled = false;
        }
      });

      row.append(meta, restoreBtn);
      backupsList.appendChild(row);
    });
  }

  async function loadBackups() {
    try {
      const list = await apiGet('/api/backups');
      renderBackups(Array.isArray(list) ? list : []);
    } catch (err) {
      showToast(`Erreur backups : ${err.message}`);
    }
  }

  async function createBackupNow() {
    try {
      const res = await apiPost('/api/backups/create', {});
      renderBackups(res.backups || []);
      await loadStats();
      showToast(`Sauvegarde créée : ${res.backup?.name || 'OK'}`);
    } catch (err) {
      showToast(err.message);
    }
  }

  btnCreateBackup?.addEventListener('click', createBackupNow);

  // =========================================================================
  // 6. POLICES LOCALES (public/fonts/ + public/fonts.css)
  // =========================================================================
  function reloadFontsStylesheet() {
    const link = document.querySelector('link[href^="/fonts.css"]');
    if (link) {
      link.setAttribute('href', `/fonts.css?v=${Date.now()}`);
    }
  }

  function renderFonts(list) {
    if (!fontsList) return;
    fontsList.replaceChildren();

    if (!list.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'Aucune police locale installée.';
      fontsList.appendChild(empty);
      return;
    }

    list.forEach((f) => {
      const row = document.createElement('div');
      row.className = 'simple-list-item';

      const meta = document.createElement('div');
      meta.className = 'simple-list-meta';

      const name = document.createElement('strong');
      name.textContent = f.family;

      const sub = document.createElement('span');
      sub.className = 'muted';
      const weightsStr = (f.weights || []).join(', ');
      sub.textContent = `Graisses : ${weightsStr || 'défaut'} · ${f.fileCount} fichiers (${f.sizeKb} Ko)`;

      meta.append(name, sub);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-danger-outline btn-small';
      delBtn.textContent = 'Supprimer';
      delBtn.addEventListener('click', async () => {
        if (!confirm(`Supprimer la police locale « ${f.family} » ?`)) return;
        try {
          const res = await apiPost('/api/fonts/delete', { slug: f.slug });
          renderFonts(res.fonts || []);
          reloadFontsStylesheet();
          await loadStats();
          showToast(`Police « ${f.family} » supprimée`);
        } catch (err) {
          showToast(err.message);
        }
      });

      row.append(meta, delBtn);
      fontsList.appendChild(row);
    });
  }

  async function loadFonts() {
    try {
      const list = await apiGet('/api/fonts');
      renderFonts(Array.isArray(list) ? list : []);
    } catch (err) {
      showToast(`Erreur polices : ${err.message}`);
    }
  }

  btnInstallFont?.addEventListener('click', async () => {
    const query = fontQueryInput.value.trim();
    if (!query) {
      fontStatus.textContent = 'Indique un nom de police (ex. JetBrains Mono) ou une URL Google Fonts CSS2.';
      return;
    }

    btnInstallFont.disabled = true;
    fontStatus.textContent = 'Téléchargement des fichiers .woff2 en cours...';
    try {
      const res = await apiPost('/api/fonts/install', {
        query,
        weights: fontWeightsInput.value.trim() || '400,600,700',
      });
      renderFonts(res.fonts || []);
      reloadFontsStylesheet();
      await loadStats();
      fontQueryInput.value = '';
      const names = (res.installed || []).map((x) => `${x.family} (${x.sizeKb} Ko)`).join(', ');
      fontStatus.textContent = `Installé hors-ligne : ${names || 'OK'}.`;
      showToast(`Police installée : ${names || 'OK'}`);
    } catch (err) {
      fontStatus.textContent = `Erreur : ${err.message}`;
    } finally {
      btnInstallFont.disabled = false;
    }
  });

  // =========================================================================
  // 7. SYNCHRONISATION GITHUB (STATUS + COMMIT & PUSH)
  // =========================================================================
  async function loadGitStatus() {
    if (!gitOutput || !gitBadge) return;
    try {
      const res = await apiGet('/api/git/status');
      gitOutput.textContent = res.output || 'Dépôt propre.';
      gitBadge.classList.remove('is-running', 'is-ok', 'is-err');
      if (res.hasChanges) {
        gitBadge.textContent = `${res.changedCount} fichier(s) modifié(s)`;
        gitBadge.classList.add('is-running');
      } else {
        gitBadge.textContent = 'À jour';
        gitBadge.classList.add('is-ok');
      }
    } catch (err) {
      gitOutput.textContent = `Erreur : ${err.message}`;
    }
  }

  btnGitStatus?.addEventListener('click', loadGitStatus);

  btnGitPush?.addEventListener('click', async () => {
    const message = gitCommitMsg?.value.trim() || '';
    btnGitPush.disabled = true;
    gitBadge.textContent = 'Push en cours...';
    gitBadge.className = 'script-badge is-running';

    try {
      const res = await apiPost('/api/git/push', { message });
      gitOutput.textContent = res.message || 'Push réussi.';
      if (gitCommitMsg) gitCommitMsg.value = '';
      showToast('Code poussé sur GitHub');
      await loadGitStatus();
    } catch (err) {
      gitOutput.textContent = err.message;
      gitBadge.textContent = 'Erreur push';
      gitBadge.className = 'script-badge is-err';
      showToast('Échec du push GitHub');
    } finally {
      btnGitPush.disabled = false;
    }
  });

  async function loadManageData() {
    syncLmStudioUrlInput();
    await Promise.all([loadStats(), loadBackups(), loadFonts(), pollScriptStatus(), loadGitStatus()]);
  }

  return {
    loadManageData,
    loadStats,
    loadBackups,
    loadFonts,
    loadGitStatus,
    createBackupNow,
  };
}