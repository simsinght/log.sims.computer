import { notFound } from "next/navigation";
import { getPersonDetail, isConfigured, isSlowDown, type PersonDetail } from "@/lib/tmdb";
import SlowDown from "@/components/SlowDown";
import { parseRouteInt } from "@/lib/routes";
import { initials } from "@/lib/format";
import { requireAgent } from "@/lib/requireAuth";
import ClampedText from "@/components/ClampedText";
import WikipediaCredit from "@/components/WikipediaCredit";
import { splitBioCredit } from "@/lib/bioCredit";
import CreditRow from "@/components/CreditRow";
import { Page } from "@/components/ui/Page";
import { sectionHeading } from "@/components/ui/headings";
import { Poster } from "@/components/ui/Poster";

export const dynamic = "force-dynamic";

function yearsBetween(from: string, to: Date): number | null {
  const born = new Date(`${from}T00:00:00Z`);
  if (Number.isNaN(born.getTime())) return null;
  let age = to.getUTCFullYear() - born.getUTCFullYear();
  const m = to.getUTCMonth() - born.getUTCMonth();
  if (m < 0 || (m === 0 && to.getUTCDate() < born.getUTCDate())) age -= 1;
  return age;
}

// "Born 1956 · 70" or "1938–2020 · died at 82"; null without a birthday.
function lifeLine(person: PersonDetail): string | null {
  if (!person.birthday) return null;
  const born = person.birthday.slice(0, 4);
  if (person.deathday) {
    const age = yearsBetween(
      person.birthday,
      new Date(`${person.deathday}T00:00:00Z`),
    );
    const died = person.deathday.slice(0, 4);
    return age === null
      ? `${born}–${died}`
      : `${born}–${died} · died at ${age}`;
  }
  const age = yearsBetween(person.birthday, new Date());
  return age === null ? `Born ${born}` : `Born ${born} · ${age}`;
}

/**
 * A cast or crew member: photo, name, a little context, the biography, then
 * their shows and movies as two horizontal poster rows (one TMDB call, see
 * getPersonDetail for the order, filtering and cap).
 */
export default async function PersonPage({
  params,
}: {
  params: Promise<{ tmdbId: string }>;
}) {
  await requireAgent();
  const { tmdbId: raw } = await params;
  const tmdbId = parseRouteInt(raw, 1);
  if (tmdbId === null || !isConfigured()) notFound();

  let person: PersonDetail;
  try {
    person = await getPersonDetail(tmdbId);
  } catch (err) {
    // A guest out of TMDB lookups for the minute: a calm page, not a 404.
    if (isSlowDown(err)) return <SlowDown />;
    notFound();
  }

  const life = lifeLine(person);
  // The Wikipedia credit TMDB leaves in the text, as an attribution line
  // under it rather than one more sentence of prose (lib/bioCredit).
  const bio = splitBioCredit(person.biography);
  const rows = [
    { id: "shows", label: "Shows", credits: person.shows },
    { id: "movies", label: "Movies", credits: person.movies },
  ].filter((r) => r.credits.length > 0);

  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-6">
        <div className="flex gap-4">
          <Poster
            url={person.profileUrl}
            art="profile"
            priority
            box="relative aspect-[2/3] w-24 shrink-0 overflow-hidden rounded-md bg-raised"
            fallback={
              <span
                aria-hidden
                className="flex h-full items-center justify-center text-2xl font-medium text-gray-500"
              >
                {initials(person.name)}
              </span>
            }
          />
          <div className="min-w-0 self-end pb-1">
            <h1 className="break-words text-2xl font-bold leading-tight tracking-tight">
              {person.name}
            </h1>
            {person.knownFor && (
              <p className="mt-1 text-sm text-gray-400">{person.knownFor}</p>
            )}
            {life && <p className="text-sm text-gray-500">{life}</p>}
          </div>
        </div>

        {bio.body && <ClampedText text={bio.body} className="mt-4" />}
        {/* A bio that was only the credit shows neither. */}
        {bio.body && bio.credit && (
          <WikipediaCredit credit={bio.credit} fallbackTitle={person.name} className="mt-1" />
        )}

        {rows.length === 0 ? (
          <p className="mt-8 text-sm text-gray-500">
            No shows or movies listed.
          </p>
        ) : (
          rows.map((r) => (
            <section
              key={r.id}
              aria-labelledby={`${r.id}-heading`}
              className="mt-8"
            >
              <h2 id={`${r.id}-heading`} className={`mb-3 ${sectionHeading}`}>
                {r.label}
              </h2>
              <CreditRow
                credits={r.credits}
                label={r.label}
                personId={person.tmdbId}
              />
            </section>
          ))
        )}
      </div>
    </Page>
  );
}
