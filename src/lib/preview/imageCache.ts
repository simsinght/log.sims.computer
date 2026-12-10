/**
 * Rendered link-preview cards on disk (TVLOG_DATA_DIR/og-cache), so a card
 * is drawn once and survives restarts and deploys. Bounded by file count and
 * total bytes, least-recently-used out first; an entry older than its kind's
 * max age is a miss (and is replaced by the new render).
 *
 * Files are `<sha256(key) first 32 hex>-<created, unix s>.jpg`: the creation
 * time lives in the name (mtime is touched on use, at most hourly, for LRU),
 * and the key itself (which names a profile's DID) never appears on disk.
 * Without a data dir the same structure lives in memory, smaller.
 *
 * Node built-ins only (strip-types).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface ImageCacheOptions {
  /** null: in memory only. */
  dir: string | null;
  maxFiles: number;
  maxBytes: number;
  now?: () => number;
}

interface Entry {
  file: string;
  created: number; // ms
  used: number; // ms
  size: number;
  mem?: Uint8Array;
}

const NAME_RE = /^([0-9a-f]{32})-(\d{1,12})\.jpg$/;
const TOUCH_EVERY_MS = 60 * 60_000;

function hashKey(key: string): string {
  return crypto.createHash("sha256").update(key).digest("hex").slice(0, 32);
}

export function createImageCache(opts: ImageCacheOptions) {
  const now = opts.now ?? Date.now;
  const index = new Map<string, Entry>();
  let bytes = 0;
  let dir = opts.dir;

  if (dir) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      for (const name of fs.readdirSync(dir)) {
        const full = path.join(dir, name);
        const m = NAME_RE.exec(name);
        if (!m) {
          // A half-written temp file from a crash, or anything else: not ours to keep.
          if (name.endsWith(".tmp")) fs.rmSync(full, { force: true });
          continue;
        }
        const st = fs.statSync(full);
        const prior = index.get(m[1]);
        const entry = { file: name, created: Number(m[2]) * 1000, used: st.mtimeMs, size: st.size };
        if (prior && prior.created >= entry.created) {
          fs.rmSync(full, { force: true });
          continue;
        }
        if (prior) {
          fs.rmSync(path.join(dir, prior.file), { force: true });
          bytes -= prior.size;
        }
        index.set(m[1], entry);
        bytes += st.size;
      }
    } catch {
      dir = null; // unusable: memory only
      index.clear();
      bytes = 0;
    }
  }

  function remove(h: string): void {
    const e = index.get(h);
    if (!e) return;
    index.delete(h);
    bytes -= e.size;
    if (dir) fs.rmSync(path.join(dir, e.file), { force: true });
  }

  function evict(): void {
    if (index.size <= opts.maxFiles && bytes <= opts.maxBytes) return;
    const byUse = [...index.entries()].sort((a, b) => a[1].used - b[1].used);
    for (const [h] of byUse) {
      if (index.size <= opts.maxFiles && bytes <= opts.maxBytes) break;
      remove(h);
    }
  }

  return {
    /** The cached bytes if present and younger than maxAgeMs, else null. */
    get(key: string, maxAgeMs: number): Uint8Array | null {
      const h = hashKey(key);
      const e = index.get(h);
      if (!e) return null;
      const t = now();
      if (t - e.created >= maxAgeMs) return null;
      let data: Uint8Array;
      if (e.mem) data = e.mem;
      else if (dir) {
        try {
          data = fs.readFileSync(path.join(dir, e.file));
        } catch {
          remove(h);
          return null;
        }
      } else return null;
      if (t - e.used >= TOUCH_EVERY_MS && dir && !e.mem) {
        const sec = t / 1000;
        fs.utimes(path.join(dir, e.file), sec, sec, () => {});
      }
      e.used = t;
      return data;
    },

    put(key: string, data: Uint8Array): void {
      const h = hashKey(key);
      const t = now();
      remove(h);
      const file = `${h}-${Math.floor(t / 1000)}.jpg`;
      const entry: Entry = { file, created: Math.floor(t / 1000) * 1000, used: t, size: data.length };
      if (dir) {
        const tmp = path.join(dir, `${file}.${process.pid}.tmp`);
        try {
          fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); // deleted under us: recreate
          fs.writeFileSync(tmp, data, { mode: 0o600 });
          fs.renameSync(tmp, path.join(dir, file));
        } catch {
          fs.rmSync(tmp, { force: true });
          return;
        }
      } else {
        entry.mem = data;
      }
      index.set(h, entry);
      bytes += data.length;
      evict();
    },

    stats(): { files: number; bytes: number; disk: boolean } {
      return { files: index.size, bytes, disk: Boolean(dir) };
    },
  };
}

export type ImageCache = ReturnType<typeof createImageCache>;
