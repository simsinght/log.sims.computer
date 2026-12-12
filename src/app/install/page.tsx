import type { Metadata } from "next";
import type { ReactNode } from "react";
import { headers } from "next/headers";
import InstallGuide from "@/components/InstallGuide";
import { installStepSets, type InstallStep } from "@/components/InstallSteps";
import { installPlatform, type SafariSteps } from "@/lib/installPlatform";
import { requestOrigin } from "@/lib/requestOrigin";
import { Page, PageTitle } from "@/components/ui/Page";

export const metadata: Metadata = {
  title: "Install tvlog",
};

function StepList({ steps }: { steps: InstallStep[] }) {
  return (
    <ol className="mt-6 space-y-10">
      {steps.map((step, i) => (
        <li key={i} className="flex gap-3">
          <span
            aria-hidden="true"
            className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white text-sm font-bold text-black"
          >
            {i + 1}
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-lg font-semibold leading-tight">
              <span className="sr-only">Step {i + 1}: </span>
              {step.title}
            </h3>
            <p className="mt-1 text-sm text-gray-400">{step.caption}</p>
            <div className="mt-3">{step.illustration}</div>
          </div>
        </li>
      ))}
    </ol>
  );
}

export default async function InstallPage() {
  const origin = await requestOrigin();
  // The first guess at which steps to show, from this request's UA (the
  // client looks again on mount; see InstallGuide).
  const platform = installPlatform((await headers()).get("user-agent") ?? "");
  const sets = installStepSets(origin);
  const lists = Object.fromEntries(
    Object.entries(sets).map(([k, steps]) => [k, <StepList key={k} steps={steps} />]),
  ) as Record<SafariSteps, ReactNode>;

  return (
    <Page>
      <main className="mx-auto w-full max-w-md px-4 pb-24 pt-6 lg:max-w-lg">
        <PageTitle>Install tvlog</PageTitle>
        <p className="mt-2 text-gray-400">
          Add it to your home screen: full-screen, one tap from your phone, and
          it stays signed in.
        </p>

        <InstallGuide
          host={new URL(origin).host}
          serverPlatform={platform}
          sets={lists}
          android={
            <section className="rounded-xl border border-gray-800 bg-surface p-4">
              <h2 className="text-sm font-semibold">On Android</h2>
              <p className="mt-1 text-sm text-gray-400">
                Chrome shows an <span className="text-gray-200">Install</span>{" "}
                button in the tvlog banner. If it doesn&apos;t, open Chrome&apos;s{" "}
                <span aria-hidden="true">&#8942;</span>
                <span className="sr-only">more</span> menu and tap{" "}
                <span className="text-gray-200">Add to Home screen</span>.
              </p>
            </section>
          }
        />
      </main>
    </Page>
  );
}
