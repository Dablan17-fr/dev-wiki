import { copyText } from './api.js';

export function initLabs() {
  const subTabs = document.querySelectorAll('#view-labs .sub-tab[data-lab]');
  const panels = document.querySelectorAll('#view-labs .lab-panel');

  function openLab(labId) {
    subTabs.forEach((t) => t.classList.toggle('is-active', t.dataset.lab === labId));
    panels.forEach((p) => {
      const active = p.id === labId;
      p.classList.toggle('is-active', active);
      p.hidden = !active;
    });
  }

  subTabs.forEach((tab) => {
    tab.addEventListener('click', () => openLab(tab.dataset.lab));
  });

  // Boutons Copier CSS communs aux 6 ateliers
  document.querySelectorAll('#view-labs .copy-target').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.dataset.copy);
      if (target) copyText(target.textContent, 'CSS copié');
    });
  });

  // --- Atelier 1 : Box Model ---
  const boxMargin = document.getElementById('box-margin');
  const boxBorder = document.getElementById('box-border');
  const boxPadding = document.getElementById('box-padding');
  const boxWidth = document.getElementById('box-width');
  const boxSizing = document.getElementById('box-sizing');

  function updateBoxModel() {
    const m = Number(boxMargin.value);
    const b = Number(boxBorder.value);
    const p = Number(boxPadding.value);
    const w = Number(boxWidth.value);
    const sizing = boxSizing.value;

    document.getElementById('val-margin').textContent = `${m}px`;
    document.getElementById('val-border').textContent = `${b}px`;
    document.getElementById('val-padding').textContent = `${p}px`;
    document.getElementById('val-width').textContent = `${w}px`;

    const marginZone = document.getElementById('box-margin-zone');
    const demo = document.getElementById('box-demo');
    marginZone.style.padding = `${m}px`;
    demo.style.boxSizing = sizing;
    demo.style.width = `${w}px`;
    demo.style.padding = `${p}px`;
    demo.style.borderWidth = `${b}px`;

    const renderedBoxWidth = sizing === 'border-box' ? w : w + p * 2 + b * 2;
    const totalWithMargin = renderedBoxWidth + m * 2;
    document.getElementById('box-metrics').textContent =
      `Boîte visible : ${renderedBoxWidth}px | Emprise totale avec margin : ${totalWithMargin}px`;

    document.getElementById('box-code').textContent = [
      '.box {',
      `  box-sizing: ${sizing};`,
      `  width: ${w}px;`,
      `  padding: ${p}px;`,
      `  border: ${b}px solid currentColor;`,
      `  margin: ${m}px;`,
      '}',
    ].join('\n');
  }

  [boxMargin, boxBorder, boxPadding, boxWidth, boxSizing].forEach((el) => {
    el?.addEventListener('input', updateBoxModel);
  });
  updateBoxModel();

  // --- Atelier 2 : Flexbox ---
  const flexDir = document.getElementById('flex-direction');
  const flexJustify = document.getElementById('flex-justify');
  const flexAlign = document.getElementById('flex-align');
  const flexWrap = document.getElementById('flex-wrap');
  const flexGap = document.getElementById('flex-gap');

  function updateFlexbox() {
    const dir = flexDir.value;
    const justify = flexJustify.value;
    const align = flexAlign.value;
    const wrap = flexWrap.value;
    const gap = Number(flexGap.value);

    document.getElementById('val-flex-gap').textContent = `${gap}px`;

    const demo = document.getElementById('flex-demo');
    demo.style.flexDirection = dir;
    demo.style.justifyContent = justify;
    demo.style.alignItems = align;
    demo.style.flexWrap = wrap;
    demo.style.gap = `${gap}px`;

    document.getElementById('flex-code').textContent = [
      '.flex-container {',
      '  display: flex;',
      `  flex-direction: ${dir};`,
      `  justify-content: ${justify};`,
      `  align-items: ${align};`,
      `  flex-wrap: ${wrap};`,
      `  gap: ${gap}px;`,
      '}',
    ].join('\n');
  }

  [flexDir, flexJustify, flexAlign, flexWrap, flexGap].forEach((el) => {
    el?.addEventListener('input', updateFlexbox);
  });
  updateFlexbox();

  // --- Atelier 3 : CSS Grid ---
  const gridCols = document.getElementById('grid-cols');
  const gridGap = document.getElementById('grid-gap');
  const gridJustify = document.getElementById('grid-justify');
  const gridAlign = document.getElementById('grid-align');

  function updateGrid() {
    const cols = Number(gridCols.value);
    const gap = Number(gridGap.value);
    const justify = gridJustify.value;
    const align = gridAlign.value;

    document.getElementById('val-grid-cols').textContent = String(cols);
    document.getElementById('val-grid-gap').textContent = `${gap}px`;

    const demo = document.getElementById('grid-demo');
    demo.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
    demo.style.gap = `${gap}px`;
    demo.style.justifyItems = justify;
    demo.style.alignItems = align;

    document.getElementById('grid-code').textContent = [
      '.grid-container {',
      '  display: grid;',
      `  grid-template-columns: repeat(${cols}, 1fr);`,
      `  gap: ${gap}px;`,
      `  justify-items: ${justify};`,
      `  align-items: ${align};`,
      '}',
    ].join('\n');
  }

  [gridCols, gridGap, gridJustify, gridAlign].forEach((el) => {
    el?.addEventListener('input', updateGrid);
  });
  updateGrid();

  // --- Atelier 4 : Ombres (box-shadow) ---
  const shX = document.getElementById('sh-x');
  const shY = document.getElementById('sh-y');
  const shBlur = document.getElementById('sh-blur');
  const shSpread = document.getElementById('sh-spread');
  const shAlpha = document.getElementById('sh-alpha');
  const shInset = document.getElementById('sh-inset');

  function updateShadow() {
    const x = Number(shX.value);
    const y = Number(shY.value);
    const blur = Number(shBlur.value);
    const spread = Number(shSpread.value);
    const alphaPct = Number(shAlpha.value);
    const alpha = (alphaPct / 100).toFixed(2);
    const insetStr = shInset.checked ? 'inset ' : '';

    document.getElementById('val-sh-x').textContent = `${x}px`;
    document.getElementById('val-sh-y').textContent = `${y}px`;
    document.getElementById('val-sh-blur').textContent = `${blur}px`;
    document.getElementById('val-sh-spread').textContent = `${spread}px`;
    document.getElementById('val-sh-alpha').textContent = `${alphaPct}%`;

    const value = `${insetStr}${x}px ${y}px ${blur}px ${spread}px rgba(0, 0, 0, ${alpha})`;
    document.getElementById('shadow-demo').style.boxShadow = value;
    document.getElementById('shadow-code').textContent = [
      '.card {',
      `  box-shadow: ${value};`,
      '}',
    ].join('\n');
  }

  [shX, shY, shBlur, shSpread, shAlpha, shInset].forEach((el) => {
    el?.addEventListener('input', updateShadow);
  });
  updateShadow();

  // --- Atelier 5 : Tailles fluides clamp() ---
  const clMin = document.getElementById('cl-min');
  const clMax = document.getElementById('cl-max');
  const clVwMin = document.getElementById('cl-vwmin');
  const clVwMax = document.getElementById('cl-vwmax');
  const clSim = document.getElementById('cl-sim');

  function updateClamp() {
    let minPx = Number(clMin.value);
    let maxPx = Number(clMax.value);
    if (maxPx < minPx) maxPx = minPx;

    let vwMin = Number(clVwMin.value);
    let vwMax = Number(clVwMax.value);
    if (vwMax <= vwMin) vwMax = vwMin + 100;

    const simVw = Number(clSim.value);

    document.getElementById('val-cl-min').textContent = `${minPx}px`;
    document.getElementById('val-cl-max').textContent = `${maxPx}px`;
    document.getElementById('val-cl-vwmin').textContent = `${vwMin}px`;
    document.getElementById('val-cl-vwmax').textContent = `${vwMax}px`;
    document.getElementById('val-cl-sim').textContent = `${simVw}px`;

    // Calcul de la droite linéaire en rem + vw (base 16px = 1rem)
    const slope = (maxPx - minPx) / (vwMax - vwMin);
    const interceptPx = minPx - slope * vwMin;
    const minRem = (minPx / 16).toFixed(3).replace(/\.?0+$/, '');
    const maxRem = (maxPx / 16).toFixed(3).replace(/\.?0+$/, '');
    const interceptRem = (interceptPx / 16).toFixed(3);
    const slopeVw = (slope * 100).toFixed(3);

    const sign = Number(interceptRem) >= 0 ? '+' : '-';
    const absIntercept = Math.abs(Number(interceptRem)).toFixed(3).replace(/\.?0+$/, '');
    const preferred = `${slopeVw}vw ${sign} ${absIntercept}rem`;
    const clampExpr = `clamp(${minRem}rem, ${preferred}, ${maxRem}rem)`;

    // Taille calculée à la largeur simulée
    const computedPx = Math.max(minPx, Math.min(maxPx, slope * simVw + interceptPx));
    document.getElementById('clamp-demo').style.fontSize = `${computedPx.toFixed(1)}px`;
    document.getElementById('clamp-metrics').textContent =
      `À ${simVw}px d'écran → taille rendue : ${computedPx.toFixed(1)}px (${(computedPx / 16).toFixed(2)}rem)`;

    document.getElementById('clamp-code').textContent = [
      '.fluid-title {',
      `  font-size: ${clampExpr};`,
      '}',
    ].join('\n');
  }

  [clMin, clMax, clVwMin, clVwMax, clSim].forEach((el) => {
    el?.addEventListener('input', updateClamp);
  });
  updateClamp();

  // --- Atelier 6 : Verre dépoli (Glassmorphism / backdrop-filter) ---
  const glBlur = document.getElementById('gl-blur');
  const glAlpha = document.getElementById('gl-alpha');
  const glBorder = document.getElementById('gl-border');
  const glSat = document.getElementById('gl-sat');
  const glRadius = document.getElementById('gl-radius');

  function updateGlass() {
    const blur = Number(glBlur.value);
    const alphaPct = Number(glAlpha.value);
    const borderPct = Number(glBorder.value);
    const sat = Number(glSat.value);
    const radius = Number(glRadius.value);

    const bgAlpha = (alphaPct / 100).toFixed(2);
    const borderAlpha = (borderPct / 100).toFixed(2);

    document.getElementById('val-gl-blur').textContent = `${blur}px`;
    document.getElementById('val-gl-alpha').textContent = `${alphaPct}%`;
    document.getElementById('val-gl-border').textContent = `${borderPct}%`;
    document.getElementById('val-gl-sat').textContent = `${sat}%`;
    document.getElementById('val-gl-radius').textContent = `${radius}px`;

    const demo = document.getElementById('glass-demo');
    const filterVal = `blur(${blur}px) saturate(${sat}%)`;
    demo.style.background = `rgba(32, 36, 41, ${bgAlpha})`;
    demo.style.border = `1px solid rgba(255, 255, 255, ${borderAlpha})`;
    demo.style.borderRadius = `${radius}px`;
    demo.style.backdropFilter = filterVal;
    demo.style.webkitBackdropFilter = filterVal;

    document.getElementById('glass-code').textContent = [
      '.glass-card {',
      `  background: rgba(32, 36, 41, ${bgAlpha});`,
      `  backdrop-filter: ${filterVal};`,
      `  -webkit-backdrop-filter: ${filterVal};`,
      `  border: 1px solid rgba(255, 255, 255, ${borderAlpha});`,
      `  border-radius: ${radius}px;`,
      '}',
    ].join('\n');
  }

  [glBlur, glAlpha, glBorder, glSat, glRadius].forEach((el) => {
    el?.addEventListener('input', updateGlass);
  });
  updateGlass();

  return { openLab };
}