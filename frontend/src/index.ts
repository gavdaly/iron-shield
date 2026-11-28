/**
 * Entry point for the Iron Shield dashboard frontend bundle.
 * Sets up global styles, favicon handling, and bootstraps the clock and uptime modules.
 */
import "./styles/base.css";
import "./styles/filters.css";
import "./styles/notifications.css";
import "./styles/sites.css";
import "./styles/settings.css";
import faviconUrl from "./favicon.svg";
import { initUptimeSSE } from "./uptime.ts";
import { initSiteFilters } from "./filters.ts";
import { initSiteStatusNotifications } from "./notifications.ts";
import { initSettingsPanel } from "./settings.ts";
import { initSiteClickTelemetry } from "./telemetry.ts";
import { initThemeManager } from "./theme.ts";

/**
 * Replace the static favicon reference with the bundled asset URL.
 */
function applyFavicon(): void {
  const faviconLink = document.querySelector<HTMLLinkElement>("link[rel='icon']");
  if (faviconLink) {
    faviconLink.href = faviconUrl;
  }
}

/**
 * Initialize the frontend widgets after the DOM is ready.
 */
function bootstrap(): void {
  document.querySelectorAll<HTMLElement>(".site-card").forEach((card) => {
    const image = card.querySelector<HTMLImageElement>(".site-favicon");
    const name = card.dataset.siteName;
    if (!image || !name) return;
    image.addEventListener("load", () => {
      image.hidden = false;
      const fallback = image.nextElementSibling as SVGElement | null;
      if (fallback) fallback.style.display = "none";
    });
    image.src = `/api/icon?site=${encodeURIComponent(name)}`;
  });
  applyFavicon();
  initThemeManager();
  initSiteFilters();
  initSiteStatusNotifications();
  initSettingsPanel();
  initUptimeSSE();
  initSiteClickTelemetry();
}

document.addEventListener("DOMContentLoaded", bootstrap);
