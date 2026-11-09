//! A compact private Python for the Walnut build.
//!
//! The build script (`engines/walnut/autobuild.py`) and the platform build
//! scripts it drives need a recent Python with pip. Instead of asking the user
//! to install one (and fighting `python3.exe` aliases, the Store stub, 3.14
//! wheels...), FreeNut downloads python-build-standalone ("install_only_stripped",
//! about 20-35 MB, pip included) once into its data folder, verifies the pinned
//! SHA-256 and uses it only for the build. Nothing is installed system-wide.

use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use tokio::io::AsyncWriteExt;

pub const PBS_TAG: &str = "20261026";
pub const PBS_PYTHON: &str = "3.12.16";

/// (target triple, SHA-256 of the pinned archive, size in bytes) for this machine.
pub fn asset() -> Option<(&'static str, &'static str, u64)> {
  #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
  return Some((
    "x86_64-pc-windows-msvc",
    "1f2ab53880fc67ea323398c6388e05af28addc99a8e389209f08a51fdff4b149",
    22_014_416,
  ));
  #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
  return Some((
    "aarch64-pc-windows-msvc",
    "3b2e4da9209cec3e0eaf4db31176977a88df32d598ff94a7899c34cd8304db04",
    21_057_339,
  ));
  #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
  return Some((
    "x86_64-apple-darwin",
    "37c38fda76fec1fbf310adcbafb7f0d96af13b5511bf8ea954c3aa8eec185734",
    24_757_272,
  ));
  #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
  return Some((
    "aarch64-apple-darwin",
    "353d5f1b4fd2715e7053f12f068435d5bbad16b91e057006b5d01e0925709a7e",
    25_035_343,
  ));
  #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
  return Some((
    "x86_64-unknown-linux-gnu",
    "ce4f6d0a6cfdb3bed6e44c2f9affd85943c76a42e25ad3a259002f31d6fb8a20",
    34_505_639,
  ));
  #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
  return Some((
    "aarch64-unknown-linux-gnu",
    "bb4b6392670c5d3f93876996fcaa19858a4a413a0c7720144c18b0d6f1f0db2d",
    29_234_064,
  ));
  #[allow(unreachable_code)]
  None
}

pub fn download_url(triple: &str) -> String {
  format!(
    "https://github.com/astral-sh/python-build-standalone/releases/download/{PBS_TAG}/cpython-{PBS_PYTHON}%2B{PBS_TAG}-{triple}-install_only_stripped.tar.gz"
  )
}

pub fn managed_root() -> PathBuf {
  crate::app_dirs::data_dir()
    .join("walnut-build")
    .join("python")
}

/// Path of the interpreter inside the extracted `python/` folder.
pub fn exe_in(root: &Path) -> PathBuf {
  if cfg!(windows) {
    root.join("python").join("python.exe")
  } else {
    root.join("python").join("bin").join("python3")
  }
}

fn marker(root: &Path) -> PathBuf {
  root.join("INSTALLED")
}

fn marker_text() -> String {
  format!("{PBS_PYTHON}+{PBS_TAG}")
}

/// The private Python, when it is installed and is the pinned version.
pub fn managed_ready_in(root: &Path) -> Option<PathBuf> {
  let exe = exe_in(root);
  let stamp = std::fs::read_to_string(marker(root)).ok()?;
  (stamp.trim() == marker_text() && exe.is_file()).then_some(exe)
}

pub fn managed_ready() -> Option<PathBuf> {
  managed_ready_in(&managed_root())
}

/// Unpacks `archive` (a .tar.gz with a top-level `python/` folder) into `dest`.
pub fn extract_tar_gz(archive: &Path, dest: &Path) -> Result<(), String> {
  let file = std::fs::File::open(archive).map_err(|e| e.to_string())?;
  let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(file));
  tar.set_preserve_permissions(true);
  tar.unpack(dest).map_err(|e| e.to_string())
}

#[cfg(test)]
pub fn sha256_hex(bytes: &[u8]) -> String {
  hex_of(&Sha256::digest(bytes))
}

fn hex_of(bytes: &[u8]) -> String {
  bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Downloads and installs the private Python unless it is already there.
/// `progress(done_bytes, total_bytes)` is called while downloading.
pub async fn ensure_managed<F>(progress: F) -> Result<PathBuf, String>
where
  F: Fn(u64, u64) + Send,
{
  let root = managed_root();
  if let Some(exe) = managed_ready_in(&root) {
    return Ok(exe);
  }
  let (triple, sha256, size) = asset().ok_or("no private Python for this platform")?;
  std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
  let part = root.join("python.tar.gz.part");
  let client = reqwest::Client::builder()
    .user_agent("FreeNut-Walnut-build")
    .build()
    .map_err(|e| e.to_string())?;
  let response = client
    .get(download_url(triple))
    .send()
    .await
    .and_then(|r| r.error_for_status())
    .map_err(|e| e.to_string())?;
  let total = response.content_length().unwrap_or(size);
  let mut hasher = Sha256::new();
  let mut done = 0u64;
  {
    let mut out = tokio::fs::File::create(&part)
      .await
      .map_err(|e| e.to_string())?;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
      let chunk = chunk.map_err(|e| e.to_string())?;
      hasher.update(&chunk);
      out.write_all(&chunk).await.map_err(|e| e.to_string())?;
      done += chunk.len() as u64;
      progress(done, total);
    }
    out.flush().await.map_err(|e| e.to_string())?;
  }
  let actual = hex_of(&hasher.finalize());
  if actual != sha256 {
    let _ = std::fs::remove_file(&part);
    return Err(format!(
      "checksum mismatch: expected {sha256}, got {actual}"
    ));
  }
  let staging = root.join("staging");
  let _ = std::fs::remove_dir_all(&staging);
  let (archive, target) = (part.clone(), staging.clone());
  tokio::task::spawn_blocking(move || {
    std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;
    extract_tar_gz(&archive, &target)
  })
  .await
  .map_err(|e| e.to_string())??;
  let _ = std::fs::remove_file(&part);
  let _ = std::fs::remove_dir_all(root.join("python"));
  std::fs::rename(staging.join("python"), root.join("python")).map_err(|e| e.to_string())?;
  let _ = std::fs::remove_dir_all(&staging);
  std::fs::write(marker(&root), marker_text()).map_err(|e| e.to_string())?;
  managed_ready_in(&root).ok_or_else(|| "the interpreter is missing after unpacking".to_string())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn every_platform_has_a_pinned_archive_and_url() {
    // the pinned table covers this machine and the URL is well formed
    let (triple, sha, size) = asset().expect("asset for the test platform");
    assert_eq!(sha.len(), 64);
    assert!(sha.chars().all(|c| c.is_ascii_hexdigit()));
    assert!(size > 10_000_000 && size < 60_000_000);
    let url = download_url(triple);
    assert!(
      url.starts_with("https://github.com/astral-sh/python-build-standalone/releases/download/")
    );
    assert!(url.contains("%2B") && url.ends_with("install_only_stripped.tar.gz"));
  }

  #[test]
  fn sha256_matches_a_known_value() {
    assert_eq!(
      sha256_hex(b"abc"),
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
  }

  #[test]
  fn ready_requires_marker_version_and_interpreter() {
    let dir = std::env::temp_dir().join(format!("freenut-py-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    assert!(managed_ready_in(&dir).is_none());
    let exe = exe_in(&dir);
    std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
    std::fs::write(&exe, b"x").unwrap();
    assert!(managed_ready_in(&dir).is_none(), "no marker yet");
    std::fs::write(marker(&dir), "3.9.0+1").unwrap();
    assert!(
      managed_ready_in(&dir).is_none(),
      "an old version is replaced"
    );
    std::fs::write(marker(&dir), marker_text()).unwrap();
    assert_eq!(managed_ready_in(&dir), Some(exe));
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn tar_gz_extraction_keeps_the_python_folder() {
    let dir = std::env::temp_dir().join(format!("freenut-tar-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let archive = dir.join("a.tar.gz");
    {
      let gz = flate2::write::GzEncoder::new(
        std::fs::File::create(&archive).unwrap(),
        flate2::Compression::fast(),
      );
      let mut builder = tar::Builder::new(gz);
      let data = b"print(1)";
      let mut header = tar::Header::new_gnu();
      header.set_size(data.len() as u64);
      header.set_mode(0o644);
      header.set_cksum();
      builder
        .append_data(&mut header, "python/hello.py", &data[..])
        .unwrap();
      builder.into_inner().unwrap().finish().unwrap();
    }
    let out = dir.join("out");
    std::fs::create_dir_all(&out).unwrap();
    extract_tar_gz(&archive, &out).unwrap();
    assert_eq!(
      std::fs::read(out.join("python").join("hello.py")).unwrap(),
      b"print(1)"
    );
    let _ = std::fs::remove_dir_all(&dir);
  }
}
