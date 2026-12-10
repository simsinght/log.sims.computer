"use client";

import { useHistoryView, type HistoryViewName } from "@/components/HistoryView";
import TitleSwitch, { type SwitchOption } from "@/components/TitleSwitch";

const VIEWS: SwitchOption<HistoryViewName>[] = [
  { v: "episodes", label: "Episodes" },
  { v: "seasons", label: "Seasons" },
  { v: "shows", label: "Shows" },
];

/**
 * /history's title and its Episodes/Seasons/Shows switch (TitleSwitch).
 * Rendered by loading.tsx too (outside the provider: view null), where the
 * labels hold their place invisibly so nothing moves when the page lands.
 */
export default function HistoryTitle() {
  const { view, setView } = useHistoryView();
  return <TitleSwitch title="History" options={VIEWS} value={view} onChange={setView} ariaLabel="Group history by" />;
}
