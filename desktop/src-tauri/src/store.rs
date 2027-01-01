//! Projects, settings and open files. Plain files and JSON, no Windows calls.
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub type Res<T = ()> = Result<T, String>;
pub fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Files being written in pieces by the page: webcam, microphone and exports. Each one is called
/// `….part` until it's complete, so cancelling an export over an older video leaves that video alone.
#[derive(Default)]
pub struct Files(Mutex<HashMap<String, (PathBuf, Option<File>)>>);

fn part(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(".part");
    name.into()
}

impl Files {
    pub fn open(&self, key: &str, path: PathBuf) -> Res {
        let file = File::create(part(&path)).map_err(err)?;
        self.0.lock().unwrap().insert(key.into(), (path, Some(file)));
        Ok(())
    }
    pub fn write(&self, key: &str, position: u64, data: &[u8]) -> Res {
        let mut map = self.0.lock().unwrap();
        let file = map.get_mut(key).and_then(|f| f.1.as_mut()).ok_or("That file is no longer open.")?;
        file.seek(SeekFrom::Start(position)).and_then(|_| file.write_all(data)).map_err(err)
    }
    pub fn path(&self, key: &str) -> Res<PathBuf> {
        self.0.lock().unwrap().get(key).map(|f| f.0.clone()).ok_or_else(|| "That file is no longer open.".into())
    }
    pub fn close(&self, key: &str) -> Res {
        let mut map = self.0.lock().unwrap();
        let Some((path, file)) = map.get_mut(key) else { return Ok(()) };
        if file.take().is_some() { fs::rename(part(path), path).map_err(err) } else { Ok(()) }
    }
    /// Cancelled exports leave nothing behind, and neither do uploaded share copies.
    pub fn discard(&self, key: &str) {
        if let Some((path, mut file)) = self.0.lock().unwrap().remove(key) {
            let _ = fs::remove_file(if file.take().is_some() { part(&path) } else { path });
        }
    }
    /// Lets go of a file without deleting it. Every recording uses the same names for its webcam and
    /// microphone, so what's left in here must never lead back to the files of the one before.
    pub fn forget(&self, key: &str) {
        self.0.lock().unwrap().remove(key);
    }
}

pub struct Store {
    /// %APPDATA%\Swoopcast, where the Electron version kept everything, so old recordings still open.
    pub root: PathBuf,
    settings: Mutex<Value>,
    /// One JSON file at a time, or two saves of the same project would share a temporary file.
    writing: Mutex<()>,
}

impl Store {
    pub fn new(root: PathBuf) -> Self {
        let saved = fs::read(root.join("settings.json")).ok().and_then(|b| serde_json::from_slice(&b).ok());
        Self { settings: Mutex::new(saved.filter(Value::is_object).unwrap_or(json!({}))), writing: Mutex::default(), root }
    }

    /// Ids and names come from the page and end up in paths, so nothing unchecked gets through.
    pub fn dir(&self, id: &str) -> Res<PathBuf> {
        let ok = (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
        if ok { Ok(self.root.join("projects").join(id)) } else { Err("Invalid project id".into()) }
    }
    pub fn file(&self, id: &str, name: &str) -> Res<PathBuf> {
        let ok = name.len() <= 80
            && name.starts_with(|c: char| c.is_ascii_alphanumeric())
            && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
            && !name.contains("..");
        if ok { Ok(self.dir(id)?.join(name)) } else { Err("Invalid file name".into()) }
    }

    pub fn save(&self, id: &str, name: &str, value: &Value) -> Res {
        let _one = self.writing.lock().unwrap();
        write_json(&self.file(id, name)?, value)
    }
    pub fn load(&self, id: &str, name: &str) -> Res<Value> {
        serde_json::from_slice(&fs::read(self.file(id, name)?).map_err(err)?).map_err(err)
    }

    pub fn list(&self) -> Vec<Value> {
        let ids = fs::read_dir(self.root.join("projects")).into_iter().flatten().flatten();
        let mut all: Vec<Value> = ids
            .filter_map(|e| {
                let id = e.file_name().into_string().ok()?;
                let p = self.load(&id, "project.json").ok()?;
                let size: u64 = fs::read_dir(e.path()).ok()?.flatten().filter_map(|f| f.metadata().ok()).map(|m| m.len()).sum();
                Some(json!({
                    "id": id, "title": p["title"], "createdAt": p["createdAt"], "duration": p["media"]["screen"]["duration"],
                    "hasThumbnail": e.path().join("thumbnail.jpg").exists(), "sizeBytes": size, "shareUrl": p["shareUrl"]
                }))
            })
            .collect();
        all.sort_by_key(|p| std::cmp::Reverse(p["createdAt"].as_u64()));
        all
    }

    pub fn settings(&self) -> Value {
        self.settings.lock().unwrap().clone()
    }
    pub fn update(&self, patch: Value) -> Res {
        let mut now = self.settings.lock().unwrap();
        let mut next = now.clone();
        for (k, v) in patch.as_object().ok_or("Invalid settings")? {
            next[k] = v.clone();
        }
        write_json(&self.root.join("settings.json"), &next)?;
        *now = next;
        Ok(())
    }
}

/// Write beside the target and swap, so a crash can't leave a half-written file.
fn write_json(path: &Path, value: &Value) -> Res {
    let temp = path.with_extension("tmp");
    fs::create_dir_all(path.parent().unwrap()).map_err(err)?;
    fs::write(&temp, value.to_string()).and_then(|_| fs::rename(&temp, path)).map_err(err)
}

pub struct Part {
    pub status: u16,
    pub range: String,
    pub body: Vec<u8>,
}

/// Answers are held in memory, so a player asking for "everything from here" gets this much and asks again.
const OPEN_ENDED: u64 = 4 << 20;

/// Serves part of a recording, which is what lets the player seek.
pub fn read_range(path: &Path, header: Option<&str>) -> std::io::Result<Part> {
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    let asked = header.and_then(|h| h.strip_prefix("bytes=")).and_then(|h| h.split_once('-'));
    let start = asked.and_then(|(s, _)| s.parse().ok()).unwrap_or(0);
    if start >= size {
        return Ok(Part { status: 416, range: format!("bytes */{size}"), body: vec![] });
    }
    let end = match asked {
        None => size - 1,
        Some((_, e)) => e.parse().unwrap_or(start + OPEN_ENDED - 1).min(size - 1),
    };
    let mut body = Vec::new();
    file.seek(SeekFrom::Start(start))?;
    file.take((end + 1).saturating_sub(start)).read_to_end(&mut body)?;
    Ok(Part { status: if asked.is_some() { 206 } else { 200 }, range: format!("bytes {start}-{end}/{size}"), body })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_serves_and_refuses() {
        let root = std::env::temp_dir().join("swoopcast-test");
        let _ = fs::remove_dir_all(&root);
        let s = Store::new(root.clone());
        let id = "abcdef12-3456";
        s.save(id, "project.json", &json!({"title": "A", "createdAt": 5, "media": {"screen": {"duration": 2.5}}})).unwrap();
        assert_eq!(s.list()[0]["duration"], 2.5);
        for bad in ["../../etc", "short", "UPPERCASE1", "a/b/c/d/e/f"] {
            assert!(s.dir(bad).is_err(), "{bad}");
        }
        assert!(s.file(id, "..\\x").is_err() && s.file(id, "a..b").is_err() && s.file(id, ".hidden").is_err());

        s.update(json!({"theme": "dark"})).unwrap();
        s.update(json!({"stopShortcut": "F9"})).unwrap();
        assert_eq!(Store::new(root.clone()).settings(), json!({"theme": "dark", "stopShortcut": "F9"}));

        let files = Files::default();
        let path = root.join("x.bin");
        files.open("x", path.clone()).unwrap();
        files.write("x", 5, b"world").unwrap();
        files.write("x", 0, b"hello").unwrap();
        assert!(!path.exists());
        files.close("x").unwrap();
        assert!(files.write("x", 0, b"late").is_err());
        let part = |h| read_range(&path, h).unwrap();
        assert_eq!(part(None).body, b"helloworld");
        assert_eq!((part(Some("bytes=2-4")).body, part(Some("bytes=2-4")).range), (b"llo".to_vec(), "bytes 2-4/10".into()));
        assert_eq!(part(Some("bytes=7-")).body, b"rld");
        assert_eq!(part(Some("bytes=99-")).status, 416);

        // Cancelling an export over an older file keeps the older one.
        files.open("y", path.clone()).unwrap();
        files.discard("y");
        assert_eq!(fs::read(&path).unwrap(), b"helloworld");
        // And a cancelled recording can't reach the files of the one before it.
        files.forget("x");
        files.discard("x");
        assert!(path.exists());
    }
}
