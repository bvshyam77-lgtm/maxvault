import { bytesToBase64 } from "@/lib/vault/bytes";
import { GITHUB_SYNC_MAX, localOnlyReason } from "@/lib/vault/limits";
import type { RateInfo, VaultNode } from "@/lib/vault/types";

const API = "https://api.github.com";

export class GithubError extends Error {
  status: number;
  rate: RateInfo | null;

  constructor(status: number, message: string, rate: RateInfo | null) {
    super(message);
    this.name = "GithubError";
    this.status = status;
    this.rate = rate;
  }
}

type GhUser = { login: string };
type GhRepo = {
  private: boolean;
  default_branch: string;
  size: number;
  full_name: string;
};
type GhRef = { object: { sha: string } };
type GhCommit = { tree: { sha: string }; sha: string };
type GhBlob = { sha: string };
type GhTree = { sha: string; tree?: { path: string; sha: string; type: string }[]; truncated?: boolean };

export type RepoLink = {
  login: string;
  owner: string;
  repo: string;
  branch: string;
  repoSizeKb: number;
  rate: RateInfo;
};

export type PushResult = {
  nodes: VaultNode[];
  rate: RateInfo;
  repoSizeKb: number;
  warnings: { name: string; reason: string }[];
};

export type PullResult = {
  nodes: VaultNode[];
  files: { id: string; data: ArrayBuffer }[];
  rate: RateInfo;
  repoSizeKb: number;
};

function readRate(response: Response): RateInfo {
  return {
    remaining: Number(response.headers.get("x-ratelimit-remaining") ?? -1),
    limit: Number(response.headers.get("x-ratelimit-limit") ?? -1),
    reset: Number(response.headers.get("x-ratelimit-reset") ?? 0),
  };
}

function explain(status: number, message: string): string {
  const lower = message.toLowerCase();
  if (status === 401) {
    return "GitHub rejected the token. Use a fine-grained token with Contents set to Read and write.";
  }
  if (status === 403 && (lower.includes("rate limit") || lower.includes("secondary rate"))) {
    return "GitHub rate limit reached. Wait until it resets, then sync again.";
  }
  if (status === 403) {
    return "The token cannot change this repository. Contents needs Read and write access.";
  }
  if (status === 404) {
    return "Repository not found. Check owner/name, and that the token can see this private repo.";
  }
  if (status === 409) {
    return "GitHub reported a conflict. Pull the latest copy, then push again.";
  }
  if (status === 422 && lower.includes("empty")) {
    return "GitHub refused an empty payload. Try the sync again.";
  }
  return message || `GitHub request failed (${status}).`;
}

async function gh<T>(
  token: string,
  path: string,
  init?: RequestInit & { raw?: boolean },
): Promise<{ data: T; rate: RateInfo; raw: ArrayBuffer | null }> {
  const headers = new Headers(init?.headers);
  headers.set("Accept", init?.raw ? "application/vnd.github.raw" : "application/vnd.github+json");
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("X-GitHub-Api-Version", "2022-11-28");
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(`${API}${path}`, { ...init, headers });
  const rate = readRate(response);
  if (!response.ok) {
    const text = await response.text();
    let message = text || response.statusText;
    try {
      const parsed = JSON.parse(text) as { message?: string };
      if (parsed.message) message = parsed.message;
    } catch {
      /* plain text */
    }
    throw new GithubError(response.status, explain(response.status, message), rate);
  }
  if (init?.raw) {
    return { data: undefined as T, rate, raw: await response.arrayBuffer() };
  }
  if (response.status === 204) return { data: undefined as T, rate, raw: null };
  const text = await response.text();
  return { data: (text ? JSON.parse(text) : undefined) as T, rate, raw: null };
}

export function parseRepoRef(input: string): { owner: string; repo: string } | null {
  const trimmed = input
    .trim()
    .replace(/^https?:\/\/github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/^\/+|\/+$/g, "");
  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length !== 2) return null;
  if (!/^[\w.-]+$/.test(parts[0]) || !/^[\w.-]+$/.test(parts[1])) return null;
  return { owner: parts[0], repo: parts[1] };
}

export async function connectAccount(token: string, owner: string, repo: string): Promise<RepoLink> {
  const user = await gh<GhUser>(token, "/user");
  const remote = await gh<GhRepo>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
  if (!remote.data.private) {
    throw new Error("That repository is public. MAXVAULT only mirrors files into a private repository.");
  }
  return {
    login: user.data.login,
    owner,
    repo,
    branch: remote.data.default_branch || "main",
    repoSizeKb: remote.data.size,
    rate: remote.rate,
  };
}

export async function createPrivateRepo(token: string, name: string): Promise<RepoLink> {
  const safe = name.trim().replace(/\s+/g, "-");
  if (!/^[A-Za-z0-9._-]+$/.test(safe)) {
    throw new Error("Repository name can use letters, numbers, dots, dashes and underscores.");
  }
  const created = await gh<GhRepo>(token, "/user/repos", {
    method: "POST",
    body: JSON.stringify({
      name: safe,
      private: true,
      auto_init: true,
      description: "Private file storage for MAXVAULT",
    }),
  });
  const [owner, repo] = created.data.full_name.split("/");
  return connectAccount(token, owner, repo);
}

const README = `# MAXVAULT

This private repository is the file mirror for MAXVAULT.

- \`vault/manifest.json\` is the folder tree, including trash.
- \`vault/objects/\` holds file bytes that are within the browser sync cap.
- Files kept only on a device are marked \`localOnly\` in the manifest and have no object here.

Do not make this repository public. MAXVAULT refuses to sync if it is public.
`;

function manifestDocument(nodes: VaultNode[]) {
  return JSON.stringify({ version: 1, nodes }, null, 2);
}

async function ensureBranch(token: string, owner: string, repo: string, branch: string): Promise<string> {
  try {
    const ref = await gh<GhRef>(
      token,
      `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}`,
    );
    return ref.data.object.sha;
  } catch (error) {
    if (!(error instanceof GithubError) || error.status !== 404) throw error;
    const readme = bytesToBase64(new TextEncoder().encode(README).buffer);
    await gh(token, `/repos/${owner}/${repo}/contents/README.md`, {
      method: "PUT",
      body: JSON.stringify({
        message: "MAXVAULT initial commit",
        content: readme,
        branch,
      }),
    });
    const ref = await gh<GhRef>(
      token,
      `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}`,
    );
    return ref.data.object.sha;
  }
}

export async function pushSnapshot(options: {
  token: string;
  owner: string;
  repo: string;
  branch: string;
  nodes: VaultNode[];
  readBlob: (id: string) => Promise<ArrayBuffer | null>;
  onProgress: (done: number, total: number, label: string) => void;
}): Promise<PushResult> {
  const link = await connectAccount(options.token, options.owner, options.repo);
  const warnings: { name: string; reason: string }[] = [];
  const next = options.nodes.map((node) => ({ ...node }));

  for (const node of next) {
    if (node.kind !== "file") continue;
    const reason = node.size === 0 ? null : localOnlyReason(node.size);
    if (reason) {
      node.localOnly = true;
      node.localOnlyReason = reason;
      node.gitSha = null;
      warnings.push({ name: node.name, reason });
    } else if (node.localOnly && node.size <= GITHUB_SYNC_MAX) {
      node.localOnly = false;
      node.localOnlyReason = null;
      node.contentDirty = true;
    }
  }

  const uploads = next.filter(
    (node) => node.kind === "file" && node.size > 0 && !node.localOnly && (node.contentDirty || !node.gitSha),
  );
  const total = uploads.length + 3;
  let done = 0;
  const step = (label: string) => {
    done += 1;
    options.onProgress(Math.min(done, total), total, label);
  };

  if (link.rate.remaining !== -1 && link.rate.remaining < uploads.length + 6) {
    throw new Error(
      `GitHub rate limit is too low (${link.rate.remaining} requests left) for this sync. Try again after it resets.`,
    );
  }

  options.onProgress(0, total, "Reading repository");
  const parentSha = await ensureBranch(options.token, options.owner, options.repo, link.branch);

  for (const node of uploads) {
    const data = await options.readBlob(node.id);
    if (!data) {
      node.localOnly = true;
      node.localOnlyReason = "File bytes are missing on this device, so it was not uploaded.";
      warnings.push({ name: node.name, reason: node.localOnlyReason });
      step(`Skipped ${node.name}`);
      continue;
    }
    const blob = await gh<GhBlob>(options.token, `/repos/${options.owner}/${options.repo}/git/blobs`, {
      method: "POST",
      body: JSON.stringify({ content: bytesToBase64(data), encoding: "base64" }),
    });
    node.gitSha = blob.data.sha;
    node.contentDirty = false;
    node.localOnly = false;
    node.localOnlyReason = null;
    step(node.name);
  }

  const readmeBlob = await gh<GhBlob>(options.token, `/repos/${options.owner}/${options.repo}/git/blobs`, {
    method: "POST",
    body: JSON.stringify({
      content: bytesToBase64(new TextEncoder().encode(README).buffer),
      encoding: "base64",
    }),
  });
  const manifestBlob = await gh<GhBlob>(options.token, `/repos/${options.owner}/${options.repo}/git/blobs`, {
    method: "POST",
    body: JSON.stringify({
      content: bytesToBase64(new TextEncoder().encode(manifestDocument(next)).buffer),
      encoding: "base64",
    }),
  });
  step("Writing manifest");

  const treeEntries: { path: string; mode: "100644"; type: "blob"; sha: string }[] = [
    { path: "README.md", mode: "100644", type: "blob", sha: readmeBlob.data.sha },
    { path: "vault/manifest.json", mode: "100644", type: "blob", sha: manifestBlob.data.sha },
  ];
  for (const node of next) {
    if (node.kind === "file" && node.gitSha && !node.localOnly && node.size > 0) {
      treeEntries.push({
        path: `vault/objects/${node.id}`,
        mode: "100644",
        type: "blob",
        sha: node.gitSha,
      });
    }
  }

  const tree = await gh<GhTree>(options.token, `/repos/${options.owner}/${options.repo}/git/trees`, {
    method: "POST",
    body: JSON.stringify({ tree: treeEntries }),
  });
  const commit = await gh<GhCommit>(options.token, `/repos/${options.owner}/${options.repo}/git/commits`, {
    method: "POST",
    body: JSON.stringify({
      message: "MAXVAULT sync",
      tree: tree.data.sha,
      parents: [parentSha],
    }),
  });
  await gh(options.token, `/repos/${options.owner}/${options.repo}/git/refs/heads/${link.branch}`, {
    method: "PATCH",
    body: JSON.stringify({ sha: commit.data.sha }),
  });
  step("Updating branch");

  const refreshed = await connectAccount(options.token, options.owner, options.repo);
  return { nodes: next, rate: refreshed.rate, repoSizeKb: refreshed.repoSizeKb, warnings };
}

type ManifestFile = { version: number; nodes: VaultNode[] };

export async function pullSnapshot(options: {
  token: string;
  owner: string;
  repo: string;
  branch: string;
  hasCurrent: (id: string, gitSha: string | null) => Promise<boolean>;
  onProgress: (done: number, total: number, label: string) => void;
}): Promise<PullResult> {
  const link = await connectAccount(options.token, options.owner, options.repo);
  const parentSha = await ensureBranch(options.token, options.owner, options.repo, link.branch);
  const commit = await gh<GhCommit>(
    options.token,
    `/repos/${options.owner}/${options.repo}/git/commits/${parentSha}`,
  );
  const tree = await gh<GhTree>(
    options.token,
    `/repos/${options.owner}/${options.repo}/git/trees/${commit.data.tree.sha}?recursive=1`,
  );
  if (tree.data.truncated) {
    throw new Error("The GitHub tree is too large to read in one request. Remove unused history or files.");
  }
  const manifestEntry = tree.data.tree?.find((entry) => entry.path === "vault/manifest.json");
  if (!manifestEntry) {
    throw new Error("This private repo has no MAXVAULT manifest yet. Push this device first.");
  }
  const manifestRaw = await gh<undefined>(
    options.token,
    `/repos/${options.owner}/${options.repo}/git/blobs/${manifestEntry.sha}`,
    { raw: true },
  );
  const parsed = JSON.parse(new TextDecoder().decode(manifestRaw.raw ?? new ArrayBuffer(0))) as ManifestFile;
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.nodes)) {
    throw new Error("The manifest in this repository is not a MAXVAULT vault.");
  }

  const candidates = parsed.nodes.filter(
    (node) => node.kind === "file" && node.gitSha && !node.localOnly && node.size > 0,
  );
  const files: typeof candidates = [];
  for (const node of candidates) {
    const present = await options.hasCurrent(node.id, node.gitSha);
    if (!present) files.push(node);
  }
  const downloaded: { id: string; data: ArrayBuffer }[] = [];
  let done = 0;
  for (const node of files) {
    options.onProgress(done, files.length || 1, node.name);
    const object = await gh<undefined>(
      options.token,
      `/repos/${options.owner}/${options.repo}/git/blobs/${node.gitSha}`,
      { raw: true },
    );
    downloaded.push({ id: node.id, data: object.raw ?? new ArrayBuffer(0) });
    done += 1;
    options.onProgress(done, files.length || 1, node.name);
  }

  const refreshed = await connectAccount(options.token, options.owner, options.repo);
  return {
    nodes: parsed.nodes.map((node) => ({ ...node, contentDirty: false })),
    files: downloaded,
    rate: refreshed.rate,
    repoSizeKb: refreshed.repoSizeKb,
  };
}
