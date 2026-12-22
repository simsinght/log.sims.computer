"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useCopyHold, type CopyHoldItem } from "@/components/CopyHold";
import { holdTouchGuard } from "@/components/HoldMenu";

/**
 * A paragraph clamped to four lines, with a "more" toggle that only appears
 * when the text actually overflows the clamp. With `hold`, holding the
 * paragraph opens the copy menu (components/CopyHold); the toggle is apart
 * from it, so a tap on "more" still expands.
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
        className={`${hold ? "hold-copy " : ""}text-sm leading-relaxed text-gray-300 ${expanded ? "" : "line-clamp-4"}`}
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
