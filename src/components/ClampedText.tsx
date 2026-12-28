"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useCopyHold, type CopyHoldItem } from "@/components/CopyHold";
import { holdTouchGuard } from "@/components/HoldMenu";
import { readingText } from "@/components/ui/text";

/**
 * A paragraph of reading text (src/components/ui/text.ts) clamped to four
 * lines, with a "more" toggle that only appears when the text actually
 * overflows the clamp. A tap on the text toggles it too, expanding or
 * collapsing (a pointer convenience: "more" / "less" stays the accessible
 * control, so nothing is announced twice). A hold that opened the copy menu
 * swallows its click (CopyHold), a scroll never clicks, a tap that ends a
 * text selection is left alone, and a link inside the text is followed. With `hold`, holding the paragraph
 * opens the copy menu (components/CopyHold).
 */
export default function ClampedText({
  text,
  className = "",
  hold,
}: {
  text: string;
  className?: string;
  hold?: { items: CopyHoldItem[]; label: string };
}) {
  const copy = useCopyHold(hold?.items ?? [], hold?.label ?? "");
  const ref = useRef<HTMLParagraphElement | null>(null);
  // Ours for measuring, plus the hold's touch guard (copy.props.ref).
  const holdOn = !!hold;
  const setRef = useCallback(
    (el: HTMLParagraphElement | null) => {
      ref.current = el;
      return holdOn ? holdTouchGuard(el) : undefined;
    },
    [holdOn],
  );
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || expanded) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, expanded]);

  return (
    <div className={className}>
      <p
        {...(hold ? copy.props : {})}
        ref={setRef}
        onClick={(e) => {
          if (!expanded && !overflows) return;
          // A link inside the text is followed, not a toggle.
          if ((e.target as HTMLElement).closest("a")) return;
          if (window.getSelection()?.toString()) return;
          setExpanded((v) => !v);
        }}
        className={`${hold ? "hold-copy " : ""}${readingText} ${expanded ? "" : "line-clamp-4"} ${expanded || overflows ? "cursor-pointer" : ""}`}
      >
        {text}
      </p>
      {copy.menu}
      {(overflows || expanded) && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="-my-2 py-2 text-sm font-medium text-gray-400 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        >
          {expanded ? "less" : "more"}
        </button>
      )}
    </div>
  );
}
