/**
 * What ShareButton hands the Web Share API: the link and the page's title,
 * never `text`. iOS (WebKit's share sheet) turns `text` and `url` into two
 * separate items, so Copy puts both on the pasteboard ("Paste Items" on the
 * keyboard) and Safari's address bar pastes the text, not the link. With only
 * `url` the item IS the URL: Copy gives the bare link and Messages shows a
 * link preview. `title` is metadata (the sheet's header, a Mail subject),
 * not a separate item, when there is a url.
 */
export function sharePayload(title: string, url: string): ShareData {
  return { title, url };
}
