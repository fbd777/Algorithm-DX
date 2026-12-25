const mounted = new WeakMap();

function fitResultDialog(sheet) {
  const dialog = sheet.closest('dialog');
  if (!dialog) return;
  let queued = false;
  const fit = () => {
    queued = false;
    if (!dialog.open) return;
    const border = 6, availableWidth = Math.max(1, innerWidth - 28 - border);
    const width = Math.min(814, availableWidth);
    sheet.style.boxSizing = 'border-box';
    sheet.style.width = `${width}px`;
    sheet.style.zoom = '1';
    const scale = Math.min(1, Math.max(1, innerHeight - 28 - border) / sheet.scrollHeight);
    sheet.style.zoom = String(scale);
    dialog.style.boxSizing = 'content-box';
    dialog.style.width = `${width * scale}px`;
  };
  const schedule = () => {
    if (!queued) { queued = true; requestAnimationFrame(fit); }
  };
  new MutationObserver(schedule).observe(dialog, { attributes:true, attributeFilter:['open'], childList:true, characterData:true, subtree:true });
  new ResizeObserver(schedule).observe(sheet);
  window.addEventListener('resize', schedule);
  document.fonts.ready.then(schedule);
  schedule();
}

/** Shared by ordinary practice and challenge settlement sheets. */
export function resultBackground(sheet, rank, { still = false } = {}) {
  const palette = { 'SSS+': 'SSS', SSS: 'SSS', 'SS+': 'SS', SS: 'SS',
    'S+': 'S', S: 'S', AAA: 'A', AA: 'A', A: 'A' }[rank] ?? 'B';
  sheet.dataset.bg = palette.toLowerCase();
  let frame = mounted.get(sheet);
  if (!frame) {
    frame = document.createElement('iframe');
    frame.className = 'dx-result-bg';
    frame.setAttribute('scrolling', 'no');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    sheet.prepend(frame);
    mounted.set(sheet, frame);
    fitResultDialog(sheet);
    const bleed = 24;
    sheet.style.setProperty('--result-bg-bleed', `${bleed}px`);
    const fit = () => sheet.style.setProperty('--result-bg-scale',
      Math.max((sheet.clientWidth + bleed * 2) / 903, (sheet.clientHeight + bleed * 2) / 906, .2).toFixed(4));
    new ResizeObserver(fit).observe(sheet);
    fit();
    sheet.closest('dialog')?.addEventListener('close', () => frame.removeAttribute('src'));
  }
  if (still || matchMedia('(prefers-reduced-motion: reduce)').matches) frame.removeAttribute('src');
  else frame.src = `/mm-result-bg.html?ui=0&clear=1&t=0&rank=${palette}`;
}
