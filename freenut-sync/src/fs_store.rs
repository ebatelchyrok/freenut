//! A folder on disk as the object store.
//!
//! FreeNut runs this server inside the desktop app and points it at a folder
//! the user already syncs between machines (Google Drive, Yandex Disk,
//! Dropbox, OneDrive, Syncthing, a network share). Every device runs its own
//! server over the same folder, so no machine has to host anything.
//!
//! Layout under the root:
//! - `store/<key>.d` the object body, `store/<key>.m` its metadata (JSON).
//!   A `.m` file is what makes an object exist; it is written last.
//! - `uploads/<id>/` parts of a multipart upload in progress.
//! - `tmp/` scratch files, renamed into place so readers never see a torn
//!   write.
//!
//! The store is not versioned: `list_versions` answers `None`, the same as an
//! S3 bucket without versioning.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use async_trait::async_trait;
use bytes::Bytes;
use futures_util::StreamExt;
use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};

use crate::store::{
  ByteStream, Copied, CopySpec, Download, HeadOutput, ListInput, ListObject, ListOutput,
  PendingUpload, Store, StoreError, Upload, VersionMarker, VersionsPage,
};

const DATA_SUFFIX: &str = ".d";
const META_SUFFIX: &str = ".m";
const READ_CHUNK: usize = 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Meta {
  #[serde(default)]
  content_type: Option<String>,
  #[serde(default)]
  metadata: Vec<(String, String)>,
  modified_ms: i64,
  size: u64,
  etag: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct UploadInfo {
  key: String,
  #[serde(default)]
  content_type: Option<String>,
  #[serde(default)]
  metadata: Vec<(String, String)>,
  initiated_ms: i64,
}

pub struct FsStore {
  root: PathBuf,
  write_lock: tokio::sync::Mutex<()>,
}

fn io_error(e: std::io::Error) -> StoreError {
  if e.kind() == std::io::ErrorKind::NotFound {
    StoreError::NotFound
  } else {
    StoreError::Transport(format!("folder store: {e}"))
  }
}

fn precondition_failed() -> StoreError {
  StoreError::Service {
    status: 412,
    code: "PreconditionFailed".to_string(),
    message: String::new(),
  }
}

fn quote_etag(digest: &[u8]) -> String {
  format!("\"{}\"", hex::encode(digest))
}

const RESERVED: [&str; 22] = [
  "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
  "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

fn push_escaped(out: &mut String, byte: u8) {
  out.push_str(&format!("%{byte:02X}"));
}

/// One key segment as a file name every desktop file system accepts, and that
/// decodes back to the same segment.
fn encode_segment(segment: &str, is_dir: bool) -> String {
  if segment.is_empty() {
    return "%%".to_string();
  }
  let stem = segment.split('.').next().unwrap_or("").to_ascii_uppercase();
  let reserved = RESERVED.contains(&stem.as_str());
  let count = segment.chars().count();
  let mut out = String::with_capacity(segment.len());
  for (i, ch) in segment.chars().enumerate() {
    if !ch.is_ascii() {
      out.push(ch);
      continue;
    }
    let byte = ch as u8;
    let last = i + 1 == count;
    let safe = byte.is_ascii_alphanumeric()
      || matches!(
        byte,
        b'-' | b'_' | b'.' | b' ' | b'+' | b'=' | b',' | b'@' | b'(' | b')'
      );
    let escape = !safe
      || (i == 0 && reserved)
      || (byte == b'.' && (segment == "." || segment == ".." || last))
      || (byte == b' ' && (i == 0 || last));
    if escape {
      push_escaped(&mut out, byte);
    } else {
      out.push(ch);
    }
  }
  // A directory named like a body or metadata file would share a path with
  // the object one level up.
  if is_dir && (out.ends_with(DATA_SUFFIX) || out.ends_with(META_SUFFIX)) {
    let at = out.len() - 2;
    out.replace_range(at..at + 1, "%2E");
  }
  out
}

fn decode_segment(name: &str) -> Option<String> {
  if name == "%%" {
    return Some(String::new());
  }
  let bytes = name.as_bytes();
  let mut out = Vec::with_capacity(bytes.len());
  let mut i = 0;
  while i < bytes.len() {
    if bytes[i] == b'%' {
      let hex = name.get(i + 1..i + 3)?;
      out.push(u8::from_str_radix(hex, 16).ok()?);
      i += 3;
    } else {
      out.push(bytes[i]);
      i += 1;
    }
  }
  String::from_utf8(out).ok()
}

fn read_meta(path: &Path) -> Result<Meta, StoreError> {
  let raw = std::fs::read(path).map_err(io_error)?;
  serde_json::from_slice(&raw).map_err(|e| StoreError::Corrupt(format!("folder store meta: {e}")))
}

impl FsStore {
  pub fn new(root: impl Into<PathBuf>) -> Result<Self, String> {
    let root = root.into();
    for dir in ["store", "uploads", "tmp"] {
      std::fs::create_dir_all(root.join(dir))
        .map_err(|e| format!("cannot use sync folder {}: {e}", root.display()))?;
    }
    Ok(Self {
      root,
      write_lock: tokio::sync::Mutex::new(()),
    })
  }

  pub fn root(&self) -> &Path {
    &self.root
  }

  fn object_paths(&self, key: &str) -> (PathBuf, PathBuf) {
    let mut path = self.root.join("store");
    let segments: Vec<&str> = key.split('/').collect();
    for (i, segment) in segments.iter().enumerate() {
      if i + 1 < segments.len() {
        path.push(encode_segment(segment, true));
      }
    }
    let name = encode_segment(segments.last().copied().unwrap_or(""), false);
    (
      path.join(format!("{name}{DATA_SUFFIX}")),
      path.join(format!("{name}{META_SUFFIX}")),
    )
  }

  fn temp_path(&self) -> PathBuf {
    self
      .root
      .join("tmp")
      .join(uuid::Uuid::new_v4().simple().to_string())
  }

  fn head_sync(&self, key: &str) -> Result<(Meta, PathBuf), StoreError> {
    let (data, meta) = self.object_paths(key);
    let meta = read_meta(&meta)?;
    if !data.exists() {
      // The body has not arrived through the folder sync yet.
      return Err(StoreError::NotFound);
    }
    Ok((meta, data))
  }

  fn head_output(meta: &Meta) -> HeadOutput {
    let mut metadata = meta.metadata.clone();
    metadata.sort();
    HeadOutput {
      last_modified_ms: Some(meta.modified_ms),
      content_length: Some(meta.size),
      metadata,
      etag: Some(meta.etag.clone()),
      content_type: meta.content_type.clone(),
      version_id: None,
    }
  }

  /// Move a finished temp body into place and write its metadata.
  fn commit(&self, key: &str, temp: &Path, meta: &Meta) -> Result<(), StoreError> {
    let (data, meta_path) = self.object_paths(key);
    if let Some(parent) = data.parent() {
      std::fs::create_dir_all(parent).map_err(io_error)?;
    }
    replace_file(temp, &data)?;
    let meta_temp = self.temp_path();
    let encoded =
      serde_json::to_vec(meta).map_err(|e| StoreError::Corrupt(format!("folder store: {e}")))?;
    std::fs::write(&meta_temp, encoded).map_err(io_error)?;
    replace_file(&meta_temp, &meta_path)
  }

  fn write_bytes(
    &self,
    key: &str,
    body: &[u8],
    content_type: Option<String>,
    metadata: Vec<(String, String)>,
  ) -> Result<(), StoreError> {
    let temp = self.temp_path();
    std::fs::write(&temp, body).map_err(io_error)?;
    let meta = Meta {
      content_type,
      metadata,
      modified_ms: crate::time::now_ms(),
      size: body.len() as u64,
      etag: quote_etag(&Md5::digest(body)),
    };
    let result = self.commit(key, &temp, &meta);
    if result.is_err() {
      let _ = std::fs::remove_file(&temp);
    }
    result
  }

  fn remove_sync(&self, key: &str) {
    let (data, meta) = self.object_paths(key);
    let _ = std::fs::remove_file(&meta);
    let _ = std::fs::remove_file(&data);
    // Drop directories the delete left empty, up to `store/`.
    let store = self.root.join("store");
    let mut dir = data.parent().map(Path::to_path_buf);
    while let Some(current) = dir {
      if current == store || std::fs::remove_dir(&current).is_err() {
        break;
      }
      dir = current.parent().map(Path::to_path_buf);
    }
  }

  /// Every key under the folder that `prefix` can match, in key order.
  fn keys_with_prefix(&self, prefix: &str) -> Vec<(String, Meta)> {
    // Walk only the directory the prefix fixes; the last, partial segment
    // is filtered by name.
    let mut base = self.root.join("store");
    let mut key_base = String::new();
    let mut segments: Vec<&str> = prefix.split('/').collect();
    segments.pop();
    for segment in segments {
      base.push(encode_segment(segment, true));
      key_base.push_str(segment);
      key_base.push('/');
    }
    let mut out = Vec::new();
    let mut stack = vec![(base, key_base)];
    while let Some((dir, key_dir)) = stack.pop() {
      let Ok(entries) = std::fs::read_dir(&dir) else {
        continue;
      };
      for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(kind) = entry.file_type() else {
          continue;
        };
        if kind.is_dir() {
          if let Some(segment) = decode_segment(&name) {
            stack.push((entry.path(), format!("{key_dir}{segment}/")));
          }
          continue;
        }
        let Some(stem) = name.strip_suffix(META_SUFFIX) else {
          continue;
        };
        let Some(segment) = decode_segment(stem) else {
          continue;
        };
        let key = format!("{key_dir}{segment}");
        if !key.starts_with(prefix) {
          continue;
        }
        let data = entry.path().with_file_name(format!("{stem}{DATA_SUFFIX}"));
        if !data.exists() {
          continue;
        }
        if let Ok(meta) = read_meta(&entry.path()) {
          out.push((key, meta));
        }
      }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
  }

  fn upload_dir(&self, upload_id: &str) -> Result<PathBuf, StoreError> {
    if upload_id.is_empty() || !upload_id.bytes().all(|b| b.is_ascii_alphanumeric()) {
      return Err(StoreError::NotFound);
    }
    Ok(self.root.join("uploads").join(upload_id))
  }

  fn upload_info(&self, upload_id: &str) -> Result<UploadInfo, StoreError> {
    let raw = std::fs::read(self.upload_dir(upload_id)?.join("info.json")).map_err(io_error)?;
    serde_json::from_slice(&raw).map_err(|e| StoreError::Corrupt(format!("folder store: {e}")))
  }

  /// Stream a request body into a temp file, returning its length and MD5.
  async fn spool(&self, mut body: ByteStream, temp: &Path) -> Result<(u64, Vec<u8>), StoreError> {
    let mut file = std::fs::File::create(temp).map_err(io_error)?;
    let mut hasher = Md5::new();
    let mut length = 0u64;
    while let Some(chunk) = body.next().await {
      let chunk = chunk?;
      hasher.update(&chunk);
      length += chunk.len() as u64;
      file.write_all(&chunk).map_err(io_error)?;
    }
    file.flush().map_err(io_error)?;
    Ok((length, hasher.finalize().to_vec()))
  }
}

/// Rename over an existing file. Windows refuses a rename onto a file that a
/// sync client briefly holds open, so retry for a moment before giving up.
fn replace_file(from: &Path, to: &Path) -> Result<(), StoreError> {
  let mut last = None;
  for attempt in 0..20 {
    match std::fs::rename(from, to) {
      Ok(()) => return Ok(()),
      Err(e) => {
        last = Some(e);
        std::thread::sleep(std::time::Duration::from_millis(25 * (attempt + 1)));
      }
    }
  }
  Err(io_error(
    last.unwrap_or_else(|| std::io::Error::other("rename failed")),
  ))
}

fn file_stream(path: PathBuf) -> Result<ByteStream, StoreError> {
  let file = std::fs::File::open(&path).map_err(io_error)?;
  let stream = futures_util::stream::unfold(Some(file), |state| async move {
    let mut file = state?;
    let mut buffer = vec![0u8; READ_CHUNK];
    match file.read(&mut buffer) {
      Ok(0) => None,
      Ok(n) => {
        buffer.truncate(n);
        Some((Ok(Bytes::from(buffer)), Some(file)))
      }
      Err(e) => Some((Err(io_error(e)), None)),
    }
  });
  Ok(Box::pin(stream))
}

#[async_trait]
impl Store for FsStore {
  async fn head_bucket(&self) -> Result<(), StoreError> {
    if self.root.join("store").is_dir() {
      Ok(())
    } else {
      Err(StoreError::NotFound)
    }
  }

  async fn create_bucket(&self) -> Result<(), StoreError> {
    std::fs::create_dir_all(self.root.join("store")).map_err(io_error)
  }

  async fn head_object(&self, key: &str) -> Result<HeadOutput, StoreError> {
    self
      .head_sync(key)
      .map(|(meta, _)| Self::head_output(&meta))
  }

  async fn get_object_text(&self, key: &str) -> Result<String, StoreError> {
    let (_, data) = self.head_sync(key)?;
    let raw = std::fs::read(data).map_err(io_error)?;
    Ok(String::from_utf8_lossy(&raw).into_owned())
  }

  async fn put_object(
    &self,
    key: &str,
    body: Vec<u8>,
    content_type: &str,
    metadata: &[(String, String)],
  ) -> Result<(), StoreError> {
    let _guard = self.write_lock.lock().await;
    self.write_bytes(
      key,
      &body,
      Some(content_type.to_string()),
      metadata.to_vec(),
    )
  }

  async fn delete_object(&self, key: &str) -> Result<Option<String>, StoreError> {
    let _guard = self.write_lock.lock().await;
    self.remove_sync(key);
    Ok(None)
  }

  async fn delete_objects(&self, keys: &[String]) -> Result<(), StoreError> {
    let _guard = self.write_lock.lock().await;
    for key in keys {
      self.remove_sync(key);
    }
    Ok(())
  }

  async fn copy_object_with(
    &self,
    from: &str,
    to: &str,
    spec: CopySpec<'_>,
  ) -> Result<Copied, StoreError> {
    if spec.source_version.is_some() {
      return Err(StoreError::NotFound);
    }
    let _guard = self.write_lock.lock().await;
    let (meta, data) = self.head_sync(from)?;
    if spec.if_match.is_some_and(|expected| meta.etag != expected) {
      return Err(precondition_failed());
    }
    let (content_type, metadata) = match spec.replace {
      Some((content_type, metadata)) => (content_type.map(str::to_string), metadata.to_vec()),
      None => (meta.content_type.clone(), meta.metadata.clone()),
    };
    let temp = self.temp_path();
    std::fs::copy(&data, &temp).map_err(io_error)?;
    let copied = Meta {
      content_type,
      metadata,
      modified_ms: crate::time::now_ms(),
      size: meta.size,
      etag: meta.etag.clone(),
    };
    self.commit(to, &temp, &copied)?;
    Ok(Copied::default())
  }

  async fn list_versions(
    &self,
    _prefix: &str,
    _after: Option<&VersionMarker>,
  ) -> Result<Option<VersionsPage>, StoreError> {
    Ok(None)
  }

  async fn delete_version(&self, _key: &str, _version_id: &str) -> Result<(), StoreError> {
    Ok(())
  }

  async fn get_range(&self, key: &str, length: u64) -> Result<Vec<u8>, StoreError> {
    let (_, data) = self.head_sync(key)?;
    let file = std::fs::File::open(data).map_err(io_error)?;
    let mut out = Vec::new();
    file.take(length).read_to_end(&mut out).map_err(io_error)?;
    Ok(out)
  }

  async fn list_objects_v2(&self, input: &ListInput) -> Result<ListOutput, StoreError> {
    let prefix = input.prefix.clone().unwrap_or_default();
    let max_keys: usize = input
      .max_keys
      .as_deref()
      .and_then(|m| m.parse().ok())
      .unwrap_or(1000);
    let after = input
      .continuation_token
      .clone()
      .or_else(|| input.start_after.clone());
    let mut out = ListOutput::default();
    for (key, meta) in self.keys_with_prefix(&prefix) {
      if after.as_ref().is_some_and(|after| key <= *after) {
        continue;
      }
      if let Some(delimiter) = &input.delimiter
        && let Some(at) = key[prefix.len()..].find(delimiter.as_str())
      {
        let common = key[..prefix.len() + at + delimiter.len()].to_string();
        if !out.common_prefixes.contains(&common) {
          out.common_prefixes.push(common);
        }
        continue;
      }
      if out.contents.len() == max_keys {
        out.is_truncated = true;
        out.next_continuation_token = out.contents.last().map(|o| o.key.clone());
        break;
      }
      out.contents.push(ListObject {
        key,
        last_modified_ms: Some(meta.modified_ms),
        size: Some(meta.size),
      });
    }
    Ok(out)
  }

  async fn get_object(&self, key: &str) -> Result<Download, StoreError> {
    let (meta, data) = self.head_sync(key)?;
    Ok(Download {
      head: Self::head_output(&meta),
      body: file_stream(data)?,
    })
  }

  async fn put_object_stream(
    &self,
    key: &str,
    body: ByteStream,
    upload: Upload<'_>,
  ) -> Result<(), StoreError> {
    let temp = self.temp_path();
    let spooled = self.spool(body, &temp).await;
    let (length, digest) = match spooled {
      Ok(done) => done,
      Err(e) => {
        let _ = std::fs::remove_file(&temp);
        return Err(e);
      }
    };
    let _guard = self.write_lock.lock().await;
    let fail = |e: StoreError| {
      let _ = std::fs::remove_file(&temp);
      Err(e)
    };
    if length != upload.length {
      return fail(StoreError::Transport("length mismatch".to_string()));
    }
    if let Some(expected) = upload.if_match {
      let current = self.head_sync(key).ok().map(|(meta, _)| meta.etag);
      if current.as_deref() != Some(expected) {
        return fail(precondition_failed());
      }
    }
    let meta = Meta {
      content_type: upload.content_type.map(str::to_string),
      metadata: upload.metadata.to_vec(),
      modified_ms: crate::time::now_ms(),
      size: length,
      etag: quote_etag(&digest),
    };
    match self.commit(key, &temp, &meta) {
      Ok(()) => Ok(()),
      Err(e) => fail(e),
    }
  }

  async fn create_multipart(
    &self,
    key: &str,
    content_type: Option<&str>,
    metadata: &[(String, String)],
  ) -> Result<String, StoreError> {
    let id = uuid::Uuid::new_v4().simple().to_string();
    let dir = self.upload_dir(&id)?;
    std::fs::create_dir_all(&dir).map_err(io_error)?;
    let info = UploadInfo {
      key: key.to_string(),
      content_type: content_type.map(str::to_string),
      metadata: metadata.to_vec(),
      initiated_ms: crate::time::now_ms(),
    };
    let encoded =
      serde_json::to_vec(&info).map_err(|e| StoreError::Corrupt(format!("folder store: {e}")))?;
    std::fs::write(dir.join("info.json"), encoded).map_err(io_error)?;
    Ok(id)
  }

  async fn upload_part(
    &self,
    key: &str,
    upload_id: &str,
    part: u32,
    body: ByteStream,
    length: u64,
  ) -> Result<String, StoreError> {
    let info = self.upload_info(upload_id)?;
    if info.key != key {
      return Err(StoreError::NotFound);
    }
    let dir = self.upload_dir(upload_id)?;
    let temp = dir.join(format!("{part}.partial"));
    let (written, digest) = match self.spool(body, &temp).await {
      Ok(done) => done,
      Err(e) => {
        let _ = std::fs::remove_file(&temp);
        return Err(e);
      }
    };
    if written != length {
      let _ = std::fs::remove_file(&temp);
      return Err(StoreError::Transport("length mismatch".to_string()));
    }
    let tag = quote_etag(&digest);
    replace_file(&temp, &dir.join(format!("{part}.part")))?;
    std::fs::write(dir.join(format!("{part}.etag")), &tag).map_err(io_error)?;
    Ok(tag)
  }

  async fn complete_multipart(
    &self,
    key: &str,
    upload_id: &str,
    etags: &[String],
  ) -> Result<(), StoreError> {
    let info = self.upload_info(upload_id)?;
    if info.key != key {
      return Err(StoreError::NotFound);
    }
    let dir = self.upload_dir(upload_id)?;
    let invalid = || StoreError::Service {
      status: 400,
      code: "InvalidPart".to_string(),
      message: String::new(),
    };
    let temp = self.temp_path();
    let mut out = std::fs::File::create(&temp).map_err(io_error)?;
    let mut hasher = Md5::new();
    let mut size = 0u64;
    for (i, expected) in etags.iter().enumerate() {
      let part = i as u32 + 1;
      let tag = std::fs::read_to_string(dir.join(format!("{part}.etag"))).map_err(|_| invalid())?;
      if tag.trim() != expected.trim() {
        let _ = std::fs::remove_file(&temp);
        return Err(invalid());
      }
      let mut file = std::fs::File::open(dir.join(format!("{part}.part"))).map_err(io_error)?;
      let mut buffer = vec![0u8; READ_CHUNK];
      loop {
        let n = file.read(&mut buffer).map_err(io_error)?;
        if n == 0 {
          break;
        }
        hasher.update(&buffer[..n]);
        out.write_all(&buffer[..n]).map_err(io_error)?;
        size += n as u64;
      }
    }
    out.flush().map_err(io_error)?;
    drop(out);
    let meta = Meta {
      content_type: info.content_type,
      metadata: info.metadata,
      modified_ms: crate::time::now_ms(),
      size,
      etag: quote_etag(&hasher.finalize()),
    };
    let _guard = self.write_lock.lock().await;
    let committed = self.commit(key, &temp, &meta);
    if committed.is_err() {
      let _ = std::fs::remove_file(&temp);
    }
    let _ = std::fs::remove_dir_all(&dir);
    committed
  }

  async fn abort_multipart(&self, _key: &str, upload_id: &str) -> Result<(), StoreError> {
    let _ = std::fs::remove_dir_all(self.upload_dir(upload_id)?);
    Ok(())
  }

  async fn list_multipart(&self, prefix: &str) -> Result<Vec<PendingUpload>, StoreError> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(self.root.join("uploads")) else {
      return Ok(out);
    };
    for entry in entries.flatten() {
      let id = entry.file_name().to_string_lossy().into_owned();
      if let Ok(info) = self.upload_info(&id)
        && info.key.starts_with(prefix)
      {
        out.push(PendingUpload {
          key: info.key,
          upload_id: id,
          initiated_ms: Some(info.initiated_ms),
        });
      }
    }
    Ok(out)
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::store::{collect, once};

  fn store() -> (tempdir::Dir, FsStore) {
    let dir = tempdir::Dir::new();
    let store = FsStore::new(dir.path()).unwrap();
    (dir, store)
  }

  mod tempdir {
    pub struct Dir(std::path::PathBuf);
    impl Dir {
      pub fn new() -> Self {
        let path = std::env::temp_dir().join(format!("fs-store-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
      }
      pub fn path(&self) -> &std::path::Path {
        &self.0
      }
    }
    impl Drop for Dir {
      fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
      }
    }
  }

  #[test]
  fn segments_round_trip_through_file_names() {
    for segment in [
      "", ".", "..", "CON", "con.txt", "a b ", " x", "a:b*c?", "100%", "ок", "x.d", "x.m",
    ] {
      for is_dir in [true, false] {
        let encoded = encode_segment(segment, is_dir);
        assert!(!encoded.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|']));
        assert_eq!(
          decode_segment(&encoded).as_deref(),
          Some(segment),
          "{segment}"
        );
      }
    }
    assert!(!encode_segment("x.d", true).ends_with(".d"));
  }

  #[tokio::test]
  async fn objects_put_list_copy_and_delete() {
    let (_dir, store) = store();
    let meta = vec![("x-a".to_string(), "1".to_string())];
    store
      .put_object("users/a/one", b"1".to_vec(), "text/plain", &meta)
      .await
      .unwrap();
    store
      .put_object("users/a/two/deep", b"22".to_vec(), "text/plain", &[])
      .await
      .unwrap();
    store
      .put_object("users/b", b"3".to_vec(), "text/plain", &[])
      .await
      .unwrap();

    let head = store.head_object("users/a/one").await.unwrap();
    assert_eq!(head.content_length, Some(1));
    assert_eq!(head.metadata_value("x-a"), Some("1"));
    assert_eq!(
      store.get_object_text("users/a/two/deep").await.unwrap(),
      "22"
    );

    let all = store
      .list_objects_v2(&ListInput {
        prefix: Some("users/".into()),
        ..Default::default()
      })
      .await
      .unwrap();
    let keys: Vec<_> = all.contents.iter().map(|o| o.key.as_str()).collect();
    assert_eq!(keys, ["users/a/one", "users/a/two/deep", "users/b"]);

    let partial = store
      .list_objects_v2(&ListInput {
        prefix: Some("users/a/t".into()),
        ..Default::default()
      })
      .await
      .unwrap();
    assert_eq!(partial.contents.len(), 1);

    let grouped = store
      .list_objects_v2(&ListInput {
        prefix: Some("users/".into()),
        delimiter: Some("/".into()),
        ..Default::default()
      })
      .await
      .unwrap();
    assert_eq!(grouped.common_prefixes, ["users/a/"]);
    assert_eq!(grouped.contents.len(), 1);

    let paged = store
      .list_objects_v2(&ListInput {
        prefix: Some("users/".into()),
        max_keys: Some("2".into()),
        ..Default::default()
      })
      .await
      .unwrap();
    assert!(paged.is_truncated);
    let rest = store
      .list_objects_v2(&ListInput {
        prefix: Some("users/".into()),
        continuation_token: paged.next_continuation_token,
        ..Default::default()
      })
      .await
      .unwrap();
    assert_eq!(rest.contents.len(), 1);

    store.copy_object("users/a/one", "users/c").await.unwrap();
    assert_eq!(store.get_object_text("users/c").await.unwrap(), "1");
    store.delete_object("users/a/two/deep").await.unwrap();
    assert!(matches!(
      store.head_object("users/a/two/deep").await,
      Err(StoreError::NotFound)
    ));
    assert!(!store.root().join("store/users/a/two").exists());
  }

  #[tokio::test]
  async fn streams_check_length_and_if_match() {
    let (_dir, store) = store();
    let upload = Upload {
      length: 3,
      content_type: None,
      metadata: &[],
      if_match: None,
    };
    store
      .put_object_stream("k", once(b"abc".to_vec()), upload)
      .await
      .unwrap();
    let etag = store.head_object("k").await.unwrap().etag.unwrap();
    let wrong = Upload {
      length: 2,
      ..upload
    };
    assert!(
      store
        .put_object_stream("k", once(b"abc".to_vec()), wrong)
        .await
        .is_err()
    );
    let stale = Upload {
      if_match: Some("\"nope\""),
      ..upload
    };
    assert!(
      store
        .put_object_stream("k", once(b"xyz".to_vec()), stale)
        .await
        .is_err()
    );
    let fresh = Upload {
      if_match: Some(&etag),
      ..upload
    };
    store
      .put_object_stream("k", once(b"xyz".to_vec()), fresh)
      .await
      .unwrap();
    let body = collect(store.get_object("k").await.unwrap().body)
      .await
      .unwrap();
    assert_eq!(body, b"xyz");
    assert_eq!(store.get_range("k", 2).await.unwrap(), b"xy");
  }

  #[tokio::test]
  async fn multipart_uploads_assemble_in_order() {
    let (_dir, store) = store();
    let id = store
      .create_multipart("big", Some("application/octet-stream"), &[])
      .await
      .unwrap();
    let one = store
      .upload_part("big", &id, 1, once(b"hello ".to_vec()), 6)
      .await
      .unwrap();
    let two = store
      .upload_part("big", &id, 2, once(b"world".to_vec()), 5)
      .await
      .unwrap();
    assert_eq!(store.list_multipart("b").await.unwrap().len(), 1);
    store
      .complete_multipart("big", &id, &[one, two])
      .await
      .unwrap();
    assert_eq!(store.get_object_text("big").await.unwrap(), "hello world");
    assert!(store.list_multipart("").await.unwrap().is_empty());
  }
}
