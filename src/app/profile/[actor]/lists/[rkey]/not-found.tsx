import { Page } from "@/components/ui/Page";

// Someone's list that isn't there for this viewer: no such list, a Private
// one, or a Friends one for anyone who isn't their tvlog mutual. All look the
// same, on the app's own dark page (not Next's default white 404).
export default function ListNotFound() {
  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-8">
        <p className="mt-10 text-center text-sm text-gray-500">This list isn&apos;t available.</p>
      </div>
    </Page>
  );
}
