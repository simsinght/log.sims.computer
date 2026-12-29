/**
 * Small file-backed key/value stores for server-side sign-in state that has to
 * outlive the process: the OAuth session store (refresh tokens + DPoP keys),
 * the OAuth client's signing key, and the latest app-password tokens.
 *
 * Enabled by TVLOG_DATA_DIR. Unset (dev, previews) everything stays in memory
 * exactly as before, so a restart signs everyone out. Set, each store is one
 * JSON file in that directory, rewritten whole after a change via a temp file
 * + fsync + rename (atomic on POSIX), mode 0600 in a 0700 directory.
 *
 * Those rewrites are asynchronous and coalesced (writeFileSoon): a change
 * schedules a write for the next turn of the event loop, at most one write per
 * file is in flight, and a write takes the file's LATEST state, so a burst of
 * changes is one or two writes, and the open/write/fsync run on libuv's pool
 * instead of blocking every request. Only the rename is synchronous (it is
 * cheap, and doing it on the main thread is what keeps an older write from
 * landing after a newer one).
 *
 * Crash windows (what can be lost, never a torn file: the rename happens only
 * after the fsync, so the file is always one complete version):
 *   - a hard kill (SIGKILL, OOM, power) between a change and its write
 *     landing — one event-loop turn plus the write and fsync, a few ms here,
 *     tens of ms on a slow disk — loses that change; the file keeps the
 *     version before it. For a sign-in that is "sign in again"; for an OAuth
 *     token refresh whose new refresh token didn't land, the stored one was
 *     already used, so that account is signed out at its next refresh. Before
 *     this the window was the same write, but inside the request.
 *   - SIGTERM/SIGINT (docker stop, a redeploy): every pending change is
 *     written synchronously at the signal (src/lib/shutdown.ts), and every
 *     change after it is written synchronously too, while Next drains the
 *     last requests; a process 'exit' writes anything still pending.
 *   - power loss after the rename: the directory isn't fsynced (as before),
 *     so the file system may come back with the previous version.
 * writeFileAtomic stays synchronous for what must be on disk before it is
 * used (the OAuth client's signing key).
 *
 * The files hold credentials. Nothing here ever logs keys or values — only
 * file names and error codes. The directory must be a private, mounted volume.
 *
 * Node-only (fs). Single-process by design, like the rest of the app: the file
 * is read once and the in-process copy is the source of truth.
 */
import fs from "node:fs";
import path from "node:path";
import { dataDirEnv } from "./config.ts";
import { isShuttingDown, onShutdown } from "./shutdown.ts";
import { singleton } from "./singleton.ts";

export const DATA_DIR_ENV = "TVLOG_DATA_DIR";

let dirState: { dir: string | null; checked: boolean } = {
  dir: null,
  checked: false,
};

function errCode(err: unknown): string {
  const e = err as { code?: string; name?: string };
  return e?.code ?? e?.name ?? "unknown";
}

/**
 * The usable data directory, or null for in-memory mode. Created 0700 if
 * missing. If it is set but unusable the server logs loudly and runs in memory
 * (sign-in keeps working; it just won't survive a restart).
 */
export function dataDir(): string | null {
  if (dirState.checked) return dirState.dir;
  dirState = { dir: null, checked: true };
  const raw = dataDirEnv();
  if (!raw) return null;
  const dir = path.resolve(raw);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = fs.statSync(dir);
    if ((st.mode & 0o077) !== 0) {
      try {
        fs.chmodSync(dir, 0o700);
      } catch (err) {
        console.warn(
          `[durableStore] ${DATA_DIR_ENV} is readable by other users and could not be chmod 700`,
          { code: errCode(err) },
        );
      }
    }
    fs.accessSync(dir, fs.constants.W_OK | fs.constants.R_OK);
    dirState.dir = dir;
  } catch (err) {
    console.error(
      `[durableStore] ${DATA_DIR_ENV} is set but not writable; sign-ins will NOT survive a restart`,
      { code: errCode(err) },
    );
  }
  return dirState.dir;
}

/** "durable" when sign-in state is written to disk, else "memory". */
export function storageMode(): "durable" | "memory" {
  return dataDir() ? "durable" : "memory";
}

let tmpSeq = 0;
/** A temp name no other write of this process uses (two in one ms included). */
function tmpName(file: string): string {
  return `${file}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`;
}

/** Atomically replace `file` with `contents` (temp file, fsync, rename; 0600). Synchronous. */
export function writeFileAtomic(file: string, contents: string): void {
  const tmp = tmpName(file);
  const fd = fs.openSync(tmp, "w", 0o600);
  try {
    fs.writeSync(fd, contents);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // nothing to clean up
    }
    throw err;
  }
}

// --- asynchronous, coalesced writes ---------------------------------------

interface FileWriter {
  file: string;
  /** Makes the file's latest contents (called when a write starts). */
  produce: (() => string) | null;
  /** Bumped by every writeFileSoon; `landed` is the newest on disk. */
  gen: number;
  landed: number;
  writing: Promise<void> | null;
  scheduled: boolean;
  failures: number;
}

interface WritersState {
  byFile: Map<string, FileWriter>;
  hooked: boolean;
}
// One registry per process (this module can be bundled more than once).
const writers = () => singleton<WritersState>("__tvlogFileWriters", () => ({ byFile: new Map(), hooked: false }));

function writerFor(file: string): FileWriter {
  const st = writers();
  let w = st.byFile.get(file);
  if (!w) {
    w = { file, produce: null, gen: 0, landed: 0, writing: null, scheduled: false, failures: 0 };
    st.byFile.set(file, w);
  }
  if (!st.hooked) {
    st.hooked = true;
    // At the signal: everything pending, synchronously (later changes are
    // written synchronously too: see writeFileSoon). At exit: a backstop.
    onShutdown(flushPendingWritesSync);
    process.once("exit", flushPendingWritesSync);
  }
  return w;
}

function logWriteError(file: string, err: unknown): void {
  // The in-memory copy stays correct for this process; the next change (or
  // the shutdown flush) tries again.
  console.error("[durableStore] could not write store file", { file: path.basename(file), code: errCode(err) });
}

function writeNowSync(w: FileWriter): void {
  if (w.landed >= w.gen || !w.produce) return;
  const gen = w.gen;
  try {
    writeFileAtomic(w.file, w.produce());
    w.landed = gen;
  } catch (err) {
    w.failures++;
    logWriteError(w.file, err);
  }
}

async function writeLoop(w: FileWriter): Promise<void> {
  while (w.landed < w.gen && w.produce) {
    const gen = w.gen;
    const tmp = tmpName(w.file);
    let fh: fs.promises.FileHandle | null = null;
    try {
      const contents = w.produce();
      fh = await fs.promises.open(tmp, "w", 0o600);
      await fh.writeFile(contents);
      await fh.sync();
      await fh.close();
      fh = null;
      if (w.landed >= gen) {
        // A synchronous flush (shutdown) landed something newer meanwhile.
        await fs.promises.unlink(tmp).catch(() => {});
        continue;
      }
      // Synchronous on purpose: between the check above and this rename
      // nothing else can run, so an older write never replaces a newer one.
      fs.renameSync(tmp, w.file);
      w.landed = gen;
    } catch (err) {
      w.failures++;
      logWriteError(w.file, err);
      if (fh) await fh.close().catch(() => {});
      await fs.promises.unlink(tmp).catch(() => {});
      return; // no retry loop: the next change or the shutdown flush retries
    }
  }
}

function startWrite(w: FileWriter): void {
  w.scheduled = false;
  if (w.writing) return; // it loops until the latest generation has landed
  w.writing = writeLoop(w).finally(() => {
    w.writing = null;
    // A change that came in after the loop's last check.
    if (w.landed < w.gen && w.failures === 0 && !w.scheduled) schedule(w);
  });
}

function schedule(w: FileWriter): void {
  if (w.scheduled) return;
  w.scheduled = true;
  // One turn later, so a burst of changes in one turn is one write. A
  // one-shot callback, not a timer: nothing runs while nothing changes.
  setImmediate(() => startWrite(w));
}

/**
 * Write `file` soon, with what `produce()` returns when the write starts
 * (so the latest state wins and a burst of calls is one write), atomically
 * (temp file, fsync, rename; 0600). Never throws; failures are logged by
 * file name and code. During shutdown it writes synchronously instead.
 */
export function writeFileSoon(file: string, produce: () => string): void {
  const w = writerFor(file);
  w.produce = produce;
  w.gen++;
  w.failures = 0;
  if (isShuttingDown()) {
    writeNowSync(w);
    return;
  }
  if (!w.writing) schedule(w);
}

/** Writes every pending change now, synchronously (shutdown, exit). Never throws. */
export function flushPendingWritesSync(): void {
  for (const w of writers().byFile.values()) writeNowSync(w);
}

/** Resolves once every scheduled or in-flight write has finished (tests, tools). */
export async function settlePendingWrites(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const busy = [...writers().byFile.values()].filter((w) => w.scheduled || w.writing);
    if (!busy.length) return;
    await new Promise<void>((r) => setImmediate(r));
    await Promise.all(busy.map((w) => w.writing ?? Promise.resolve()));
  }
}

/** Writes scheduled or in flight, and files whose latest change isn't on disk (counts only). */
export function pendingWriteCounts(): { files: number; behind: number } {
  let behind = 0;
  const all = [...writers().byFile.values()];
  for (const w of all) if (w.landed < w.gen) behind++;
  return { files: all.length, behind };
}

/** Read a JSON file from the data dir; undefined when absent or unreadable. */
export function readJsonFile<T>(file: string): T | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (errCode(err) !== "ENOENT") {
      console.error("[durableStore] could not read store file", {
        file: path.basename(file),
        code: errCode(err),
      });
    }
    return undefined;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    // Keep the damaged file for inspection rather than overwriting it.
    const aside = `${file}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(file, aside);
    } catch {
      // leave it; the next write replaces it
    }
    console.error("[durableStore] store file was not valid JSON; starting empty", {
      file: path.basename(file),
    });
    return undefined;
  }
}

/**
 * The subset of Map the stores use. Backed by memory, or by memory plus a
 * JSON file that is rewritten (soon, coalesced: writeFileSoon) after every
 * set/delete.
 */
export interface KeyValueMap<V> {
  /** Entries held (both backings have it; optional for hand-made maps). */
  readonly size?: number;
  get(key: string): V | undefined;
  set(key: string, value: V): unknown;
  delete(key: string): unknown;
}

class JsonFileMap<V> implements KeyValueMap<V> {
  private readonly map = new Map<string, V>();
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
    const data = readJsonFile<Record<string, V>>(file);
    if (data && typeof data === "object" && !Array.isArray(data)) {
      for (const [k, v] of Object.entries(data)) this.map.set(k, v);
    }
  }

  get(key: string): V | undefined {
    return this.map.get(key);
  }

  get size(): number {
    return this.map.size;
  }

  set(key: string, value: V): this {
    this.map.set(key, value);
    this.flush();
    return this;
  }

  delete(key: string): boolean {
    const had = this.map.delete(key);
    if (had) this.flush();
    return had;
  }

  private flush(): void {
    // The whole map as it is when the write starts, not as it is now.
    writeFileSoon(this.file, () => JSON.stringify(Object.fromEntries(this.map)));
  }
}

/**
 * A key/value map named `name`: file-backed (`<dataDir>/<name>.json`) when
 * TVLOG_DATA_DIR is usable, otherwise a plain in-memory Map.
 */
export function openKeyValueMap<V>(name: string): KeyValueMap<V> {
  const dir = dataDir();
  if (!dir) return new Map<string, V>();
  return new JsonFileMap<V>(path.join(dir, `${name}.json`));
}
