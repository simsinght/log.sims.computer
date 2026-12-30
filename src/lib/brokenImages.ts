/**
 * The broken-image icon is never shown. An inline script at the top of the
 * root layout's body (before any image can load, before hydration) listens
 * in the capture phase, where an <img>'s error and load events can be seen
 * from the document: a failed image gets `data-broken` (globals.css draws it
 * transparent, so its box's placeholder shows), and a later load of the same
 * element (a srcset change, a retry) clears it. Every image, next/image or
 * plain, on every page, with no per-component handler and no request.
 */
export const BROKEN_IMAGE_SCRIPT =
  "(function(d){" +
  "function m(e,b){var t=e.target;if(t&&t.tagName==='IMG'){if(b)t.setAttribute('data-broken','');else t.removeAttribute('data-broken')}}" +
  "d.addEventListener('error',function(e){m(e,1)},true);" +
  "d.addEventListener('load',function(e){m(e,0)},true)" +
  "})(document)";
