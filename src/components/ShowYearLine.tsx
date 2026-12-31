import { EyeIcon } from "@/components/ui/icons/EyeIcon";
import { WatchedEye } from "@/components/WatchedMarkers";
import type { ShowProgress } from "@/lib/showLog";

/**
 * The year line's text: year · genres · status. It may wrap, but each dot
 * stays at the end of the part before it ("2005 · Animation ·" /
 * "Action & Adventure ·"), and the status holds to the last part (the eye
 * is never alone on a line).
 */
export default function ShowYearLine({
  year,
  genres,
  progress,
  finished,
}: {
  year: string | null;
  genres: string[];
  progress: ShowProgress | null;
  // After a Watched eye: " Finished Oct 22, 2021", free to wrap before it.
  finished?: React.ReactNode;
}) {
  const parts = [year, ...genres].filter((p): p is string => Boolean(p));
  if (parts.length === 0 && !progress) return null;
  const last = parts.length - 1;
  return (
    <>
      {parts.map((part, i) => (
        <span key={i}>
          <span className="whitespace-nowrap">
            {part}
            {i < last && " ·"}
            {i === last && progress && (
              <>
                {" · "}
                <ProgressMark progress={progress} />
              </>
            )}
          </span>
          {i === last && progress && finished}
          {i < last && " "}
        </span>
      ))}
      {parts.length === 0 && progress && (
        <>
          <ProgressMark progress={progress} />
          {finished}
        </>
      )}
    </>
  );
}


/** The year line's status: an eye, with the percentage while watching. */
function ProgressMark({ progress }: { progress: ShowProgress }) {
  if (progress.kind === "watched") {
    return (
      <span className="inline-flex align-[-2px]">
        <WatchedEye className="h-[18px] w-[18px]" />
      </span>
    );
  }
  const { percent } = progress;
  return (
    <span
      role="img"
      aria-label={percent === null ? "Watching" : `Watching, ${percent}% watched`}
      className="inline-flex items-center gap-1 align-[-2px]"
    >
      <EyeIcon className="h-[18px] w-[18px]" />
      {percent !== null && <span className="tabular-nums">{percent}%</span>}
    </span>
  );
}

