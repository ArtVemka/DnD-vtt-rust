//! Socket event handlers, grouped by domain.
//!
//! Every module registers its own events in `register`; `table.rs` calls
//! `register` once per connection after `joinRoom` handlers are installed.

pub mod combat;
pub mod dndsu;
pub mod journal;
pub mod maps;
pub mod misc;
pub mod sheets;
pub mod tokens;

use std::sync::Arc;
use std::time::{Duration, Instant};

use dnd_core::room::{ROLE_DM, RoomState, Viewer};
use serde_json::{Value, json};
use socketioxide::SocketIo;
use socketioxide::extract::SocketRef;

use crate::table::{RateWindow, Session, Table};

/// Не больше RATE_LIMIT_PER_SEC событий в секунду на одно соединение.
/// С запасом над легитимным флудом (перетаскивание фишек ~60/с), но режет
/// floods на тысячи событий в секунду.
pub const RATE_LIMIT_PER_SEC: u32 = 120;

/// True, если соединение укладывается в окно. При превышении событие
/// молча отбрасывается (errorMessage слать нельзя: флудер заставит
/// сервер слать ответ на каждый пакет). fn pure enough for unit tests.
fn allow_rate(table: &Table, socket_id: &str) -> bool {
    let mut map = table.rate.lock().unwrap();
    let entry = map.entry(socket_id.to_string()).or_insert(RateWindow {
        count: 0,
        started: Instant::now(),
    });
    if entry.started.elapsed() >= Duration::from_secs(1) {
        entry.count = 0;
        entry.started = Instant::now();
    }
    entry.count += 1;
    entry.count <= RATE_LIMIT_PER_SEC
}

/// Снимок отменяемого состояния. Единственная копия: её используют
/// push_undo и стеки undo/redo (перед переключением стека текущее
/// состояние кладётся в обратный стек).
pub(super) fn current_snapshot(room: &RoomState) -> Value {
    json!({
        "maps": room.maps.clone(),
        "tokens": room.tokens.clone(),
        "initiative": room.initiative.clone(),
        "activeMap": room.active_map.clone(),
        "activeMapId": room.active_map_id.clone(),
        "journal": room.journal.clone(),
        "journalEntries": room.journal_entries.clone(),
        "inventory": room.inventory.clone(),
        "inventoryCoins": room.inventory_coins.clone(),
        "gameTime": room.game_time.clone(),
        "calendarMonths": room.calendar_months.clone(),
        "calendarEvents": room.calendar_events.clone(),
    })
}

/// Снимок перед действием ДМ (стек до 50 кадров). Новое действие
/// обнуляет redo-стек.
pub(super) fn push_undo(room: &mut RoomState) {
    room.redo_stack.clear();
    room.undo_stack.push(current_snapshot(room));
    if room.undo_stack.len() > 50 {
        room.undo_stack.remove(0);
    }
}

pub fn register(socket: &SocketRef, table: Arc<Table>) {
    combat::register(socket, table.clone());
    dndsu::register(socket, table.clone());
    journal::register(socket, table.clone());
    maps::register(socket, table.clone());
    misc::register(socket, table.clone());
    sheets::register(socket, table.clone());
    tokens::register(socket, table);
}

pub fn session_of(table: &Table, socket: &SocketRef) -> Option<Session> {
    table
        .sessions
        .lock()
        .unwrap()
        .get(&socket.id.to_string())
        .cloned()
}

pub fn require_joined(socket: &SocketRef, table: &Table) -> Option<Session> {
    let session = session_of(table, socket);
    match session {
        Some(session) if !session.role.is_empty() => {
            if !allow_rate(table, &socket.id.to_string()) {
                tracing::warn!(
                    "rate limit: соединение {} превысило {} событий/с, событие отброшено",
                    socket.id,
                    RATE_LIMIT_PER_SEC
                );
                return None;
            }
            Some(session)
        }
        _ => {
            let _ = socket.emit(
                "errorMessage",
                &json!({ "message": "Сначала подключитесь к столу" }),
            );
            None
        }
    }
}

pub fn require_dm(socket: &SocketRef, table: &Table) -> Option<Session> {
    let session = require_joined(socket, table)?;
    if session.role != ROLE_DM {
        let _ = socket.emit(
            "errorMessage",
            &json!({ "message": "Это действие доступно только ДМ" }),
        );
        return None;
    }
    Some(session)
}

pub fn viewer_of(session: &Session) -> Viewer {
    Viewer {
        player_id: session.player_id.clone(),
        role: session.role.clone(),
    }
}

pub async fn broadcast_players(io: &SocketIo, table: &Arc<Table>) {
    crate::table::broadcast_players(io, table).await;
}

pub fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or_default()
}

pub fn error_text(data: &Value, key: &str) -> String {
    data.get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use dnd_core::room::RoomState;

    #[test]
    fn rate_limit_drops_events_over_the_window() {
        let table = Table::new(
            RoomState::new(json!({ "id": "abcd", "name": "Тест" })),
            "secret".to_string(),
            None,
        );
        for _ in 0..RATE_LIMIT_PER_SEC {
            assert!(allow_rate(&table, "sock1"));
        }
        // Превышение окна отбрасывается.
        assert!(!allow_rate(&table, "sock1"));
        // У каждого соединения своё окно.
        assert!(allow_rate(&table, "sock2"));
    }
}
