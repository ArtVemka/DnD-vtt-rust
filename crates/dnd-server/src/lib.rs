//! Realtime table server: axum + Socket.IO + campaign storage.
//!
//! The reference (E:\DnD\server) stays the behaviour oracle; parity is checked
//! by `tools/` scripts against the exact renderer client.

pub mod auth;
pub mod handlers;
pub mod net;
pub mod table;

use std::sync::Arc;

use axum::Router;
use axum::extract::{Path, Request, State};
use axum::http::{Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde_json::{Value, json};
use tower::ServiceExt;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};

use table::Table;

/// Единственные источники, которым разрешено общаться со столом из браузера:
/// окна Tauri (главное, журнал, лист). `CorsLayer::permissive()` открывал стол
/// любой webpage: она могла просканировать 127.0.0.1:32100..32164, войти
/// анонимным игроком без ключа и читать чат и карту. Origin-guard ниже проверяет
/// заголовок и на websocket-upgrade, где CORS не работает.
pub const ALLOWED_ORIGINS: [&str; 2] = ["http://tauri.localhost", "https://tauri.localhost"];

fn origin_allowed(value: &str) -> bool {
    ALLOWED_ORIGINS.contains(&value)
}

async fn origin_guard(req: Request, next: axum::middleware::Next) -> Response {
    let allowed = match req.headers().get(header::ORIGIN) {
        None => true,
        Some(value) => value
            .to_str()
            .map(origin_allowed)
            .unwrap_or(false),
    };
    if allowed {
        next.run(req).await
    } else {
        StatusCode::FORBIDDEN.into_response()
    }
}

pub fn create_app(table: Arc<Table>, static_dir: &str) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(
            ALLOWED_ORIGINS
                .iter()
                .map(|origin| origin.parse().expect("валидный Origin"))
                .collect::<Vec<_>>(),
        )
        .allow_methods([Method::GET, Method::POST])
        .allow_headers(Any);
    Router::new()
        .route("/", get(root))
        .route("/api/info", get(info))
        .route("/files/{name}", get(files))
        .fallback_service(ServeDir::new(static_dir))
        .layer(axum::middleware::from_fn(origin_guard))
        .layer(cors)
        .with_state(table)
}

async fn root(State(table): State<Arc<Table>>) -> Response {
    let name = {
        let room = table.room.lock().unwrap();
        room.campaign
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("Кампания")
            .to_string()
    };
    (
        [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
        format!("Стол D&D «{name}» работает.\nПодключайтесь через приложение.\n"),
    )
        .into_response()
}

async fn info(State(table): State<Arc<Table>>) -> Response {
    let (id, name, players) = {
        let room = table.room.lock().unwrap();
        (
            room.campaign.get("id").cloned().unwrap_or(Value::Null),
            room.campaign.get("name").cloned().unwrap_or(Value::Null),
            room.players.len(),
        )
    };
    axum::Json(json!({
        "ok": true,
        "campaign": { "id": id, "name": name },
        "players": players
    }))
    .into_response()
}

/// Serves an uploaded map, token image or sound from the campaign folder.
/// Стримит файл с диска (ServeFile), а не читает его целиком в память: квота
/// 512 МБ, один большой звук или карта не должны съедать ОЗУ сервера.
/// ServeFile заодно отдаёт Range-запросы и кэширует по ETag.
async fn files(
    State(table): State<Arc<Table>>,
    Path(name): Path<String>,
    req: Request,
) -> Response {
    let Some(store) = &table.store else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Some(campaign_id) = table.campaign_id() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(path) = store.file_path(&campaign_id, &name) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    match ServeFile::new(&path).oneshot(req).await {
        Ok(response) => {
            let (mut parts, body) = response.into_parts();
            // Имена файлов неизменяемы, браузеру можно кэшировать год.
            parts.headers.insert(
                header::CACHE_CONTROL,
                header::HeaderValue::from_static("public, max-age=31536000, immutable"),
            );
            // Свой MIME-справочник важнее догадок ServeFile (webm у нас звук,
            // а не видео).
            parts.headers.insert(
                header::CONTENT_TYPE,
                header::HeaderValue::from_str(mime_for(&name)).expect("валидный MIME"),
            );
            axum::response::Response::from_parts(parts, axum::body::Body::new(body)).into_response()
        }
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_tauri_origins_pass() {
        assert!(origin_allowed("http://tauri.localhost"));
        assert!(origin_allowed("https://tauri.localhost"));
        assert!(!origin_allowed("https://evil.com"));
        assert!(!origin_allowed("http://localhost:3000"));
        assert!(!origin_allowed("http://tauri.localhost.evil.com"));
        assert!(!origin_allowed(""));
    }
}

fn mime_for(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "mp3" => "audio/mpeg",
        "ogg" | "oga" => "audio/ogg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "webm" => "audio/webm",
        "flac" => "audio/flac",
        _ => "application/octet-stream",
    }
}
