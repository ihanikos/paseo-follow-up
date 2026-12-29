// Vendored from paseo-plugin-kit v0.5.1-beta.4.3 (secret-core/store.ts). Do not edit; change the kit and run `paseo-kit vendor secret-core <dir>`.
// Secret core: the store. Imports only `node:` modules and its own files, so it can move to
// paseo-plugin-kit as-is and Follow-up can share it. Nothing here knows about Paseo.
import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fingerprints, type Fingerprint } from "./fingerprint.ts";
import { validateName, validateValue, type ValueKind } from "./validate.ts";

export interface SecretOwner {
  workspaceId?: string;
  agentId?: string;
}

/** What the store keeps about a secret. Never the value. */
export interface SecretRef {
  id: string;
  name: string;
  /** Absolute path of the file that holds the value. */
  path: string;
  owner: SecretOwner;
  /** user: attached from the composer. agent-request: the user answered an agent's ask. agent-made: the agent made it for the user. */
  source: "user" | "agent-request" | "agent-made";
  createdAt: number;
  expiresAt: number;
  /** Set once the secret was seen in a sent message. Until then it is a draft the user can drop. */
  sentAt?: number;
  /** HMACs of the value's pieces under the store's own key, for the leak scan. Never the value. */
  fingerprints?: Fingerprint[];
}

export interface WriteInput {
  name: string;
  value: string;
  owner?: SecretOwner;
  ttlMs: number;
  source?: SecretRef["source"];
  kind?: ValueKind;
}

export interface SecretStore {
  readonly root: string;
  write(input: WriteInput): Promise<SecretRef>;
  list(filter?: (ref: SecretRef) => boolean): Promise<SecretRef[]>;
  get(id: string): Promise<SecretRef | null>;
  update(id: string, patch: Partial<Pick<SecretRef, "owner" | "sentAt" | "expiresAt">>): Promise<SecretRef | null>;
  remove(id: string): Promise<SecretRef | null>;
  removeOwnedBy(owner: SecretOwner): Promise<SecretRef[]>;
  /** Deletes every secret whose time ran out, and any file the index no longer knows. */
  sweep(now?: number): Promise<SecretRef[]>;
  /** The secret a path names, following symlinks, or null. Paths anywhere under the root count. */
  secretFor(path: string, cwd?: string): Promise<SecretRef | "root" | null>;
  /** The store's HMAC key (created 0600 on first use). Only the leak scan needs it. */
  leakKey(): Promise<Buffer>;
  /**
   * One guard per root. Takes (or renews) the guard lease for `pluginId` when it is free, lapsed
   * or already this plugin's, and says whether this plugin holds it. Only the holder installs the
   * PreToolUse hook and appends `agentRules()`, so two plugins never double them. Renew well
   * inside `ttlMs`; another plugin takes over once the lease lapses.
   */
  claimGuard(pluginId: string, ttlMs?: number): Promise<boolean>;
  /** Drops the lease if `pluginId` holds it, so another plugin can take over at once. */
  releaseGuard(pluginId: string): Promise<void>;
  guardHolder(): Promise<GuardLease | null>;
}

export interface GuardLease {
  pluginId: string;
  pid: number;
  expiresAt: number;
}

export const GUARD_LEASE_MS = 90_000;

const INDEX = "index.json";
const LOCK = "index.lock";
const KEY = "leak.key";
const LEASE = "guard-lease.json";
const LOCK_STALE_MS = 10_000;
const ID = /^s[0-9a-f]{12}$/;
/** Characters that make the shell rewrite a path before it is opened. */
const SHELL_EXPANDS = /[*?[\]{}$`~\\]/;

export const inside = (parent: string, child: string): boolean => {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/** Resolves as much of `path` as exists through realpath, so a symlink into the root is caught. */
async function realpathNearest(path: string): Promise<string> {
  let current = path;
  const rest: string[] = [];
  for (;;) {
    try {
      return join(await realpath(current), ...rest.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return path;
      rest.push(current.slice(parent.length + 1));
      current = parent;
    }
  }
}

/** Writes `data` to `path` without ever following a link there: a temp file 0600, fsync, rename. */
async function writePrivate(path: string, data: string): Promise<void> {
  const temp = join(dirname(path), `.${randomBytes(6).toString("hex")}.tmp`);
  const handle = await open(temp, "wx", 0o600);
  try {
    await handle.writeFile(data, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temp, path); // replaces a symlink at `path` itself, never its target
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** Creates `path` 0600 only if it doesn't exist yet (EEXIST otherwise): the first writer's key wins. */
async function writePrivateNew(path: string, data: string): Promise<void> {
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(data, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** A private folder: created 0700, refused when it is a symlink or someone else's. */
async function privateDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`${path} is not a folder`);
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) throw new Error(`${path} belongs to another user`);
  if ((stat.mode & 0o077) !== 0) await chmod(path, 0o700);
}

export function createSecretStore(options: { root: string; now?: () => number }): SecretStore {
  const root = resolve(options.root);
  const now = options.now ?? Date.now;
  let queue: Promise<unknown> = Promise.resolve();
  /** One change at a time, so two writes never lose each other's index entry. */
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const locked = () => withLock(task);
    const run = queue.then(locked, locked);
    queue = run.catch(() => undefined);
    return run;
  };

  /** Another process (a second plugin on the same root) may change the index too: one writer at a time. */
  async function withLock<T>(task: () => Promise<T>): Promise<T> {
    await privateDir(root);
    const lock = join(root, LOCK);
    for (let attempt = 0; ; attempt++) {
      try {
        await (await open(lock, "wx", 0o600)).close();
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const age = await stat(lock).then((s) => Date.now() - s.mtimeMs, () => 0);
        if (age > LOCK_STALE_MS) await rm(lock, { force: true });
        else if (attempt > 200) throw new Error("The secret store stayed locked");
        else await new Promise((done) => setTimeout(done, 25));
      }
    }
    try {
      return await task();
    } finally {
      await rm(lock, { force: true });
    }
  }
  let key: Promise<Buffer> | null = null;
  function leakKey(): Promise<Buffer> {
    key ??= (async () => {
      await privateDir(root);
      const path = join(root, KEY);
      try {
        await writePrivateNew(path, randomBytes(32).toString("hex"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      return Buffer.from((await readFile(path, "utf8")).trim(), "hex");
    })();
    key.catch(() => (key = null));
    return key;
  }
  async function readLease(): Promise<GuardLease | null> {
    const raw = await readFile(join(root, LEASE), "utf8").catch(() => null);
    if (!raw) return null;
    try {
      const lease = JSON.parse(raw) as GuardLease;
      return typeof lease?.pluginId === "string" && typeof lease.expiresAt === "number" ? lease : null;
    } catch {
      return null;
    }
  }
  async function readIndex(): Promise<SecretRef[]> {
    const raw = await readFile(join(root, INDEX), "utf8").catch((error) => {
      if (error.code === "ENOENT") return "[]";
      throw error;
    });
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((ref): ref is SecretRef => typeof ref?.id === "string" && ID.test(ref.id)) : [];
  }
  async function writeIndex(refs: SecretRef[]): Promise<void> {
    await privateDir(root);
    await writePrivate(join(root, INDEX), JSON.stringify(refs, null, 2) + "\n");
  }
  /** The path a secret's value lives at, refused unless it stays inside the root. */
  function pathFor(id: string, name: string): string {
    const path = join(root, id, name);
    if (!ID.test(id) || !inside(root, path) || relative(root, path).split(/[\\/]/).length !== 2) throw new Error("Secret path leaves the store");
    return path;
  }
  async function drop(ref: SecretRef): Promise<void> {
    if (!ID.test(ref.id)) return;
    await rm(join(root, ref.id), { recursive: true, force: true });
  }

  return {
    root,
    write: (input) =>
      serial(async () => {
        const name = validateName(input.name);
        if ("error" in name) throw new Error(name.error);
        const value = validateValue(input.value, input.kind);
        if ("error" in value) throw new Error(value.error);
        if (!(input.ttlMs > 0)) throw new Error("A secret needs a lifetime");
        await privateDir(root);
        const id = `s${randomBytes(6).toString("hex")}`;
        const path = pathFor(id, name.name);
        await privateDir(join(root, id));
        await writePrivate(path, input.value);
        const marks = fingerprints(input.value, await leakKey());
        const created = now();
        const ref: SecretRef = {
          id,
          name: name.name,
          path,
          owner: { ...input.owner },
          source: input.source ?? "user",
          createdAt: created,
          expiresAt: created + input.ttlMs,
          fingerprints: marks,
        };
        await writeIndex([...(await readIndex()), ref]);
        return ref;
      }),
    list: async (filter) => (await readIndex()).filter((ref) => !filter || filter(ref)),
    get: async (id) => (await readIndex()).find((ref) => ref.id === id) ?? null,
    update: (id, patch) =>
      serial(async () => {
        const refs = await readIndex();
        const ref = refs.find((candidate) => candidate.id === id);
        if (!ref) return null;
        Object.assign(ref, patch);
        await writeIndex(refs);
        return ref;
      }),
    remove: (id) =>
      serial(async () => {
        const refs = await readIndex();
        const ref = refs.find((candidate) => candidate.id === id);
        if (!ref) return null;
        await drop(ref);
        await writeIndex(refs.filter((candidate) => candidate !== ref));
        return ref;
      }),
    removeOwnedBy: (owner) =>
      serial(async () => {
        const refs = await readIndex();
        const gone = refs.filter(
          (ref) => (owner.workspaceId && ref.owner.workspaceId === owner.workspaceId) || (owner.agentId && ref.owner.agentId === owner.agentId),
        );
        for (const ref of gone) await drop(ref);
        if (gone.length) await writeIndex(refs.filter((ref) => !gone.includes(ref)));
        return gone;
      }),
    sweep: (at = now()) =>
      serial(async () => {
        const refs = await readIndex();
        const gone = refs.filter((ref) => ref.expiresAt <= at);
        for (const ref of gone) await drop(ref);
        const known = new Set(refs.filter((ref) => !gone.includes(ref)).map((ref) => ref.id));
        // Folders the index lost (a crash between the file write and the index write) go too.
        const entries = await readdir(root).catch(() => [] as string[]);
        for (const entry of entries) if (ID.test(entry) && !known.has(entry)) await rm(join(root, entry), { recursive: true, force: true });
        if (gone.length) await writeIndex(refs.filter((ref) => !gone.includes(ref)));
        return gone;
      }),
    async secretFor(path, cwd) {
      const absolute = resolve(cwd ?? root, path);
      const real = await realpathNearest(absolute);
      const realRoot = await realpathNearest(root);
      const hit = [absolute, real].find((candidate) => inside(root, candidate) || inside(realRoot, candidate));
      if (!hit) return null;
      const base = inside(root, hit) ? root : realRoot;
      const rest = relative(base, hit);
      const id = rest.split(/[\\/]/)[0];
      const ref = (await readIndex()).find((entry) => entry.id === id);
      if (ref) return ref;
      // The store itself, anything the shell expands (globs, $VAR, {a,b}, `cmd`, ~, backslash escapes), or anything
      // that exists under it (index, key, lease) counts as the store: an expanded path may still name a real secret.
      // A literal path that names nothing (a placeholder like <id>/<NAME>, a deleted secret) has nothing to read.
      if (!rest || SHELL_EXPANDS.test(rest)) return "root";
      return (await lstat(hit).then(() => true, () => false)) ? "root" : null;
    },
    leakKey,
    claimGuard: (pluginId, ttlMs = GUARD_LEASE_MS) =>
      withLock(async () => {
        const lease = await readLease();
        if (lease && lease.pluginId !== pluginId && lease.expiresAt > now()) return false;
        await writePrivate(join(root, LEASE), JSON.stringify({ pluginId, pid: process.pid, expiresAt: now() + ttlMs } satisfies GuardLease) + "\n");
        return true;
      }),
    releaseGuard: (pluginId) =>
      withLock(async () => {
        if ((await readLease())?.pluginId === pluginId) await rm(join(root, LEASE), { force: true });
      }),
    guardHolder: async () => {
      const lease = await readLease();
      return lease && lease.expiresAt > now() ? lease : null;
    },
  };
}
