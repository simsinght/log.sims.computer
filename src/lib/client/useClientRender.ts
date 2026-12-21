"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * False while React hydrates server HTML (and on the server), true for a
 * component rendered on the client from scratch, e.g. mounted by a client
 * navigation: there is no server render to match then, so it can use the
 * clock or the window in its first render.
 */
export function useClientRender(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
