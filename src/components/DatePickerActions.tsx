"use client";

import { ChevronDownIcon } from "@/components/ui/icons/ChevronDownIcon";

/**
 * The actions under an open date picker (WheelDatePicker), the same in the
 * log sheet and the rating sheet: quiet secondary actions at the left ("No
 * date", "Now", "Air date": each only moves or clears the value) and, at the
 * right, "Use this date" with an up chevron (the same quiet text: no call to
 * action), which keeps what the wheels show and closes the picker. Always there, same label, same place; the row is full
 * width so the two ends sit far apart, every target at least 44px tall.
 */
export interface DatePickerAction {
  label: string;
  onClick: () => void;
  ariaLabel?: string;
}

const secondaryClass =
  "flex min-h-[44px] items-center justify-center px-3 text-sm text-gray-400 transition-colors hover:text-gray-200 active:text-gray-200";

export default function DatePickerActions({
  secondary,
  onUse,
}: {
  secondary: (DatePickerAction | null | undefined | false)[];
  onUse: () => void;
}) {
  const shown = secondary.filter((a): a is DatePickerAction => Boolean(a));
  return (
    <div className="-mb-1 flex items-center justify-between gap-6" data-date-actions>
      <div className="-ml-3 flex min-w-0 items-center gap-2">
        {shown.map((a) => (
          <button key={a.label} type="button" onClick={a.onClick} aria-label={a.ariaLabel} className={secondaryClass}>
            {a.label}
          </button>
        ))}
      </div>
      <button type="button" onClick={onUse} className={`${secondaryClass} -mr-3 shrink-0 gap-1.5`} data-date-use>
        Use this date
        <ChevronDownIcon className="h-4 w-4 shrink-0 rotate-180" />
      </button>
    </div>
  );
}
