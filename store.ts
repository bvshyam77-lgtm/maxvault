import { create } from "zustand";
import { encodeText, sha256Hex } from "@/lib/vault/bytes";
import {
  connectAccount,
  createPrivateRepo,
  GithubError,
  pullSnapshot,
  pushSnapshot,
} from "@/lib/vault/github";
import { deleteBlobs, getBlob, kvGet, kvSet, loadNodes, putBlob, saveNodes } from "@/lib/vault/idb";
import { LOCAL_QUOTA, formatBytes, localOnlyReason, rejectReason } from "@/lib/vault/limits";
import {
  EMPTY_GITHUB,
  IDLE_SYNC,
  type GithubSettings,
  type SyncStatus,
  type UploadPlan,
  type VaultLayout,
  type VaultNode,
  type VaultView,
} from "@/lib/vault/types";

const GITHUB_KEY = "maxvault.github";
const LOCK_KEY = "maxvault.lock";
const SESSION_KEY = "maxvault.unlocked";

type LockRecord = { salt: string; hash: string };

type VaultState = {
  ready: boolean;
  locked: boolean;
  nodes: VaultNode[];
  view: VaultView;
  folderId: string | null;
  query: string;
  layout: VaultLayout;
  selected: string[];
  previewId: string | null;
  dropTargetId: string | null;
  externalDrag: boolean;
  github: GithubSettings;
  sync: SyncStatus;
  quota: number;
  init: (logoUrl: string) => Promise<void>;
  unlock: (passcode: string) => Promise<boolean>;
  setPasscode: (passcode: string) => Promise<void>;
  clearPasscode: (passcode: string) => Promise<boolean>;
  setView: (view: VaultView) => void;
  openFolder: (id: string | null) => void;
  setQuery: (query: string) => void;
  setLayout: (layout: VaultLayout) => void;
  selectOnly: (id: string | null) => void;
  toggleSelect: (id: string) => void;
  setPreview: (id: string | null) => void;
  setDropTarget: (id: string | null) => void;
  setExternalDrag: (active: boolean) => void;
  createFolder: (name: string, parentId?: string | null) => Promise<string | null>;
  importFiles: (plans: UploadPlan[], parentId: string | null) => Promise<string[]>;
  rename: (id: string, name: string) => Promise<string | null>;
  toggleStar: (ids: string[]) => Promise<void>;
  move: (ids: string[], parentId: string | null) => Promise<string | null>;
  trash: (ids: string[]) => Promise<void>;
  restore: (ids: string[]) => Promise<void>;
  deleteForever: (ids: string[]) => Promise<void>;
  emptyTrash: () => Promise<void>;
  connectGithub: (token: string, owner: string, repo: string) => Promise<string | null>;
  createRepo: (token: string, name: string) => Promise<string | null>;
  disconnectGithub: () => void;
  setAutoSync: (enabled: boolean) => void;
  push: () => Promise<string | null>;
  pull: () => Promise<string | null>;
};

let dragIds: string[] = [];

export function beginDrag(ids: string[]) {
  dragIds = ids;
}

export function endDrag() {
  dragIds = [];
}

export function currentDrag(): string[] {
  return dragIds;
}

let syncTimer: ReturnType<typeof setTimeout> | null = null;
let syncQueued = false;
let initStarted = false;

function uid(): string {
  return crypto.randomUUID();
}

function now(): number {
  return Date.now();
}

export function cleanName(name: string): string | null {
  const trimmed = name.trim().replace(/[\\/]/g, "");
  if (!trimmed || trimmed === "." || trimmed === "..") return null;
  return trimmed.slice(0, 180);
}

function blankFolder(name: string, parentId: string | null): VaultNode {
  const stamp = now();
  return {
    id: uid(),
    parentId,
    name,
    kind: "folder",
    mime: "",
    size: 0,
    createdAt: stamp,
    updatedAt: stamp,
    trashedAt: null,
    trashedFrom: null,
    starred: false,
    gitSha: null,
    contentDirty: false,
    localOnly: false,
    localOnlyReason: null,
  };
}

function persistGithub(github: GithubSettings) {
  try {
    localStorage.setItem(GITHUB_KEY, JSON.stringify(github));
  } catch {
    /* private mode */
  }
}

function readGithub(): GithubSettings {
  try {
    const raw = localStorage.getItem(GITHUB_KEY);
    if (!raw) return EMPTY_GITHUB;
    const parsed = JSON.parse(raw) as GithubSettings;
    if (!parsed || typeof parsed !== "object") return EMPTY_GITHUB;
    return { ...EMPTY_GITHUB, ...parsed, token: parsed.token ?? "" };
  } catch {
    return EMPTY_GITHUB;
  }
}

async function readLock(): Promise<LockRecord | null> {
  try {
    const raw = localStorage.getItem(LOCK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LockRecord;
    if (!parsed.salt || !parsed.hash) return null;
    return parsed;
  } catch {
    return null;
  }
}

function sessionOpen(): boolean {
  try {
    return sessionStorage.getItem(SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

function markSession() {
  try {
    sessionStorage.setItem(SESSION_KEY, "1");
  } catch {
    /* ignore */
  }
}

export function isDescendant(nodes: VaultNode[], id: string, ancestorId: string): boolean {
  let current = nodes.find((node) => node.id === id) ?? null;
  const seen = new Set<string>();
  while (current?.parentId) {
    if (current.parentId === ancestorId) return true;
    if (seen.has(current.parentId)) return false;
    seen.add(current.parentId);
    current = nodes.find((node) => node.id === current?.parentId) ?? null;
  }
  return false;
}

export function ancestors(nodes: VaultNode[], folderId: string | null): VaultNode[] {
  const chain: VaultNode[] = [];
  let current = folderId;
  const seen = new Set<string>();
  while (current && !seen.has(current)) {
    seen.add(current);
    const node = nodes.find((item) => item.id === current);
    if (!node) break;
    chain.unshift(node);
    current = node.parentId;
  }
  return chain;
}

export function pathLabel(nodes: VaultNode[], parentId: string | null): string {
  const chain = ancestors(nodes, parentId);
  return ["My Drive", ...chain.map((node) => node.name)].join(" / ");
}

function usedBytes(nodes: VaultNode[]): number {
  return nodes.reduce((sum, node) => (node.kind === "file" ? sum + node.size : sum), 0);
}

async function writeTextFile(name: string, mime: string, text: string, parentId: string): Promise<VaultNode> {
  const data = encodeText(text);
  const node = fileNode(name, mime, data.byteLength, parentId);
  await putBlob(node.id, data);
  return node;
}

function fileNode(name: string, mime: string, size: number, parentId: string | null): VaultNode {
  const stamp = now();
  const reason = localOnlyReason(size);
  return {
    id: uid(),
    parentId,
    name,
    kind: "file",
    mime: mime || "application/octet-stream",
    size,
    createdAt: stamp,
    updatedAt: stamp,
    trashedAt: null,
    trashedFrom: null,
    starred: false,
    gitSha: null,
    contentDirty: true,
    localOnly: Boolean(reason),
    localOnlyReason: reason,
  };
}

async function seedVault(logoUrl: string): Promise<VaultNode[]> {
  const documents = blankFolder("Documents", null);
  const brand = blankFolder("Brand", null);
  const projects = blankFolder("Projects", null);
  const photos = blankFolder("Photos", null);
  const nodes: VaultNode[] = [documents, brand, projects, photos];

  nodes.push(
    await writeTextFile(
      "Welcome.txt",
      "text/plain",
      [
        "MAXVAULT",
        "",
        "A private drive for your files.",
        "",
        "Everything you add is saved in this browser immediately.",
        "Connect a GitHub token to mirror the vault into a private repository.",
        "",
        "You can upload, preview, search, rename, star, move, trash and restore.",
        "Drag a file onto a folder to move it. Drop files from your computer to upload.",
      ].join("\n"),
      documents.id,
    ),
  );
  nodes.push(
    await writeTextFile(
      "GitHub limits.md",
      "text/markdown",
      [
        "# How MAXVAULT uses GitHub",
        "",
        "GitHub is the private mirror, not a public file host.",
        "",
        "- Repositories must be private. A public repo is refused.",
        "- GitHub rejects a single file at or above 100 MB.",
        "- Files over 20 MB stay on this device. The browser has to base64-encode each upload, and that gets unreliable past 20 MB.",
        "- This device accepts files up to 80 MB so the tab does not run out of memory.",
        "- GitHub recommends keeping a repository under about 1 GB.",
        "- A token can make about 5,000 API requests an hour. Each synced file costs one request, plus a few for the commit.",
        "- Git LFS cannot be driven from the browser.",
        "- The token stays in this browser and is sent only to api.github.com.",
        "",
        "Trash is kept in the manifest until you delete it forever, so restore works on another device after a sync.",
      ].join("\n"),
      documents.id,
    ),
  );
  nodes.push(
    await writeTextFile(
      "Brand notes.md",
      "text/markdown",
      [
        "# MAXVAULT",
        "",
        "Navy field, teal focus, copper action.",
        "The mark is the teal M and copper W.",
        "",
        "Use the vault for client files, brand exports and project notes.",
      ].join("\n"),
      brand.id,
    ),
  );
  nodes.push(
    await writeTextFile(
      "roadmap.csv",
      "text/csv",
      "Item,Status,Notes\nFolders,Ready,Nested drag and drop\nPreviews,Ready,Images text audio video pdf\nGitHub mirror,Ready,Private repos only\nRestore,Ready,Trash keeps files until delete forever\n",
      projects.id,
    ),
  );
  nodes.push(
    await writeTextFile(
      "vault.config.json",
      "application/json",
      JSON.stringify(
        {
          product: "MAXVAULT",
          mirror: "github-private-repo",
          deviceQuotaMb: 500,
          githubSyncMaxMb: 20,
          githubHardMaxMb: 100,
        },
        null,
        2,
      ),
      projects.id,
    ),
  );

  const wave = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400">
  <rect width="640" height="400" fill="#0a2147"/>
  <path d="M40 250c50-90 70-90 110 0s60 90 110 0 60-90 110 0 60 90 110 0 60-90 110 0" fill="none" stroke="#2fb5ae" stroke-width="16" stroke-linecap="round"/>
  <path d="M40 200c50-90 70-90 110 0s60 90 110 0 60-90 110 0 60 90 110 0 60-90 110 0" fill="none" stroke="#d29a68" stroke-width="16" stroke-linecap="round"/>
</svg>`;
  nodes.push(await writeTextFile("Wave.svg", "image/svg+xml", wave, photos.id));

  try {
    const response = await fetch(logoUrl);
    if (response.ok) {
      const data = await response.arrayBuffer();
      const logo = fileNode("MAXVAULT mark.png", "image/png", data.byteLength, brand.id);
      await putBlob(logo.id, data);
      nodes.push(logo);
    }
  } catch {
    /* logo is optional */
  }

  await saveNodes(nodes);
  await kvSet("seeded", true);
  return nodes;
}

function scheduleSync() {
  const state = useVault.getState();
  if (!state.github.connected || !state.github.autoSync || !state.github.token) return;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    void useVault.getState().push();
  }, 2500);
}

async function commit(nodes: VaultNode[]) {
  await saveNodes(nodes);
  useVault.setState({ nodes });
  scheduleSync();
}

export const useVault = create<VaultState>((set, get) => ({
  ready: false,
  locked: false,
  nodes: [],
  view: "drive",
  folderId: null,
  query: "",
  layout: "grid",
  selected: [],
  previewId: null,
  dropTargetId: null,
  externalDrag: false,
  github: EMPTY_GITHUB,
  sync: IDLE_SYNC,
  quota: LOCAL_QUOTA,

  init: async (logoUrl) => {
    if (initStarted) return;
    initStarted = true;
    try {
      const seeded = await kvGet<boolean>("seeded");
      let nodes = await loadNodes();
      if (!seeded && nodes.length === 0) nodes = await seedVault(logoUrl);
      else if (!seeded) await kvSet("seeded", true);
      const lock = await readLock();
      const locked = Boolean(lock) && !sessionOpen();
      let layout: VaultLayout = "grid";
      try {
        const stored = localStorage.getItem("maxvault.layout");
        if (stored === "list" || stored === "grid") layout = stored;
      } catch {
        /* ignore */
      }
      set({
        ready: true,
        locked,
        nodes,
        github: readGithub(),
        layout,
      });
    } catch (error) {
      initStarted = false;
      set({
        ready: true,
        sync: {
          ...IDLE_SYNC,
          error: error instanceof Error ? error.message : "Could not open the vault.",
        },
      });
    }
  },

  unlock: async (passcode) => {
    const lock = await readLock();
    if (!lock) {
      markSession();
      set({ locked: false });
      return true;
    }
    const hash = await sha256Hex(`${lock.salt}:${passcode}`);
    if (hash !== lock.hash) return false;
    markSession();
    set({ locked: false });
    return true;
  },

  setPasscode: async (passcode) => {
    const salt = uid();
    const hash = await sha256Hex(`${salt}:${passcode}`);
    localStorage.setItem(LOCK_KEY, JSON.stringify({ salt, hash }));
    markSession();
    set({ locked: false });
  },

  clearPasscode: async (passcode) => {
    const lock = await readLock();
    if (!lock) return true;
    const hash = await sha256Hex(`${lock.salt}:${passcode}`);
    if (hash !== lock.hash) return false;
    localStorage.removeItem(LOCK_KEY);
    set({ locked: false });
    return true;
  },

  setView: (view) => set({ view, selected: [], query: "" }),
  openFolder: (id) => set({ view: "drive", folderId: id, selected: [], query: "", previewId: null }),
  setQuery: (query) => set({ query }),
  setLayout: (layout) => {
    try {
      localStorage.setItem("maxvault.layout", layout);
    } catch {
      /* ignore */
    }
    set({ layout });
  },
  selectOnly: (id) => set({ selected: id ? [id] : [] }),
  toggleSelect: (id) => {
    const selected = get().selected;
    set({
      selected: selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id],
    });
  },
  setPreview: (id) => set({ previewId: id, selected: id ? [id] : get().selected }),
  setDropTarget: (id) => set({ dropTargetId: id }),
  setExternalDrag: (active) => set({ externalDrag: active, dropTargetId: active ? get().dropTargetId : null }),

  createFolder: async (name, parentId) => {
    const clean = cleanName(name);
    if (!clean) return "Folder name is empty.";
    const parent = parentId === undefined ? get().folderId : parentId;
    const node = blankFolder(clean, parent);
    await commit([...get().nodes, node]);
    return null;
  },

  importFiles: async (plans, parentId) => {
    const errors: string[] = [];
    let nodes = [...get().nodes];
    let used = usedBytes(nodes);

    const ensureFolder = (folderName: string, parent: string | null): string | null => {
      const clean = cleanName(folderName);
      if (!clean) return parent;
      const existing = nodes.find(
        (node) =>
          node.kind === "folder" &&
          node.parentId === parent &&
          !node.trashedAt &&
          node.name.toLowerCase() === clean.toLowerCase(),
      );
      if (existing) return existing.id;
      const folder = blankFolder(clean, parent);
      nodes.push(folder);
      return folder.id;
    };

    for (const plan of plans) {
      let parent = parentId;
      for (const segment of plan.folders) parent = ensureFolder(segment, parent);
      const clean = cleanName(plan.file.name);
      if (!clean) {
        errors.push(`Skipped ${plan.file.name}.`);
        continue;
      }
      const blocked = rejectReason(plan.file.size);
      if (blocked) {
        errors.push(`${clean}: ${blocked}`);
        continue;
      }
      if (used + plan.file.size > LOCAL_QUOTA) {
        errors.push(`${clean}: device vault is full (${formatBytes(LOCAL_QUOTA)}).`);
        continue;
      }
      const data = await plan.file.arrayBuffer();
      const node = fileNode(clean, plan.file.type || "application/octet-stream", data.byteLength, parent);
      await putBlob(node.id, data);
      nodes.push(node);
      used += node.size;
    }

    await commit(nodes);
    return errors;
  },

  rename: async (id, name) => {
    const clean = cleanName(name);
    if (!clean) return "Name is empty.";
    const nodes = get().nodes.map((node) =>
      node.id === id ? { ...node, name: clean, updatedAt: now() } : node,
    );
    await commit(nodes);
    return null;
  },

  toggleStar: async (ids) => {
    const target = new Set(ids);
    const nodes = get().nodes.map((node) => {
      if (!target.has(node.id)) return node;
      return { ...node, starred: !node.starred, updatedAt: now() };
    });
    await commit(nodes);
  },

  move: async (ids, parentId) => {
    const moving = new Set(ids);
    const nodesNow = get().nodes;
    for (const id of ids) {
      const node = nodesNow.find((item) => item.id === id);
      if (!node) continue;
      if (node.id === parentId) return "A folder cannot be moved into itself.";
      if (node.kind === "folder" && parentId && isDescendant(nodesNow, parentId, node.id)) {
        return "A folder cannot be moved into one of its own folders.";
      }
    }
    const stamp = now();
    const nodes = nodesNow.map((node) => {
      if (!moving.has(node.id) || node.trashedAt) return node;
      if (node.parentId === parentId) return node;
      return { ...node, parentId, updatedAt: stamp };
    });
    await commit(nodes);
    set({ selected: [] });
    return null;
  },

  trash: async (ids) => {
    const target = new Set(ids);
    const stamp = now();
    const nodes = get().nodes.map((node) => {
      if (!target.has(node.id) || node.trashedAt) return node;
      return { ...node, trashedAt: stamp, trashedFrom: node.parentId, updatedAt: stamp };
    });
    await commit(nodes);
    set({ selected: [], previewId: null });
  },

  restore: async (ids) => {
    const target = new Set(ids);
    const current = get().nodes;
    const stamp = now();
    const nodes = current.map((node) => {
      if (!target.has(node.id) || !node.trashedAt) return node;
      const origin = node.trashedFrom;
      const parentOk =
        origin &&
        current.some((item) => item.id === origin && item.kind === "folder" && !item.trashedAt);
      return {
        ...node,
        parentId: parentOk ? origin : null,
        trashedAt: null,
        trashedFrom: null,
        updatedAt: stamp,
      };
    });
    await commit(nodes);
    set({ selected: [] });
  },

  deleteForever: async (ids) => {
    const target = new Set(collectSubtree(get().nodes, ids));
    const removed = get()
      .nodes.filter((node) => target.has(node.id) && node.kind === "file")
      .map((node) => node.id);
    const nodes = get().nodes.filter((node) => !target.has(node.id));
    await deleteBlobs(removed);
    await commit(nodes);
    set({ selected: [], previewId: null });
  },

  emptyTrash: async () => {
    const current = get().nodes;
    const removedIds = new Set(
      current.filter((node) => node.trashedAt || hasTrashedAncestor(current, node)).map((node) => node.id),
    );
    const removed = current.filter((node) => removedIds.has(node.id) && node.kind === "file").map((node) => node.id);
    const nodes = current.filter((node) => !removedIds.has(node.id));
    await deleteBlobs(removed);
    await commit(nodes);
    set({ selected: [], previewId: null });
  },

  connectGithub: async (token, owner, repo) => {
    try {
      const link = await connectAccount(token.trim(), owner.trim(), repo.trim());
      const previous = get().github;
      const changed = previous.owner !== link.owner || previous.repo !== link.repo;
      const github: GithubSettings = {
        ...previous,
        token: token.trim(),
        owner: link.owner,
        repo: link.repo,
        branch: link.branch,
        connected: true,
        login: link.login,
        rate: link.rate,
        repoSizeKb: link.repoSizeKb,
      };
      persistGithub(github);
      if (changed) {
        const nodes = get().nodes.map((node) =>
          node.kind === "file" && !node.localOnly ? { ...node, gitSha: null, contentDirty: true } : node,
        );
        await saveNodes(nodes);
        set({ github, nodes });
      } else {
        set({ github });
      }
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : "Could not connect.";
    }
  },

  createRepo: async (token, name) => {
    try {
      const link = await createPrivateRepo(token.trim(), name);
      const github: GithubSettings = {
        ...get().github,
        token: token.trim(),
        owner: link.owner,
        repo: link.repo,
        branch: link.branch,
        connected: true,
        login: link.login,
        rate: link.rate,
        repoSizeKb: link.repoSizeKb,
        autoSync: get().github.autoSync,
      };
      persistGithub(github);
      const nodes = get().nodes.map((node) =>
        node.kind === "file" && !node.localOnly ? { ...node, gitSha: null, contentDirty: true } : node,
      );
      await saveNodes(nodes);
      set({ github, nodes });
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : "Could not create the repository.";
    }
  },

  disconnectGithub: () => {
    const github = { ...EMPTY_GITHUB };
    persistGithub(github);
    set({ github, sync: IDLE_SYNC });
  },

  setAutoSync: (enabled) => {
    const github = { ...get().github, autoSync: enabled };
    persistGithub(github);
    set({ github });
    if (enabled) scheduleSync();
  },

  push: async () => {
    const { github, sync } = get();
    if (!github.connected || !github.token) return "Connect a private GitHub repository first.";
    if (sync.running) {
      syncQueued = true;
      return null;
    }
    set({
      sync: { running: true, mode: "push", done: 0, total: 1, label: "Starting sync", error: null },
    });
    try {
      const result = await pushSnapshot({
        token: github.token,
        owner: github.owner,
        repo: github.repo,
        branch: github.branch,
        nodes: get().nodes,
        readBlob: getBlob,
        onProgress: (done, total, label) =>
          set({ sync: { running: true, mode: "push", done, total, label, error: null } }),
      });
      await saveNodes(result.nodes);
      const nextGithub: GithubSettings = {
        ...get().github,
        branch: github.branch,
        lastSyncAt: now(),
        rate: result.rate,
        repoSizeKb: result.repoSizeKb,
      };
      persistGithub(nextGithub);
      set({
        nodes: result.nodes,
        github: nextGithub,
        sync: {
          running: false,
          mode: "idle",
          done: result.warnings.length,
          total: result.warnings.length,
          label: result.warnings.length ? "Synced with skips" : "Synced",
          error: null,
        },
      });
      if (syncQueued) {
        syncQueued = false;
        void get().push();
      }
      return result.warnings.length
        ? `Synced. ${result.warnings.length} file${result.warnings.length === 1 ? "" : "s"} stayed on this device because of GitHub limits.`
        : null;
    } catch (error) {
      const message = error instanceof GithubError || error instanceof Error ? error.message : "Sync failed.";
      const rate = error instanceof GithubError ? error.rate : get().github.rate;
      if (rate) {
        const githubNext = { ...get().github, rate };
        persistGithub(githubNext);
        set({ github: githubNext });
      }
      set({ sync: { ...IDLE_SYNC, error: message } });
      return message;
    }
  },

  pull: async () => {
    const { github, sync, nodes } = get();
    if (!github.connected || !github.token) return "Connect a private GitHub repository first.";
    if (sync.running) return "A sync is already running.";
    set({
      sync: { running: true, mode: "pull", done: 0, total: 1, label: "Reading GitHub", error: null },
    });
    try {
      const result = await pullSnapshot({
        token: github.token,
        owner: github.owner,
        repo: github.repo,
        branch: github.branch,
        hasCurrent: async (id, gitSha) => {
          const local = nodes.find((node) => node.id === id);
          if (!local || local.gitSha !== gitSha || local.contentDirty) return false;
          const blob = await getBlob(id);
          return Boolean(blob);
        },
        onProgress: (done, total, label) =>
          set({ sync: { running: true, mode: "pull", done, total, label, error: null } }),
      });
      const merged = mergePull(nodes, result.nodes);
      const keep = new Set(merged.filter((node) => node.kind === "file").map((node) => node.id));
      const removed = nodes.filter((node) => node.kind === "file" && !keep.has(node.id)).map((node) => node.id);
      await deleteBlobs(removed);
      for (const file of result.files) await putBlob(file.id, file.data);
      await saveNodes(merged);
      const nextGithub: GithubSettings = {
        ...github,
        lastSyncAt: now(),
        rate: result.rate,
        repoSizeKb: result.repoSizeKb,
      };
      persistGithub(nextGithub);
      set({
        nodes: merged,
        github: nextGithub,
        selected: [],
        previewId: null,
        sync: { ...IDLE_SYNC, label: "Pulled" },
      });
      return null;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Pull failed.";
      set({ sync: { ...IDLE_SYNC, error: message } });
      return message;
    }
  },
}));

export function hasTrashedAncestor(nodes: VaultNode[], node: VaultNode): boolean {
  let parentId = node.parentId;
  const seen = new Set<string>();
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = nodes.find((item) => item.id === parentId);
    if (!parent) return false;
    if (parent.trashedAt) return true;
    parentId = parent.parentId;
  }
  return false;
}

export function isTrashRoot(nodes: VaultNode[], node: VaultNode): boolean {
  if (!node.trashedAt) return false;
  if (!node.parentId) return true;
  const parent = nodes.find((item) => item.id === node.parentId);
  return !parent?.trashedAt;
}

function collectSubtree(nodes: VaultNode[], ids: string[]): string[] {
  const result = new Set(ids);
  let grew = true;
  while (grew) {
    grew = false;
    for (const node of nodes) {
      if (node.parentId && result.has(node.parentId) && !result.has(node.id)) {
        result.add(node.id);
        grew = true;
      }
    }
  }
  return [...result];
}

function mergePull(local: VaultNode[], remote: VaultNode[]): VaultNode[] {
  const remoteIds = new Set(remote.map((node) => node.id));
  const extras: VaultNode[] = [];
  const keepIds = new Set<string>();
  for (const node of local) {
    if (remoteIds.has(node.id)) continue;
    if (node.localOnly || node.contentDirty) {
      extras.push(node);
      keepIds.add(node.id);
    }
  }
  for (const node of [...extras]) {
    let parentId = node.parentId;
    const seen = new Set<string>();
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      if (remoteIds.has(parentId) || keepIds.has(parentId)) break;
      const parent = local.find((item) => item.id === parentId);
      if (!parent) break;
      extras.push(parent);
      keepIds.add(parent.id);
      parentId = parent.parentId;
    }
  }
  return [...remote.map((node) => ({ ...node, contentDirty: false })), ...extras];
}
