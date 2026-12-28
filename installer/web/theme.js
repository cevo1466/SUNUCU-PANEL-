// İlk boyamadan önce çalışır; yoksa koyu temada sayfa bir an beyaz görünürdü.
try {
  const theme = localStorage.getItem("sp-theme");
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
} catch { /* gizli pencerede depolama kapalı olabilir */ }
