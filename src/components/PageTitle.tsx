/**
 * A page's h1 that, on phones, sits in the app header's row: centred on the
 * page (true centre) and vertically centred in the 56px bar, beside the
 * wordmark (see .title-in-header in globals.css; the page's top padding must
 * be 0 at phone width). Desktop: a plain left-aligned title below the header.
 * Long titles truncate inside the same symmetric 76px inset the profile
 * header uses, so they never run under the wordmark.
 */
export default function PageTitle({ children }: { children: React.ReactNode }) {
  return (
    <h1 className="title-in-header truncate px-[76px] text-center text-3xl font-bold leading-[3.5rem] tracking-tight sm:mb-6 sm:px-0 sm:text-left sm:leading-9">
      {children}
    </h1>
  );
}
