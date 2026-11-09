//! Optional third-party services, all in one place. FreeNut works fully
//! offline without them: they are only contacted when you sign in to the
//! cloud account, use cloud sync with it, or download the Wayfern engine.
//! Builds can point them elsewhere with `FREENUT_CLOUD_API_URL`,
//! `FREENUT_CLOUD_SYNC_URL` and `FREENUT_WAYFERN_INDEX_URL`.

/// The cloud account API (sign-in, cloud proxies, remote sessions, agent).
pub const CLOUD_API_URL: &str = match option_env!("FREENUT_CLOUD_API_URL") {
  Some(url) => url,
  None => "https://api.donutbrowser.com",
};

/// The cloud sync server of that account.
pub const CLOUD_SYNC_URL: &str = match option_env!("FREENUT_CLOUD_SYNC_URL") {
  Some(url) => url,
  None => "https://sync.donutbrowser.com",
};

/// Release index of the Wayfern engine (a third-party Chromium build).
pub const WAYFERN_INDEX_URL: &str = match option_env!("FREENUT_WAYFERN_INDEX_URL") {
  Some(url) => url,
  None => "https://donutbrowser.com/wayfern.json",
};
