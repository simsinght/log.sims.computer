"use client";

import { useState } from "react";
import SegmentedControl from "@/components/ui/SegmentedControl";

type People = "cast" | "support" | "crew";
type Who = "all" | "following" | "you";

export default function SegmentedFixture({ tab }: { tab: Who }) {
  const [people, setPeople] = useState<People>("support");
  const [full, setFull] = useState<People>("cast");
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm">People</h2>
        <SegmentedControl
          label="People (fixture)"
          segments={[
            { value: "cast", label: "Cast", count: 12 },
            { value: "support", label: "Support", count: 7 },
            { value: "crew", label: "Crew", count: 20 },
          ]}
          value={people}
          onChange={setPeople}
          size="compact"
          dense
          className="fixture-compact"
        />
      </div>
      <p className="mt-2 text-xs text-gray-600" data-fixture="compact">{people}</p>
      <div className="mt-8 flex items-center justify-between gap-3">
        <h2 className="text-sm">Notes</h2>
        <SegmentedControl
          label="Notes (fixture links)"
          segments={[
            { value: "all", label: "All" },
            { value: "following", label: "Following" },
            { value: "you", label: "You" },
          ]}
          value={tab}
          hrefFor={(v) => `/debug/segmented?tab=${v}`}
          size="compact"
          className="fixture-links"
        />
      </div>
      <p className="mt-2 text-xs text-gray-600" data-fixture="links">{tab}</p>
      <div className="mt-8">
        <SegmentedControl
          label="Full (fixture)"
          segments={[
            { value: "cast", label: "Cast" },
            { value: "support", label: "Support" },
            { value: "crew", label: "Crew" },
          ]}
          value={full}
          onChange={setFull}
          className="fixture-full"
        />
      </div>
      <p className="mt-2 text-xs text-gray-600" data-fixture="full">{full}</p>
    </>
  );
}
