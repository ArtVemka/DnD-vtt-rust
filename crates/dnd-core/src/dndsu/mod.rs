//! Встроенный справочник dnd.su: поиск, индекс и карточки монстров и предметов.
//!
//! Сеть ходит только через [`Client`] с троттлингом, всё остальное — чистые
//! функции разбора и дисковый кеш. Ошибки возвращаются по-русски и показываются
//! в UI как есть: при отсутствии сети работает кеш.

pub mod cache;
pub mod notation;
pub mod parse;

use std::time::{Duration, Instant};

use serde_json::{Value, json};

pub use cache::DndsuCache;
use notation::normalize_dice_text;
use parse::{card_id_from_url, parse_index, parse_item_card, parse_monster_card};

/// Базовый адрес сайта.
pub const BASE_URL: &str = "https://dnd.su";
/// Потолок скачиваемого арта: 12 МБ хватает любому портрету, обрываем мусорные ответы.
pub const MAX_ART_BYTES: u64 = 12 * 1024 * 1024;

const USER_AGENT: &str = "DnD-vtt-rust/1.0 (offline VTT; cache + search)";

/// Пауза между запросами к сайту: не спащим чужой сервер.
const MIN_REQUEST_GAP: Duration = Duration::from_millis(400);

/// Таймаут одного запроса.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

/// Каталог справочника.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Category {
    Bestiary,
    Items,
}

impl Category {
    pub fn slug(self) -> &'static str {
        match self {
            Category::Bestiary => "bestiary",
            Category::Items => "items",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        match name.to_ascii_lowercase().as_str() {
            "bestiary" | "monsters" => Some(Category::Bestiary),
            "items" => Some(Category::Items),
            _ => None,
        }
    }
}

/// Ошибки справочника. Все тексты уходят в UI дословно.
#[derive(Debug)]
pub enum DndsuError {
    Network(String),
    Parse(parse::ParseError),
    BadUrl(String),
    Io(std::io::Error),
}

impl std::fmt::Display for DndsuError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DndsuError::Network(text) => f.write_str(text),
            DndsuError::Parse(err) => write!(f, "{err}"),
            DndsuError::BadUrl(url) => write!(f, "Ссылка не с dnd.su: {url}"),
            DndsuError::Io(err) => write!(f, "Ошибка файловой системы: {err}"),
        }
    }
}

impl std::error::Error for DndsuError {}

impl From<parse::ParseError> for DndsuError {
    fn from(err: parse::ParseError) -> Self {
        DndsuError::Parse(err)
    }
}

pub type DndsuResult<T> = Result<T, DndsuError>;

fn network_error(err: &reqwest::Error) -> DndsuError {
    if err.is_timeout() {
        DndsuError::Network(
            "dnd.su не ответил вовремя. Проверьте соединение; если есть кеш, поиск продолжит работать.".to_string(),
        )
    } else if err.is_connect() {
        DndsuError::Network(
            "Не удалось соединиться с dnd.su. Проверьте соединение; кеш работает без сети.".to_string(),
        )
    } else {
        DndsuError::Network(format!("Ошибка сети при запросе к dnd.su: {err}"))
    }
}

/// HTTP-клиент с одним User-Agent, таймаутом и паузой между запросами.
pub struct Client {
    http: reqwest::Client,
    last_request: std::sync::Mutex<Option<Instant>>,
}

impl Client {
    pub fn new() -> DndsuResult<Self> {
        let http = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .timeout(REQUEST_TIMEOUT)
            .build()
            .map_err(|err| DndsuError::Network(format!("Не удалось создать HTTP-клиент: {err}")))?;
        Ok(Self {
            http,
            last_request: std::sync::Mutex::new(None),
        })
    }

    /// Пауза, чтобы не долбить сайт чаще, чем раз в [`MIN_REQUEST_GAP`].
    async fn throttle(&self) {
        let wait = {
            let last = self.last_request.lock().unwrap_or_else(|err| err.into_inner());
            match *last {
                Some(instant) => instant.elapsed(),
                None => Duration::from_secs(0),
            }
        };
        if wait < MIN_REQUEST_GAP {
            tokio::time::sleep(MIN_REQUEST_GAP - wait).await;
        }
        let mut last = self.last_request.lock().unwrap_or_else(|err| err.into_inner());
        *last = Some(Instant::now());
    }

    /// GET страницы dnd.su как текст.
    pub async fn get_html(&self, url: &str) -> DndsuResult<String> {
        self.throttle().await;
        let response = self
            .http
            .get(url)
            .send()
            .await
            .map_err(|err| network_error(&err))?;
        if !response.status().is_success() {
            return Err(DndsuError::Network(format!(
                "dnd.su ответил кодом {} для {url}",
                response.status().as_u16()
            )));
        }
        response
            .text()
            .await
            .map_err(|err| DndsuError::Network(format!("Не удалось прочитать ответ dnd.su: {err}")))
    }

    /// GET картинки с dnd.su (галерея) как байты. Арты ограничены лимитом:
    /// URL приходит из HTML страницы, чужой «картинке» не даём съесть память.
    pub async fn get_bytes(&self, url: &str) -> DndsuResult<Vec<u8>> {
        self.throttle().await;
        let response = self
            .http
            .get(url)
            .send()
            .await
            .map_err(|err| network_error(&err))?;
        if !response.status().is_success() {
            return Err(DndsuError::Network(format!(
                "dnd.su ответил кодом {} для {url}",
                response.status().as_u16()
            )));
        }
        if response.content_length().unwrap_or(0) > MAX_ART_BYTES {
            return Err(DndsuError::Network(format!(
                "картинка больше {} МБ: {url}",
                MAX_ART_BYTES / 1024 / 1024
            )));
        }
        let bytes = response
            .bytes()
            .await
            .map_err(|err| DndsuError::Network(format!("Не удалось скачать картинку: {err}")))?;
        if bytes.len() as u64 > MAX_ART_BYTES {
            return Err(DndsuError::Network(format!(
                "картинка больше {} МБ: {url}",
                MAX_ART_BYTES / 1024 / 1024
            )));
        }
        Ok(bytes.to_vec())
    }
}

/// Полный список ссылок раздела: официальный, плюс homebrew при флаге.
/// Кеш обновляется; сеть падает — возвращается ошибка, старый кеш не трогается.
/// Индекс раздела: сначала сеть, при ошибке — старый кеш.
/// Возвращает (entries, взят ли из кеша, были ли сетевые ошибки).
pub async fn refresh_index(
    client: &Client,
    cache: &DndsuCache,
    category: Category,
    include_homebrew: bool,
) -> DndsuResult<(Vec<Value>, bool, bool)> {
    let mut merged: Vec<Value> = Vec::new();
    let mut used_cache = false;
    let mut degraded = false;
    for homebrew in [false, true] {
        if homebrew && !include_homebrew {
            continue;
        }
        let url = format!(
            "{BASE_URL}{prefix}/piece/{slug}/index-list/",
            prefix = if homebrew { "/homebrew" } else { "" },
            slug = category.slug()
        );
        match client.get_html(&url).await {
            Ok(html) => {
                match parse_index(&html, category.slug(), BASE_URL, homebrew) {
                    Ok(entries) => {
                        let _ = cache.save_index(category, homebrew, &entries);
                        merged.extend(entries);
                    }
                    // Вёрстка сломалась: не стираем рабочий кеш.
                    Err(_) => {
                        if let Some(cached) = cache.load_index(category, homebrew) {
                            if !cached.is_empty() {
                                merged.extend(cached);
                                used_cache = true;
                            }
                        }
                    }
                }
            }
            Err(_) => {
                if let Some(cached) = cache.load_index(category, homebrew) {
                    if !cached.is_empty() {
                        merged.extend(cached);
                        used_cache = true;
                        degraded = true;
                    }
                }
            }
        }
    }
    if merged.is_empty() {
        return Err(DndsuError::Network(
            "Индекс dnd.su пуст и кеша нет. Обновите базу при подключении к сети.".to_string(),
        ));
    }
    Ok((merged, used_cache, degraded))
}

/// Локальный поиск по кешу без сети: регистронезависимо по RU и EN.
pub fn search_local(cache: &DndsuCache, category: Category, query: &str, include_homebrew: bool) -> Vec<Value> {
    let needle = query.trim().to_lowercase();
    let mut out = Vec::new();
    let sources: Vec<(Vec<Value>, bool)> = if include_homebrew {
        vec![
            (cache.load_index(category, false).unwrap_or_default(), false),
            (cache.load_index(category, true).unwrap_or_default(), true),
        ]
    } else {
        vec![(cache.load_index(category, false).unwrap_or_default(), false)]
    };
    for (entries, _) in sources {
        for entry in entries {
            if needle.is_empty() {
                out.push(entry);
                continue;
            }
            let ru = entry.get("title_ru").and_then(Value::as_str).unwrap_or("");
            let en = entry.get("title_en").and_then(Value::as_str).unwrap_or("");
            if ru.to_lowercase().contains(&needle) || en.to_lowercase().contains(&needle) {
                out.push(entry);
            }
        }
    }
    out
}

/// Строгая проверка адреса dnd.su. Префиксный `starts_with("https://dnd.su")`
/// пропускал `https://dnd.su.evil.com` и `https://dnd.su@evil.com` (userinfo до @),
/// то есть запрос уходил на чужой сервер от имени нашего клиента.
/// Требуем scheme https, хост `dnd.su` или `www.dnd.su` и пустой userinfo.
pub fn is_dndsu_url(url: &str) -> bool {
    match url::Url::parse(url) {
        Ok(parsed) => {
            parsed.scheme() == "https"
                && matches!(parsed.host_str(), Some("dnd.su") | Some("www.dnd.su"))
                && parsed.username().is_empty()
                && parsed.password().is_none()
        }
        Err(_) => false,
    }
}

/// Карточка монстра: из кеша или с сайта.
pub async fn get_monster(client: &Client, cache: &DndsuCache, url: &str) -> DndsuResult<Value> {
    get_card(client, cache, Category::Bestiary, url, parse_monster_card, "монстра").await
}

/// Карточка предмета: из кеша или с сайта.
pub async fn get_item(client: &Client, cache: &DndsuCache, url: &str) -> DndsuResult<Value> {
    get_card(client, cache, Category::Items, url, parse_item_card, "предмета").await
}

async fn get_card(
    client: &Client,
    cache: &DndsuCache,
    category: Category,
    url: &str,
    parser: fn(&str) -> Result<Value, parse::ParseError>,
    kind: &str,
) -> DndsuResult<Value> {
    if !is_dndsu_url(url) {
        return Err(DndsuError::BadUrl(url.to_string()));
    }
    let Some(id) = card_id_from_url(url, category.slug()) else {
        return Err(DndsuError::BadUrl(url.to_string()));
    };
    let homebrew = url.contains("/homebrew/");
    if let Some(card) = cache.load_card(category, &id, homebrew) {
        return Ok(card);
    }
    let html = client.get_html(url).await?;
    let card = parser(&html).map_err(DndsuError::Parse)?;
    let _ = cache.save_card(category, &id, homebrew, &card);
    let _ = kind;
    Ok(card)
}

/// Карточка монстра → статблок в формате `normalize_statblock` из `sheet.rs`.
pub fn monster_statblock(card: &Value) -> Value {
    let hp_text = format_hp(card);
    let abilities = json!({
        "str": card.get("abilities").and_then(|a| a.get("str")).cloned().unwrap_or(Value::Null),
        "dex": card.get("abilities").and_then(|a| a.get("dex")).cloned().unwrap_or(Value::Null),
        "con": card.get("abilities").and_then(|a| a.get("con")).cloned().unwrap_or(Value::Null),
        "int": card.get("abilities").and_then(|a| a.get("int")).cloned().unwrap_or(Value::Null),
        "wis": card.get("abilities").and_then(|a| a.get("wis")).cloned().unwrap_or(Value::Null),
        "cha": card.get("abilities").and_then(|a| a.get("cha")).cloned().unwrap_or(Value::Null),
    });
    let mut attacks = Vec::new();
    if let Some(list) = card.get("actions").and_then(Value::as_array) {
        for line in list {
            if let Some(text) = line.as_str() {
                if let Some((name, formula)) = split_action(text) {
                    attacks.push(json!({ "name": name, "formula": formula }));
                }
            }
        }
    }
    json!({
        "ac": card.get("armor_class").cloned().unwrap_or(Value::Null),
        "hp": hp_text,
        "speed": card.get("speed").cloned().unwrap_or(Value::Null),
        "cr": card.get("cr").cloned().unwrap_or(Value::Null),
        "size": card.get("size").cloned().unwrap_or(Value::Null),
        "abilities": abilities,
        "attacks": attacks,
        "notes": build_notes(card)
    })
}

fn build_notes(card: &Value) -> Vec<Value> {
    let mut notes: Vec<Value> = Vec::new();
    for field in [
        ("monster_type", "Вид"),
        ("alignment", "Мировоззрение"),
        ("senses", "Чувства"),
        ("languages", "Языки"),
        ("saves", "Спасброски"),
        ("skills", "Навыки"),
    ] {
        if let Some(text) = card.get(field.0).and_then(Value::as_str).filter(|text| !text.is_empty()) {
            notes.push(json!({ "label": field.1, "text": normalize_dice_text(text) }));
        }
    }
    for feature_group in [
        ("traits", "Особенности"),
        ("bonus_actions", "Бонусные действия"),
        ("reactions", "Реакции"),
        ("legendary_actions", "Легендарные действия"),
    ] {
        if let Some(list) = card.get(feature_group.0).and_then(Value::as_array) {
            for line in list {
                if let Some(text) = line.as_str().filter(|text| !text.is_empty()) {
                    notes.push(json!({ "label": feature_group.1, "text": normalize_dice_text(text) }));
                }
            }
        }
    }
    notes
}

/// Строка ХП: «11 (2d6+4)» или просто «11».
pub fn format_hp(card: &Value) -> String {
    let avg = card.get("hp_avg").and_then(Value::as_i64);
    let formula = card.get("hp_formula").and_then(Value::as_str).unwrap_or("");
    match (avg, formula) {
        (Some(value), f) if !f.is_empty() => format!("{value} ({f})"),
        (Some(value), _) => format!("{value}"),
        (None, f) if !f.is_empty() => f.to_string(),
        (None, _) => String::new(),
    }
}

/// «Multiattack. Делает две атаки кинжалом...» → (название, формула).
///
/// Формула — первый найденный бросок в тексте; название — всё до первой точки.
fn split_action(text: &str) -> Option<(String, String)> {
    let formula = extract_first_formula(text);
    if formula.is_empty() {
        return None;
    }
    let name = text
        .split('.')
        .next()
        .unwrap_or(text)
        .split(':')
        .next()
        .unwrap_or(text)
        .trim();
    if name.is_empty() {
        return None;
    }
    Some((name.to_string(), formula))
}

/// Первый бросок `NdM+mod` в тексте (после конвертации «к» → «d»).
fn extract_first_formula(text: &str) -> String {
    let unified = notation::normalize_dice_text(text);
    let chars: Vec<char> = unified.chars().collect();
    let mut index = 0;
    while index < chars.len() {
        if chars[index].is_ascii_digit() {
            let start = index;
            let mut cursor = index;
            while cursor < chars.len() && chars[cursor].is_ascii_digit() {
                cursor += 1;
            }
            if cursor < chars.len() && (chars[cursor] == 'd' || chars[cursor] == 'D') {
                let mut tail = cursor + 1;
                let mut sides = String::new();
                while tail < chars.len() && chars[tail].is_ascii_digit() {
                    sides.push(chars[tail]);
                    tail += 1;
                }
                if !sides.is_empty() {
                    let count: String = chars[start..cursor].iter().collect();
                    let mut modifier = String::new();
                    if tail < chars.len() && (chars[tail] == '+' || chars[tail] == '-') {
                        modifier.push(chars[tail]);
                        tail += 1;
                        while tail < chars.len() && chars[tail].is_ascii_digit() {
                            modifier.push(chars[tail]);
                            tail += 1;
                        }
                    }
                    return format!("{count}d{sides}{modifier}");
                }
            }
            index = cursor;
            continue;
        }
        index += 1;
    }
    String::new()
}

/// Карточка монстра → статблок в формате приключения (`sheet::Statblock`):
/// числа числами, весь текст склеен в строки. Его принимают фишка и бестиарий.
pub fn monster_statblock_flat(card: &Value) -> Value {
    let ability = |key: &str| {
        card.get("abilities")
            .and_then(|abilities| abilities.get(key))
            .and_then(Value::as_i64)
            .unwrap_or(10)
    };
    let mut attacks = Vec::new();
    if let Some(lines) = card.get("actions").and_then(Value::as_array) {
        for line in lines {
            if let Some(text) = line.as_str().filter(|text| !text.trim().is_empty()) {
                attacks.push(normalize_dice_text(text));
            }
        }
    }
    let mut notes = Vec::new();
    for (field, label) in [
        ("monster_type", "Вид"),
        ("alignment", "Мировоззрение"),
        ("senses", "Чувства"),
        ("languages", "Языки"),
        ("saves", "Спасброски"),
        ("skills", "Навыки"),
    ] {
        if let Some(text) = card.get(field).and_then(Value::as_str).filter(|text| !text.is_empty()) {
            notes.push(format!("{label}: {}", normalize_dice_text(text)));
        }
    }
    for (field, label) in [
        ("traits", "Особенности"),
        ("bonus_actions", "Бонусные действия"),
        ("reactions", "Реакции"),
        ("legendary_actions", "Легендарные действия"),
    ] {
        if let Some(lines) = card.get(field).and_then(Value::as_array) {
            for line in lines {
                if let Some(text) = line.as_str().filter(|text| !text.trim().is_empty()) {
                    notes.push(format!("{label}: {}", normalize_dice_text(text)));
                }
            }
        }
    }
    for (field, label) in [
        ("resistances", "Сопротивления"),
        ("vulnerabilities", "Уязвимости"),
        ("immunities", "Иммунитеты"),
    ] {
        if let Some(text) = card.get(field).and_then(Value::as_str).filter(|text| !text.is_empty()) {
            notes.push(format!("{label}: {text}"));
        }
    }
    json!({
        "ac": card.get("armor_class_value").cloned().unwrap_or(Value::Null),
        "hp": card.get("hp_avg").cloned().unwrap_or(Value::Null),
        "speed": card.get("speed").cloned().unwrap_or(Value::Null),
        "size": json!(monster_grid_size(card)),
        "cr": card.get("cr").cloned().unwrap_or(Value::Null),
        "abilities": json!({
            "str": ability("str"),
            "dex": ability("dex"),
            "con": ability("con"),
            "int": ability("int"),
            "wis": ability("wis"),
            "cha": ability("cha")
        }),
        "attacks": attacks.join("; "),
        "notes": notes.join("\n")
    })
}

/// Размер монстра в клетках. Фишки дробного размера движок не поддерживает,
/// поэтому Крошечный встаёт в одну клетку, как и в импорте приключения.
pub fn monster_grid_size(card: &Value) -> i64 {
    match card.get("size").and_then(Value::as_str).unwrap_or("") {
        "Крошечный" | "Маленький" | "Средний" | "Маленький или средний"
        | "Маленький рой крошечных" | "Средний рой крошечных" => 1,
        "Большой" | "Большой рой крошечных" | "Большой рой маленьких" => 2,
        "Огромный" => 3,
        "Громадный" => 4,
        _ => 1,
    }
}

/// Карточка монстра → параметры фишки для `normalize_token` (только размер и
/// ХП; полный статблок сервер добавляет сам).
pub fn monster_token_defaults(card: &Value, base: &Value) -> Value {
    let grid_size = json!(monster_grid_size(card));
    let hp_value = card.get("hp_avg").and_then(Value::as_i64).unwrap_or(1);
    let mut token = base.clone();
    token["name"] = json!(card.get("title_ru").and_then(Value::as_str).unwrap_or("Монстр"));
    token["size"] = grid_size;
    token["hp"] = json!(hp_value);
    token["maxHp"] = json!(hp_value);
    token["statblock"] = monster_statblock(card);
    token
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hp_format() {
        let card = json!({ "hp_avg": 11, "hp_formula": "2d6+4" });
        assert_eq!(format_hp(&card), "11 (2d6+4)");
        let card = json!({ "hp_avg": 7, "hp_formula": "" });
        assert_eq!(format_hp(&card), "7");
    }

    #[test]
    fn action_formula_split() {
        let (name, formula) =
            split_action("Multiattack. Делает две атаки кинжалом: 1d4+3 колющего урона.").unwrap();
        assert_eq!(formula, "1d4+3");
        assert!(name.starts_with("Multiattack"));
    }

    #[test]
    fn extract_formula_from_russian_text() {
        assert_eq!(extract_first_formula("Попадание: 5 (1к6 + 2) рубящего урона."), "1d6+2");
        assert_eq!(extract_first_formula("Без броска"), "");
    }

    #[test]
    fn url_check_rejects_lookalike_hosts() {
        assert!(is_dndsu_url("https://dnd.su/bestiary/4-goblin/"));
        assert!(is_dndsu_url("https://dnd.su/items/2558-potion-of-healing/"));
        assert!(is_dndsu_url("https://www.dnd.su/bestiary/4/"));
        // Поддомен-обманка и userinfo до @: хост не dnd.su.
        assert!(!is_dndsu_url("https://dnd.su.evil.com/bestiary/4/"));
        assert!(!is_dndsu_url("https://dnd.su@evil.com/bestiary/4/"));
        assert!(!is_dndsu_url("https://evil.com/bestiary/4/"));
        assert!(!is_dndsu_url("http://dnd.su/bestiary/4/"));
        assert!(!is_dndsu_url("https://user:pass@dnd.su/bestiary/4/"));
        assert!(!is_dndsu_url("https://dnd.su.evil.com"));
        assert!(!is_dndsu_url("not a url"));
    }

    #[test]
    fn card_id_extraction() {
        assert_eq!(card_id_from_url("https://dnd.su/bestiary/4-goblin/", "bestiary").as_deref(), Some("4"));
        assert_eq!(card_id_from_url("https://dnd.su/items/2558-potion-of-healing/", "items").as_deref(), Some("2558"));
        assert_eq!(card_id_from_url("https://evil.example/bestiary/4/", "bestiary"), None);
    }
}
