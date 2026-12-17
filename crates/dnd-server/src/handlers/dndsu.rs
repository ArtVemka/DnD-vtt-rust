//! Встроенный справочник dnd.su: поиск, обновление базы, карточки и импорт
//! монстров на карту.
//!
//! Сеть живёт в одном общем [`Client`] (OnceLock), кеш — в `<dataDir>/cache/dndsu`.
//! При падении сети обработчики отдают то, что лежит в кеше, с пометкой.

use std::sync::{Arc, OnceLock};

use dnd_core::dndsu::{self, Category, DndsuCache, DndsuError};
use dnd_core::{content, media, sheet};
use serde_json::{Value, json};
use socketioxide::SocketIo;
use socketioxide::extract::{AckSender, Data, SocketRef};

use super::{require_dm, require_joined};
use crate::table::Table;

fn emit_error(socket: &SocketRef, message: &str) {
    let _ = socket.emit("errorMessage", &json!({ "message": message }));
}

fn ack_error(ack: AckSender, message: &str) {
    let _ = ack.send(&json!({ "ok": false, "error": message }));
}

/// Общий HTTP-клиент справочника: одно соединение на всё приложение.
fn shared_client() -> Result<&'static dndsu::Client, String> {
    static CLIENT: OnceLock<Result<dndsu::Client, String>> = OnceLock::new();
    let result = CLIENT.get_or_init(|| {
        dndsu::Client::new()
            .map_err(|error| error.to_string())
            .map_err(Into::into)
    });
    match result {
        Ok(client) => Ok(client),
        Err(error) => Err(error.clone()),
    }
}

/// Кеш справочника: рядом с кампаниями, иначе во временной папке.
fn cache_for(table: &Table) -> DndsuCache {
    match &table.store {
        Some(store) => DndsuCache::new(store.cache_root().join("dndsu")),
        None => DndsuCache::new(std::env::temp_dir().join("dnd-vtt-dndsu-cache")),
    }
}

fn category_of(data: &Value) -> Result<Category, String> {
    let name = data.get("category").and_then(Value::as_str).unwrap_or("bestiary");
    Category::parse(name).ok_or_else(|| format!("Неизвестный раздел справочника: {name}"))
}

fn include_homebrew(data: &Value) -> bool {
    data.get("includeHomebrew")
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

fn query_of(data: &Value) -> &str {
    data.get("query")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
}

fn monster_grid_size(card: &Value) -> Value {
    json!(dndsu::monster_grid_size(card))
}

pub fn register(socket: &SocketRef, table: Arc<Table>) {
    // Поиск: локальный по кешу; если кеш пуст — один раз тянем индекс с сайта.
    {
        let table = table.clone();
        socket.on(
            "dndsu_search",
            move |socket: SocketRef, Data::<Value>(data), ack: AckSender| {
                let table = table.clone();
                async move {
                    if require_joined(&socket, &table).is_none() {
                        return;
                    }
                    let category = match category_of(&data) {
                        Ok(category) => category,
                        Err(error) => {
                            ack_error(ack, &error);
                            return;
                        }
                    };
                    let homebrew = include_homebrew(&data);
                    let query = query_of(&data).to_string();
                    let cache = cache_for(&table);

                    let mut entries = dndsu::search_local(&cache, category, &query, homebrew);
                    let mut from_cache = true;
                    let mut note: Option<String> = None;
                    // Автообновление индекса только при пустом кеше: иначе
                    // каждый запрос без совпадений тянул бы полный индекс
                    // (защита от спама запросами, ТЗ 3.1).
                    let cache_empty = cache
                        .load_index(category, homebrew)
                        .map_or(true, |cached| cached.is_empty());
                    if entries.is_empty() && cache_empty {
                        match shared_client() {
                            Ok(client) => {
                                match dndsu::refresh_index(client, &cache, category, homebrew).await
                                {
                                    Ok((fresh, _used_cache, degraded)) => {
                                        from_cache = degraded;
                                        if degraded {
                                            note = Some(
                                                "Сеть недоступна, показаны данные из кеша".to_string(),
                                            );
                                        }
                                        entries = dndsu::search_local(&cache, category, &query, homebrew);
                                        if !fresh.is_empty() && !degraded {
                                            from_cache = false;
                                        }
                                    }
                                    Err(error) => {
                                        note = Some(error.to_string());
                                    }
                                }
                            }
                            Err(error) => note = Some(error),
                        }
                    }
                    let _ = ack.send(&json!({
                        "ok": true,
                        "entries": entries,
                        "fromCache": from_cache,
                        "note": note
                    }));
                }
            },
        );
    }

    // Кнопка «Обновить базу»: качает индексы целиком.
    {
        let table = table.clone();
        socket.on(
            "dndsu_refresh_index",
            move |socket: SocketRef, Data::<Value>(data), ack: AckSender| {
                let table = table.clone();
                async move {
                    if require_joined(&socket, &table).is_none() {
                        return;
                    }
                    let category = match category_of(&data) {
                        Ok(category) => category,
                        Err(error) => {
                            ack_error(ack, &error);
                            return;
                        }
                    };
                    let homebrew = include_homebrew(&data);
                    let cache = cache_for(&table);
                    match shared_client() {
                        Ok(client) => {
                            match dndsu::refresh_index(client, &cache, category, homebrew).await {
                                Ok((entries, _used_cache, degraded)) => {
                                    let _ = ack.send(&json!({
                                        "ok": true,
                                        "count": entries.len(),
                                        "fromCache": degraded,
                                        "note": if degraded {
                                            Some("Часть базы загружена из кеша: сеть недоступна")
                                        } else {
                                            None
                                        }
                                    }));
                                }
                                Err(error) => {
                                    ack_error(ack, &error.to_string());
                                }
                            }
                        }
                        Err(error) => ack_error(ack, &error),
                    }
                }
            },
        );
    }

    // Карточка монстра: кеш, иначе сайт.
    {
        let table = table.clone();
        socket.on(
            "dndsu_get_monster",
            move |socket: SocketRef, Data::<Value>(data), ack: AckSender| {
                let table = table.clone();
                async move {
                    if require_joined(&socket, &table).is_none() {
                        return;
                    }
                    get_card_handler(&socket, &table, &data, ack, true).await;
                }
            },
        );
    }

    // Карточка предмета.
    {
        let table = table.clone();
        socket.on(
            "dndsu_get_item",
            move |socket: SocketRef, Data::<Value>(data), ack: AckSender| {
                let table = table.clone();
                async move {
                    if require_joined(&socket, &table).is_none() {
                        return;
                    }
                    get_card_handler(&socket, &table, &data, ack, false).await;
                }
            },
        );
    }

    // «Добавить в бестиарий»: карточка становится NPC приключения.
    {
        let table = table.clone();
        socket.on(
            "dndsu_add_to_bestiary",
            move |socket: SocketRef, io: SocketIo, Data::<Value>(data), ack: AckSender| {
                let table = table.clone();
                async move {
                    if require_dm(&socket, &table).is_none() {
                        ack_error(ack, "Добавлять в бестиарий может только ДМ");
                        return;
                    }
                    let url = data.get("url").and_then(Value::as_str).unwrap_or("").trim();
                    if url.is_empty() {
                        ack_error(ack, "Не указана ссылка на монстра");
                        return;
                    }
                    let cache = cache_for(&table);
                    let client = match shared_client() {
                        Ok(client) => client,
                        Err(error) => {
                            ack_error(ack, &error);
                            return;
                        }
                    };
                    let card = match dndsu::get_monster(client, &cache, url).await {
                        Ok(card) => card,
                        Err(error) => {
                            emit_error(&socket, &error.to_string());
                            ack_error(ack, &error.to_string());
                            return;
                        }
                    };
                    let name = card
                        .get("title_ru")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if name.is_empty() {
                        ack_error(ack, "У карточки нет имени");
                        return;
                    }
                    let key = |value: &str| {
                        value
                            .split_whitespace()
                            .collect::<Vec<_>>()
                            .join(" ")
                            .to_lowercase()
                    };
                    let statblock =
                        sheet::normalize_statblock(&dndsu::monster_statblock_flat(&card));
                    let adventure = {
                        let mut room = table.room.lock().unwrap();
                        if room.adventure.is_none() {
                            room.adventure = Some(sheet::normalize_adventure(&json!({
                                "name": "Приключение",
                                "source": "вручную",
                                "actors": []
                            })));
                        }
                        let adventure = room.adventure.as_mut().unwrap();
                        let wanted = key(&name);
                        let exists = adventure
                            .get("actors")
                            .and_then(Value::as_array)
                            .map(|items| {
                                items.iter().any(|entry| {
                                    key(
                                        entry
                                            .get("name")
                                            .and_then(Value::as_str)
                                            .unwrap_or(""),
                                    ) == wanted
                                })
                            })
                            .unwrap_or(false);
                        if exists {
                            None
                        } else if adventure
                            .get("actors")
                            .and_then(Value::as_array)
                            .map(|items| {
                                items.len() >= dnd_core::sheet::LIMITS.max_adventure_actors as usize
                            })
                            .unwrap_or(false)
                        {
                            Some(("В приключении уже слишком много персонажей", None))
                        } else {
                            let actor = json!({
                                "id": format!("actor-{:08x}", rand::random::<u32>()),
                                "name": name.clone(),
                                "type": "npc",
                                "image": "",
                                "favorite": false,
                                "statblock": statblock.clone(),
                                "sourceId": "dndsu"
                            });
                            if let Some(items) =
                                adventure.get_mut("actors").and_then(Value::as_array_mut)
                            {
                                items.push(actor);
                            }
                            Some(("", Some(adventure.clone())))
                        }
                    };
                    match adventure {
                        Some((error, None)) => {
                            emit_error(&socket, error);
                            ack_error(ack, error);
                        }
                        Some((_, Some(adventure))) => {
                            table.mark_dirty();
                            let _ = io
                                .within("dm-sockets")
                                .emit("adventureUpdated", &adventure)
                                .await;
                            let _ = ack.send(&json!({ "ok": true, "name": name }));
                        }
                        None => {
                            let message = "Такой монстр уже есть в бестиарии";
                            ack_error(ack, message);
                        }
                    }
                }
            },
        );
    }

    // Импорт монстра на карту: только ДМ.
    {
        let table = table.clone();
        socket.on(
            "dndsu_import_monster_to_scene",
            move |socket: SocketRef, io: SocketIo, Data::<Value>(data), ack: AckSender| {
                let table = table.clone();
                async move {
                    if require_dm(&socket, &table).is_none() {
                        ack_error(ack, "Выставить монстра на карту может только ДМ");
                        return;
                    }
                    import_monster(&socket, &io, &table, &data, ack).await;
                }
            },
        );
    }
}

async fn get_card_handler(
    socket: &SocketRef,
    table: &Table,
    data: &Value,
    ack: AckSender,
    monster: bool,
) {
    let url = data.get("url").and_then(Value::as_str).unwrap_or("").trim();
    if url.is_empty() {
        ack_error(ack, "Не указана ссылка на карточку");
        return;
    }
    let cache = cache_for(table);
    let client = match shared_client() {
        Ok(client) => client,
        Err(error) => {
            ack_error(ack, &error);
            return;
        }
    };
    let result = if monster {
        dndsu::get_monster(client, &cache, url).await
    } else {
        dndsu::get_item(client, &cache, url).await
    };
    match result {
        Ok(card) => {
            let _ = ack.send(&json!({ "ok": true, "card": card }));
        }
        Err(DndsuError::BadUrl(url)) => {
            emit_error(socket, "Ссылка ведёт не на dnd.su");
            ack_error(ack, &format!("Ссылка ведёт не на dnd.su: {url}"));
        }
        Err(error) => {
            emit_error(socket, &error.to_string());
            ack_error(ack, &error.to_string());
        }
    }
}

async fn import_monster(socket: &SocketRef, io: &SocketIo, table: &Table, data: &Value, ack: AckSender) {
    let url = data.get("url").and_then(Value::as_str).unwrap_or("").trim();
    if url.is_empty() {
        ack_error(ack, "Не указана ссылка на монстра");
        return;
    }
    let cache = cache_for(table);
    let client = match shared_client() {
        Ok(client) => client,
        Err(error) => {
            ack_error(ack, &error);
            return;
        }
    };
    let card = match dndsu::get_monster(client, &cache, url).await {
        Ok(card) => card,
        Err(error) => {
            emit_error(socket, &error.to_string());
            ack_error(ack, &error.to_string());
            return;
        }
    };

    // Арт монстра кладём в файлы кампании, чтобы Players получили его через
    // обычный /files/ (и P2P), а не ходили на dnd.su сами.
    let mut image: Value = Value::Null;
    let wants_art = data
        .get("spawnOnMap")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    if wants_art {
        if let Some(art_url) = card.get("image_url").and_then(Value::as_str).filter(|text| !text.is_empty()) {
            if let Ok(bytes) = client.get_bytes(art_url).await {
                let format = media::sniff_image_format(&bytes);
                if format.supported {
                    if let (Some(ext), Some(store), Some(campaign_id)) = (
                        format.ext,
                        table.store.as_ref(),
                        table.campaign_id(),
                    ) {
                        match store.save_image(&campaign_id, &bytes, ext) {
                            Ok(name) => image = json!(format!("/files/{name}")),
                            Err(_) => {
                                // Квота или диск: фишка всё равно создаётся, без арта.
                            }
                        }
                    }
                }
            }
        }
    }

    let statblock = sheet::normalize_statblock(&dndsu::monster_statblock_flat(&card));
    let hp_value = card.get("hp_avg").and_then(Value::as_i64).unwrap_or(1);
    let ac_value = card.get("armor_class_value").and_then(Value::as_i64);

    let map_type = {
        let requested = data.get("mapType").and_then(Value::as_str).unwrap_or("");
        if dnd_core::rules::MAP_TYPES.contains(&requested) {
            requested.to_string()
        } else {
            table
                .room
                .lock()
                .unwrap()
                .active_map
                .clone()
                .unwrap_or_else(|| "battle".to_string())
        }
    };
    let map_id = sheet::sanitize_text(data.get("mapId").unwrap_or(&Value::Null), 80);
    let base_x = sheet::clamp_number(data.get("x").unwrap_or(&Value::Null), 0.0, 1.0, 0.5);
    let base_y = sheet::clamp_number(data.get("y").unwrap_or(&Value::Null), 0.0, 1.0, 0.5);
    let requested = sheet::clamp_int(data.get("count").unwrap_or(&Value::Null), 1, 20, 1) as usize;

    let mut payloads = Vec::new();
    let error = {
        let mut room = table.room.lock().unwrap();
        if room.tokens.len() >= dnd_core::sheet::LIMITS.max_tokens as usize {
            Some("Слишком много фишек на столе".to_string())
        } else {
            let free = dnd_core::sheet::LIMITS.max_tokens as usize - room.tokens.len();
            let count = requested.min(free);
            let rows = count.div_ceil(3);
            let mut created = Vec::new();
            for index in 0..count {
                let x = sheet::clamp_number(
                    &json!(base_x + ((index % 3) as f64 - 1.0) * 0.05),
                    0.02,
                    0.98,
                    0.5,
                );
                let y = sheet::clamp_number(
                    &json!(base_y + ((index / 3) as f64 - (rows as f64 - 1.0) / 2.0) * 0.05),
                    0.02,
                    0.98,
                    0.5,
                );
                let token = json!({
                    "id": content::new_token_id(),
                    "name": card.get("title_ru").cloned().unwrap_or(json!("Монстр")),
                    "mapType": map_type,
                    "mapId": map_id,
                    "x": x,
                    "y": y,
                    "imageUrl": image,
                    "imageZoom": json!(1),
                    "imageX": json!(0),
                    "imageY": json!(0),
                    "assignedPlayerId": Value::Null,
                    "side": "enemy",
                    "armorClass": ac_value.map(|value| json!(value)).unwrap_or(Value::Null),
                    "attackBonus": 0,
                    "movedCells": 0,
                    "hidden": true,
                    "color": "#c96f4a",
                    "size": monster_grid_size(&card),
                    "maxHp": json!(hp_value),
                    "hp": json!(hp_value),
                    "conditions": [],
                    "damageResistances": [],
                    "damageVulnerabilities": [],
                    "damageImmunities": [],
                    "vision": 0,
                    "statblock": statblock
                });
                let token_value = room.normalize_token(&token);
                room.tokens.push(token_value.clone());
                payloads.push(room.token_for_viewer(&token_value, true));
                created.push(token_value);
            }
            let _ = created;
            None
        }
    };
    if let Some(message) = error {
        emit_error(socket, &message);
        ack_error(ack, &message);
        return;
    }
    table.mark_dirty();
    for payload in payloads {
        let _ = io.within("dm-sockets").emit("tokenCreated", &payload).await;
    }
    let _ = ack.send(&json!({ "ok": true, "card": card }));
}
