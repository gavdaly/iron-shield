import { trapFocus } from "./a11y.ts";

interface SiteConfig {
    id: string;
    name: string;
    url: string;
    probe_url: string | null;
    category: string;
    tags: string[];
    monitor_interval_secs: number;
    disabled: boolean;
}

interface ConfigData {
    site_name: string;
    clock: string;
    opentelemetry_endpoint: string | null;
    sites: SiteConfig[];
}

type NotificationVariant = "success" | "error";

const BORDER_DEFAULT = "var(--color-border)";
const BORDER_ERROR = "var(--color-error)";
const DEFAULT_MONITOR_INTERVAL_SECS = 900; // Keep in sync with backend defaults.
const MIN_MONITOR_INTERVAL_SECS = 11;

let configData: ConfigData | null = null;
let modalElement: HTMLElement | null = null;
let sitesListElement: HTMLElement | null = null;
let notificationElement: HTMLElement | null = null;
let lastFocusedTrigger: HTMLElement | null = null;
let releaseSettingsFocusTrap: (() => void) | null = null;

export function initSettingsPanel(): void {
    modalElement = document.getElementById("settings-modal");
    const openButton = document.getElementById("settings-open-button") as HTMLButtonElement | null;
    const parsedConfig = parseInitialConfig();

    if (!modalElement || !openButton || !parsedConfig) {
        return;
    }

    configData = parsedConfig;
    if (configData.opentelemetry_endpoint === undefined) {
        configData.opentelemetry_endpoint = null;
    }
    configData.sites = configData.sites.map((site) => normalizeSiteConfig(site));
    sitesListElement = modalElement.querySelector<HTMLElement>("#settings-sites-list");
    notificationElement = modalElement.querySelector<HTMLElement>("#settings-notification-area");

    openButton.addEventListener("click", () => openModal(openButton));
    modalElement
        .querySelectorAll<HTMLElement>("[data-settings-close]")
        .forEach((element) => element.addEventListener("click", closeModal));

    modalElement.addEventListener("keydown", (event: KeyboardEvent) => {
        if (event.key === "Escape") {
            event.preventDefault();
            closeModal();
        }
    });

    applyInitialValues();
    renderSites();
    bindFormHandlers();
}

function parseInitialConfig(): ConfigData | null {
    const configScript = document.getElementById("initial-config");
    if (!configScript?.textContent) {
        return null;
    }

    try {
        return JSON.parse(configScript.textContent) as ConfigData;
    } catch (error) {
        console.error("Failed to parse initial config payload", error);
        return null;
    }
}

function normalizeSiteConfig(site: SiteConfig): SiteConfig {
    const normalizedInterval =
        typeof site.monitor_interval_secs === "number" &&
        Number.isFinite(site.monitor_interval_secs) &&
        site.monitor_interval_secs >= MIN_MONITOR_INTERVAL_SECS
            ? Math.round(site.monitor_interval_secs)
            : DEFAULT_MONITOR_INTERVAL_SECS;

    return {
        ...site,
        probe_url: site.probe_url ?? null,
        monitor_interval_secs: normalizedInterval,
        disabled: Boolean(site.disabled),
    };
}

function openModal(trigger?: HTMLElement | null): void {
    if (!modalElement) {
        return;
    }

    lastFocusedTrigger = trigger ?? null;
    modalElement.hidden = false;
    modalElement.setAttribute("aria-hidden", "false");
    document.body.classList.add("settings-modal-open");
    releaseSettingsFocusTrap?.();
    const panel = modalElement.querySelector<HTMLElement>(".settings-modal__panel");
    if (panel) {
        releaseSettingsFocusTrap = trapFocus(panel);
    }
    if (trigger) {
        trigger.setAttribute("aria-expanded", "true");
    }

    const siteNameInput = modalElement.querySelector<HTMLInputElement>("#settings-site-name");
    siteNameInput?.focus();
}

function closeModal(): void {
    if (!modalElement) {
        return;
    }

    modalElement.hidden = true;
    modalElement.setAttribute("aria-hidden", "true");
    document.body.classList.remove("settings-modal-open");
    hideNotification();
    if (lastFocusedTrigger) {
        lastFocusedTrigger.setAttribute("aria-expanded", "false");
        lastFocusedTrigger.focus();
    }
    if (releaseSettingsFocusTrap) {
        releaseSettingsFocusTrap();
        releaseSettingsFocusTrap = null;
    }
}

function applyInitialValues(): void {
    if (!configData) {
        return;
    }

    const siteNameInput = document.getElementById("settings-site-name") as HTMLInputElement | null;
    const telemetryInput = document.getElementById(
        "settings-telemetry-endpoint",
    ) as HTMLInputElement | null;

    if (siteNameInput) {
        siteNameInput.value = configData.site_name;
        siteNameInput.addEventListener("input", () => {
            configData!.site_name = siteNameInput.value;
            clearInputError(siteNameInput);
        });
    }

    if (telemetryInput) {
        telemetryInput.value = configData.opentelemetry_endpoint ?? "";
        telemetryInput.addEventListener("input", () => {
            const trimmed = telemetryInput.value.trim();
            configData!.opentelemetry_endpoint = trimmed.length > 0 ? trimmed : null;
            validateOptionalUrlInput(telemetryInput);
        });
        telemetryInput.addEventListener("blur", () => validateOptionalUrlInput(telemetryInput));
    }
}

function bindFormHandlers(): void {
    const addSiteButton = document.getElementById("add-site-btn") as HTMLButtonElement | null;
    const newSiteNameInput = document.getElementById("new-site-name") as HTMLInputElement | null;
    const newSiteUrlInput = document.getElementById("new-site-url") as HTMLInputElement | null;
    const saveButton = document.getElementById("settings-save-button") as HTMLButtonElement | null;
    const resetButton = document.getElementById("settings-reset-button") as HTMLButtonElement | null;

    newSiteNameInput?.addEventListener("input", () => validateRequiredInput(newSiteNameInput));
    newSiteUrlInput?.addEventListener("input", () => validateUrlInput(newSiteUrlInput));

    addSiteButton?.addEventListener("click", handleAddSite);
    saveButton?.addEventListener("click", saveSettings);
    resetButton?.addEventListener("click", resetSettings);
}

function handleAddSite(): void {
    if (!configData) {
        return;
    }

    const nameInput = document.getElementById("new-site-name") as HTMLInputElement | null;
    const urlInput = document.getElementById("new-site-url") as HTMLInputElement | null;
    const categoryInput = document.getElementById("new-site-category") as HTMLInputElement | null;
    const tagsInput = document.getElementById("new-site-tags") as HTMLInputElement | null;

    if (!nameInput || !urlInput || !categoryInput || !tagsInput) {
        return;
    }

    const isNameValid = validateRequiredInput(nameInput);
    const isUrlValid = validateUrlInput(urlInput);

    if (!isNameValid || !isUrlValid) {
        showNotification("Please fix the highlighted fields before adding a site.", "error");
        return;
    }

    const newSite: SiteConfig = {
        id: "",
        name: nameInput.value.trim(),
        url: urlInput.value.trim(),
        probe_url: null,
        category: categoryInput.value.trim(),
        tags: parseTags(tagsInput.value),
        monitor_interval_secs: DEFAULT_MONITOR_INTERVAL_SECS,
        disabled: false,
    };

    configData.sites.push(newSite);
    renderSites();

    nameInput.value = "";
    urlInput.value = "";
    categoryInput.value = "";
    tagsInput.value = "";
    clearInputError(nameInput);
    clearInputError(urlInput);
}

function parseTags(rawTags: string): string[] {
    return rawTags
        .split(",")
        .map((tag) => tag.trim())
        .filter((tag) => tag.length > 0);
}

function renderSites(): void {
    if (!configData || !sitesListElement) {
        return;
    }

    sitesListElement.innerHTML = "";

    configData.sites.forEach((site, index) => {
        sitesListElement?.appendChild(createSiteItem(site, index));
    });
}

function createSiteItem(site: SiteConfig, index: number): HTMLElement {
    const wrapper = document.createElement("div");
    wrapper.className = "site-item";
    wrapper.dataset.siteIndex = `${index}`;

    const nameInput = createLabeledInput(
        `site-name-${index}`,
        "Site Name",
        site.name,
        (value) => {
            site.name = value;
        },
        validateRequiredInput,
    );

    const urlInput = createLabeledInput(
        `site-url-${index}`,
        "URL",
        site.url,
        (value) => {
            site.url = value;
        },
        validateUrlInput,
        "text",
        "https://example.com",
    );

    const probeInput = createLabeledInput(
        `site-probe-url-${index}`,
        "Probe URL (optional)",
        site.probe_url ?? "",
        (value) => { site.probe_url = value.trim() || null; },
        validateOptionalUrlInput,
        "text",
        "Defaults to the launch URL",
    );

    const categoryInput = createLabeledInput(
        `site-category-${index}`,
        "Category",
        site.category,
        (value) => {
            site.category = value;
        },
        undefined,
        "text",
        "Category (e.g., Work)",
    );

    const intervalInput = createLabeledInput(
        `site-interval-${index}`,
        "Check Interval (seconds)",
        String(site.monitor_interval_secs ?? DEFAULT_MONITOR_INTERVAL_SECS),
        (value) => {
            const parsed = Number(value);
            if (Number.isFinite(parsed)) {
                site.monitor_interval_secs = Math.round(parsed);
            }
        },
        (input) => validateIntervalInput(input),
        "number",
        undefined,
        {
            min: `${MIN_MONITOR_INTERVAL_SECS}`,
            step: "1",
            inputmode: "numeric",
        },
    );

    const disabledGroup = document.createElement("div");
    disabledGroup.className = "form-group";
    const disabledLabel = document.createElement("label");
    disabledLabel.className = "checkbox-label";
    disabledLabel.htmlFor = `site-disabled-${index}`;
    disabledLabel.textContent = "Pause monitoring";

    const disabledToggle = document.createElement("input");
    disabledToggle.type = "checkbox";
    disabledToggle.id = `site-disabled-${index}`;
    disabledToggle.checked = Boolean(site.disabled);
    disabledToggle.addEventListener("change", () => {
        site.disabled = disabledToggle.checked;
    });

    disabledLabel.prepend(disabledToggle);
    disabledGroup.appendChild(disabledLabel);

    const tagsGroup = document.createElement("div");
    tagsGroup.className = "form-group";
    const tagsLabel = document.createElement("label");
    tagsLabel.textContent = "Tags";
    tagsLabel.htmlFor = `site-tags-${index}`;
    const tagsContainer = document.createElement("div");
    tagsContainer.className = "existing-tags";
    tagsContainer.id = `site-tags-${index}`;

    site.tags.forEach((tag) => {
        tagsContainer.appendChild(createTagChip(tag, index));
    });

    const tagInputRow = document.createElement("div");
    tagInputRow.className = "tag-input-form";
    const tagInput = document.createElement("input");
    tagInput.type = "text";
    tagInput.placeholder = "Add tag";
    tagInput.autocomplete = "off";
    tagInput.addEventListener("keypress", (event: KeyboardEvent) => {
        if (event.key === "Enter") {
            event.preventDefault();
            handleAddTag(index, tagInput, tagsContainer);
        }
    });

    const addTagButton = document.createElement("button");
    addTagButton.type = "button";
    addTagButton.className = "btn add-tag-btn";
    addTagButton.textContent = "Add";
    addTagButton.addEventListener("click", () => handleAddTag(index, tagInput, tagsContainer));

    tagInputRow.append(tagInput, addTagButton);
    tagsGroup.append(tagsLabel, tagsContainer, tagInputRow);

    const siteActions = document.createElement("div");
    siteActions.className = "site-actions";
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "btn btn-danger";
    deleteButton.textContent = "Delete";
    deleteButton.addEventListener("click", () => deleteSite(index));
    siteActions.appendChild(deleteButton);

    wrapper.append(
        nameInput,
        urlInput,
        probeInput,
        categoryInput,
        intervalInput,
        disabledGroup,
        tagsGroup,
        siteActions,
    );
    return wrapper;
}

function createLabeledInput(
    id: string,
    labelText: string,
    value: string,
    onInput: (value: string) => void,
    validator?: (input: HTMLInputElement) => boolean,
    type = "text",
    placeholder?: string,
    attributes?: Record<string, string>,
): HTMLElement {
    const group = document.createElement("div");
    group.className = "form-group";

    const label = document.createElement("label");
    label.htmlFor = id;
    label.textContent = labelText;

    const input = document.createElement("input");
    input.id = id;
    input.type = type;
    input.value = value;
    input.autocomplete = "off";
    if (placeholder) {
        input.placeholder = placeholder;
    }
    if (attributes) {
        Object.entries(attributes).forEach(([key, attrValue]) => {
            input.setAttribute(key, attrValue);
        });
    }

    input.addEventListener("input", () => {
        onInput(input.value);
        if (validator) {
            validator(input);
        } else {
            clearInputError(input);
        }
    });

    if (validator) {
        input.addEventListener("blur", () => validator(input));
    }

    group.append(label, input);
    return group;
}

function handleAddTag(siteIndex: number, input: HTMLInputElement, container: HTMLElement): void {
    const value = input.value.trim();
    if (!configData || value.length === 0) {
        return;
    }

    configData.sites[siteIndex].tags.push(value);
    container.appendChild(createTagChip(value, siteIndex));
    input.value = "";
}

function createTagChip(tag: string, siteIndex: number): HTMLElement {
    const chip = document.createElement("span");
    chip.className = "tag-chip";
    chip.dataset.tagValue = tag;

    const text = document.createElement("span");
    text.textContent = tag;

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "remove-btn";
    removeButton.textContent = "×";
    removeButton.setAttribute("aria-label", `Remove tag ${tag}`);
    removeButton.addEventListener("click", () => removeTag(siteIndex, tag, chip));

    chip.append(text, removeButton);
    return chip;
}

function removeTag(siteIndex: number, tagValue: string, chipElement: HTMLElement): void {
    if (!configData) {
        return;
    }

    configData.sites[siteIndex].tags = configData.sites[siteIndex].tags.filter(
        (tag) => tag !== tagValue,
    );
    chipElement.remove();
}

function deleteSite(siteIndex: number): void {
    if (!configData) {
        return;
    }

    const confirmed = window.confirm("Are you sure you want to delete this site?");
    if (!confirmed) {
        return;
    }

    configData.sites.splice(siteIndex, 1);
    renderSites();
}

function saveSettings(): void {
    if (!configData) {
        return;
    }

    hideNotification();

    const siteNameInput = document.getElementById("settings-site-name") as HTMLInputElement | null;
    const telemetryInput = document.getElementById(
        "settings-telemetry-endpoint",
    ) as HTMLInputElement | null;

    if (siteNameInput) {
        configData.site_name = siteNameInput.value.trim();
        if (!validateRequiredInput(siteNameInput)) {
            showNotification("Site name cannot be empty.", "error");
            return;
        }
    }

    if (telemetryInput) {
        const trimmed = telemetryInput.value.trim();
        configData.opentelemetry_endpoint = trimmed.length > 0 ? trimmed : null;
    }

    const validationErrors = validateSites();
    if (telemetryInput && !validateOptionalUrlInput(telemetryInput)) {
        validationErrors.push("OTLP metrics endpoint must be a valid URL.");
    }
    if (validationErrors.length > 0) {
        showNotification(`Validation errors:\n${validationErrors.join("\n")}`, "error");
        return;
    }

    const saveButton = document.getElementById("settings-save-button") as HTMLButtonElement | null;
    if (saveButton) {
        saveButton.disabled = true;
        saveButton.textContent = "Saving…";
    }

    fetch("/api/config", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
        },
        body: JSON.stringify(configData),
    })
        .then((response) => {
            if (!response.ok) {
                return response.text().then((text) => {
                    throw new Error(text || "Failed to save settings");
                });
            }

            showNotification("Settings saved successfully!", "success");
            setTimeout(() => {
                window.location.reload();
            }, 1500);
            return null;
        })
        .catch((error: Error) => {
            console.error("Error saving settings", error);
            showNotification(`Error saving settings: ${error.message}`, "error");
        })
        .finally(() => {
            if (saveButton) {
                saveButton.disabled = false;
                saveButton.textContent = "Save Settings";
            }
        });
}

function validateSites(): string[] {
    if (!configData) {
        return [];
    }

    const errors: string[] = [];

    configData.sites.forEach((site, index) => {
        const nameInput = document.getElementById(`site-name-${index}`) as HTMLInputElement | null;
        const urlInput = document.getElementById(`site-url-${index}`) as HTMLInputElement | null;
        const intervalInput = document.getElementById(
            `site-interval-${index}`,
        ) as HTMLInputElement | null;

        if (!site.name.trim()) {
            errors.push(`Site ${index + 1}: Name is required.`);
            if (nameInput) {
                setInputError(nameInput, "Site name cannot be empty");
            }
        }

        if (!site.url.trim()) {
            errors.push(`Site ${index + 1}: URL is required.`);
            if (urlInput) {
                setInputError(urlInput, "URL cannot be empty");
            }
        } else if (!isValidUrl(site.url)) {
            errors.push(`Site ${index + 1}: Invalid URL format (${site.url}).`);
            if (urlInput) {
                setInputError(urlInput, "Please enter a valid URL (https://example.com)");
            }
        }

        if (site.probe_url && !isValidUrl(site.probe_url)) {
            errors.push(`Site ${index + 1}: Invalid probe URL.`);
            const probeInput = document.getElementById(`site-probe-url-${index}`) as HTMLInputElement | null;
            if (probeInput) setInputError(probeInput, "Please enter a valid HTTP or HTTPS URL");
        }

        if (
            !Number.isFinite(site.monitor_interval_secs) ||
            site.monitor_interval_secs < MIN_MONITOR_INTERVAL_SECS
        ) {
            errors.push(
                `Site ${index + 1}: Interval must be at least ${MIN_MONITOR_INTERVAL_SECS} seconds.`,
            );
            if (intervalInput) {
                setInputError(
                    intervalInput,
                    `Enter a value >= ${MIN_MONITOR_INTERVAL_SECS} seconds`,
                );
            }
        }
    });

    return errors;
}

function resetSettings(): void {
    const confirmed = window.confirm("Reset all changes? Any unsaved edits will be lost.");
    if (confirmed) {
        window.location.reload();
    }
}

function validateRequiredInput(input: HTMLInputElement): boolean {
    if (input.value.trim().length === 0) {
        setInputError(input, `${input.placeholder || "This field"} cannot be empty`);
        return false;
    }

    clearInputError(input);
    return true;
}

function validateUrlInput(input: HTMLInputElement): boolean {
    const value = input.value.trim();
    if (value.length === 0) {
        setInputError(input, "URL cannot be empty");
        return false;
    }

    if (!isValidUrl(value)) {
        setInputError(input, "Please enter a valid URL (https://example.com)");
        return false;
    }

    clearInputError(input);
    return true;
}

function validateOptionalUrlInput(input: HTMLInputElement): boolean {
    const value = input.value.trim();
    if (value.length === 0) {
        clearInputError(input);
        return true;
    }

    if (!isValidUrl(value)) {
        setInputError(input, "Please enter a valid URL (https://example.com)");
        return false;
    }

    clearInputError(input);
    return true;
}

function validateIntervalInput(input: HTMLInputElement): boolean {
    const parsed = Number(input.value);
    if (!Number.isFinite(parsed) || parsed < MIN_MONITOR_INTERVAL_SECS) {
        setInputError(input, `Enter a value >= ${MIN_MONITOR_INTERVAL_SECS} seconds`);
        return false;
    }

    clearInputError(input);
    return true;
}

function isValidUrl(candidate: string): boolean {
    try {
        const url = new URL(candidate);
        return url.protocol === "http:" || url.protocol === "https:";
    } catch {
        return false;
    }
}

function setInputError(input: HTMLInputElement, message: string): void {
    input.style.borderColor = BORDER_ERROR;
    input.title = message;
}

function clearInputError(input: HTMLInputElement): void {
    input.style.borderColor = BORDER_DEFAULT;
    input.title = "";
}

function showNotification(message: string, variant: NotificationVariant): void {
    if (!notificationElement) {
        return;
    }

    notificationElement.textContent = message;
    notificationElement.hidden = false;
    notificationElement.classList.toggle("settings-notification--success", variant === "success");
    notificationElement.classList.toggle("settings-notification--error", variant === "error");

    if (variant === "success") {
        window.setTimeout(() => hideNotification(), 5000);
    }
}

function hideNotification(): void {
    if (!notificationElement) {
        return;
    }

    notificationElement.hidden = true;
    notificationElement.textContent = "";
    notificationElement.classList.remove(
        "settings-notification--success",
        "settings-notification--error",
    );
}
