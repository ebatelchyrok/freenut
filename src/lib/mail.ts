/**
 * Mail hub: iCloud / IMAP sources and the aliases (Hide My Email,
 * name+tag@, throwaway mailboxes) linked to profiles. Mirrors
 * `src-tauri/src/mail_hub.rs`.
 */
import { invoke } from "@tauri-apps/api/core";

export type SourceKind = "icloud" | "imap";
export type AliasKind = "hme" | "plus" | "temp" | "manual";

export interface MailSource {
  id: string;
  name: string;
  kind: SourceKind;
  address: string;
  imap_host: string;
  imap_port: number;
  imap_user: string;
  imap_password: string;
  icloud_cookies: string;
  created_at: number;
}

export interface MailSourceView {
  id: string;
  name: string;
  kind: SourceKind;
  address: string;
  imap_host: string;
  imap_port: number;
  imap_user: string;
  has_imap_password: boolean;
  has_icloud_cookies: boolean;
  alias_count: number;
}

export interface MailAlias {
  id: string;
  address: string;
  kind: AliasKind;
  service: string;
  source_id: string;
  label: string;
  note: string;
  profile_ids: string[];
  active: boolean;
}

export interface MailAliasView extends MailAlias {
  readable: boolean;
  has_password: boolean;
  created_at: number;
}

export interface MailLetter {
  id: string;
  from: string;
  subject: string;
  text: string;
  code: string;
  link: string;
}

export interface MailService {
  id: string;
  name: string;
}

export interface MailSourceTest {
  imap_messages: number | null;
  hme_addresses: number | null;
  imap_error: string | null;
  hme_error: string | null;
}

export interface MailCreateRequest {
  kind: "hme" | "plus" | "temp";
  source_id?: string;
  service?: string;
  label?: string;
  note?: string;
  profile_ids?: string[];
  count?: number;
}

export type MailLinkMode = "add" | "unlink" | "replace";

export function emptySource(kind: SourceKind = "icloud"): MailSource {
  return {
    id: "",
    name: "",
    kind,
    address: "",
    imap_host: kind === "icloud" ? "imap.mail.me.com" : "",
    imap_port: 993,
    imap_user: "",
    imap_password: "",
    icloud_cookies: "",
    created_at: 0,
  };
}

export const mailApi = {
  services: () => invoke<MailService[]>("mail_services"),
  sources: () => invoke<MailSourceView[]>("mail_sources_list"),
  saveSource: (source: MailSource) =>
    invoke<MailSourceView>("mail_source_save", { source }),
  deleteSource: (id: string) => invoke<void>("mail_source_delete", { id }),
  testSource: (id: string) =>
    invoke<MailSourceTest>("mail_source_test", { id }),
  aliases: () => invoke<MailAliasView[]>("mail_aliases_list"),
  create: (request: MailCreateRequest) =>
    invoke<MailAliasView[]>("mail_alias_create", { request }),
  saveAlias: (alias: Partial<MailAlias>) =>
    invoke<MailAliasView>("mail_alias_save", { alias }),
  deleteAliases: (ids: string[], removeRemote: boolean) =>
    invoke<void>("mail_alias_delete", { ids, removeRemote }),
  link: (ids: string[], profileIds: string[], mode: MailLinkMode) =>
    invoke<void>("mail_alias_link", { ids, profileIds, mode }),
  inbox: (id: string) => invoke<MailLetter[]>("mail_alias_inbox", { id }),
  importHme: (sourceId: string) =>
    invoke<number>("mail_hme_import", { sourceId }),
};
