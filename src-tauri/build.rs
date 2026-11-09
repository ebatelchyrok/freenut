fn main() {
  println!("cargo::rustc-check-cfg=cfg(mobile)");
  let build_target = std::env::var("TARGET").expect("Cargo must provide TARGET");
  println!("cargo:rustc-env=FREENUT_BUILD_TARGET={build_target}");

  // Tauri constructs command futures on the Windows UI thread before they
  // reach Tokio. Reserve more than the MSVC default 1 MiB for that thread;
  // committed pages still grow on demand. Keep this limited to the GUI binary.
  if build_target.ends_with("-windows-msvc") {
    println!("cargo:rustc-link-arg-bin=freenutbrowser=/STACK:16777216");
  }

  // Ensure dist folder exists for tauri::generate_context!() macro
  // This allows running cargo test without building the frontend first
  ensure_dist_folder_exists();

  // Generate tray icon PNG files from SVG (macOS template icon format)
  generate_tray_icons();

  if build_target.ends_with("-apple-darwin") {
    println!("cargo:rustc-link-lib=framework=CoreFoundation");
    println!("cargo:rustc-link-lib=framework=CoreServices");
  }

  // WinFsp's DLL loads at the first call into it, so FreeNut starts on machines
  // that do not have WinFsp (src/ramfs).
  #[cfg(windows)]
  if build_target.contains("windows") {
    winfsp::build::winfsp_link_delayload();
  }
  // Cross-builds from Linux or macOS (cargo-xwin) do not get the
  // host-only `winfsp` build-dependency, so emit the same delay-load flags.
  #[cfg(not(windows))]
  if build_target.ends_with("-windows-msvc") {
    let dll = if build_target.starts_with("aarch64") {
      "winfsp-a64.dll"
    } else {
      "winfsp-x64.dll"
    };
    println!("cargo:rustc-link-lib=dylib=delayimp");
    println!("cargo:rustc-link-arg=/DELAYLOAD:{dll}");
  }

  // Inject build version based on environment variables set by CI
  if let Ok(build_tag) = std::env::var("BUILD_TAG") {
    // Custom BUILD_TAG takes highest priority (used for nightly builds)
    println!("cargo:rustc-env=BUILD_VERSION={build_tag}");
  } else if let Ok(tag_name) = std::env::var("GITHUB_REF_NAME") {
    // This is set by GitHub Actions to the tag name (e.g., "v1.0.0")
    println!("cargo:rustc-env=BUILD_VERSION={tag_name}");
  } else if std::env::var("STABLE_RELEASE").is_ok() {
    // Fallback for stable releases - use CARGO_PKG_VERSION with 'v' prefix
    let version = std::env::var("CARGO_PKG_VERSION").unwrap_or_else(|_| "0.1.0".to_string());
    println!("cargo:rustc-env=BUILD_VERSION=v{version}");
  } else if let Ok(commit_hash) = std::env::var("GITHUB_SHA") {
    // For nightly builds, use timestamp format or fallback to commit hash
    let short_hash = &commit_hash[0..7.min(commit_hash.len())];
    println!("cargo:rustc-env=BUILD_VERSION=nightly-{short_hash}");
  } else {
    // Development build fallback
    let version = std::env::var("CARGO_PKG_VERSION").unwrap_or_else(|_| "0.1.0".to_string());
    println!("cargo:rustc-env=BUILD_VERSION=dev-{version}");
  }

  // The sealing password of every build before the per-install vault key.
  // Still compiled in so an update can open the files those builds sealed
  // and re-seal them under the installation's own key (see `src/vault.rs`).
  // It reaches the crate through a file in OUT_DIR rather than a rustc-env
  // line, so the build log never carries it.
  let legacy_vault_password = std::env::var("FREENUT_BROWSER_VAULT_PASSWORD")
    .unwrap_or_else(|_| "freenutbrowser-api-vault-password".to_string());
  let out_dir = std::env::var("OUT_DIR").expect("cargo sets OUT_DIR for build scripts");
  std::fs::write(
    std::path::Path::new(&out_dir).join("legacy_vault_password.txt"),
    legacy_vault_password,
  )
  .expect("write the legacy vault password for include_str!");
  println!("cargo:rerun-if-env-changed=FREENUT_BROWSER_VAULT_PASSWORD");

  // Tell Cargo to rebuild if the proxy binary source changes
  println!("cargo:rerun-if-changed=src/bin/proxy_server.rs");
  println!("cargo:rerun-if-changed=src/proxy_server.rs");
  println!("cargo:rerun-if-changed=src/proxy_runner.rs");
  println!("cargo:rerun-if-changed=src/proxy_storage.rs");

  // Run again once Xray is in binaries/, so tauri_build runs (see
  // external_binaries_exist). Watching the whole folder reran this script, and
  // rebuilt the crate, every time `tauri dev` copied freenut-proxy there.
  let xray = if build_target.contains("windows") {
    format!("binaries/xray-{build_target}.exe")
  } else {
    format!("binaries/xray-{build_target}")
  };
  if std::path::Path::new(&xray).exists() {
    println!("cargo:rerun-if-changed={xray}");
  } else {
    println!("cargo:rerun-if-changed=binaries");
  }

  // Only run tauri_build if all external binaries exist
  // This allows building freenut-proxy sidecar without the other binaries present
  if external_binaries_exist() {
    tauri_build::build();

    // tauri_build embeds the manifest for bin targets only (cargo:rustc-link-arg-bins).
    // Test binaries (including `cargo test --lib`) also need the comctl32 v6 manifest
    // or they crash with STATUS_ENTRYPOINT_NOT_FOUND (0xc0000139). We embed the
    // manifest for all targets, then suppress the duplicate for bins with /MANIFEST:NO
    // (tauri_build's resource-embedded manifest still takes effect for bins).
    if build_target.contains("windows") {
      embed_windows_manifest();
      println!("cargo:rustc-link-arg-bins=/MANIFEST:NO");
      // link.exe then ignores the /MANIFESTINPUT for bins, as intended, and
      // says so on every link (LNK4075).
      if cfg!(windows) {
        println!("cargo:rustc-link-arg-bins=/IGNORE:4075");
      }
    }
  } else {
    println!("cargo:warning=Skipping tauri_build: external binaries not found. This is expected when building sidecar binaries.");

    if build_target.contains("windows") {
      embed_windows_manifest();
    }
  }
}

fn external_binaries_exist() -> bool {
  use std::env;
  use std::path::PathBuf;

  let manifest_dir = match env::var("CARGO_MANIFEST_DIR") {
    Ok(dir) => dir,
    Err(_) => return false,
  };

  let target = match env::var("TARGET") {
    Ok(t) => t,
    Err(_) => return false,
  };

  let binaries_dir = PathBuf::from(&manifest_dir).join("binaries");

  // Must match tauri.conf.json externalBin. freenut-proxy is a cargo bin of this
  // crate, which the bundler packages on its own.
  let xray_name = if target.contains("windows") {
    format!("xray-{}.exe", target)
  } else {
    format!("xray-{}", target)
  };

  binaries_dir.join(&xray_name).exists()
}

fn ensure_dist_folder_exists() {
  use std::fs;
  use std::path::PathBuf;

  let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").unwrap();
  let dist_dir = PathBuf::from(&manifest_dir).join("..").join("dist");

  if !dist_dir.exists() {
    fs::create_dir_all(&dist_dir).expect("Failed to create dist directory");
    let index_path = dist_dir.join("index.html");
    fs::write(
      &index_path,
      "<!DOCTYPE html><html><head></head><body></body></html>",
    )
    .expect("Failed to create stub index.html");
    println!(
      "cargo:warning=Created stub dist folder for compilation. Run 'pnpm build' for full frontend."
    );
  }

  println!("cargo:rerun-if-changed=../dist");
}

fn embed_windows_manifest() {
  use std::path::PathBuf;

  let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").unwrap();
  let manifest_path = PathBuf::from(&manifest_dir).join("app.manifest");

  if !manifest_path.exists() {
    println!("cargo:warning=app.manifest not found, skipping manifest embedding");
    return;
  }

  // Cross-builds from Linux/macOS link with lld-link, which needs mt.exe for
  // /MANIFESTINPUT. Bins still get the manifest from tauri_build's resource.
  if !cfg!(windows) {
    return;
  }

  // Use the path directly (avoid canonicalize which adds \\?\ prefix that mt.exe rejects)
  let manifest_str = manifest_path.to_str().unwrap().replace('/', "\\");
  println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
  println!("cargo:rustc-link-arg=/MANIFESTINPUT:{manifest_str}");
  println!("cargo:rerun-if-changed=app.manifest");
}

fn generate_tray_icons() {
  use resvg::tiny_skia::{Pixmap, Transform};
  use resvg::usvg::{Options, Tree};
  use std::fs;
  use std::path::PathBuf;

  let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").unwrap();
  let icons_dir = PathBuf::from(&manifest_dir).join("icons");
  let svg_path = icons_dir.join("tray-icon.svg");

  println!("cargo:rerun-if-changed=icons/tray-icon.svg");

  if !svg_path.exists() {
    println!("cargo:warning=tray-icon.svg not found, skipping tray icon generation");
    return;
  }

  let svg_data = fs::read(&svg_path).expect("Failed to read tray-icon.svg");
  let tree = Tree::from_data(&svg_data, &Options::default()).expect("Failed to parse SVG");

  // Generate template icons at different sizes for macOS menu bar
  // 22x22 is standard, 44x44 is retina (@2x)
  let sizes = [(22, "tray-icon-22.png"), (44, "tray-icon-44.png")];

  for (size, filename) in sizes {
    let mut pixmap = Pixmap::new(size, size).expect("Failed to create pixmap");

    let svg_size = tree.size();
    let scale = size as f32 / svg_size.width().max(svg_size.height());
    let transform = Transform::from_scale(scale, scale);

    resvg::render(&tree, transform, &mut pixmap.as_mut());

    // Convert to template icon format: black silhouette with alpha channel
    // macOS will automatically handle light/dark mode by inverting the icon
    // For template icons: RGB should be 0,0,0 (black) and alpha controls visibility
    let data = pixmap.data_mut();
    for pixel in data.as_chunks_mut::<4>().0 {
      // Keep the original alpha (shows where icon content is)
      // but make the color black for template icon format
      pixel[0] = 0; // R
      pixel[1] = 0; // G
      pixel[2] = 0; // B
                    // pixel[3] (alpha) stays as-is
    }

    let png = pixmap.encode_png().expect("Failed to encode tray icon PNG");
    write_if_changed(&icons_dir.join(filename), &png);
  }

  // Generate a full-color icon for Windows tray (no template conversion)
  {
    let size = 44u32;
    let mut pixmap = Pixmap::new(size, size).expect("Failed to create pixmap");

    let svg_size = tree.size();
    let scale = size as f32 / svg_size.width().max(svg_size.height());
    let transform = Transform::from_scale(scale, scale);

    resvg::render(&tree, transform, &mut pixmap.as_mut());

    let png = pixmap
      .encode_png()
      .expect("Failed to encode Windows tray icon PNG");
    write_if_changed(&icons_dir.join("tray-icon-win-44.png"), &png);
  }
}

/// Writes `bytes` unless the file already holds them. A rewrite on every run
/// gave the tray icons a new timestamp, and `tauri dev` restarted the app
/// build because icons/ had changed.
fn write_if_changed(path: &std::path::Path, bytes: &[u8]) {
  if std::fs::read(path).is_ok_and(|old| old == bytes) {
    return;
  }
  std::fs::write(path, bytes).expect("Failed to save tray icon PNG");
}
