import { notifySiteStatusChange } from "./notifications.ts";
import { prefersReducedMotion } from "./a11y.ts";

/**
 * Data payload describing the current uptime status of a site card.
 */
interface HistorySample {
  status: string;
  timestamp: number;
  failure?: "timeout" | "connection" | "http_status" | "other" | null;
  response_time_ms?: number | null;
}

interface UptimeInfo {
  site_id: string;
  status: string;
  uptime_percentage: number;
  history: HistorySample[];
  response_time_ms?: number | null;
  max_history_entries?: number;
}

const DEFAULT_MAX_HISTORY_BARS = 50;
let maxHistoryBars = resolveMaxHistoryBars();
const HISTORY_ANIMATION_DURATION = 420;
const STATUS_LABELS: Record<string, string> = {
  disabled: "Paused",
};

/**
 * Establish the SSE connection for uptime updates and update cards on new events.
 */
export function initUptimeSSE(): void {
  if (!document.querySelector(".site-card")) {
    return;
  }

  const eventSource = new EventSource("/uptime");

  const applyEvent = (event: MessageEvent): void => {
    try {
      const payload = JSON.parse(event.data) as unknown;
      if (!Array.isArray(payload)) {
        return;
      }

      payload.forEach((entry) => {
        if (isUptimeInfo(entry)) {
          updateSiteCard(entry);
        }
      });
    } catch (error) {
      console.error("Failed to parse uptime data", error);
    }
  };
  eventSource.addEventListener("snapshot", applyEvent);
  eventSource.addEventListener("delta", applyEvent);

  eventSource.addEventListener("maintenance", (event: MessageEvent) => {
    handleMaintenanceShutdown(eventSource, event.data);
  });

  eventSource.onerror = (error) => {
    console.error("Uptime SSE connection error", error);
  };
}

/**
 * Apply an uptime update to the matching site card if it exists.
 */
function updateSiteCard(info: UptimeInfo): void {
  const siteCards = document.querySelectorAll<HTMLElement>(".site-card");

  siteCards.forEach((card) => {
    if (card.dataset.siteId !== info.site_id) {
      return;
    }

    const uptimeElement = card.querySelector<HTMLElement>(".uptime");
    const historyElement = card.querySelector<HTMLElement>(".uptime-history");
    if (!uptimeElement) {
      return;
    }

    const normalizedStatus = info.status.toLowerCase();
    const isLoadingStatus = normalizedStatus === "loading";

    if (isLoadingStatus) {
      return;
    }

    if (!isLoadingStatus) {
      card.dataset.status = normalizedStatus;
      uptimeElement.className = `uptime ${normalizedStatus}`;
      const statusText = formatStatus(normalizedStatus);
      const percentage = info.history.some((entry) => entry.status === "up" || entry.status === "down") ? `${info.uptime_percentage.toFixed(1)}%` : "--";
      const averageResponse = formatAverageResponseLabel(info.history);
      uptimeElement.innerHTML = `
        <span class="status-text">${statusText}</span>
        <div class="uptime-details">
          <span class="uptime-percentage">Uptime ${percentage}</span>
          <span class="avg-response-time">${averageResponse}</span>
        </div>
      `;

      notifySiteStatusChange({
        siteId: info.site_id,
        status: normalizedStatus,
        responseTimeMs: info.response_time_ms ?? null,
      });
    }

    if (historyElement) {
      applyMaxHistoryOverride(info.max_history_entries);
      renderHistory(historyElement, info.history, info.site_id);
    }
  });
}

function renderHistory(element: HTMLElement, history: HistorySample[], siteId: string): void {
  const recentHistory = history.slice(-maxHistoryBars);
  const historyKey = createHistoryKey(recentHistory);

  if (recentHistory.length === 0) {
    element.innerHTML = "";
    const placeholder = document.createElement("span");
    placeholder.className = "uptime-history-placeholder";
    placeholder.textContent = "No history yet";
    element.appendChild(placeholder);
    element.setAttribute("aria-label", "No uptime history yet");
    delete element.dataset.historyKey;
    delete element.dataset.pendingHistory;
    delete element.dataset.animating;
    return;
  }

  if (element.dataset.animating === "true") {
    element.dataset.pendingHistory = JSON.stringify(recentHistory);
    return;
  }

  const previousKey = element.dataset.historyKey;
  if (previousKey === historyKey) {
    return;
  }
  const existingWrapperCount = element.querySelectorAll(".history-bar-wrapper").length;
  const shouldAnimateShift =
    Boolean(previousKey && previousKey !== historyKey) &&
    recentHistory.length === maxHistoryBars &&
    existingWrapperCount === maxHistoryBars;

  if (shouldAnimateShift) {
    animateHistoryTransition(element, recentHistory, siteId, historyKey);
    return;
  }

  const shouldHighlightNew = Boolean(previousKey && previousKey !== historyKey);
  buildHistoryBars(element, recentHistory, siteId, {
    highlightNew: shouldHighlightNew,
    historyKey,
  });
}

interface HistoryBuildOptions {
  highlightNew?: boolean;
  historyKey: string;
}

function buildHistoryBars(
  element: HTMLElement,
  history: HistorySample[],
  siteId: string,
  options: HistoryBuildOptions,
): void {
  element.innerHTML = "";
  const fragment = document.createDocumentFragment();
  const siteSlug = slugifyForId(siteId);

  history.forEach((sample, index) => {
    const normalizedStatus = sample.status.toLowerCase();
    const wrapper = document.createElement("span");
    wrapper.className = "history-bar-wrapper";
    if (options.highlightNew && index === history.length - 1) {
      wrapper.classList.add("history-bar-wrapper--incoming");
    }

    const bar = document.createElement("span");
    bar.className = `history-bar ${normalizedStatus}`;
    const anchorId = `${siteSlug}-history-${index}`;
    bar.id = anchorId;
    bar.setAttribute(
      "aria-label",
      `${formatStatus(normalizedStatus)} – ${formatPopoverDetail(normalizedStatus, sample.response_time_ms, sample.failure, sample.timestamp)}`,
    );

    const popover = document.createElement("dialog");
    popover.className = "history-bar-popover";
    popover.setAttribute("popover", "manual");
    popover.innerHTML = `
      <div class="popover-status">${formatStatus(normalizedStatus)}</div>
      <div class="popover-label">${formatPopoverDetail(normalizedStatus, sample.response_time_ms, sample.failure, sample.timestamp)}</div>
    `;

    attachPopoverTriggers(bar, popover as PopoverElement);

    wrapper.append(bar, popover);
    fragment.appendChild(wrapper);
  });

  element.appendChild(fragment);
  element.setAttribute("aria-label", `Last ${history.length} checks for ${siteId}`);
  element.dataset.historyKey = options.historyKey;
}

function resolveMaxHistoryBars(): number {
  const dataValue = document.body?.dataset?.maxHistory;
  const parsed = Number.parseInt(dataValue ?? "", 10);

  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }

  return DEFAULT_MAX_HISTORY_BARS;
}

function applyMaxHistoryOverride(override?: number): void {
  if (typeof override !== "number") {
    return;
  }

  const normalized = Math.floor(override);
  if (Number.isFinite(normalized) && normalized > 0) {
    maxHistoryBars = normalized;
  }
}

function animateHistoryTransition(
  element: HTMLElement,
  history: HistorySample[],
  siteId: string,
  historyKey: string,
): void {
  if (prefersReducedMotion()) {
    buildHistoryBars(element, history, siteId, { highlightNew: true, historyKey });
    flushPendingHistory(element, siteId);
    return;
  }

  const wrappers = Array.from(element.querySelectorAll<HTMLElement>(".history-bar-wrapper"));
  if (wrappers.length === 0) {
    buildHistoryBars(element, history, siteId, { historyKey });
    return;
  }

  element.dataset.animating = "true";
  const [first, ...rest] = wrappers;
  first.classList.add("history-bar-wrapper--falling");
  rest.forEach((wrapper) => wrapper.classList.add("history-bar-wrapper--shifting"));

  window.setTimeout(() => {
    delete element.dataset.animating;
    buildHistoryBars(element, history, siteId, { highlightNew: true, historyKey });
    flushPendingHistory(element, siteId);
  }, HISTORY_ANIMATION_DURATION);
}

function flushPendingHistory(element: HTMLElement, siteId: string): void {
  const pending = element.dataset.pendingHistory;
  if (!pending) {
    return;
  }

  delete element.dataset.pendingHistory;
  try {
    const parsed = JSON.parse(pending) as unknown;
    if (Array.isArray(parsed) && parsed.every((value) => isHistorySample(value))) {
      renderHistory(element, parsed, siteId);
    }
  } catch {
    // Ignore malformed payloads.
  }
}

function createHistoryKey(history: HistorySample[]): string {
  if (history.length === 0) {
    return "empty";
  }

  return history
    .map((sample) => `${sample.status}:${sample.timestamp}:${sample.failure ?? ""}:${sample.response_time_ms ?? "na"}`)
    .join("|");
}

function formatStatus(status: string): string {
  if (!status) {
    return "Unknown";
  }

  const normalized = status.toLowerCase();
  if (STATUS_LABELS[normalized]) {
    return STATUS_LABELS[normalized]!;
  }

  return `${status.charAt(0).toUpperCase()}${status.slice(1)}`;
}

function formatPopoverDetail(status: string, responseTime?: number | null, failure?: HistorySample["failure"], timestamp?: number): string {
  const checked = timestamp ? ` · ${new Date(timestamp * 1000).toLocaleString()}` : "";
  if (status === "down") {
    const reasons: Record<string, string> = { timeout: "Timed out", connection: "Connection failed", http_status: "HTTP error", other: "Request failed" };
    return `${reasons[failure ?? ""] ?? "Request failed"}${checked}`;
  }

  if (status === "loading") {
    return "Checking...";
  }

  if (status === "disabled") {
    return "Monitoring paused";
  }

  return `Response ${formatResponseTime(responseTime)}${checked}`;
}

function formatAverageResponseLabel(history: HistorySample[]): string {
  const average = calculateAverageResponseTime(history);
  if (average === null) {
    return "Avg -- ms";
  }

  return `Avg ${formatResponseTime(average)}`;
}

function calculateAverageResponseTime(history: HistorySample[]): number | null {
  const responseTimes = history
    .filter((sample) => sample.status.toLowerCase() === "up")
    .map((sample) => sample.response_time_ms)
    .filter((value): value is number => typeof value === "number" && !Number.isNaN(value) && value >= 0);

  if (responseTimes.length === 0) {
    return null;
  }

  const total = responseTimes.reduce((sum, value) => sum + value, 0);
  return total / responseTimes.length;
}

function formatResponseTime(value?: number | null): string {
  if (typeof value !== "number" || Number.isNaN(value) || value < 0) {
    return "Not available";
  }

  if (value >= 1000) {
    const seconds = value / 1000;
    return `${seconds.toFixed(2)} s`;
  }

  return `${Math.round(value)} ms`;
}

type PopoverElement = HTMLDialogElement & {
  showPopover?: () => void;
  hidePopover?: () => void;
};

function attachPopoverTriggers(anchor: HTMLElement, popover: PopoverElement): void {
  const show = typeof popover.showPopover === "function" ? popover.showPopover.bind(popover) : null;
  const hide = typeof popover.hidePopover === "function" ? popover.hidePopover.bind(popover) : null;

  if (!show || !hide) {
    return;
  }

  const showWithPosition = (): void => {
    positionPopover(popover, anchor);
    show();
  };

  const hidePopover = (): void => {
    hide();
  };

  anchor.addEventListener("mouseenter", showWithPosition);
  anchor.addEventListener("focus", showWithPosition);
  anchor.addEventListener("mouseleave", hidePopover);
  anchor.addEventListener("blur", hidePopover);
}

function positionPopover(popover: HTMLElement, anchor: HTMLElement): void {
  const rect = anchor.getBoundingClientRect();
  popover.style.position = "fixed";
  popover.style.left = `${rect.left + rect.width / 2}px`;
  popover.style.top = `${rect.top - 8}px`;
  popover.style.transform = "translate(-50%, -100%)";
}

function slugifyForId(raw: string): string {
  return raw.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-_]/g, "");
}

/**
 * Type guard used to ensure parsed SSE payloads have the expected shape.
 */
function isUptimeInfo(value: unknown): value is UptimeInfo {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as Partial<UptimeInfo>;
  const isHistoryValid =
    Array.isArray(candidate.history) &&
    candidate.history.every((value) => isHistorySample(value));

  return (
    typeof candidate.site_id === "string" &&
    typeof candidate.status === "string" &&
    typeof candidate.uptime_percentage === "number" &&
    isHistoryValid &&
    (candidate.response_time_ms === undefined ||
      candidate.response_time_ms === null ||
      typeof candidate.response_time_ms === "number")
  );
}

function isHistorySample(value: unknown): value is HistorySample {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const sample = value as Partial<HistorySample>;
  return (
    typeof sample.status === "string" &&
    (sample.response_time_ms === undefined ||
      sample.response_time_ms === null ||
      typeof sample.response_time_ms === "number")
  );
}

function handleMaintenanceShutdown(eventSource: EventSource, rawMessage: unknown): void {
  const fallback = "Server is shutting down for maintenance.";
  const message =
    typeof rawMessage === "string" && rawMessage.trim().length > 0 ? rawMessage : fallback;

  console.warn(message);
  eventSource.close();
  showMaintenanceBanner(message);
}

function showMaintenanceBanner(message: string): void {
  if (typeof document === "undefined") {
    return;
  }

  let banner = document.getElementById("maintenance-notice");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "maintenance-notice";
    banner.className = "maintenance-notice";
    document.body.appendChild(banner);
  }

  banner.textContent = message;
}
