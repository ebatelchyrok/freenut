//! Walnut builds outside `binaries/walnut/<version>`.
//!
//! Which data folder FreeNut reads depends on how it runs: installed
//! (`FreeNutBrowser`), a development build (`FreeNutBrowserDev`), portable
//! (`<exe>/data`) or with `FREENUT_DATA_DIR`. An installer that unpacks the
//! bundled Walnut into one of them leaves the others empty, and a build made
//! or downloaded by hand can be anywhere. So FreeNut also looks at its other
//! data folders every time, remembers the folders the person picks or a
//! search finds (`settings/walnut-locations.json`), and searches the usual
//! download and program folders on request.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const LOCATIONS_FILE: &str = "walnut-locations.json";

/// A search opens at most this many folders under each place it looks in.
const SEARCH_BUDGET: usize = 3_000;

/// A Walnut build FreeNut can launch.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WalnutInstall {
  pub version: String,
  /// The version directory; the executable is at its root or one level down.
  pub dir: String,
  pub executable: String,
  /// `default`: this FreeNut's binaries/walnut; `known`: one of its other data
  /// folders; `linked`: a folder the person picked or a search found.
  pub source: String,
}

/// A remembered folder.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedFolder {
  pub dir: String,
  /// Builds in it now; zero once it was moved or emptied.
  pub builds: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WalnutLocations {
  /// Where a build or the installer puts Walnut for this copy of FreeNut.
  pub default_dir: String,
  pub installs: Vec<WalnutInstall>,
  pub linked: Vec<LinkedFolder>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Stored {
  #[serde(default)]
  dirs: Vec<String>,
}

fn default_root() -> PathBuf {
  crate::app_dirs::binaries_dir().join(super::BROWSER)
}

fn stored_path() -> PathBuf {
  crate::app_dirs::settings_dir().join(LOCATIONS_FILE)
}

fn load_linked() -> Vec<PathBuf> {
  std::fs::read_to_string(stored_path())
    .ok()
    .and_then(|text| serde_json::from_str::<Stored>(&text).ok())
    .map(|stored| stored.dirs.into_iter().map(PathBuf::from).collect())
    .unwrap_or_default()
}

fn save_linked(dirs: &[PathBuf]) -> Result<(), String> {
  let stored = Stored {
    dirs: dirs
      .iter()
      .map(|dir| dir.to_string_lossy().into_owned())
      .collect(),
  };
  let path = stored_path();
  if let Some(parent) = path.parent() {
    std::fs::create_dir_all(parent)
      .map_err(|e| crate::backend_error_with_detail("WALNUT_PATH_SAVE_FAILED", e))?;
  }
  let text = serde_json::to_string_pretty(&stored)
    .map_err(|e| crate::backend_error_with_detail("WALNUT_PATH_SAVE_FAILED", e))?;
  std::fs::write(&path, text)
    .map_err(|e| crate::backend_error_with_detail("WALNUT_PATH_SAVE_FAILED", e))
}

fn file_name(path: &Path) -> String {
  path
    .file_name()
    .map(|name| name.to_string_lossy().into_owned())
    .unwrap_or_default()
}

fn looks_like_version(name: &str) -> bool {
  name.split('.').count() >= 3
    && name
      .split('.')
      .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit()))
}

/// Version of a build outside binaries/walnut: the `<version>.manifest`
/// Chromium keeps beside the executable on Windows, else a folder named like
/// a version, else the folder name.
fn version_of(dir: &Path, executable: &Path) -> String {
  let exe_dir = executable.parent().unwrap_or(dir);
  let mut manifests: Vec<String> = std::fs::read_dir(exe_dir)
    .into_iter()
    .flatten()
    .flatten()
    .map(|entry| entry.path())
    .filter(|path| path.extension().is_some_and(|ext| ext == "manifest"))
    .filter_map(|path| {
      path
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
    })
    .filter(|stem| looks_like_version(stem))
    .collect();
  manifests.sort();
  if let Some(version) = manifests.pop() {
    return version;
  }
  [dir, exe_dir]
    .iter()
    .map(|path| file_name(path))
    .find(|name| looks_like_version(name))
    .unwrap_or_else(|| {
      let name = file_name(dir);
      if name.is_empty() {
        super::BROWSER.to_string()
      } else {
        name
      }
    })
}

/// Whether `executable` is right in `dir`; a macOS app bundle in it counts.
fn is_direct(dir: &Path, executable: &Path) -> bool {
  let Ok(relative) = executable.strip_prefix(dir) else {
    return false;
  };
  let mut parts = relative.components();
  let Some(first) = parts.next() else {
    return false;
  };
  parts.next().is_none()
    || Path::new(first.as_os_str())
      .extension()
      .is_some_and(|ext| ext == "app")
}

/// The executable right in `dir`, not in a subdirectory.
fn executable_at(dir: &Path) -> Option<PathBuf> {
  crate::browser::walnut_executable_candidates(dir)
    .into_iter()
    .filter(|path| is_direct(dir, path))
    .find(|path| crate::browser::is_walnut_install(path))
}

fn is_picked_item(path: &Path) -> bool {
  path.is_file() || path.extension().is_some_and(|ext| ext == "app")
}

/// Builds in `path`: the build itself (executable at its root or one level
/// down), a folder of version folders like binaries/walnut, or the
/// executable or app bundle picked directly.
fn installs_in(path: &Path) -> Vec<(PathBuf, PathBuf)> {
  if is_picked_item(path) {
    return path
      .parent()
      .and_then(|dir| executable_at(dir).map(|exe| (dir.to_path_buf(), exe)))
      .into_iter()
      .collect();
  }
  if let Some(exe) = executable_at(path) {
    return vec![(path.to_path_buf(), exe)];
  }
  let mut subdirs: Vec<PathBuf> = std::fs::read_dir(path)
    .into_iter()
    .flatten()
    .flatten()
    .map(|entry| entry.path())
    .filter(|sub| sub.is_dir() && !file_name(sub).starts_with('.'))
    .collect();
  subdirs.sort();
  subdirs
    .into_iter()
    .filter_map(|sub| crate::browser::walnut_executable_of(&sub).map(|exe| (sub, exe)))
    .collect()
}

fn exe_dir() -> Option<PathBuf> {
  std::env::current_exe()
    .ok()
    .and_then(|exe| exe.parent().map(Path::to_path_buf))
}

/// FreeNut's own Walnut folders for the other ways it runs: the installed and
/// development data folders, portable `<exe>/data`, and beside the executable.
fn known_roots() -> Vec<PathBuf> {
  let mut roots = Vec::new();
  if let Some(base) = directories::BaseDirs::new() {
    for app in ["FreeNutBrowser", "FreeNutBrowserDev"] {
      roots.push(
        base
          .data_local_dir()
          .join(app)
          .join("binaries")
          .join(super::BROWSER),
      );
    }
  }
  if let Some(exe_dir) = exe_dir() {
    roots.push(exe_dir.join("data").join("binaries").join(super::BROWSER));
    roots.push(exe_dir.join("binaries").join(super::BROWSER));
    roots.push(exe_dir.join(super::BROWSER));
  }
  let own = default_root();
  let mut unique: Vec<PathBuf> = Vec::new();
  for root in roots {
    if root != own && !unique.contains(&root) {
      unique.push(root);
    }
  }
  unique
}

/// Adds a build unless one of the same version is already listed.
fn add(
  installs: &mut Vec<WalnutInstall>,
  version: String,
  dir: &Path,
  executable: &Path,
  source: &str,
) {
  if installs.iter().any(|install| install.version == version) {
    return;
  }
  installs.push(WalnutInstall {
    version,
    dir: dir.to_string_lossy().into_owned(),
    executable: executable.to_string_lossy().into_owned(),
    source: source.to_string(),
  });
}

/// Walnut builds outside this FreeNut's binaries/walnut, one per version: its
/// other data folders first, then the remembered folders.
pub fn external_installs() -> Vec<WalnutInstall> {
  // Unit tests use their own folders: a build on the machine must not leak in.
  if cfg!(test) {
    return Vec::new();
  }
  let mut installs = Vec::new();
  for root in known_roots() {
    for (dir, exe) in installs_in(&root) {
      add(&mut installs, version_of(&dir, &exe), &dir, &exe, "known");
    }
  }
  for root in load_linked() {
    for (dir, exe) in installs_in(&root) {
      add(&mut installs, version_of(&dir, &exe), &dir, &exe, "linked");
    }
  }
  installs
}

/// The folder of a Walnut version: binaries/walnut/<version> when the build
/// is there, else an external build of that version, else the usual path
/// (which then reports the build as missing, as before).
pub fn version_dir(binaries_dir: &Path, version: &str) -> PathBuf {
  let default = binaries_dir.join(super::BROWSER).join(version);
  if cfg!(test)
    || binaries_dir != crate::app_dirs::binaries_dir().as_path()
    || crate::browser::walnut_executable_of(&default).is_some()
  {
    return default;
  }
  external_installs()
    .into_iter()
    .find(|install| install.version == version)
    .map_or(default, |install| PathBuf::from(install.dir))
}

fn locations() -> WalnutLocations {
  let root = default_root();
  let mut dirs: Vec<PathBuf> = std::fs::read_dir(&root)
    .into_iter()
    .flatten()
    .flatten()
    .map(|entry| entry.path())
    .filter(|dir| dir.is_dir() && !file_name(dir).starts_with('.'))
    .collect();
  dirs.sort();
  let mut installs: Vec<WalnutInstall> = Vec::new();
  for dir in dirs {
    if let Some(exe) = crate::browser::walnut_executable_of(&dir) {
      // Profiles name a build in this folder by its folder name.
      add(&mut installs, file_name(&dir), &dir, &exe, "default");
    }
  }
  for install in external_installs() {
    if !installs
      .iter()
      .any(|listed| listed.version == install.version)
    {
      installs.push(install);
    }
  }
  let linked: Vec<LinkedFolder> = load_linked()
    .iter()
    .map(|dir| LinkedFolder {
      dir: dir.to_string_lossy().into_owned(),
      builds: installs_in(dir).len(),
    })
    .collect();
  WalnutLocations {
    default_dir: root.to_string_lossy().into_owned(),
    installs,
    linked,
  }
}

/// Places a search looks in, most likely first, with how deep it goes.
fn search_roots() -> Vec<(PathBuf, usize)> {
  let mut roots: Vec<(PathBuf, usize)> = Vec::new();
  let user = directories::UserDirs::new();
  let base = directories::BaseDirs::new();
  if let Some(user) = &user {
    for dir in [user.download_dir(), user.desktop_dir()]
      .into_iter()
      .flatten()
    {
      roots.push((dir.to_path_buf(), 4));
    }
  }
  if let Some(parent) = exe_dir().and_then(|dir| dir.parent().map(Path::to_path_buf)) {
    roots.push((parent, 3));
  }
  if let Some(base) = &base {
    roots.push((base.data_local_dir().join("Programs"), 3));
  }
  for var in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
    if let Some(dir) = std::env::var_os(var) {
      roots.push((PathBuf::from(dir), 3));
    }
  }
  if let Some(dir) = user.as_ref().and_then(|user| user.document_dir()) {
    roots.push((dir.to_path_buf(), 3));
  }
  if let Some(base) = &base {
    roots.push((base.home_dir().to_path_buf(), 2));
    roots.push((base.data_local_dir().to_path_buf(), 2));
  }
  let mut unique: Vec<(PathBuf, usize)> = Vec::new();
  for (dir, depth) in roots {
    if !unique.iter().any(|(seen, _)| *seen == dir) {
      unique.push((dir, depth));
    }
  }
  unique
}

/// Outside FreeNut's folders a Chromium counts as Walnut only with the name in
/// its path or a Walnut file beside it: a stock Chromium would start without
/// the fingerprint.
fn looks_like_walnut(executable: &Path) -> bool {
  let named = executable.components().any(|part| {
    part
      .as_os_str()
      .to_string_lossy()
      .to_lowercase()
      .contains("walnut")
  });
  named
    || executable
      .parent()
      .and_then(|dir| std::fs::read_dir(dir).ok())
      .is_some_and(|entries| {
        entries.flatten().any(|entry| {
          entry
            .file_name()
            .to_string_lossy()
            .to_lowercase()
            .starts_with("walnut")
        })
      })
}

fn skipped(name: &str) -> bool {
  let name = name.to_lowercase();
  name.starts_with('.')
    || name.starts_with('$')
    || ["node_modules", "incremental", "deps", "winsxs", "windows"].contains(&name.as_str())
}

fn search(root: &Path, depth: usize, budget: &mut usize, found: &mut Vec<PathBuf>) {
  if *budget == 0 {
    return;
  }
  *budget -= 1;
  if let Some(exe) = executable_at(root) {
    if looks_like_walnut(&exe) {
      found.push(root.to_path_buf());
    }
    return;
  }
  if depth == 0 {
    return;
  }
  let mut subdirs: Vec<PathBuf> = std::fs::read_dir(root)
    .into_iter()
    .flatten()
    .flatten()
    .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
    .filter(|entry| !skipped(&entry.file_name().to_string_lossy()))
    .map(|entry| entry.path())
    .collect();
  subdirs.sort();
  for sub in subdirs {
    search(&sub, depth - 1, budget, found);
  }
}

fn search_and_link() -> Result<WalnutLocations, String> {
  let mut found: Vec<PathBuf> = Vec::new();
  for (root, depth) in search_roots() {
    let mut budget = SEARCH_BUDGET;
    search(&root, depth, &mut budget, &mut found);
  }
  // Builds in FreeNut's own folders are listed anyway; others are remembered.
  let own = default_root();
  let known = known_roots();
  let mut linked = load_linked();
  let before = linked.len();
  for dir in found {
    let in_freenut = dir.starts_with(&own) || known.iter().any(|root| dir.starts_with(root));
    if !in_freenut && !linked.contains(&dir) {
      linked.push(dir);
    }
  }
  if linked.len() != before {
    save_linked(&linked)?;
  }
  Ok(locations())
}

fn link(path: &str) -> Result<WalnutLocations, String> {
  let picked = PathBuf::from(path.trim());
  if installs_in(&picked).is_empty() {
    return Err(crate::backend_error_with_detail(
      "WALNUT_PATH_INVALID",
      picked.display(),
    ));
  }
  // A picked executable or app bundle stands for its folder.
  let keep = if is_picked_item(&picked) {
    picked
      .parent()
      .map_or_else(|| picked.clone(), Path::to_path_buf)
  } else {
    picked
  };
  let mut linked = load_linked();
  if !linked.contains(&keep) {
    linked.push(keep);
    save_linked(&linked)?;
  }
  Ok(locations())
}

fn unlink(path: &str) -> Result<WalnutLocations, String> {
  let target = Path::new(path);
  let mut linked = load_linked();
  let before = linked.len();
  linked.retain(|dir| dir.as_path() != target);
  if linked.len() != before {
    save_linked(&linked)?;
  }
  Ok(locations())
}

async fn blocking<T: Send + 'static>(
  job: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
  tokio::task::spawn_blocking(job)
    .await
    .map_err(|e| crate::backend_error_with_detail("WALNUT_SEARCH_FAILED", e))?
}

/// Builds FreeNut can launch, its own Walnut folder and the remembered ones.
#[tauri::command]
pub async fn get_walnut_locations() -> Result<WalnutLocations, String> {
  blocking(|| Ok(locations())).await
}

/// Searches Downloads, Desktop, Documents and program folders and remembers
/// the builds it finds outside FreeNut's own folders.
#[tauri::command]
pub async fn find_walnut() -> Result<WalnutLocations, String> {
  blocking(search_and_link).await
}

/// Remembers a picked folder: a build, a folder of builds or the executable.
#[tauri::command]
pub async fn add_walnut_path(path: String) -> Result<WalnutLocations, String> {
  blocking(move || link(&path)).await
}

/// Forgets a remembered folder; the build in it stays where it is.
#[tauri::command]
pub async fn remove_walnut_path(path: String) -> Result<WalnutLocations, String> {
  blocking(move || unlink(&path)).await
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn versions_need_three_numeric_parts() {
    assert!(looks_like_version("156.0.8078.79"));
    assert!(looks_like_version("1.2.3"));
    assert!(!looks_like_version("1.2"));
    assert!(!looks_like_version("156.0.x.79"));
    assert!(!looks_like_version("walnut"));
    assert!(!looks_like_version("1..2"));
  }

  #[test]
  fn search_skips_hidden_system_and_build_folders() {
    assert!(skipped(".git"));
    assert!(skipped("$Recycle.Bin"));
    assert!(skipped("node_modules"));
    assert!(skipped("Windows"));
    assert!(!skipped("Walnut"));
    assert!(!skipped("Downloads"));
  }

  #[test]
  fn the_manifest_names_the_version() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("walnut-build");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("156.0.8078.79.manifest"), "").unwrap();
    let exe = dir.join("chrome.exe");
    assert_eq!(version_of(&dir, &exe), "156.0.8078.79");
    let bare = root.path().join("156.0.8078.80");
    std::fs::create_dir_all(&bare).unwrap();
    assert_eq!(version_of(&bare, &bare.join("chrome.exe")), "156.0.8078.80");
  }

  #[test]
  fn direct_means_right_in_the_folder() {
    let dir = Path::new("/w");
    assert!(is_direct(dir, Path::new("/w/chrome.exe")));
    assert!(is_direct(
      dir,
      Path::new("/w/Walnut.app/Contents/MacOS/Walnut")
    ));
    assert!(!is_direct(dir, Path::new("/w/156/chrome.exe")));
    assert!(!is_direct(dir, Path::new("/other/chrome.exe")));
  }
}
