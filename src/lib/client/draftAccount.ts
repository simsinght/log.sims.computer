"use client";

import type { DraftStorage } from "@/lib/logDraft";

// The signed-in account whose log sheet drafts this page may read and write
// (set by LogDraftReopener in the root layout; null when signed out).
let account: string | null = null;

export function setDraftAccount(did: string | null): void {
  account = did;
}

export function draftAccount(): string | null {
  return account;
}

/** The device's localStorage, or null where it can't be used. */
export function draftStore(): DraftStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
