use crate::settings::{ConfigUpdate, SiteUpdate};
use crate::uptime::UptimeState;
use askama::Template;
use axum::{
    extract::State,
    http::StatusCode,
    response::{Html, IntoResponse},
};
use std::sync::Arc;
use tracing::error;

/// Template structure for the index page
///
/// This struct is used by the Askama templating engine to render the main dashboard page.
/// It contains all the necessary data needed to populate the HTML template, including
/// the application configuration and the current time for display purposes.
///
/// # Fields
///
/// * `config` - The application configuration containing site name, clock format, and monitored sites
/// * `current_time` - The current UTC time as a formatted string for display in the template
///
/// # Examples
///
/// ```
/// use iron_shield::config::{Config, Clock, Site};
/// use iron_shield::index::IndexTemplate;
/// use iron_shield::utils;
///
/// let config = Config {
///     site_name: "My Dashboard".to_string(),
///     clock: Clock::Hour24,
///     opentelemetry_endpoint: None,
///     sites: vec![Site {
/// #     id: "example".into(), probe_url: None, launcher_only: false, section: String::new(), pinned: false, order: 0, short_label: None, aliases: vec![],
///         name: "Example".to_string(),
///         url: "https://example.com".to_string(),
///         category: "Web".to_string(),
///         tags: vec!["important".to_string()],
///         monitor_interval_secs: iron_shield::config::DEFAULT_MONITOR_INTERVAL_SECS,
///         disabled: false,
///         uptime_percentage: 99.5,
///     }],
/// };
///
/// let current_time = utils::get_current_time_string();
/// // Note: IndexTemplate is used internally by the generate_index function
/// // and is not typically constructed directly in user code
/// ```
#[derive(Template)]
#[template(path = "index.html")]
pub struct IndexTemplate {
    /// Application configuration containing site information and settings
    config: crate::config::Config,
    /// Current UTC time as a formatted string for display in the template
    /// JSON representation of the configuration for the frontend settings modal
    config_json: String,
    /// Maximum number of uptime history entries shown in the UI
    max_history_entries: usize,
    sections: Vec<Section>,
    snapshot: Vec<crate::uptime::UptimeHistory>,
}

impl IndexTemplate {
    fn status(&self, id: &str) -> &'static str {
        use crate::uptime::UptimeStatus;
        match self
            .snapshot
            .iter()
            .find(|item| item.site_id == id)
            .map(|item| item.status)
        {
            Some(UptimeStatus::Up) => "Up",
            Some(UptimeStatus::Down) => "Down",
            Some(UptimeStatus::Stale) => "Stale",
            Some(UptimeStatus::Disabled) => "Paused",
            _ => "Unknown",
        }
    }
}

struct Section {
    name: String,
    sites: Vec<crate::config::Site>,
}

fn sections(sites: &[crate::config::Site]) -> Vec<Section> {
    let mut sections: Vec<Section> = Vec::new();
    for site in sites {
        if sections
            .last()
            .is_none_or(|section| section.name != site.section)
        {
            sections.push(Section {
                name: site.section.clone(),
                sites: Vec::new(),
            });
        }
        if let Some(section) = sections.last_mut() {
            section.sites.push(site.clone());
        }
    }
    sections
}

/// Generates the index template with loaded configuration
///
/// This function handles the main page request by retrieving the current configuration
/// from shared state, formatting the current time, and rendering the index template.
/// It's designed to be used as an Axum handler for the main dashboard endpoint.
///
/// The function acquires a read lock on the shared configuration, clones the data
/// to avoid holding the lock during template rendering, and then generates the
/// appropriate HTML response based on the configuration and current time.
///
/// # Arguments
///
/// * `State(state)` - The uptime state containing the shared configuration
///
/// # Returns
///
/// An HTML response with the rendered index template, or an error response if
/// the configuration could not be accessed or if template rendering failed.
///
/// # Errors
///
/// This function returns an HTTP 500 error response if:
/// - The configuration read lock cannot be acquired
/// - The template cannot be rendered
///
/// # Examples
///
/// Using this in an Axum router:
///
/// ```rust,no_run
/// use axum::{Router, routing::get};
/// use iron_shield::index::generate_index;
/// use iron_shield::uptime::UptimeState;
/// use std::sync::{Arc, RwLock};
/// use std::collections::HashMap;
///
/// // Assuming you have an uptime_state set up
/// let app = Router::new()
///     .route("/", get(generate_index));
/// ```
pub async fn generate_index(State(state): State<Arc<UptimeState>>) -> impl IntoResponse {
    tracing::debug!("Generating index template");

    // Get the config from the shared state
    match state.config.read() {
        Ok(config_guard) => {
            let mut config = config_guard.clone(); // Clone the config to avoid holding the lock
            drop(config_guard); // Explicitly drop the lock as soon as possible
            config.sites.sort_by(|a, b| {
                a.section
                    .cmp(&b.section)
                    .then_with(|| b.pinned.cmp(&a.pinned))
                    .then_with(|| a.order.cmp(&b.order))
            });

            // Get current UTC time from utility function

            let config_for_client = ConfigUpdate {
                site_name: config.site_name.clone(),
                clock: config.clock.to_string(),
                opentelemetry_endpoint: config.opentelemetry_endpoint.clone(),
                sites: config
                    .sites
                    .iter()
                    .map(|site| SiteUpdate {
                        id: site.id.clone(),
                        name: site.name.clone(),
                        url: site.url.clone(),
                        probe_url: site.probe_url.clone(),
                        launcher_only: site.launcher_only,
                        section: site.section.clone(),
                        pinned: site.pinned,
                        order: site.order,
                        short_label: site.short_label.clone(),
                        aliases: site.aliases.clone(),
                        category: site.category.clone(),
                        tags: site.tags.clone(),
                        monitor_interval_secs: site.monitor_interval_secs,
                        disabled: site.disabled,
                    })
                    .collect(),
            };

            let config_json = match serde_json::to_string(&config_for_client) {
                Ok(json) => json.replace('<', "\\u003c"),
                Err(e) => {
                    error!("Failed to serialize config for settings modal: {e}");
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Failed to serialize configuration",
                    )
                        .into_response();
                }
            };

            let template = IndexTemplate {
                sections: sections(&config.sites),
                snapshot: crate::uptime::snapshot_current_histories(&state),
                config,
                config_json,
                max_history_entries: crate::uptime::MAX_HISTORY_ENTRIES,
            };
            match template.render() {
                Ok(html) => Html(html).into_response(),
                Err(e) => {
                    tracing::error!("Template rendering error: {e}");
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Template rendering error",
                    )
                        .into_response()
                }
            }
        }
        Err(e) => {
            tracing::error!("Configuration read lock error: {e}");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Configuration read lock error",
            )
                .into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Clock, Config, Site};
    use axum::http::StatusCode;
    use http_body_util::BodyExt;
    use std::collections::HashMap;
    use std::sync::RwLock;
    use tokio::sync::broadcast;
    use tokio_util::sync::CancellationToken;

    /// Helper function to build a configuration for testing
    ///
    /// Creates a simple configuration with a given site name and clock format,
    /// including a single example site for testing purposes.
    ///
    /// # Arguments
    ///
    /// * `site_name` - The name to use for the test site
    /// * `clock` - The clock format to use in the test configuration
    ///
    /// # Returns
    ///
    /// Returns a `Config` instance suitable for testing
    fn build_config(site_name: &str, clock: Clock) -> Config {
        Config {
            site_name: site_name.to_string(),
            clock,
            opentelemetry_endpoint: None,
            sites: vec![Site {
                launcher_only: false,
                section: String::new(),
                pinned: false,
                order: 0,
                short_label: None,
                aliases: vec![],
                id: "Docs".to_string(),
                name: "Docs".to_string(),
                url: "https://docs.example.com".to_string(),
                probe_url: None,
                category: "Reference".to_string(),
                tags: vec!["docs".to_string()],
                monitor_interval_secs: crate::config::DEFAULT_MONITOR_INTERVAL_SECS,
                disabled: false,
                uptime_percentage: 99.9,
            }],
        }
    }

    /// Helper function to build an uptime state for testing
    ///
    /// Creates an uptime state containing the given configuration wrapped in
    /// the necessary Arc and `RwLock` structures for sharing between threads.
    ///
    /// # Arguments
    ///
    /// * `config` - The configuration to wrap in the uptime state
    ///
    /// # Returns
    ///
    /// Returns an `Arc<UptimeState>` instance suitable for testing
    fn build_state(config: Config) -> Arc<UptimeState> {
        let (shutdown_events, _) = broadcast::channel(1);
        Arc::new(UptimeState {
            config: Arc::new(RwLock::new(config)),
            history: Arc::new(RwLock::new(HashMap::new())),
            latest_results: std::sync::RwLock::new(std::collections::HashMap::new()),
            config_file_path: std::path::PathBuf::from("test-config.json5"),
            shutdown_events,
            updates: broadcast::channel(32).0,
            shutdown_token: CancellationToken::new(),
        })
    }

    #[test]
    /// Test that the index template correctly renders site name and clock settings
    ///
    /// This test verifies that the template properly includes the site name in the title,
    /// respects the clock format setting, and includes the site URL in the output.
    /// It ensures that basic template functionality works as expected.
    fn index_template_renders_site_name_and_clock() {
        let config = build_config("Test Dashboard", Clock::Hour12);
        let template = IndexTemplate {
            sections: sections(&config.sites),
            snapshot: Vec::new(),
            config,
            config_json: "{}".to_string(),
            max_history_entries: crate::uptime::MAX_HISTORY_ENTRIES,
        };

        let rendered = template
            .render()
            .expect("Template rendering should succeed in test");

        assert!(
            rendered.contains("<title>Test Dashboard</title>"),
            "rendered template should include site title"
        );
        assert!(!rendered.contains("id=\"clock-container\""));
        assert!(
            rendered.contains("https://docs.example.com"),
            "rendered template should include site URL"
        );
        assert!(rendered.contains("class=\"site-icon\""));
        assert!(rendered.contains("class=\"site-favicon\""));
    }

    #[tokio::test]
    async fn launcher_only_renders_link_without_monitoring_controls() {
        let mut config = build_config("Dashboard", Clock::None);
        config.sites[0].launcher_only = true;
        config.sites[0].section = "Work".into();
        config.sites[0].aliases = vec!["manual".into()];
        let response = generate_index(State(build_state(config)))
            .await
            .into_response();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let html = String::from_utf8(body.to_vec()).unwrap();
        assert!(html.contains("https://docs.example.com"));
        assert!(html.contains("manual"));
        assert!(html.contains("<h2>Work</h2>"));
        assert!(!html.contains("class=\"uptime\""));
    }

    #[tokio::test]
    /// Test that the `generate_index` function returns a proper HTML response
    ///
    /// This async test verifies that the `generate_index` function properly handles
    /// requests and returns valid HTML responses with the correct site information.
    /// It checks both the status code and content of the response.
    async fn generate_index_returns_html_response() {
        let config = build_config("Async Dashboard", Clock::Hour24);
        let state = build_state(config);

        let response = generate_index(State(state)).await.into_response();
        assert_eq!(response.status(), StatusCode::OK);

        let (parts, body) = response.into_parts();
        let body_bytes = body
            .collect()
            .await
            .expect("Failed to collect response body")
            .to_bytes();
        let body_string =
            String::from_utf8(body_bytes.to_vec()).expect("Body should contain valid UTF-8");

        assert!(
            body_string.contains("Async Dashboard"),
            "response should include site title"
        );
        assert!(
            body_string.contains("Docs"),
            "response should include site entry"
        );
        assert_eq!(parts.status, StatusCode::OK);
    }
}
