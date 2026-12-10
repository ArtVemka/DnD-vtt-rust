//! Дисковый кеш dnd.su: `<dataDir>/cache/dndsu/`.
//!
//! Индексы лежат в `index_bestiary.json` / `index_items.json` (+ `*_hb.json`
//! для homebrew), карточки — в `cards/bestiary/<id>.json` и
//! `cards/items/<id>.json`. Homebrew-карточки отличаются префиксом `hb-`,
//! потому что id могут столкнуться с официальными.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{Category, DndsuError};

#[derive(Debug, Clone)]
pub struct DndsuCache {
    root: PathBuf,
}

impl DndsuCache {
    /// Кеш в `<dataDir>/cache/dndsu`, где dataDir — сосед папки с кампаниями.
    pub fn for_campaigns_root(campaigns_root: &Path) -> Self {
        let root = campaigns_root
            .parent()
            .map(|parent| parent.join("cache").join("dndsu"))
            .unwrap_or_else(|| campaigns_root.join(".dndsu-cache"));
        Self { root }
    }

    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    fn index_path(&self, category: Category, homebrew: bool) -> PathBuf {
        let name = match (category, homebrew) {
            (Category::Bestiary, false) => "index_bestiary.json",
            (Category::Bestiary, true) => "index_bestiary_hb.json",
            (Category::Items, false) => "index_items.json",
            (Category::Items, true) => "index_items_hb.json",
        };
        self.root.join(name)
    }

    fn card_path(&self, category: Category, id: &str, homebrew: bool) -> PathBuf {
        let folder = match category {
            Category::Bestiary => "bestiary",
            Category::Items => "items",
        };
        let name = if homebrew { format!("hb-{id}.json") } else { format!("{id}.json") };
        self.root.join("cards").join(folder).join(name)
    }

    pub fn load_index(&self, category: Category, homebrew: bool) -> Option<Vec<Value>> {
        let raw = fs::read_to_string(self.index_path(category, homebrew)).ok()?;
        let data: Value = serde_json::from_str(&raw).ok()?;
        let array = data.as_array()?;
        Some(array.clone())
    }

    pub fn save_index(&self, category: Category, homebrew: bool, entries: &[Value]) -> Result<(), DndsuError> {
        self.ensure_root()?;
        let raw = serde_json::to_string_pretty(entries)
            .map_err(|err| DndsuError::Io(std::io::Error::new(std::io::ErrorKind::InvalidData, err)))?;
        fs::write(self.index_path(category, homebrew), raw)
            .map_err(DndsuError::Io)?;
        Ok(())
    }

    pub fn load_card(&self, category: Category, id: &str, homebrew: bool) -> Option<Value> {
        let raw = fs::read_to_string(self.card_path(category, id, homebrew)).ok()?;
        serde_json::from_str(&raw).ok()
    }

    pub fn save_card(&self, category: Category, id: &str, homebrew: bool, card: &Value) -> Result<(), DndsuError> {
        self.ensure_root()?;
        let folder = match category {
            Category::Bestiary => "bestiary",
            Category::Items => "items",
        };
        let dir = self.root.join("cards").join(folder);
        fs::create_dir_all(&dir).map_err(DndsuError::Io)?;
        let raw = serde_json::to_string_pretty(card)
            .map_err(|err| DndsuError::Io(std::io::Error::new(std::io::ErrorKind::InvalidData, err)))?;
        fs::write(self.card_path(category, id, homebrew), raw).map_err(DndsuError::Io)?;
        Ok(())
    }

    fn ensure_root(&self) -> Result<(), DndsuError> {
        fs::create_dir_all(&self.root).map_err(DndsuError::Io)?;
        Ok(())
    }
}
