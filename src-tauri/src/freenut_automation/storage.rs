//! Durable JSON writes for automation data. A failed write never truncates the
//! previous file; temporary files are created in the same directory for rename.
use std::io::{self, Write};
use std::path::Path;

pub(super) fn write_atomic(path: &Path, contents: &[u8]) -> io::Result<()> {
  let parent = path
    .parent()
    .ok_or_else(|| io::Error::other("missing parent"))?;
  std::fs::create_dir_all(parent)?;
  let mut tmp = tempfile::Builder::new()
    .prefix(".automation-")
    .tempfile_in(parent)?;
  crate::app_dirs::restrict_to_owner(tmp.path());
  tmp.write_all(contents)?;
  tmp.as_file().sync_all()?;
  tmp.persist(path).map_err(|err| err.error)?;
  crate::app_dirs::restrict_to_owner(path);
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn replaces_existing_content_without_leaving_temporary_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.json");
    write_atomic(&path, b"old").unwrap();
    write_atomic(&path, b"new").unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"new");
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
  }
  #[test]
  fn failure_does_not_modify_destination() {
    let dir = tempfile::tempdir().unwrap();
    let destination = dir.path().join("existing_directory");
    std::fs::create_dir(&destination).unwrap();
    let marker = destination.join("keep");
    std::fs::write(&marker, b"original").unwrap();
    assert!(write_atomic(&destination, b"new").is_err());
    assert_eq!(std::fs::read(marker).unwrap(), b"original");
  }
}
