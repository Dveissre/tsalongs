export type AppTheme = "light" | "dark" | "high-contrast";

export const THEME_STORAGE_KEY = "tsalongs:theme:v1";

export const THEME_ORDER: readonly AppTheme[] = ["light", "dark", "high-contrast"] as const;

export const THEME_LABELS: Readonly<Record<AppTheme, string>> = {
  light: "浅色",
  dark: "深色",
  "high-contrast": "高对比度",
};

export function isAppTheme(value: unknown): value is AppTheme {
  return value === "light" || value === "dark" || value === "high-contrast";
}

export function loadSavedTheme(): AppTheme {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (isAppTheme(raw)) return raw;
  } catch {
    // Ignore storage unavailability
  }
  return "light";
}

let themeTransitionTimer: number | null = null;

export function applyTheme(theme: AppTheme, persist = true, animate = false): AppTheme {
  const root = document.documentElement;
  const reducedMotion =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  if (animate && !reducedMotion) {
    root.classList.add("is-theme-transitioning");
    if (themeTransitionTimer !== null) window.clearTimeout(themeTransitionTimer);
    themeTransitionTimer = window.setTimeout(() => {
      root.classList.remove("is-theme-transitioning");
      themeTransitionTimer = null;
    }, 320);
  }

  root.dataset.theme = theme;
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage unavailability
    }
  }
  window.dispatchEvent(new CustomEvent<AppTheme>("tsalongs:themechange", { detail: theme }));
  return theme;
}

export function cycleTheme(current?: AppTheme): AppTheme {
  const cur = current ?? getActiveTheme();
  const idx = THEME_ORDER.indexOf(cur);
  const next = THEME_ORDER[(idx + 1) % THEME_ORDER.length];
  return applyTheme(next, true, true);
}

export function getActiveTheme(): AppTheme {
  const attr = document.documentElement.dataset.theme;
  return isAppTheme(attr) ? attr : loadSavedTheme();
}
