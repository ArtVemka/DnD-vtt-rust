//! Единственный архив ваншота (.dndpack): ZIP с манифестом, campaign.json
//! и всей папкой files. Формат самодостаточен: распаковал на другом
//! компе — получил кампанию со всеми картами, артами и звуками.

use std::fs;
use std::io::{Cursor, Read, Write};

use serde_json::{Value, json};
use zip::{ZipArchive, ZipWriter};

use crate::campaign::{CampaignError, CampaignStore, valid_file_name};

pub const PACK_FORMAT: &str = "dndpack";
pub const PACK_VERSION: i64 = 1;

type PackResult<T> = Result<T, CampaignError>;

fn pack_err(text: impl Into<String>) -> CampaignError {
    CampaignError::message(text)
}

/// Собирает кампанию в ZIP: manifest.json + campaign.json + files/*. Имена
/// файлов проходят `valid_file_name`, мусорные записи в папке пропускаются.
pub fn export(store: &CampaignStore, campaign_id: &str) -> PackResult<Vec<u8>> {
    let campaign = store.load(campaign_id)?;
    let files_dir = store.files_dir(campaign_id)?;
    let manifest = json!({
        "format": PACK_FORMAT,
        "version": PACK_VERSION,
        "name": campaign.get("name").cloned().unwrap_or(Value::Null),
        "campaignId": campaign.get("id").cloned().unwrap_or(Value::Null),
        "exportedAt": crate::campaign::now_iso()
    });
    let campaign_json = serde_json::to_vec_pretty(&campaign)
        .map_err(|error| pack_err(error.to_string()))?;

    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let options = zip::write::SimpleFileOptions::default();
        zip.start_file("manifest.json", options)
            .map_err(|error| pack_err(error.to_string()))?;
        zip.write_all(serde_json::to_vec(&manifest)
            .map_err(|error| pack_err(error.to_string()))?.as_slice())
            .map_err(|error| pack_err(error.to_string()))?;

        zip.start_file("campaign.json", options)
            .map_err(|error| pack_err(error.to_string()))?;
        zip.write_all(&campaign_json)
            .map_err(|error| pack_err(error.to_string()))?;

        let entries = fs::read_dir(&files_dir)
            .map_err(|error| pack_err(error.to_string()))?;
        for entry in entries {
            let entry = entry.map_err(|error| pack_err(error.to_string()))?;
            if !entry.file_type().map_err(|error| pack_err(error.to_string()))?.is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if !valid_file_name(&name) {
                continue;
            }
            let bytes = fs::read(entry.path()).map_err(|error| pack_err(error.to_string()))?;
            zip.start_file(format!("files/{name}"), options)
                .map_err(|error| pack_err(error.to_string()))?;
            zip.write_all(&bytes)
                .map_err(|error| pack_err(error.to_string()))?;
        }
        zip.finish().map_err(|error| pack_err(error.to_string()))?;
    }
    Ok(cursor.into_inner())
}

/// Распаковывает .dndpack в новую кампанию. Имена файлов проверяются ещё до
/// записи на диск (zip-slip закрыт), объём — квотой кампании.
pub fn import(store: &CampaignStore, bytes: &[u8]) -> PackResult<Value> {
    let cursor = Cursor::new(bytes.to_vec());
    let mut archive = ZipArchive::new(cursor)
        .map_err(|_| pack_err("архив повреждён или это не .dndpack"))?;

    let mut manifest_text = String::new();
    archive
        .by_name("manifest.json")
        .map_err(|_| pack_err("в архиве нет manifest.json"))?
        .read_to_string(&mut manifest_text)
        .map_err(|_| pack_err("manifest.json не читается"))?;
    let manifest: Value = serde_json::from_str(&manifest_text)
        .map_err(|_| pack_err("manifest.json повреждён"))?;
    if manifest.get("format").and_then(Value::as_str) != Some(PACK_FORMAT) {
        return Err(pack_err("это не .dndpack архив"));
    }
    if manifest.get("version").and_then(Value::as_i64) != Some(PACK_VERSION) {
        return Err(pack_err("unsupported версия .dndpack"));
    }

    let mut campaign_text = String::new();
    archive
        .by_name("campaign.json")
        .map_err(|_| pack_err("в архиве нет campaign.json"))?
        .read_to_string(&mut campaign_text)
        .map_err(|_| pack_err("campaign.json не читается"))?;
    let mut data: Value = serde_json::from_str(&campaign_text)
        .map_err(|_| pack_err("campaign.json повреждён"))?;
    if !data.is_object() {
        return Err(pack_err("campaign.json повреждён"));
    }

    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    let mut total_bytes: u64 = 0;
    for index in 0..archive.len() {
        let mut file = archive
            .by_index(index)
            .map_err(|_| pack_err("архив повреждён"))?;
        let full_name = file.name().to_string();
        let Some(base) = full_name.strip_prefix("files/") else {
            continue;
        };
        if base.is_empty() || base.contains('/') || !valid_file_name(base) {
            return Err(pack_err(format!("в архиве недопустимое имя файла: {full_name}")));
        }
        // Читаем с потоковым лимитом: zip-бомба не должна уехать в память.
        let remaining = store.quota_bytes().saturating_sub(total_bytes) + 1;
        let mut buffer = Vec::new();
        file.by_ref()
            .take(remaining)
            .read_to_end(&mut buffer)
            .map_err(|_| pack_err("архив повреждён"))?;
        if buffer.len() as u64 >= remaining {
            return Err(pack_err(format!("файлы в архиве больше квоты: {full_name}")));
        }
        total_bytes = total_bytes.saturating_add(buffer.len() as u64);
        files.push((base.to_string(), buffer));
    }
    if total_bytes > store.quota_bytes() {
        let megabytes = store.quota_bytes() / 1024 / 1024;
        return Err(pack_err(format!(
            "файлы в архиве больше квоты: {megabytes} МБ"
        )));
    }

    let id = uuid::Uuid::new_v4().to_string();
    let dest = store.dir_for(&id)?;
    let files_dest = dest.join("files");
    fs::create_dir_all(&files_dest).map_err(|error| pack_err(error.to_string()))?;

    data["id"] = json!(id);
    data["updatedAt"] = json!(crate::campaign::now_iso());
    let payload = serde_json::to_string_pretty(&data)
        .map_err(|error| pack_err(error.to_string()))?;
    fs::write(dest.join("campaign.json"), payload)
        .map_err(|error| pack_err(error.to_string()))?;
    for (name, buffer) in &files {
        fs::write(files_dest.join(name), buffer)
            .map_err(|error| pack_err(error.to_string()))?;
    }

    let name = crate::sheet::sanitize_text(data.get("name").unwrap_or(&Value::Null), 60);
    Ok(json!({
        "id": id,
        "name": if name.is_empty() { "Импортированный ваншот".to_string() } else { name },
        "createdAt": data.get("createdAt").cloned().unwrap_or(Value::Null),
        "updatedAt": data.get("updatedAt").cloned().unwrap_or(Value::Null),
        "files": files.len()
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (CampaignStore, std::path::PathBuf) {
        let root = std::env::temp_dir().join(format!("dnd-pack-{}", uuid::Uuid::new_v4()));
        (CampaignStore::new(&root, None).expect("store"), root)
    }

    #[test]
    fn export_import_roundtrip_keeps_files() {
        let (store, root) = store();
        let mut campaign = store.create("Ваншот").expect("create");
        let id = campaign["id"].as_str().unwrap().to_string();
        let files = store.files_dir(&id).expect("files");
        fs::create_dir_all(&files).expect("mkdir");
        fs::write(files.join("map-1.png"), b"png-bytes").expect("write");
        fs::write(files.join("bad name.png"), b"skip").expect("write");

        let pack = store.export_pack(&id).expect("export");
        assert!(!pack.is_empty());
        let imported = store.import_pack(&pack).expect("import");
        let new_id = imported["id"].as_str().unwrap().to_string();
        assert_ne!(new_id, id);
        let loaded = store.load(&new_id).expect("load");
        assert_eq!(loaded["name"], "Ваншот");
        let kept = fs::read(store.files_dir(&new_id).expect("files").join("map-1.png"))
            .expect("file");
        assert_eq!(kept, b"png-bytes");
        assert!(!store.files_dir(&new_id).expect("files").join("bad name.png").exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn import_rejects_zip_slip_and_hidden_names() {
        let (store, root) = store();
        let campaign = store.create("X").expect("create");
        let id = campaign["id"].as_str().unwrap().to_string();

        for bad in ["files/../evil.png", "files/.hidden.png"] {
            let mut cursor = Cursor::new(Vec::new());
            {
                let mut zip = ZipWriter::new(&mut cursor);
                let options = zip::write::SimpleFileOptions::default();
                zip.start_file("manifest.json", options).unwrap();
                zip.write_all(serde_json::to_vec(&json!({
                    "format": PACK_FORMAT, "version": PACK_VERSION
                })).unwrap().as_slice()).unwrap();
                zip.start_file("campaign.json", options).unwrap();
                zip.write_all(b"{}").unwrap();
                zip.start_file(bad, options).unwrap();
                zip.write_all(b"x").unwrap();
                zip.finish().unwrap();
            }
            let error = store.import_pack(&cursor.into_inner()).unwrap_err();
            assert!(error.to_string().contains("недопустимое"), "{error}");
        }
        let _ = fs::remove_dir_all(root);
        let _ = id;
    }

    #[test]
    fn import_rejects_foreign_zip() {
        let (store, root) = store();
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut cursor);
            zip.start_file("readme.txt", zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(b"nope").unwrap();
            zip.finish().unwrap();
        }
        assert!(store.import_pack(&cursor.into_inner()).is_err());
        let _ = fs::remove_dir_all(root);
    }
}
