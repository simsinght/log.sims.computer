// The Add to Home Screen steps for each generation of iPhone Safari
// (src/lib/installPlatform.ts says which is which and why):
//   - "27": the page menu at the left of the address bar → Share → View More.
//     Drawn here (bar, menu, share-sheet row), in the app's own style.
//   - "26": ··· at the right of the bottom bar → Share. Steps 1–2 are real
//     iOS 26 Safari screenshots from public/install/.
//   - "18": the Share button in the toolbar (also iOS 26+ with Safari's
//     Bottom or Top tab layout). The toolbar is drawn.
// The share sheet's action list (public/install/step-3-…, from iOS 26) looks
// the same on 18, 26 and 27, so every set uses it. The Add sheet and the home
// screen are hand-drawn stand-ins; to swap one for a screenshot, drop a PNG in
// public/install/ and replace the step's `illustration` with <Shot>.
import Image from "next/image";
import type { ReactNode } from "react";
import type { SafariSteps } from "@/lib/installPlatform";
import { AddSquareIcon } from "@/components/ui/icons/AddSquareIcon";
import { ChevronDownIcon } from "@/components/ui/icons/ChevronDownIcon";
import { IosShareIcon } from "@/components/ui/icons/IosShareIcon";
import { MoreIcon } from "@/components/ui/icons/MoreIcon";
import { PageMenuIcon } from "@/components/ui/icons/PageMenuIcon";
import { TabsIcon } from "@/components/ui/icons/TabsIcon";

const BG = "#0a0a0a";
const PANEL = "#141414";
const BORDER = "#1f2937";
const TEXT = "#ededed";
const LIME = "#a3e635";
const FONT = "Arial, Helvetica, sans-serif";

const FRAME = "mx-auto block h-auto w-full max-w-[320px]";

function Shot({
  src,
  alt,
  width,
  height,
}: {
  src: string;
  alt: string;
  width: number;
  height: number;
}) {
  return (
    <Image
      src={src}
      alt={alt}
      width={width}
      height={height}
      sizes="(max-width: 640px) 100vw, 320px"
      // Served as the file itself: /_next/image answers 401 to signed-out
      // visitors (authGate), and this page is for people not signed in yet.
      unoptimized
      className={`${FRAME} rounded-2xl border border-gray-800`}
    />
  );
}

// The Add sheet as iOS 26/27 draw it: close X, title, Add at the top right
// (ringed), the icon with its name and address, then "Open as Web App",
// on. iOS 18 has no such switch (it came with iOS 26), so its flow leaves
// the row out.
function ConfirmStep({ origin, webAppSwitch }: { origin: string; webAppSwitch: boolean }) {
  return (
    <div
      role="img"
      aria-label={`The Add to Home Screen sheet with the tvlog icon${webAppSwitch ? ", Open as Web App switched on," : ""} and the Add button at the top right highlighted`}
      className={`${FRAME} overflow-hidden rounded-2xl border border-gray-800 bg-surface pb-4`}
    >
      <div className="flex items-center justify-between gap-2 px-4 pt-4 text-sm">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#262626] text-base leading-none text-gray-300">
          &times;
        </span>
        <span className="truncate font-semibold text-foreground">Add to Home Screen</span>
        <span className={`shrink-0 rounded-full bg-white px-3 py-1 font-semibold text-black ${RING}`}>
          Add
        </span>
      </div>
      <div className="mx-4 mt-5 flex items-center gap-4 rounded-xl bg-[#1a1a1a] p-3">
        <Image
          src="/icons/icon-192.png"
          alt=""
          width={56}
          height={56}
          unoptimized
          className="h-14 w-14 rounded-xl"
        />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-foreground">tvlog</p>
          <p className="truncate text-xs text-gray-500">
            {origin}
          </p>
        </div>
      </div>
      {webAppSwitch && (
        <div className="mx-4 mt-3 flex items-center justify-between rounded-xl bg-[#1a1a1a] px-3 py-2.5 text-sm text-foreground">
          Open as Web App
          <span className="flex h-6 w-10 items-center justify-end rounded-full bg-green-500 p-0.5">
            <span className="h-5 w-5 rounded-full bg-white" />
          </span>
        </div>
      )}
      <p className="mx-4 mt-4 text-[11px] leading-snug text-gray-500">
        An icon will be added to your Home Screen so you can quickly access
        this website.
      </p>
    </div>
  );
}

function HomeScreenStep() {
  const cells = Array.from({ length: 8 }, (_, i) => i);
  return (
    <svg
      viewBox="0 0 320 240"
      role="img"
      aria-label="A home screen with the tvlog icon highlighted"
      className={FRAME}
    >
      <defs>
        <clipPath id="install-app-icon">
          <rect x={34 + 68} y={34 + 92} width="52" height="52" rx="12" />
        </clipPath>
      </defs>
      <rect width="320" height="240" rx="24" fill={PANEL} />
      <rect
        x="0.5"
        y="0.5"
        width="319"
        height="239"
        rx="24"
        fill="none"
        stroke={BORDER}
      />
      {cells.map((i) => {
        const x = 34 + (i % 4) * 68;
        const y = 34 + Math.floor(i / 4) * 92;
        const isApp = i === 5;
        return (
          <g key={i}>
            <rect
              x={x}
              y={y}
              width="52"
              height="52"
              rx="12"
              fill={isApp ? BG : "#262626"}
            />
            {isApp && (
              <>
                {/* The real app icon (public/icons/icon-192.png, from
                    assets/icon/tvlog-icon.svg), not a drawing of it. */}
                <image
                  href="/icons/icon-192.png"
                  x={x}
                  y={y}
                  width="52"
                  height="52"
                  clipPath="url(#install-app-icon)"
                  preserveAspectRatio="xMidYMid slice"
                />
                <rect
                  x={x - 4}
                  y={y - 4}
                  width="60"
                  height="60"
                  rx="15"
                  fill="none"
                  stroke={LIME}
                  strokeWidth="2.5"
                />
                <text
                  x={x + 26}
                  y={y + 70}
                  textAnchor="middle"
                  fill={TEXT}
                  fontSize="10"
                  fontWeight="700"
                  fontFamily={FONT}
                >
                  tvlog
                </text>
              </>
            )}
          </g>
        );
      })}
    </svg>
  );
}

// --- Drawn Safari chrome (generic glyphs, the app's own palette) ---------

// The highlight every drawing uses for "tap here": the HomeScreenStep's lime
// ring.
const RING = "ring-2 ring-lime-400 ring-offset-2 ring-offset-[#141414]";
const GLYPH = "h-5 w-5 text-foreground";

function Panel({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="img"
      aria-label={label}
      className={`${FRAME} overflow-hidden rounded-2xl border border-gray-800 bg-surface`}
    >
      {children}
    </div>
  );
}

/** A faint stand-in for the page above Safari's bar. */
function PageHint() {
  return (
    <div className="flex flex-col items-center gap-2 pb-5 pt-6" aria-hidden="true">
      <span className="text-2xl font-bold text-gray-600">tvlog</span>
      <span className="h-2 w-24 rounded-full bg-gray-800" />
    </div>
  );
}

/** iOS 27's compact bottom bar: back, the address pill (page menu, address,
 *  reload), tabs. The page menu ringed. */
function CompactBar27({ host }: { host: string }) {
  return (
    <Panel label="Safari's bottom bar: a back button, the address bar with a menu button at its left end, and a tabs button. The menu button is highlighted.">
      <PageHint />
      <div className="flex items-center gap-2 px-3 pb-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#262626] text-xl text-gray-300">
          &lsaquo;
        </span>
        <span className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-full bg-[#262626] pl-1.5 pr-3">
          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${RING}`}>
            <PageMenuIcon className={GLYPH} />
          </span>
          <span className="min-w-0 flex-1 truncate text-center text-sm text-foreground">{host}</span>
          <span className="shrink-0 text-base text-gray-400">&#8635;</span>
        </span>
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#262626] text-gray-300">
          <TabsIcon className="h-5 w-5" />
        </span>
      </div>
    </Panel>
  );
}

/** The page menu that opens from it, Share ringed. Only a few of its rows:
 *  the menu is longer and its first rows vary. */
function PageMenu27() {
  const row = "flex items-center gap-3 px-4 py-2.5 text-sm";
  return (
    <Panel label="The menu that opens, with Share highlighted.">
      <div className="mx-auto my-4 w-[78%] overflow-hidden rounded-2xl bg-[#262626] py-1.5">
        <div className={`${row} text-gray-500`}>
          <span className="h-4 w-4 rounded-full border border-gray-600" />
          <span className="h-2 w-20 rounded-full bg-gray-700" />
        </div>
        <div className="mx-2 my-0.5 rounded-xl">
          <div className={`${row} rounded-xl text-foreground ${RING}`}>
            <IosShareIcon className="h-4 w-4" />
            Share
          </div>
        </div>
        <div className={`${row} text-gray-400`}>
          <span className="h-4 w-4 rounded border border-gray-600" />
          Add to Bookmarks
        </div>
        <div className={`${row} text-gray-400`}>
          <span className="h-4 w-4 rounded border border-gray-600" />
          Find on Page
        </div>
      </div>
    </Panel>
  );
}

/** The share sheet's row of actions: the first three are the person's own
 *  choice (blank here), View More at the end, ringed. */
function ShareRow27({ host }: { host: string }) {
  return (
    <Panel label="The share sheet: the page at the top, then a row of round action buttons ending in View More, which is highlighted.">
      <div className="flex items-center gap-3 px-4 pt-4">
        <Image
          src="/icons/icon-192.png"
          alt=""
          width={40}
          height={40}
          unoptimized
          className="h-10 w-10 rounded-lg"
        />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-foreground">tvlog</p>
          <p className="truncate text-xs text-gray-500">{host}</p>
        </div>
      </div>
      <div className="mx-4 mt-3 border-t border-gray-800" />
      <div className="grid grid-cols-4 gap-2 px-3 pb-4 pt-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex flex-col items-center gap-1.5">
            <span className="h-12 w-12 rounded-full bg-[#262626]" />
            <span className="h-2 w-10 rounded-full bg-gray-800" />
          </div>
        ))}
        <div className="flex flex-col items-center gap-1.5">
          <span className={`flex h-12 w-12 items-center justify-center rounded-full bg-[#262626] ${RING}`}>
            <ChevronDownIcon className="h-6 w-6 text-foreground" />
          </span>
          <span className="text-[11px] text-foreground">View More</span>
        </div>
      </div>
    </Panel>
  );
}

/** iOS 18's bottom toolbar (and iOS 26+ with the Bottom tab layout): the
 *  address bar, then back, forward, Share, bookmarks, tabs. Share ringed. */
function Toolbar18({ host }: { host: string }) {
  return (
    <Panel label="Safari's toolbar under the address bar: back, forward, Share, bookmarks and tabs. The Share button is highlighted.">
      <PageHint />
      <div className="px-4">
        <div className="flex h-10 items-center justify-center rounded-xl bg-[#262626] text-sm text-foreground">
          {host}
        </div>
      </div>
      <div className="flex items-center justify-between px-6 pb-4 pt-3 text-gray-400">
        <span className="text-2xl leading-none">&lsaquo;</span>
        <span className="text-2xl leading-none text-gray-600">&rsaquo;</span>
        <span className={`flex h-9 w-9 items-center justify-center rounded-full text-foreground ${RING}`}>
          <IosShareIcon className="h-5 w-5" />
        </span>
        <span className="h-4 w-5 rounded-sm border-[1.5px] border-gray-400" />
        <TabsIcon className="h-5 w-5" />
      </div>
    </Panel>
  );
}

// --- The steps -----------------------------------------------------------

export interface InstallStep {
  title: ReactNode;
  caption: ReactNode;
  illustration: ReactNode;
}

const inline = "inline-block h-[1.05em] w-[1.05em] align-[-0.15em]";

const ADD_TO_HOME_LIST = (
  <Shot
    src="/install/step-3-add-to-home-screen.png"
    alt="The share sheet's action list, with Add to Home Screen as the last row of the first group"
    width={800}
    height={910}
  />
);

function finishSteps(origin: string, webAppSwitch: boolean): InstallStep[] {
  return [
    {
      title: "Tap Add",
      caption: webAppSwitch
        ? "It's at the top right of the sheet. Leave “Open as Web App” on."
        : "It's at the top right of the sheet.",
      illustration: <ConfirmStep origin={origin} webAppSwitch={webAppSwitch} />,
    },
    {
      title: "Open it from your home screen and sign in",
      caption:
        "The installed app keeps its own session, separate from Safari, so sign in there once and it stays signed in.",
      illustration: <HomeScreenStep />,
    },
  ];
}

// Per host: the app answers on several origins (TVLOG_HOSTS) and each installs
// as its own home-screen app, so the steps name the one being viewed.
export const installStepSets = (
  origin: string,
): Record<SafariSteps, InstallStep[]> => {
  const host = new URL(origin).host;
  const addToHome = (caption: ReactNode): InstallStep => ({
    title: (
      <>
        Tap <AddSquareIcon className={inline} /> Add to Home Screen
      </>
    ),
    caption,
    illustration: ADD_TO_HOME_LIST,
  });
  return {
    "27": [
      {
        title: (
          <>
            Tap the menu button <PageMenuIcon className={inline} /> in the
            address bar
          </>
        ),
        caption: `It's at the left end of the address bar, before ${host}. (The button on the far right shows your tabs.) If the bar has shrunk, tap it first to bring the buttons back.`,
        illustration: <CompactBar27 host={host} />,
      },
      {
        title: (
          <>
            Tap <IosShareIcon className={inline} /> Share
          </>
        ),
        caption: "It's near the top of the menu.",
        illustration: <PageMenu27 />,
      },
      {
        title: (
          <>
            Tap <ChevronDownIcon className={inline} /> View More
          </>
        ),
        caption:
          "The round button with a down arrow, at the end of the row of buttons under the apps.",
        illustration: <ShareRow27 host={host} />,
      },
      addToHome("It's in the list that opens, below Find on Page."),
      ...finishSteps(origin, true),
    ],
    "26": [
      {
        title: (
          <>
            Tap <MoreIcon className={inline} /> at the right of the bottom bar
          </>
        ),
        caption: `It's the round button next to the address bar showing ${host}.`,
        illustration: (
          <Shot
            src="/install/step-1-safari-menu.png"
            alt="tvlog open in Safari, with the ··· button at the right of the bottom bar"
            width={460}
            height={1000}
          />
        ),
      },
      {
        title: (
          <>
            Tap <IosShareIcon className={inline} /> Share
          </>
        ),
        caption: "It's the top row of the ··· menu.",
        illustration: (
          <Shot
            src="/install/step-2-share.png"
            alt="Safari's ··· menu open, with Share as the top row"
            width={460}
            height={1000}
          />
        ),
      },
      addToHome(
        "It's in the list of actions below the row of apps. If you don't see it, tap “View More” (the round button with a down arrow) or scroll down.",
      ),
      ...finishSteps(origin, true),
    ],
    "18": [
      {
        title: (
          <>
            Tap the Share button <IosShareIcon className={inline} />
          </>
        ),
        caption:
          "In Safari's toolbar: the middle of the bottom bar on iPhone, beside the address bar on iPad.",
        illustration: <Toolbar18 host={host} />,
      },
      addToHome(
        "Scroll down the list of actions below the row of apps. On newer iOS, tap “View More” (the round button with a down arrow) first.",
      ),
      ...finishSteps(origin, false),
    ],
  };
};
