//! Разбор HTML dnd.su: карточка монстра, карточка предмета и индекс списка.
//!
//! Всё на `scraper`, чистые функции от строки: тесты гоняются на снимках
//! реальных страниц, сеть тут не нужна.

use scraper::{ElementRef, Html, Selector};
use serde_json::{Value, json};

use super::notation::normalize_dice_text;

/// Ошибка разбора: текст уходит прямо в UI, поэтому по-русски.
#[derive(Debug, Clone)]
pub struct ParseError(pub String);

impl std::fmt::Display for ParseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ParseError {}

type PResult<T> = Result<T, ParseError>;

fn bad(text: impl Into<String>) -> ParseError {
    ParseError(text.into())
}

fn parse_sel(css: &str, what: &str) -> Result<Selector, ParseError> {
    Selector::parse(css).map_err(|_| bad(format!("Селектор «{css}» ({what}) сломан")))
}

/// Текст элемента (вложенные теги включительно), пробелы схлопнуты.
fn element_text(element: ElementRef) -> String {
    collapse_spaces(&element.text().collect::<String>())
}

/// Схлопывает пробелы и переносы строк. «?» от подсказок `<sup>` убирает:
/// сайт вставляет их и в конец строки, и в середину («тёмное зрение<sup>?</sup>
/// 60 футов»). В статблоках вопросительных знаков в самом тексте не бывает.
fn collapse_spaces(text: &str) -> String {
    let mut tokens: Vec<String> = Vec::new();
    let mut current = String::new();
    for ch in text.chars() {
        if ch.is_whitespace() {
            if !current.is_empty() {
                tokens.push(std::mem::take(&mut current));
            }
        } else {
            current.push(ch);
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    let cleaned: Vec<String> = tokens
        .iter()
        .map(|token| token.trim_end_matches('?'))
        .filter(|token| !token.is_empty())
        .map(|token| token.to_string())
        .collect();
    cleaned.join(" ")
}

/// Текст абзацев элемента: каждый `<p>` на своей строке.
fn block_text(element: ElementRef) -> String {
    if let Ok(selector) = parse_sel("p, li", "тела раздела") {
        let mut lines: Vec<String> = Vec::new();
        for child in element.select(&selector) {
            let text = element_text(child);
            if !text.is_empty() {
                lines.push(text);
            }
        }
        if !lines.is_empty() {
            return lines.join("\n");
        }
    }
    element_text(element)
}

/// Имя вида «Гоблин [Goblin]» → (ru, en).
fn split_name(data_copy: &str) -> (String, String) {
    let text = data_copy.trim();
    if let Some(open) = text.rfind(" [") {
        if text.ends_with(']') {
            let ru = text[..open].trim().to_string();
            let en = text[open + 2..text.len() - 1].trim().to_string();
            return (ru, en);
        }
    }
    (text.to_string(), String::new())
}

/// «Опасность 1/4 (50 опыта)» → («1/4», Some(50)).
fn parse_cr_xp(text: &str) -> (String, Option<i64>) {
    let text = text.trim();
    let (cr_part, xp_part) = match text.split_once('(') {
        Some((cr, rest)) => (cr.trim(), rest.trim_end_matches(')').trim()),
        None => (text, ""),
    };
    let xp = xp_part
        .trim_end_matches("опыта")
        .trim()
        .chars()
        .filter(|ch| ch.is_ascii_digit())
        .collect::<String>()
        .parse::<i64>()
        .ok();
    (normalize_dice_text(cr_part), xp)
}

/// Первое число в тексте КД («15 (кожаный доспех, щит)» → 15).
fn first_int(text: &str) -> Option<i64> {
    let mut digits = String::new();
    for ch in text.chars() {
        if ch.is_ascii_digit() {
            digits.push(ch);
        } else if !digits.is_empty() {
            break;
        }
    }
    if digits.is_empty() {
        return None;
    }
    digits.parse().ok()
}

/// Строка «Маленький Гуманоид (Гоблиноид), нейтрально-злой».
///
/// Возвращает (размер, вид, мировоззрение). Мировоззрение — всё после
/// последней запятой, размер — известное начало строки.
fn parse_size_type_alignment(text: &str) -> (String, String, String) {
    let text = collapse_spaces(text);
    let (head, alignment) = match text.rsplit_once(',') {
        Some((head, tail)) => (head.trim().to_string(), tail.trim().to_string()),
        None => (text.clone(), String::new()),
    };
    const SIZES: &[&str] = &[
        "Крошечный рой крошечных",
        "Средний рой крошечных",
        "Большой рой крошечных",
        "Большой рой маленьких",
        "Маленький рой крошечных",
        "Маленький или средний",
        "Крошечный",
        "Маленький",
        "Средний",
        "Большой",
        "Огромный",
        "Громадный",
    ];
    for size in SIZES {
        if head.starts_with(size) {
            let rest = head[size.len()..].trim().to_string();
            return (size.to_string(), rest, alignment);
        }
    }
    (String::new(), head, alignment)
}

fn stat_label_to_key(title: &str) -> &'static str {
    match title.trim() {
        "Сила" => "str",
        "Ловкость" => "dex",
        "Телосложение" => "con",
        "Интеллект" => "int",
        "Мудрость" => "wis",
        "Харизма" => "cha",
        _ => "",
    }
}

/// Карточка монстра → JSON статблока для кеша и импорта.
pub fn parse_monster_card(html: &str) -> PResult<Value> {
    let fragment = Html::parse_document(html);
    let card_selector = parse_sel("div.cards-wrapper div.card", "карточки монстра")?;
    let card = fragment
        .select(&card_selector)
        .next()
        .ok_or_else(|| bad("Не нашли карточку монстра. Вёрстка сайта могла измениться."))?;

    let title_selector = parse_sel("h2.card-title span[data-copy]", "заголовка")?;
    let title = card
        .select(&title_selector)
        .next()
        .and_then(|node| node.value().attr("data-copy"))
        .map(str::to_string)
        .ok_or_else(|| bad("Не нашли имя монстра. Вёрстка сайта могла измениться."))?;
    let (title_ru, title_en) = split_name(&title);

    let mut result = json!({
        "title_ru": title_ru,
        "title_en": title_en,
        "size": "",
        "monster_type": "",
        "alignment": "",
        "armor_class": "",
        "armor_class_value": Value::Null,
        "hp_avg": Value::Null,
        "hp_formula": "",
        "speed": "",
        "abilities": {},
        "ability_mods": {},
        "saves": "",
        "skills": "",
        "vulnerabilities": "",
        "resistances": "",
        "immunities": "",
        "senses": "",
        "languages": "",
        "cr": "",
        "xp": Value::Null,
        "traits": [],
        "actions": [],
        "bonus_actions": [],
        "reactions": [],
        "legendary_actions": [],
        "description": "",
        "source": "",
        "image_url": Value::Null
    });

    let plaque_selector = parse_sel("h2.card-title .source-plaque[title]", "источника")?;
    if let Some(plaque) = card.select(&plaque_selector).next() {
        if let Some(title_attr) = plaque.value().attr("title") {
            result["source"] = json!(normalize_dice_text(title_attr));
        }
    }
    let image_selector = parse_sel("meta[property='og:image']", "картинки")?;
    if let Some(image) = fragment
        .select(&image_selector)
        .next()
        .and_then(|node| node.value().attr("content"))
        .map(str::to_string)
        .filter(|url| url.contains("/gallery/"))
    {
        result["image_url"] = json!(image);
    }

    // Параметры: список li внутри ul.params.
    let params_selector = parse_sel("ul.params > li", "параметров")?;
    let abilities_selector = parse_sel(".stat", "статов")?;
    let ability_value_selector = parse_sel(".stat > div + div", "значения стата")?;
    let strong_selector = parse_sel("strong", "подписи параметра")?;
    let hp_avg_selector = parse_sel("span[data-type='middle']", "средних хитов")?;
    let hp_throw_selector = parse_sel("span[data-type='throw']", "формулы хитов")?;
    let hp_dice_selector = parse_sel("span[data-type='dice']", "граней хитов")?;
    for item in card.select(&params_selector) {
        let classes: Vec<String> = item.value().classes().map(str::to_string).collect();
        if classes.iter().any(|class| class == "subsection") {
            continue;
        }
        let is_abilities = classes.iter().any(|class| class == "abilities");
        let is_skills = classes.iter().any(|class| class == "skills");
        let is_size = classes.iter().any(|class| class == "size-type-alignment");

        if is_abilities {
            for stat in item.select(&abilities_selector) {
                let title_attr = stat.value().attr("title").unwrap_or("");
                let key = stat_label_to_key(title_attr);
                if key.is_empty() {
                    continue;
                }
                if let Some(value_el) = stat.select(&ability_value_selector).next() {
                    let text = element_text(value_el);
                    // «8 (-1)»: значение и модификатор.
                    let value = first_int(&text);
                    let mut modifier: Option<i64> = None;
                    if let Some(open) = text.find('(') {
                        let inner = text[open + 1..].trim_end_matches(')');
                        modifier = inner.trim().parse::<i64>().ok();
                    }
                    result["abilities"][key] = value.map(|value| json!(value)).unwrap_or(Value::Null);
                    result["ability_mods"][key] = modifier.map(|value| json!(value)).unwrap_or(Value::Null);
                }
            }
            continue;
        }

        // Подпись: первый strong в li, текст — всё после неё.
        let label = item
            .select(&strong_selector)
            .next()
            .map(|node| element_text(node))
            .unwrap_or_default();
        let body = element_text(item.clone());
        let body = body
            .strip_prefix(&label)
            .map(|rest| rest.trim().to_string())
            .unwrap_or(body);
        let body = normalize_dice_text(&body);

        if is_size {
            // Первая строка: «Маленький Гуманоид (Гоблиноид), нейтрально-злой».
            let (size, monster_type, alignment) = parse_size_type_alignment(&body);
            result["size"] = json!(size);
            result["monster_type"] = json!(monster_type);
            result["alignment"] = json!(alignment);
            continue;
        }

        match label.as_str() {
            "Класс Доспеха" => {
                result["armor_class"] = json!(body);
                result["armor_class_value"] = first_int(&body).map(|value| json!(value)).unwrap_or(Value::Null);
            }
            "Хиты" => {
                // Разметка сайта: <span data-type='middle'>7</span> (<span
                // data-type='throw'>2</span>к<span data-type='dice'>6</span>).
                let middle = item.select(&hp_avg_selector).next().map(element_text);
                if let Some(value) = middle.as_deref().and_then(first_int) {
                    result["hp_avg"] = json!(value);
                }
                // Формула целиком из текста («2к6+2» с модификатором), иначе
                // собираем из span-разметки.
                let formula = extract_formula(&body);
                if !formula.is_empty() {
                    result["hp_formula"] = json!(formula);
                } else {
                    let throw = item.select(&hp_throw_selector).next().map(element_text);
                    let sides = item.select(&hp_dice_selector).next().map(element_text);
                    if let (Some(throw), Some(sides)) = (throw, sides) {
                        let formula = normalize_dice_text(&format!("{throw}к{sides}"));
                        result["hp_formula"] = json!(formula);
                    }
                }
            }
            "Скорость" => result["speed"] = json!(body),
            "Спасброски" => result["saves"] = json!(body),
            "Чувства" => result["senses"] = json!(body),
            "Языки" => result["languages"] = json!(body),
            "Опасность" => {
                let (cr, xp) = parse_cr_xp(&body);
                result["cr"] = json!(cr);
                result["xp"] = match xp {
                    Some(value) => json!(value),
                    None => Value::Null,
                };
            }
            "Уязвимость к урону" | "Уязвимости" => result["vulnerabilities"] = json!(body),
            "Сопротивление к урону" | "Сопротивления" => result["resistances"] = json!(body),
            "Иммунитет к урону" | "Иммунитеты" => result["immunities"] = json!(body),
            _ => {}
        }

        if is_skills {
            result["skills"] = json!(body);
        }
    }

    // Разделы: li.subsection.desc с заголовком h3 или без него.
    let sections_selector = parse_sel("li.subsection.desc", "разделов")?;
    let section_name_selector = parse_sel("h3.subsection-title", "названия раздела")?;
    let section_body_selector = parse_sel("div", "тела раздела")?;
    for section in card.select(&sections_selector) {
        let name = section
            .select(&section_name_selector)
            .next()
            .map(element_text)
            .unwrap_or_default();
        let body = section
            .select(&section_body_selector)
            .next()
            .map(|element| normalize_dice_text(&block_text(element)))
            .unwrap_or_default();
        if body.is_empty() {
            continue;
        }
        match name.as_str() {
            "Действия" => push_section(&mut result["actions"], &body),
            "Бонусные действия" | "Бонусное действие" => {
                push_section(&mut result["bonus_actions"], &body)
            }
            "Реакции" | "Реакция" => push_section(&mut result["reactions"], &body),
            "Легендарные действия" => push_section(&mut result["legendary_actions"], &body),
            "Описание" => result["description"] = json!(body),
            "" => push_section(&mut result["traits"], &body),
            other => push_section_named(&mut result["traits"], other, &body),
        }
    }

    if result["title_ru"].as_str().unwrap_or("").is_empty() {
        return Err(bad("Не нашли имя монстра. Вёрстка сайта могла измениться."));
    }
    Ok(result)
}

/// Формула «NкM(+mod)» прямо в тексте: «5 (1к6 + 2) рубящего урона» → «1d6+2».
fn extract_formula(text: &str) -> String {
    let unified = normalize_dice_text(text);
    let bytes: Vec<char> = unified.chars().collect();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index].is_ascii_digit() {
            let start = index;
            let mut cursor = index;
            while cursor < bytes.len() && bytes[cursor].is_ascii_digit() {
                cursor += 1;
            }
            if cursor < bytes.len() && (bytes[cursor] == 'd' || bytes[cursor] == 'D') {
                let mut tail = cursor + 1;
                let mut sides = String::new();
                while tail < bytes.len() && bytes[tail].is_ascii_digit() {
                    sides.push(bytes[tail]);
                    tail += 1;
                }
                if !sides.is_empty() {
                    let count: String = bytes[start..cursor].iter().collect();
                    let mut modifier = String::new();
                    if tail < bytes.len() && (bytes[tail] == '+' || bytes[tail] == '-') {
                        modifier.push(bytes[tail]);
                        tail += 1;
                        while tail < bytes.len() && bytes[tail].is_ascii_digit() {
                            modifier.push(bytes[tail]);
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

/// Абзацы раздела в массив строк.
fn push_section(target: &mut Value, body: &str) {
    if let Some(array) = target.as_array_mut() {
        for line in body.split('\n') {
            let line = line.trim();
            if !line.is_empty() {
                array.push(json!(line));
            }
        }
    }
}

/// Раздел с неизвестным названием: строка «Название: текст» в особенности.
fn push_section_named(target: &mut Value, name: &str, body: &str) {
    if let Some(array) = target.as_array_mut() {
        array.push(json!(format!("{name}: {body}")));
    }
}

/// Карточка предмета → JSON для кеша и UI.
pub fn parse_item_card(html: &str) -> PResult<Value> {
    let fragment = Html::parse_document(html);
    let card_selector = parse_sel("div.cards-wrapper div.card", "карточки предмета")?;
    let card = fragment
        .select(&card_selector)
        .next()
        .ok_or_else(|| bad("Не нашли карточку предмета. Вёрстка сайта могла измениться."))?;

    let title_selector = parse_sel("h2.card-title span[data-copy]", "заголовка")?;
    let title_text = card
        .select(&title_selector)
        .next()
        .and_then(|node| node.value().attr("data-copy"))
        .map(str::to_string)
        .ok_or_else(|| bad("Не нашли имя предмета. Вёрстка сайта могла измениться."))?;
    let (title_ru, title_en) = split_name(&title_text);

    let mut result = json!({
        "title_ru": title_ru,
        "title_en": title_en,
        "category": "",
        "rarity": "",
        "attunement": false,
        "price": "",
        "price_value": Value::Null,
        "description": "",
        "source": "",
        "image_url": Value::Null
    });

    let plaque_selector = parse_sel("h2.card-title .source-plaque[title]", "источника")?;
    if let Some(plaque) = card.select(&plaque_selector).next() {
        if let Some(title_attr) = plaque.value().attr("title") {
            result["source"] = json!(normalize_dice_text(title_attr));
        }
    }

    let params_selector = parse_sel("ul.params > li", "параметров")?;
    let strong_selector = parse_sel("strong", "подписи параметра")?;
    let mut description = String::new();
    for item in card.select(&params_selector) {
        let classes: Vec<String> = item.value().classes().map(str::to_string).collect();
        if classes.iter().any(|class| class == "subsection") {
            let text = normalize_dice_text(&element_text(item.clone()));
            if !text.is_empty() {
                if !description.is_empty() {
                    description.push('\n');
                }
                description.push_str(&text);
            }
            continue;
        }
        let label = item
            .select(&strong_selector)
            .next()
            .map(element_text)
            .unwrap_or_default();
        let body = element_text(item.clone());
        let body = body
            .strip_prefix(&label)
            .map(|rest| rest.trim().to_string())
            .unwrap_or(body);
        let body = normalize_dice_text(&body);

        if label.is_empty() {
            // Первая строка без strong: «Зелье, обычное».
            if let Some((category, rarity)) = body.rsplit_once(',') {
                result["category"] = json!(category.trim());
                result["rarity"] = json!(rarity.trim());
            } else {
                result["category"] = json!(body);
            }
        } else if label.contains("тоимость") {
            result["price"] = json!(body);
            result["price_value"] = first_int(&body).map(|value| json!(value)).unwrap_or(Value::Null);
        } else {
            let joined = format!("{label}: {body}");
            if !description.is_empty() {
                description.push('\n');
            }
            description.push_str(&joined);
        }
    }

    let description_lower = description.to_lowercase();
    result["attunement"] = json!(
        description_lower.contains("требует настройки") || description_lower.contains("требуется настройка")
    );
    result["description"] = json!(description);

    if result["title_ru"].as_str().unwrap_or("").is_empty() {
        return Err(bad("Не нашли имя предмета. Вёрстка сайта могла измениться."));
    }
    Ok(result)
}

/// Строка индекса dnd.su (`/piece/.../index-list/`) → список записей.
///
/// Каждая запись: `div.col` с `data-id`, ссылкой и `data-search="RU,EN,"`.
/// Бейдж: CR у монстров (`span.list-mark__danger`) или редкость у предметов
/// (`span.list-icon__quality[title]`).
pub fn parse_index(html: &str, category: &str, base_url: &str, is_homebrew: bool) -> PResult<Vec<Value>> {
    let fragment = Html::parse_document(html);
    let items_selector = parse_sel("div.col[data-id]", "записей индекса")?;
    let link_selector = parse_sel("a[href]", "ссылки")?;
    let title_selector = parse_sel(".list-item-title", "названия")?;
    let meta_selector = parse_sel(".list-mark__danger span, .list-icon__quality", "бейджа")?;

    let mut entries = Vec::new();
    for item in fragment.select(&items_selector) {
        let Some(link) = item.select(&link_selector).next() else {
            continue;
        };
        let Some(href) = link.value().attr("href") else {
            continue;
        };
        // На homebrew-страницах ссылки ведут на /homebrew/<category>/...
        let expected_prefix = if is_homebrew {
            format!("/homebrew/{category}/")
        } else {
            format!("/{category}/")
        };
        if !href.starts_with(&expected_prefix) {
            continue;
        }
        let id = item.value().attr("data-id").unwrap_or("").to_string();
        if id.is_empty() {
            continue;
        }
        let title_ru = item
            .select(&title_selector)
            .next()
            .map(element_text)
            .unwrap_or_default();
        if title_ru.is_empty() {
            continue;
        }
        let search = item.value().attr("data-search").unwrap_or("");
        let title_en = search.split(',').nth(1).unwrap_or("").trim().to_string();
        let meta_node = item.select(&meta_selector).next();
        let meta_text = if category == "bestiary" {
            meta_node
                .map(element_text)
                .filter(|text| !text.is_empty())
                .map(|text| format!("CR {text}"))
                .unwrap_or_default()
        } else {
            meta_node
                .and_then(|node| node.value().attr("title"))
                .unwrap_or("")
                .to_string()
        };
        entries.push(json!({
            "id": id,
            "url": format!("{base_url}{href}"),
            "title_ru": title_ru,
            "title_en": title_en,
            "meta": meta_text,
            "is_homebrew": is_homebrew
        }));
    }
    if entries.is_empty() {
        return Err(bad(
            "В ответе индекса нет записей. Вёрстка сайта могла измениться.",
        ));
    }
    Ok(entries)
}

/// Из URL карточки достаём id: `/bestiary/4-goblin/` → `4`.
pub fn card_id_from_url(url: &str, category: &str) -> Option<String> {
    // Схема и хост обязательны: случайный https-адрес не должен проходить.
    let (_scheme, rest) = url.split_once("://")?;
    let mut parts = rest.split('/').filter(|part| !part.is_empty());
    let host = parts.next()?.to_ascii_lowercase();
    if host != "dnd.su" && host != "www.dnd.su" {
        return None;
    }
    // После хоста идёт категория («bestiary», «items», «homebrew»),
    // затем «<id>-slug»: берём первую числовую часть.
    let segment = parts.find(|part| part.starts_with(|ch: char| ch.is_ascii_digit()));
    let id = segment?.split('-').next()?.to_string();
    if id.is_empty() || !id.chars().all(|ch| ch.is_ascii_digit()) {
        return None;
    }
    let _ = category;
    Some(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Снимок реальной карточки монстра dnd.su (гоблин): разметка params и
    /// subsection совпадает с сайтом.
    const GOBLIN_HTML: &str = r#"<!DOCTYPE html>
<html><head>
<meta property="og:image" content="https://dnd.su/gallery/goblins/goblin.png">
</head><body>
<div class="cards-wrapper">
<div class="card card__category-bestiary">
<h2 class="card-title"><span data-copy="Гоблин [Goblin]">Гоблин [Goblin]</span> <span class="source-plaque" title="Монстр Бестиария, страница 166">Бестиарий</span></h2>
<ul class="params">
<li class="size-type-alignment"><strong> </strong>Маленький Гуманоид (Гоблиноид), нейтрально-злой<sup><span class="tooltip-for">?</span></sup></li>
<li><strong>Класс Доспеха </strong>15 (кожаный доспех, щит)</li>
<li><strong>Хиты </strong><span data-type="middle">7</span> (<span data-type="throw">1</span>к<span data-type="dice">6</span> + 4)</li>
<li><strong>Чувства </strong>тёмное зрение<sup><span>?</span></sup> 60 фт., пассивное восприятие 10</li>
<li><strong>Скорость </strong>30 фт.</li>
<li class="abilities">
<div class="stat" title="Сила"><div>Сила</div><div>8 (-1)</div></div>
<div class="stat" title="Ловкость"><div>Ловкость</div><div>14 (+2)</div></div>
<div class="stat" title="Телосложение"><div>Телосложение</div><div>10 (+0)</div></div>
<div class="stat" title="Интеллект"><div>Интеллект</div><div>8 (-1)</div></div>
<div class="stat" title="Мудрость"><div>Мудрость</div><div>8 (-1)</div></div>
<div class="stat" title="Харизма"><div>Харизма</div><div>8 (-1)</div></div>
</li>
<li><strong>Опасность </strong>1/4 (50 опыта)</li>
</ul>
<ul class="params">
<li class="subsection desc"><div><p>Ловкий побег. Гоблин может бонусным действием отводить назад...</p></div></li>
<li class="subsection desc"><h3 class="subsection-title">Действия</h3><div><p><em>Скимитер.</em> Попадание: 1к4 + 2 колющего урона.</p><p><em>Короткий лук.</em> Попадание: 1к4 + 2 колющего урона.</p></div></li>
</ul>
</div>
</div>
</body></html>"#;

    #[test]
    fn parses_goblin_card() {
        let card = parse_monster_card(GOBLIN_HTML).expect("карточка должна разбираться");
        assert_eq!(card["title_ru"], "Гоблин");
        assert_eq!(card["title_en"], "Goblin");
        assert_eq!(card["size"], "Маленький");
        assert_eq!(card["monster_type"], "Гуманоид (Гоблиноид)");
        assert_eq!(card["alignment"], "нейтрально-злой");
        assert_eq!(card["armor_class_value"], 15);
        assert_eq!(card["hp_avg"], 7);
        assert_eq!(card["hp_formula"], "1d6+4");
        assert_eq!(card["speed"], "30 фт.");
        assert_eq!(card["senses"], "тёмное зрение 60 фт., пассивное восприятие 10");
        assert_eq!(card["cr"], "1/4");
        assert_eq!(card["xp"], 50);
        assert_eq!(card["abilities"]["str"], 8);
        assert_eq!(card["ability_mods"]["dex"], 2);
        assert_eq!(card["actions"].as_array().unwrap().len(), 2);
        assert_eq!(card["traits"].as_array().unwrap()[0], "Ловкий побег. Гоблин может бонусным действием отводить назад...");
        assert!(card["image_url"].as_str().unwrap().contains("/gallery/"));
        assert!(card["source"].as_str().unwrap().contains("Бестиария"));
    }

    /// Снимок реальной карточки предмета (зелье исцеления).
    const POTION_HTML: &str = r#"<!DOCTYPE html>
<html><head>
<meta property="og:image" content="https://dnd.su/gallery/items/potion.png">
</head><body>
<div class="cards-wrapper">
<div class="card card__category-items">
<h2 class="card-title"><span data-copy="Зелье Исцеления [Potion of Healing]">Зелье Исцеления [Potion of Healing]</span> <span class="source-plaque" title="Основная книга правил, страница 153">SRD</span></h2>
<ul class="params">
<li class="size-type-alignment">Зелье, обычное</li>
<li><strong>Стоимость: </strong>50 зм</li>
<li class="subsection desc"><div><p>Зелье восстанавливает 2к4 + 2 хитов. Требует бонусного действия, чтобы выпить.</p></div></li>
</ul>
</div>
</div>
</body></html>"#;

    #[test]
    fn parses_potion_card() {
        let card = parse_item_card(POTION_HTML).expect("карточка должна разбираться");
        assert_eq!(card["title_ru"], "Зелье Исцеления");
        assert_eq!(card["title_en"], "Potion of Healing");
        assert_eq!(card["category"], "Зелье");
        assert_eq!(card["rarity"], "обычное");
        assert_eq!(card["price_value"], 50);
        assert!(!card["attunement"].as_bool().unwrap());
        assert!(card["description"].as_str().unwrap().contains("2d4+2"));
    }

    #[test]
    fn broken_markup_fails_gracefully() {
        let err = parse_monster_card("<html><body><p>заглушка</p></body></html>").unwrap_err();
        assert!(err.to_string().contains("карточку монстра"));
    }

    /// Снимок реальной строки индекса dnd.su.
    const INDEX_HTML: &str = r#"<!DOCTYPE html>
<html><body>
<div class="col" data-id="4" data-search="Гоблин,Goblin,">
<a href="/bestiary/4-goblin/"><div class="list-item-title">Гоблин</div></a>
<span class="list-mark__danger"><span>1/4</span></span>
</div>
</body></html>"#;

    #[test]
    fn parses_index_entries() {
        let entries = parse_index(INDEX_HTML, "bestiary", "https://dnd.su", false).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["id"], "4");
        assert_eq!(entries[0]["title_ru"], "Гоблин");
        assert_eq!(entries[0]["title_en"], "Goblin");
        assert_eq!(entries[0]["meta"], "CR 1/4");
        assert_eq!(entries[0]["url"], "https://dnd.su/bestiary/4-goblin/");
        assert_eq!(entries[0]["is_homebrew"], false);
    }

    #[test]
    fn parses_homebrew_index() {
        // Живая разметка /homebrew/bestiary/index-list/: ссылки ведут на
        // /homebrew/<category>/<id>-slug/, а не на /<category>/.
        let html = r#"<div class='col list-item-wrapper' data-id='1000'>
<a href='/homebrew/bestiary/1000-ice-elemental/'><div class='list-item-title'>Ледяной элементаль</div></a>
<span data-search="Ледяной элементаль,Ice elemental,"></span>
</div>"#;
        let entries = parse_index(html, "bestiary", "https://dnd.su", true).expect("homebrew");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["url"], "https://dnd.su/homebrew/bestiary/1000-ice-elemental/");
        assert_eq!(entries[0]["is_homebrew"], true);
        // Официальный разбор не должен ловить homebrew-ссылки.
        assert!(parse_index(html, "bestiary", "https://dnd.su", false).is_err());
    }

    #[test]
    fn broken_index_fails_gracefully() {
        let err = parse_index("<html></html>", "bestiary", "https://dnd.su", false).unwrap_err();
        assert!(err.to_string().contains("нет записей"));
    }
}
