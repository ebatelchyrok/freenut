/**
 * "Add account" in a profile card opens Accounts with the editor already
 * linked to that profile. The request survives the page switch: the card
 * stores the profile id, Accounts takes it once when it opens or is open.
 */
const KEY = "freenut:new-account-for";

export const NEW_ACCOUNT_EVENT = "freenut-new-account";

export function requestNewAccount(profileId: string): void {
  sessionStorage.setItem(KEY, profileId);
  window.dispatchEvent(new CustomEvent(NEW_ACCOUNT_EVENT));
}

export function takePendingAccount(): string | null {
  const profileId = sessionStorage.getItem(KEY);
  if (profileId) sessionStorage.removeItem(KEY);
  return profileId;
}

/**
 * "New profile" in the account editor opens the usual create dialog with the
 * account's name filled in; the profile it creates goes back to that editor.
 */
const PROFILE_KEY = "freenut:new-profile-for-account";

export const NEW_PROFILE_EVENT = "freenut-new-profile";
export const PROFILE_CREATED_EVENT = "freenut-profile-created";

export function requestNewProfile(name: string): void {
  sessionStorage.setItem(PROFILE_KEY, "1");
  window.dispatchEvent(
    new CustomEvent(NEW_PROFILE_EVENT, { detail: { name } }),
  );
}

/** Called once a profile exists: hands it to the editor that asked. */
export function finishNewProfile(profileId: string): void {
  if (sessionStorage.getItem(PROFILE_KEY) === null) return;
  sessionStorage.removeItem(PROFILE_KEY);
  window.dispatchEvent(
    new CustomEvent(PROFILE_CREATED_EVENT, { detail: { profileId } }),
  );
}

/** The create dialog closed without a profile: forget the request. */
export function cancelNewProfile(): void {
  sessionStorage.removeItem(PROFILE_KEY);
}
