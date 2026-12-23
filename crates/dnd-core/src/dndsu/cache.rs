//! Дисковый кеш dnd.su: `<dataDir>/cache/dndsu/`.
//!
//! Индексы лежат в `index_bestiary.json` / `index_items.json` (+ `*_hb.json`
//! для homebrew), карточки — в `cards/bestiary/<id>.json` и
//! `cards/items/<id>.json`. Homebrew-карточки отличаются префиксом `hb-`,
//! потому что id могут столкнуться с официальными.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;

use super::{Category, DndsuError};

/// Потолок на весь кеш. JSON-карточки мелкие (килобайты), 64 МБ хватает
/// на полный SRD-бестиарий с homebrew-индексами.
pub const MAX_CACHE_BYTES: u64 = 64 * 1024 * 1024;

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
        self.prune(MAX_CACHE_BYTES)?;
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
        self.prune(MAX_CACHE_BYTES)?;
        Ok(())
    }

    /// Удаляет самые старые карточки, пока кеш не влезет в max_bytes.
    fn prune(&self, max_bytes: u64) -> Result<(), DndsuError> {
        let mut entries: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
        let mut total = 0u64;
        self.collect_dir(&self.root.join("cards"), &mut entries, &mut total)?;
        if total <= max_bytes {
            return Ok(());
        }
        entries.sort_by_key(|(_, _, time)| *time);
        for (path, size, _) in entries {
            if total <= max_bytes {
                break;
            }
            if fs::remove_file(&path).is_ok() {
                total = total.saturating_sub(size);
            }
        }
        Ok(())
    }

    fn collect_dir(
        &self,
        dir: &Path,
        entries: &mut Vec<(PathBuf, u64, SystemTime)>,
        total: &mut u64,
    ) -> Result<(), DndsuError> {
        let Ok(read) = fs::read_dir(dir) else {
            return Ok(());
        };
        for entry in read.flatten() {
            let path = entry.path();
            if path.is_dir() {
                self.collect_dir(&path, entries, total)?;
            } else if let Ok(meta) = entry.metadata() {
                *total += meta.len();
                entries.push((path, meta.len(), meta.modified().unwrap_or(UNIX_EPOCH)));
            }
        }
        Ok(())
    }

    fn ensure_root(&self) -> Result<(), DndsuError> {
        fs::create_dir_all(&self.root).map_err(DndsuError::Io)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prune_removes_oldest_cards_over_the_cap() {
        let dir = std::env::temp_dir().join(format!("dndsu-cache-test-{}", uuid::Uuid::new_v4()));
        let cache = DndsuCache::new(dir.clone());
        let card = serde_json::json!({ "name": "Гоблин" });

        // Три карточки по ~30 байт; prune с лимитом 40 байт должен
        // оставить не больше двух самых свежих.
        for index in 0..3 {
            cache.save_card(Category::Bestiary, &format!("card{index}"), false, &card).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        cache.prune(40).unwrap();

        let mut total = 0;
        let mut remaining = 0;
        for entry in fs::read_dir(dir.join("cards").join("bestiary")).unwrap() {
            let meta = entry.unwrap().metadata().unwrap();
            total += meta.len();
            remaining += 1;
        }
        assert!(remaining <= 2, "осталось {remaining} карточек");
        assert!(total <= 40);
        assert!(cache.load_card(Category::Bestiary, "card2", false).is_some());

        fs::remove_dir_all(&dir).ok();
    }
}
