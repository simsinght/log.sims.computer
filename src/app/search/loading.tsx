// /search has no content of its own (SearchOverlay covers it), so it must not
// inherit the home screen's skeleton while its payload is fetched.
export default function Loading() {
  return null;
}
