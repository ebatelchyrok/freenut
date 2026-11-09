//! Prevent accidental credential reuse across profiles in UI, API and schedules.
pub(super) fn validate_row_count(rows: usize, profiles: usize) -> Result<(), String> {
  if rows > 0 && rows < profiles {
    return Err(format!(
      "Not enough data rows: {rows} rows for {profiles} profiles. Add one row per profile to prevent accidental reuse."
    ));
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn empty_rows_allow_scenario_defaults() {
    assert!(validate_row_count(0, 5).is_ok());
  }
  #[test]
  fn insufficient_rows_are_rejected() {
    assert!(validate_row_count(1, 2).is_err());
  }
  #[test]
  fn enough_rows_are_accepted() {
    assert!(validate_row_count(2, 2).is_ok());
    assert!(validate_row_count(3, 2).is_ok());
  }
}
