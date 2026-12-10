/**
 * One value per server process, kept on globalThis under `name`.
 *
 * In the server a module can be loaded more than once (the instrumentation
 * bundle vs route chunks, dev HMR), and module-level state would then fork:
 * two caches, two SQLite handles, two listeners. A value made here is made
 * once, on first use, and every copy of the module gets the same one.
 *
 * No imports: modules loaded under Node's strip-types (the importer CLI, the
 * scripts/*-check files) import it by its relative path.
 */
export function singleton<T>(name: string, create: () => T): T {
  const g = globalThis as unknown as Record<string, unknown>;
  return (g[name] ??= create()) as T;
}
