export const API_BASE_URL = String(import.meta.env.VITE_API_BASE_URL ?? "")
  .trim()
  .replace(/\/+$/, "");

// 初步内测阶段默认关闭 Turnstile；如需重新开启，设置 VITE_TURNSTILE_ENABLED=true 并提供 VITE_TURNSTILE_SITE_KEY
export const TURNSTILE_ENABLED =
  String(import.meta.env.VITE_TURNSTILE_ENABLED ?? "").trim().toLowerCase() === "true";

export const TURNSTILE_SITE_KEY = TURNSTILE_ENABLED
  ? String(import.meta.env.VITE_TURNSTILE_SITE_KEY ?? "").trim()
  : "";
