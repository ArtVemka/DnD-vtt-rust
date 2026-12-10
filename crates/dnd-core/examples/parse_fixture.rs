//! Разбор сохранённой HTML-страницы dnd.su: `cargo run -p dnd-core --example parse_fixture -- файл.html [bestiary|items|index]`.
//!
//! Отладочная утка: гоняет живой HTML через парсер без сети.

use std::env;
use std::fs;

use dnd_core::dndsu::parse::{parse_index, parse_item_card, parse_monster_card};

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let path = args.first().cloned().expect("usage: parse_fixture <file> [bestiary|items|index]");
    let mode = args.get(1).map(String::as_str).unwrap_or("bestiary");
    let html = fs::read_to_string(&path).expect("не удалось прочитать файл");
    let value = match mode {
        "items" => parse_item_card(&html).map(serde_json::Value::from),
        "index" => parse_index(&html, "bestiary", "https://dnd.su", false).map(|entries| serde_json::Value::Array(entries)),
        _ => parse_monster_card(&html).map(serde_json::Value::from),
    };
    match value {
        Ok(parsed) => println!("{}", serde_json::to_string_pretty(&parsed).unwrap()),
        Err(err) => {
            eprintln!("ОШИБКА: {err}");
            std::process::exit(1);
        }
    }
}
