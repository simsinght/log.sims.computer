"use client";

/**
 * The actions under an open date picker (WheelDatePicker), the same in the
 * log sheet and the rating sheet: quiet secondary actions at the left ("No
 * date", "Now", "Air date": each only moves or clears the value) and, at the
 * right, the primary "Use this date", which keeps what the wheels show and
 * closes the picker. Always there, same label, same place; the row is full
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
      <button type="button" onClick={onUse} className="group -mr-2 flex h-11 shrink-0 items-center px-2" data-date-use>
        <span className="block rounded-xl bg-white px-3.5 py-1.5 text-sm font-semibold text-black transition-colors group-hover:bg-gray-200 group-active:bg-gray-200">
          Use this date
        </span>
      </button>
    </div>
  );
}
