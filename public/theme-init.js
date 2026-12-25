// Run before first paint so the page and native controls share the same theme.
(() => {
  let theme = 'dark';
  try {
    if (localStorage.getItem('mm-theme') === 'light') theme = 'light';
  } catch {
    // Storage may be unavailable in private browsing.
  }
  document.documentElement.dataset.mmTheme = theme;
  document.documentElement.style.colorScheme = theme;
})();
