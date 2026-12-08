"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import HandleTypeahead from "@/components/HandleTypeahead";
import { profileHref } from "@/lib/routes";

/**
 * Open anyone's profile by handle. The suggestions are Bluesky's public
 * typeahead, called from the browser as on the sign-in page (no tvlog
 * server involved); picking one, or submitting a typed handle or DID,
 * opens /profile/<it>, which says when there is no such account.
 */
export default function FindSomeone() {
  const router = useRouter();
  const [value, setValue] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const q = value.trim().replace(/^@+/, "");
        if (q) router.push(profileHref(q.startsWith("did:") ? q : q.toLowerCase()));
      }}
    >
      <HandleTypeahead
        value={value}
        onChange={setValue}
        onPick={(s) => router.push(profileHref(s.handle))}
        search
      />
    </form>
  );
}
