// Ignore legacy credential links before rendering routes or loading any assets.
const url = new URL(location.href);
for (const name of [...url.searchParams.keys()]) {
    if (/^(api[_-]?key|base[_-]?url|run)$/i.test(name)) url.searchParams.delete(name);
}
if (/api[_-]?key|baseurl/i.test(url.hash)) url.hash = "";
if (url.href !== location.href) history.replaceState(null, "", url.href);
try {
    const saved = JSON.parse(localStorage.getItem("infinite-canvas-v1:theme_store") || "{}");
    const theme = saved.state?.baseTheme === "light" ? "light" : "dark";
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.style.colorScheme = theme;
} catch { /* Prefer the default theme when storage is unavailable. */ }
