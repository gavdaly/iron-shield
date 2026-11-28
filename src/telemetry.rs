use crate::error::Result;
use crate::uptime::{snapshot_current_histories, UptimeState};
use axum::{
    extract::{Extension, Json, State},
    http::StatusCode,
    response::IntoResponse,
};
use opentelemetry::logs::{LogRecord, Logger, LoggerProvider};
use opentelemetry_sdk::logs::SdkLoggerProvider;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tracing::{debug, warn};

#[derive(Clone, Default)]
pub struct UsageTelemetry(pub Option<SdkLoggerProvider>);

/// Configure OTLP only when a collector endpoint is explicitly provided.
pub fn usage_telemetry_from_env() -> UsageTelemetry {
    if ![
        "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
        "OTEL_EXPORTER_OTLP_ENDPOINT",
    ]
    .iter()
    .any(|key| std::env::var(key).is_ok_and(|value| !value.trim().is_empty()))
    {
        return UsageTelemetry::default();
    }
    match opentelemetry_otlp::LogExporter::builder()
        .with_http()
        .build()
    {
        Ok(exporter) => UsageTelemetry(Some(
            SdkLoggerProvider::builder()
                .with_batch_exporter(exporter)
                .build(),
        )),
        Err(error) => {
            warn!("Could not initialize OTLP usage telemetry: {error}");
            UsageTelemetry::default()
        }
    }
}

fn emit_site_opened(provider: &SdkLoggerProvider, dashboard_name: String, site_name: String) {
    let logger = provider.logger("iron_shield.usage");
    let mut record = logger.create_log_record();
    record.set_event_name("site_opened");
    record.set_timestamp(std::time::SystemTime::now());
    record.add_attribute("dashboard.name", dashboard_name);
    record.add_attribute("site.name", site_name);
    logger.emit(record);
}

#[derive(Deserialize, Serialize, Clone)]
pub struct SiteClickEvent {
    pub site_name: String,
}

#[derive(Serialize)]
struct ClickTelemetryPayload {
    dashboard_name: String,
    generated_at: u64,
    site_name: String,
    event: &'static str,
}

/// Payload delivered to the OpenTelemetry collector endpoint.
#[derive(Serialize)]
struct UptimeTelemetryPayload {
    /// Dashboard name to make it easier to identify the sender.
    dashboard_name: String,
    /// Unix timestamp indicating when the payload was generated.
    generated_at: u64,
    /// Latest status for each monitored site.
    uptime: Vec<TelemetrySiteStatus>,
}

#[derive(Serialize)]
struct TelemetrySiteStatus {
    site_id: String,
    status: crate::uptime::UptimeStatus,
    timestamp: u64,
    response_time_ms: Option<u64>,
}

/// Push the latest uptime snapshot to the configured endpoint.
///
/// This function is meant to be called on a best-effort basis, so callers should
/// handle errors gracefully and avoid blocking user flows when the endpoint is
/// unreachable.
///
/// # Errors
///
/// Returns an error if the HTTP request cannot be sent or if the endpoint responds
/// with a non-success status code.
pub async fn send_uptime_snapshot(
    state: Arc<UptimeState>,
    dashboard_name: String,
    endpoint: String,
) -> Result<()> {
    if endpoint.trim().is_empty() {
        return Ok(());
    }

    let snapshot = snapshot_current_histories(&state);

    if snapshot.is_empty() {
        debug!("No uptime history available; skipping telemetry payload");
    }

    let payload = UptimeTelemetryPayload {
        dashboard_name,
        generated_at: current_timestamp(),
        uptime: snapshot
            .into_iter()
            .filter(|history| {
                !matches!(
                    history.status,
                    crate::uptime::UptimeStatus::Loading | crate::uptime::UptimeStatus::Disabled
                )
            })
            .map(|history| TelemetrySiteStatus {
                site_id: history.site_id,
                status: history.status,
                timestamp: history.timestamp,
                response_time_ms: history.response_time_ms,
            })
            .collect(),
    };

    post_telemetry(&endpoint, &payload).await
}

/// Receive click tracking events from the frontend and forward them to the telemetry collector.
pub async fn track_site_click(
    State(state): State<Arc<UptimeState>>,
    Extension(usage): Extension<UsageTelemetry>,
    Json(payload): Json<SiteClickEvent>,
) -> impl IntoResponse {
    let configured = state.config.read().is_ok_and(|config| {
        config
            .sites
            .iter()
            .any(|site| site.name == payload.site_name)
    });
    if !configured {
        return (StatusCode::BAD_REQUEST, "Unknown site").into_response();
    }

    if let Some(provider) = &usage.0 {
        if let Ok(config) = state.config.read() {
            emit_site_opened(
                provider,
                config.site_name.clone(),
                payload.site_name.clone(),
            );
        }
    }

    if let Some((endpoint, dashboard_name)) = telemetry_destination(&state) {
        tokio::spawn(async move {
            let telemetry_payload = ClickTelemetryPayload {
                dashboard_name,
                generated_at: current_timestamp(),
                site_name: payload.site_name,
                event: "site_opened",
            };

            if let Err(err) = post_telemetry(&endpoint, &telemetry_payload).await {
                warn!("Failed to send click telemetry: {err}");
            }
        });
    }

    StatusCode::ACCEPTED.into_response()
}

#[must_use]
pub fn telemetry_destination(state: &Arc<UptimeState>) -> Option<(String, String)> {
    let config_guard = state.config.read().ok()?;
    let endpoint = config_guard.opentelemetry_endpoint.clone()?;
    if endpoint.trim().is_empty() {
        return None;
    }
    Some((endpoint, config_guard.site_name.clone()))
}

async fn post_telemetry(endpoint: &str, payload: &impl Serialize) -> Result<()> {
    let client = reqwest::Client::new();
    let response = client
        .post(endpoint)
        .timeout(std::time::Duration::from_secs(5))
        .json(payload)
        .send()
        .await
        .map_err(|err| {
            crate::error::IronShieldError::Generic(format!("Failed to send telemetry: {err}"))
        })?;

    response.error_for_status().map(|_| ()).map_err(|err| {
        crate::error::IronShieldError::Generic(format!(
            "Telemetry endpoint responded with error status: {err}"
        ))
    })
}

fn current_timestamp() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{routing::post, Router};
    use std::{collections::HashMap, path::PathBuf, sync::RwLock, time::Duration};
    use tokio::sync::{broadcast, mpsc};
    use tokio_util::sync::CancellationToken;

    #[tokio::test]
    async fn usage_event_is_exported_as_otlp_protobuf() {
        use opentelemetry_otlp::WithExportConfig;
        use opentelemetry_proto::tonic::collector::logs::v1::ExportLogsServiceRequest;
        use prost::Message;

        let (sender, mut receiver) = mpsc::unbounded_channel();
        let collector = Router::new().route(
            "/v1/logs",
            post(move |body: axum::body::Bytes| {
                let sender = sender.clone();
                async move {
                    sender.send(body).unwrap();
                    StatusCode::OK
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, collector).await.unwrap() });
        tokio::task::spawn_blocking(move || {
            let exporter = opentelemetry_otlp::LogExporter::builder()
                .with_http()
                .with_endpoint(format!("http://{address}/v1/logs"))
                .build()
                .unwrap();
            let provider = SdkLoggerProvider::builder()
                .with_batch_exporter(exporter)
                .build();
            emit_site_opened(&provider, "Dashboard".into(), "Example".into());
            provider.force_flush().unwrap();
            provider.shutdown().unwrap();
        })
        .await
        .unwrap();

        let bytes = tokio::time::timeout(Duration::from_secs(3), receiver.recv())
            .await
            .unwrap()
            .unwrap();
        let request = ExportLogsServiceRequest::decode(bytes).unwrap();
        let records = &request.resource_logs[0].scope_logs[0].log_records;
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].event_name, "site_opened");
        assert_ne!(records[0].time_unix_nano, 0);
        let attributes = &records[0].attributes;
        assert_eq!(attributes.len(), 2);
        assert!(attributes
            .iter()
            .any(|attribute| attribute.key == "site.name"
                && format!("{:?}", attribute.value).contains("Example")));
        assert!(attributes
            .iter()
            .any(|attribute| attribute.key == "dashboard.name"
                && format!("{:?}", attribute.value).contains("Dashboard")));
        server.abort();
    }

    #[tokio::test]
    async fn configured_click_sends_only_usage_details() {
        let (sender, mut receiver) = mpsc::unbounded_channel();
        let collector = Router::new().route(
            "/",
            post(move |Json(body): Json<serde_json::Value>| {
                let sender = sender.clone();
                async move {
                    sender.send(body).unwrap();
                    StatusCode::ACCEPTED
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, collector).await.unwrap() });
        let mut config: crate::config::Config = json5::from_str(
            r#"{
            site_name: "Test dashboard",
            sites: [{ name: "Example", url: "https://example.com/private?secret=hidden", tags: [] }]
        }"#,
        )
        .unwrap();
        config.opentelemetry_endpoint = Some(format!("http://{address}/"));
        let state = Arc::new(UptimeState {
            config: Arc::new(RwLock::new(config)),
            history: Arc::new(RwLock::new(HashMap::new())),
            config_file_path: PathBuf::new(),
            shutdown_events: broadcast::channel(1).0,
            updates: broadcast::channel(1).0,
            shutdown_token: CancellationToken::new(),
        });

        let response = track_site_click(
            State(Arc::clone(&state)),
            Extension(UsageTelemetry::default()),
            Json(SiteClickEvent {
                site_name: "Example".into(),
            }),
        )
        .await
        .into_response();
        assert_eq!(response.status(), StatusCode::ACCEPTED);
        let event = tokio::time::timeout(Duration::from_secs(3), receiver.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(event["event"], "site_opened");
        assert_eq!(event["site_name"], "Example");
        assert_eq!(event["dashboard_name"], "Test dashboard");
        assert!(event["generated_at"].as_u64().is_some());
        assert_eq!(event.as_object().unwrap().len(), 4);

        let response = track_site_click(
            State(state),
            Extension(UsageTelemetry::default()),
            Json(SiteClickEvent {
                site_name: "Unknown".into(),
            }),
        )
        .await
        .into_response();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert!(
            tokio::time::timeout(Duration::from_millis(100), receiver.recv())
                .await
                .is_err()
        );
        server.abort();
    }
}
