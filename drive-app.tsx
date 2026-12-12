import { formatDistanceToNow } from "date-fns";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Clock3,
  Download,
  File,
  FileAudio,
  FileCode,
  FileText,
  FileVideo,
  Folder,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  Lock,
  Menu,
  Pencil,
  RotateCcw,
  Search,
  LayoutGrid,
  List,
  Plus,
  Shield,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { toast } from "sonner";
import logoUrl from "@/assets/logo.png";
import { Button } from "@/components/ui/button";
import { Field, fieldClass, Modal } from "@/components/ui/modal";
import { isFileDrag, plansFromDataTransfer, plansFromFileList } from "@/lib/vault/drop";
import { getBlob } from "@/lib/vault/idb";
import {
  categoryOf,
  formatBytes,
  GITHUB_REPO_SOFT,
  GITHUB_SYNC_MAX,
  LOCAL_QUOTA,
  type FileCategory,
} from "@/lib/vault/limits";
import {
  ancestors,
  beginDrag,
  currentDrag,
  endDrag,
  hasTrashedAncestor,
  isTrashRoot,
  pathLabel,
  useVault,
} from "@/lib/vault/store";
import type { UploadPlan, VaultNode, VaultView } from "@/lib/vault/types";
import { parseRepoRef } from "@/lib/vault/github";
import { cn } from "@/lib/utils";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";

const VIEWS: { id: VaultView; label: string; icon: typeof HardDrive }[] = [
  { id: "drive", label: "My Drive", icon: HardDrive },
  { id: "starred", label: "Starred", icon: Star },
  { id: "recent", label: "Recent", icon: Clock3 },
  { id: "trash", label: "Trash", icon: Trash2 },
];

function sortNodes(a: VaultNode, b: VaultNode) {
  if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
}

function previewKind(node: VaultNode): "image" | "text" | "pdf" | "audio" | "video" | "none" {
  const name = node.name.toLowerCase();
  if (node.mime.startsWith("image/") || name.endsWith(".svg")) return "image";
  if (node.mime.startsWith("video/")) return "video";
  if (node.mime.startsWith("audio/")) return "audio";
  if (node.mime === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (
    node.mime.startsWith("text/") ||
    node.mime.includes("json") ||
    node.mime.includes("javascript") ||
    /\.(md|txt|csv|json|ts|tsx|js|css|html|xml|yaml|yml)$/i.test(name)
  ) {
    return "text";
  }
  return "none";
}

function TypeIcon({ node, className }: { node: VaultNode; className?: string }) {
  const kind = node.kind === "folder" ? "folder" : previewKind(node);
  const Icon =
    kind === "folder"
      ? Folder
      : kind === "image"
        ? ImageIcon
        : kind === "video"
          ? FileVideo
          : kind === "audio"
            ? FileAudio
            : kind === "text" || kind === "pdf"
              ? node.name.endsWith(".json") || node.mime.includes("javascript")
                ? FileCode
                : FileText
              : File;
  return <Icon className={cn("size-5", kind === "folder" ? "text-teal" : "text-muted", className)} />;
}

export function DriveApp() {
  const vault = useVault();
  const [navOpen, setNavOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [folderOpen, setFolderOpen] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [renameValue, setRenameValue] = useState("");
  const [renameId, setRenameId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | "forever" | "empty" | "pull">(null);
  const [menu, setMenu] = useState<{ x: number; y: number; ids: string[] } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const dirRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void vault.init(logoUrl);
  }, [vault.init]);

  useEffect(() => {
    const over = (event: globalThis.DragEvent) => {
      if (isFileDrag(event.dataTransfer)) {
        event.preventDefault();
        useVault.getState().setExternalDrag(true);
      }
    };
    const drop = (event: globalThis.DragEvent) => {
      if (isFileDrag(event.dataTransfer)) event.preventDefault();
      useVault.getState().setExternalDrag(false);
    };
    const end = () => useVault.getState().setExternalDrag(false);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    window.addEventListener("dragend", end);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
      window.removeEventListener("dragend", end);
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (event.key === "Escape") {
        vault.selectOnly(null);
        vault.setPreview(null);
        setMenu(null);
      }
      if (event.key === "Delete" && vault.selected.length && vault.view !== "trash") {
        void vault.trash(vault.selected);
      }
      if (event.key === "F2" && vault.selected.length === 1) {
        const node = vault.nodes.find((item) => item.id === vault.selected[0]);
        if (node) {
          setRenameId(node.id);
          setRenameValue(node.name);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [vault]);

  const listing = useMemo(() => {
    const { nodes, view, folderId, query } = vault;
    const q = query.trim().toLowerCase();
    if (q) {
      return nodes
        .filter((node) => {
          if (!node.name.toLowerCase().includes(q)) return false;
          if (view === "trash") return Boolean(node.trashedAt);
          return !node.trashedAt && !hasTrashedAncestor(nodes, node);
        })
        .sort(sortNodes);
    }
    if (view === "trash") return nodes.filter((node) => isTrashRoot(nodes, node)).sort(sortNodes);
    if (view === "starred") {
      return nodes
        .filter((node) => node.starred && !node.trashedAt && !hasTrashedAncestor(nodes, node))
        .sort(sortNodes);
    }
    if (view === "recent") {
      return nodes
        .filter((node) => node.kind === "file" && !node.trashedAt && !hasTrashedAncestor(nodes, node))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 40);
    }
    return nodes.filter((node) => node.parentId === folderId && !node.trashedAt).sort(sortNodes);
  }, [vault]);

  const used = useMemo(
    () => vault.nodes.reduce((sum, node) => (node.kind === "file" ? sum + node.size : sum), 0),
    [vault.nodes],
  );

  const crumbs = vault.view === "drive" ? ancestors(vault.nodes, vault.folderId) : [];
  const title =
    vault.query.trim()
      ? "Search"
      : vault.view === "drive"
        ? (crumbs.at(-1)?.name ?? "My Drive")
        : (VIEWS.find((item) => item.id === vault.view)?.label ?? "My Drive");

  async function runImport(plans: UploadPlan[], parentId: string | null) {
    if (plans.length === 0) return;
    const errors = await vault.importFiles(plans, parentId);
    const added = plans.length - errors.length;
    if (added > 0) toast.success(`Added ${added} item${added === 1 ? "" : "s"}`);
    if (errors[0]) toast.error(errors[0]);
  }

  async function handleDrop(parentId: string | null, transfer: DataTransfer, explicit: boolean) {
    vault.setExternalDrag(false);
    vault.setDropTarget(null);
    if (vault.view === "trash") {
      endDrag();
      toast.error("Restore items before moving them.");
      return;
    }
    if (isFileDrag(transfer) && transfer.files.length > 0) {
      if (vault.view !== "drive") {
        toast.error("Open My Drive to upload.");
        return;
      }
      const plans = await plansFromDataTransfer(transfer);
      await runImport(plans, parentId);
      return;
    }
    const ids = currentDrag();
    endDrag();
    if (!ids.length) return;
    if (!explicit && vault.view !== "drive") return;
    const error = await vault.move(ids, parentId);
    if (error) toast.error(error);
  }

  function openNode(node: VaultNode) {
    if (node.kind === "folder") {
      if (node.trashedAt) return;
      vault.openFolder(node.id);
      return;
    }
    vault.setPreview(node.id);
  }

  function openMenu(event: { clientX: number; clientY: number; preventDefault: () => void }, node: VaultNode) {
    event.preventDefault();
    const ids = vault.selected.includes(node.id) ? vault.selected : [node.id];
    if (!vault.selected.includes(node.id)) vault.selectOnly(node.id);
    setMenu({
      x: Math.min(event.clientX, window.innerWidth - 220),
      y: Math.min(event.clientY, window.innerHeight - 280),
      ids,
    });
  }

  async function downloadIds(ids: string[]) {
    const files = vault.nodes.filter((node) => ids.includes(node.id) && node.kind === "file");
    if (files.length === 0) {
      toast.error("Folders are downloaded by opening them and saving the files inside.");
      return;
    }
    for (const node of files.slice(0, 8)) {
      const data = await getBlob(node.id);
      if (!data) {
        toast.error(`${node.name} is missing on this device.`);
        continue;
      }
      const url = URL.createObjectURL(new Blob([data], { type: node.mime || "application/octet-stream" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = node.name;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }
  }

  if (!vault.ready) {
    return (
      <main className="grid min-h-dvh place-items-center bg-bg px-6 text-center">
        <div>
          <img src={logoUrl} alt="" className="mx-auto h-14 w-auto" />
          <h1 className="mt-4 font-display text-4xl text-fg">MAXVAULT</h1>
          <p className="mt-2 text-sm text-muted">Opening your vault</p>
        </div>
      </main>
    );
  }

  if (vault.locked) {
    return <LockScreen />;
  }

  const preview = vault.nodes.find((node) => node.id === vault.previewId && node.kind === "file") ?? null;
  const menuNodes = vault.nodes.filter((node) => menu?.ids.includes(node.id));
  const inTrash = vault.view === "trash";

  return (
    <div className="flex h-dvh overflow-hidden bg-bg text-fg">
      {navOpen ? (
        <button
          className="fixed inset-0 z-30 bg-ink/60 md:hidden"
          aria-label="Close navigation"
          onClick={() => setNavOpen(false)}
        />
      ) : null}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-line bg-ink transition-transform duration-200 ease-out md:static md:translate-x-0",
          navOpen ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <div className="flex items-center gap-3 px-4 py-4">
          <img src={logoUrl} alt="" className="h-10 w-auto" />
          <div>
            <p className="font-sans text-sm font-semibold tracking-widest text-fg">MAXVAULT</p>
            <p className="text-xs text-muted">Private drive</p>
          </div>
        </div>
        <nav className="flex flex-col gap-1 px-3">
          {VIEWS.map((item) => {
            const Icon = item.icon;
            const active = vault.view === item.id && !vault.query;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (item.id === "drive") vault.openFolder(vault.view === "drive" ? null : vault.folderId);
                  else vault.setView(item.id);
                  setNavOpen(false);
                }}
                className={cn(
                  "flex h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium",
                  active ? "bg-slate text-fg" : "text-muted hover:bg-fg/5 hover:text-fg",
                )}
              >
                <Icon className="size-4" />
                {item.label}
              </button>
            );
          })}
        </nav>
        <div className="mt-auto space-y-4 px-4 py-4">
          <StorageMeter used={used} nodes={vault.nodes} />
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="flex w-full items-center gap-3 rounded-lg border border-line px-3 py-3 text-left hover:border-teal"
          >
            <Shield className={cn("size-4", vault.github.connected ? "text-teal" : "text-muted")} />
            <span className="min-w-0">
              <span className="block text-sm font-medium">
                {vault.github.connected ? "Private GitHub" : "Connect GitHub"}
              </span>
              <span className="block truncate text-xs text-muted">
                {vault.github.connected ? `${vault.github.owner}/${vault.github.repo}` : "Mirror this device"}
              </span>
            </span>
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-2 border-b border-line px-3 py-3 md:px-5">
          <button
            type="button"
            className="inline-flex size-11 items-center justify-center rounded-full text-fg hover:bg-fg/10 md:hidden"
            aria-label="Open navigation"
            onClick={() => setNavOpen(true)}
          >
            <Menu className="size-5" />
          </button>
          <label className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
            <input
              value={vault.query}
              onChange={(event) => vault.setQuery(event.target.value)}
              placeholder="Search the vault"
              className="h-11 w-full rounded-full border border-line bg-ink pr-3 pl-10 text-sm outline-none placeholder:text-faint focus:border-teal"
            />
          </label>
          <div className="hidden items-center rounded-full border border-line p-1 sm:flex">
            <button
              type="button"
              aria-label="Grid view"
              className={cn("inline-flex size-9 items-center justify-center rounded-full", vault.layout === "grid" && "bg-slate")}
              onClick={() => vault.setLayout("grid")}
            >
              <LayoutGrid className="size-4" />
            </button>
            <button
              type="button"
              aria-label="List view"
              className={cn("inline-flex size-9 items-center justify-center rounded-full", vault.layout === "list" && "bg-slate")}
              onClick={() => vault.setLayout("list")}
            >
              <List className="size-4" />
            </button>
          </div>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button>
                <Plus className="size-4" />
                <span className="hidden sm:inline">New</span>
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                sideOffset={8}
                className="z-50 min-w-48 rounded-2xl border border-line bg-deep p-2 shadow-2xl"
              >
                <MenuItem onSelect={() => fileRef.current?.click()} icon={<Upload className="size-4" />} label="Upload files" />
                <MenuItem onSelect={() => dirRef.current?.click()} icon={<Folder className="size-4" />} label="Upload folder" />
                <MenuItem
                  onSelect={() => {
                    setFolderName("");
                    setFolderOpen(true);
                  }}
                  icon={<FolderPlus className="size-4" />}
                  label="New folder"
                />
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </header>
        {vault.sync.running ? (
          <div className="h-1 bg-fg/10">
            <div
              className="h-full bg-teal transition-[width] duration-150 ease-out"
              style={{ width: `${vault.sync.total ? Math.max(8, (vault.sync.done / vault.sync.total) * 100) : 8}%` }}
            />
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1">
          <main
            className="min-w-0 flex-1 overflow-y-auto px-3 py-4 md:px-5"
            onDragOver={(event) => {
              if (isFileDrag(event.dataTransfer) || currentDrag().length) {
                event.preventDefault();
                const target = event.target as HTMLElement | null;
                if (!target?.closest("[data-folder]")) vault.setDropTarget(null);
              }
            }}
            onDrop={(event) => {
              if (!isFileDrag(event.dataTransfer) && currentDrag().length === 0) return;
              event.preventDefault();
              void handleDrop(vault.folderId, event.dataTransfer, false);
            }}
          >
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-0">
                {vault.view === "drive" && !vault.query ? (
                  <nav className="mb-1 flex flex-wrap items-center gap-1 text-sm text-muted">
                    <Crumb
                      label="My Drive"
                      onClick={() => vault.openFolder(null)}
                      onDrop={(event) => {
                        event.preventDefault();
                        void handleDrop(null, event.dataTransfer, true);
                      }}
                    />
                    {crumbs.map((crumb) => (
                      <span key={crumb.id} className="flex items-center gap-1">
                        <ChevronRight className="size-3.5" />
                        <Crumb
                          label={crumb.name}
                          onClick={() => vault.openFolder(crumb.id)}
                          onDrop={(event) => {
                            event.preventDefault();
                            void handleDrop(crumb.id, event.dataTransfer, true);
                          }}
                        />
                      </span>
                    ))}
                  </nav>
                ) : null}
                <h1 className="font-display text-4xl leading-none text-fg">{title}</h1>
                <p className="mt-1 text-sm text-muted">
                  {vault.sync.running
                    ? vault.sync.label || "Syncing"
                    : `${listing.length} item${listing.length === 1 ? "" : "s"}`}
                  {vault.github.lastSyncAt
                    ? ` · synced ${formatDistanceToNow(vault.github.lastSyncAt, { addSuffix: true })}`
                    : ""}
                </p>
              </div>
              {vault.selected.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  <Button variant="quiet" size="sm" onClick={() => void downloadIds(vault.selected)}>
                    <Download className="size-4" /> Download
                  </Button>
                  {inTrash ? (
                    <Button variant="quiet" size="sm" onClick={() => void vault.restore(vault.selected)}>
                      <RotateCcw className="size-4" /> Restore
                    </Button>
                  ) : (
                    <Button variant="quiet" size="sm" onClick={() => void vault.trash(vault.selected)}>
                      <Trash2 className="size-4" /> Trash
                    </Button>
                  )}
                </div>
              ) : inTrash && listing.length > 0 ? (
                <Button variant="ghost" size="sm" onClick={() => setConfirm("empty")}>
                  Empty trash
                </Button>
              ) : null}
            </div>

            {!vault.github.connected && vault.view === "drive" && !vault.query ? (
              <p className="mb-4 max-w-2xl text-sm text-muted">
                Files stay on this device.
                <button type="button" className="ml-1 font-semibold text-teal" onClick={() => setSettingsOpen(true)}>
                  Connect GitHub
                </button>{" "}
                to mirror them into a private repository.
              </p>
            ) : null}

            {vault.externalDrag && vault.view === "drive" ? (
              <div className="mb-4 grid h-24 place-items-center rounded-xl border border-dashed border-teal text-sm text-teal">
                Drop to upload into {crumbs.at(-1)?.name ?? "My Drive"}
              </div>
            ) : null}

            {listing.length === 0 ? (
              <EmptyState
                view={vault.view}
                searching={Boolean(vault.query.trim())}
                onUpload={() => fileRef.current?.click()}
              />
            ) : vault.layout === "grid" ? (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                {listing.map((node) => (
                  <FileCard
                    key={node.id}
                    node={node}
                    nodes={vault.nodes}
                    selected={vault.selected.includes(node.id)}
                    dropTarget={vault.dropTargetId === node.id}
                    showPath={Boolean(vault.query) || vault.view !== "drive"}
                    onOpen={() => openNode(node)}
                    onToggle={() => vault.toggleSelect(node.id)}
                    onMenu={(event) => openMenu(event, node)}
                    onDragStart={() => {
                      const ids = vault.selected.includes(node.id) ? vault.selected : [node.id];
                      beginDrag(ids);
                    }}
                    onDropOnFolder={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      void handleDrop(node.id, event.dataTransfer, true);
                    }}
                    onDragOverFolder={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      vault.setDropTarget(node.id);
                    }}
                  />
                ))}
              </ul>
            ) : (
              <div className="overflow-hidden rounded-xl border border-line">
                <div className="hidden grid-cols-[1fr_9rem_6rem] gap-3 border-b border-line px-3 py-2 text-xs font-medium text-faint sm:grid">
                  <span>Name</span>
                  <span>Modified</span>
                  <span className="text-right">Size</span>
                </div>
                <ul>
                  {listing.map((node) => (
                    <FileRow
                      key={node.id}
                      node={node}
                      nodes={vault.nodes}
                      selected={vault.selected.includes(node.id)}
                      dropTarget={vault.dropTargetId === node.id}
                      showPath={Boolean(vault.query) || vault.view !== "drive"}
                      onOpen={() => openNode(node)}
                      onToggle={() => vault.toggleSelect(node.id)}
                      onMenu={(event) => openMenu(event, node)}
                      onDragStart={() => {
                        const ids = vault.selected.includes(node.id) ? vault.selected : [node.id];
                        beginDrag(ids);
                      }}
                      onDropOnFolder={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        void handleDrop(node.id, event.dataTransfer, true);
                      }}
                      onDragOverFolder={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        vault.setDropTarget(node.id);
                      }}
                    />
                  ))}
                </ul>
              </div>
            )}
          </main>
          {preview ? (
            <PreviewPane
              node={preview}
              location={pathLabel(vault.nodes, preview.parentId)}
              onClose={() => vault.setPreview(null)}
              onDownload={() => void downloadIds([preview.id])}
              onRename={() => {
                setRenameId(preview.id);
                setRenameValue(preview.name);
              }}
              onTrash={() => void vault.trash([preview.id])}
            />
          ) : null}
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        multiple
        className="sr-only"
        onChange={(event) => {
          const plans = plansFromFileList(event.target.files);
          event.target.value = "";
          void runImport(plans, vault.view === "drive" ? vault.folderId : null);
        }}
      />
      <input
        ref={(node) => {
          dirRef.current = node;
          node?.setAttribute("webkitdirectory", "");
          node?.setAttribute("directory", "");
        }}
        type="file"
        multiple
        className="sr-only"
        onChange={(event) => {
          const plans = plansFromFileList(event.target.files);
          event.target.value = "";
          void runImport(plans, vault.view === "drive" ? vault.folderId : null);
        }}
      />

      {menu && menuNodes.length ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          nodes={menuNodes}
          inTrash={inTrash || menuNodes.every((node) => node.trashedAt)}
          onClose={() => setMenu(null)}
          onOpen={() => {
            const node = menuNodes[0];
            if (node) openNode(node);
            setMenu(null);
          }}
          onDownload={() => {
            void downloadIds(menu.ids);
            setMenu(null);
          }}
          onRename={() => {
            const node = menuNodes[0];
            if (!node) return;
            setRenameId(node.id);
            setRenameValue(node.name);
            setMenu(null);
          }}
          onStar={() => {
            void vault.toggleStar(menu.ids);
            setMenu(null);
          }}
          onTrash={() => {
            void vault.trash(menu.ids);
            setMenu(null);
          }}
          onRestore={() => {
            void vault.restore(menu.ids);
            setMenu(null);
          }}
          onForever={() => {
            vault.selectOnly(null);
            useVault.setState({ selected: menu.ids });
            setConfirm("forever");
            setMenu(null);
          }}
        />
      ) : null}

      <Modal open={folderOpen} onOpenChange={setFolderOpen} title="New folder" description="Created in the folder you are viewing.">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void vault.createFolder(folderName, vault.view === "drive" ? vault.folderId : null).then((error) => {
              if (error) toast.error(error);
              else {
                toast.success("Folder created");
                setFolderOpen(false);
              }
            });
          }}
        >
          <Field label="Name">
            <input className={fieldClass} value={folderName} onChange={(event) => setFolderName(event.target.value)} autoFocus />
          </Field>
          <Button type="submit">Create folder</Button>
        </form>
      </Modal>

      <Modal
        open={Boolean(renameId)}
        onOpenChange={(open) => {
          if (!open) setRenameId(null);
        }}
        title="Rename"
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!renameId) return;
            void vault.rename(renameId, renameValue).then((error) => {
              if (error) toast.error(error);
              else setRenameId(null);
            });
          }}
        >
          <Field label="Name">
            <input className={fieldClass} value={renameValue} onChange={(event) => setRenameValue(event.target.value)} autoFocus />
          </Field>
          <Button type="submit">Save name</Button>
        </form>
      </Modal>

      <Modal
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
        title={confirm === "pull" ? "Replace matching files?" : confirm === "empty" ? "Empty trash?" : "Delete forever?"}
        description={
          confirm === "pull"
            ? "GitHub becomes the copy for files it already has. Files that are only on this device are kept."
            : "This removes the files from this device. The next GitHub sync drops them from the private repo too."
        }
      >
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() => {
              if (confirm === "empty") void vault.emptyTrash();
              if (confirm === "forever") void vault.deleteForever(vault.selected);
              if (confirm === "pull") {
                void vault.pull().then((error) => {
                  if (error) toast.error(error);
                  else toast.success("Pulled from GitHub");
                });
              }
              setConfirm(null);
            }}
          >
            {confirm === "pull" ? "Pull from GitHub" : "Delete"}
          </Button>
          <Button variant="ghost" onClick={() => setConfirm(null)}>
            Cancel
          </Button>
        </div>
      </Modal>

      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} onPull={() => setConfirm("pull")} />
    </div>
  );
}

function MenuItem({ onSelect, icon, label }: { onSelect: () => void; icon: ReactNode; label: string }) {
  return (
    <DropdownMenu.Item
      onSelect={onSelect}
      className="flex h-10 cursor-pointer items-center gap-2 rounded-lg px-3 text-sm outline-none data-[highlighted]:bg-fg/10"
    >
      {icon}
      {label}
    </DropdownMenu.Item>
  );
}

function Crumb({
  label,
  onClick,
  onDrop,
}: {
  label: string;
  onClick: () => void;
  onDrop: (event: DragEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      className="max-w-40 truncate rounded-md px-1 hover:text-fg"
      onClick={onClick}
      onDragOver={(event) => event.preventDefault()}
      onDrop={onDrop}
    >
      {label}
    </button>
  );
}

function StorageMeter({ used, nodes }: { used: number; nodes: VaultNode[] }) {
  const pct = Math.min(100, LOCAL_QUOTA === 0 ? 0 : (used / LOCAL_QUOTA) * 100);
  const groups = new Map<FileCategory, number>();
  for (const node of nodes) {
    if (node.kind !== "file") continue;
    const key = categoryOf(node.mime, node.name);
    groups.set(key, (groups.get(key) ?? 0) + node.size);
  }
  return (
    <div>
      <div className="mb-2 flex items-center justify-between text-xs text-muted">
        <span>This device</span>
        <span className="tabular-nums">
          {formatBytes(used)} / {formatBytes(LOCAL_QUOTA)}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-fg/10">
        <div className={cn("h-full rounded-full", pct > 90 ? "bg-danger" : "bg-teal")} style={{ width: `${pct}%` }} />
      </div>
      <ul className="mt-3 space-y-1 text-xs text-faint">
        {[...groups.entries()].map(([label, size]) => (
          <li key={label} className="flex justify-between gap-3">
            <span>{label}</span>
            <span className="tabular-nums">{formatBytes(size)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function FileCard(props: ItemProps) {
  const { node, selected, dropTarget, showPath, nodes } = props;
  return (
    <li>
      <article
        data-folder={node.kind === "folder" ? node.id : undefined}
        draggable
        onDragStart={(event) => {
          props.onDragStart();
          event.dataTransfer.setData("application/x-maxvault", node.id);
          event.dataTransfer.effectAllowed = "move";
        }}
        onDragEnd={() => {
          endDrag();
          useVault.getState().setDropTarget(null);
        }}
        onContextMenu={(event) => props.onMenu(event)}
        onDragOver={node.kind === "folder" ? props.onDragOverFolder : undefined}
        onDrop={node.kind === "folder" ? props.onDropOnFolder : undefined}
        className={cn(
          "rounded-xl border bg-deep p-3",
          selected ? "border-teal" : "border-line",
          dropTarget && "border-teal",
        )}
      >
        <div className="mb-3 flex items-start justify-between gap-2">
          <SelectDot selected={selected} onToggle={props.onToggle} />
          {node.starred ? <Star className="size-4 fill-teal text-teal" /> : <span className="size-4" />}
        </div>
        <button type="button" onClick={props.onOpen} className="block w-full text-left">
          <div className="mb-3 grid h-16 place-items-center overflow-hidden rounded-lg bg-ink">
            {node.kind === "file" && node.mime.startsWith("image/") ? (
              <Thumb node={node} />
            ) : (
              <TypeIcon node={node} className="size-7" />
            )}
          </div>
          <span className="block truncate text-sm font-medium">{node.name}</span>
          <span className="mt-1 block truncate text-xs text-muted">
            {showPath ? pathLabel(nodes, node.parentId) : node.kind === "folder" ? "Folder" : formatBytes(node.size)}
            {node.localOnly ? " · On this device" : ""}
          </span>
        </button>
      </article>
    </li>
  );
}

function FileRow(props: ItemProps) {
  const { node, selected, dropTarget, showPath, nodes } = props;
  return (
    <li>
      <article
        data-folder={node.kind === "folder" ? node.id : undefined}
        draggable
        onDragStart={(event) => {
          props.onDragStart();
          event.dataTransfer.setData("application/x-maxvault", node.id);
          event.dataTransfer.effectAllowed = "move";
        }}
        onDragEnd={() => {
          endDrag();
          useVault.getState().setDropTarget(null);
        }}
        onContextMenu={(event) => props.onMenu(event)}
        onDragOver={node.kind === "folder" ? props.onDragOverFolder : undefined}
        onDrop={node.kind === "folder" ? props.onDropOnFolder : undefined}
        className={cn(
          "grid grid-cols-[auto_1fr_auto] items-center gap-3 border-b border-line px-3 py-2 last:border-b-0 sm:grid-cols-[auto_1fr_9rem_6rem]",
          selected && "bg-fg/5",
          dropTarget && "bg-teal/10",
        )}
      >
        <SelectDot selected={selected} onToggle={props.onToggle} />
        <button type="button" onClick={props.onOpen} className="flex min-w-0 items-center gap-3 text-left">
          <TypeIcon node={node} />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium">{node.name}</span>
            {showPath ? <span className="block truncate text-xs text-muted">{pathLabel(nodes, node.parentId)}</span> : null}
          </span>
        </button>
        <span className="hidden text-xs text-muted sm:block">
          {formatDistanceToNow(node.updatedAt, { addSuffix: true })}
        </span>
        <span className="text-right text-xs text-muted tabular-nums">
          {node.kind === "folder" ? "—" : formatBytes(node.size)}
        </span>
      </article>
    </li>
  );
}

type ItemProps = {
  node: VaultNode;
  nodes: VaultNode[];
  selected: boolean;
  dropTarget: boolean;
  showPath: boolean;
  onOpen: () => void;
  onToggle: () => void;
  onMenu: (event: { clientX: number; clientY: number; preventDefault: () => void }) => void;
  onDragStart: () => void;
  onDropOnFolder: (event: DragEvent<HTMLElement>) => void;
  onDragOverFolder: (event: DragEvent<HTMLElement>) => void;
};

function SelectDot({ selected, onToggle }: { selected: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-label={selected ? "Deselect" : "Select"}
      aria-pressed={selected}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className={cn(
        "inline-flex size-6 items-center justify-center rounded-full border",
        selected ? "border-teal bg-teal text-ink" : "border-line text-transparent hover:border-teal",
      )}
    >
      <Check className="size-3.5" />
    </button>
  );
}

function Thumb({ node }: { node: VaultNode }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (node.size > 1_500_000) return;
    let active = true;
    let current: string | null = null;
    void getBlob(node.id).then((data) => {
      if (!active || !data) return;
      current = URL.createObjectURL(new Blob([data], { type: node.mime || "application/octet-stream" }));
      setUrl(current);
    });
    return () => {
      active = false;
      if (current) URL.revokeObjectURL(current);
    };
  }, [node.id, node.mime, node.size, node.updatedAt]);
  if (!url) return <TypeIcon node={node} className="size-7" />;
  return <img src={url} alt="" className="h-16 w-full object-cover" />;
}

function PreviewPane({
  node,
  location,
  onClose,
  onDownload,
  onRename,
  onTrash,
}: {
  node: VaultNode;
  location: string;
  onClose: () => void;
  onDownload: () => void;
  onRename: () => void;
  onTrash: () => void;
}) {
  return (
    <aside className="fixed inset-0 z-40 flex flex-col overflow-y-auto border-line bg-deep p-4 lg:static lg:z-auto lg:w-96 lg:shrink-0 lg:border-l lg:bg-bg">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate font-display text-3xl text-fg">{node.name}</h2>
          <p className="truncate text-xs text-muted">{location}</p>
        </div>
        <button type="button" aria-label="Close preview" className="inline-flex size-11 items-center justify-center rounded-full hover:bg-fg/10" onClick={onClose}>
          <X className="size-4" />
        </button>
      </div>
      <MediaBlock node={node} />
      <dl className="mt-4 space-y-2 text-sm">
        <Row label="Size" value={formatBytes(node.size)} />
        <Row label="Type" value={node.mime || "File"} />
        <Row label="Updated" value={formatDistanceToNow(node.updatedAt, { addSuffix: true })} />
        {node.localOnly ? <Row label="GitHub" value={node.localOnlyReason || "On this device only"} /> : null}
      </dl>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" onClick={onDownload}>
          <Download className="size-4" /> Download
        </Button>
        <Button size="sm" variant="ghost" onClick={onRename}>
          <Pencil className="size-4" /> Rename
        </Button>
        <Button size="sm" variant="danger" onClick={onTrash}>
          <Trash2 className="size-4" /> Trash
        </Button>
      </div>
    </aside>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3 border-t border-line py-2">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 truncate text-right">{value}</dd>
    </div>
  );
}

function MediaBlock({ node }: { node: VaultNode }) {
  const kind = previewKind(node);
  const [url, setUrl] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    let current: string | null = null;
    setUrl(null);
    setText(null);
    if (node.size === 0) {
      setText("This file is empty.");
      return;
    }
    void getBlob(node.id).then((data) => {
      if (!active || !data) return;
      if (kind === "text") {
        const slice = data.byteLength > 200_000 ? data.slice(0, 200_000) : data;
        const decoded = new TextDecoder().decode(slice);
        setText(data.byteLength > 200_000 ? `${decoded}\n\nPreview truncated.` : decoded);
        return;
      }
      current = URL.createObjectURL(new Blob([data], { type: node.mime || "application/octet-stream" }));
      setUrl(current);
    });
    return () => {
      active = false;
      if (current) URL.revokeObjectURL(current);
    };
  }, [node.id, node.mime, node.size, node.updatedAt, kind]);

  if (kind === "text") {
    return (
      <pre className="max-h-80 overflow-auto rounded-lg bg-ink p-3 text-xs leading-relaxed text-fg">{text ?? "Loading preview"}</pre>
    );
  }
  if (kind === "image" && url) return <img src={url} alt={node.name} className="max-h-80 w-full rounded-lg object-contain" />;
  if (kind === "audio" && url) return <audio controls src={url} className="w-full" />;
  if (kind === "video" && url) return <video controls src={url} className="max-h-80 w-full rounded-lg" />;
  if (kind === "pdf" && url) return <iframe title={node.name} src={url} className="h-80 w-full rounded-lg bg-fg" />;
  if (kind === "none") return <p className="rounded-lg bg-ink p-4 text-sm text-muted">No preview for this file type. Download it to open it locally.</p>;
  return <p className="text-sm text-muted">Loading preview</p>;
}

function EmptyState({ view, searching, onUpload }: { view: VaultView; searching: boolean; onUpload: () => void }) {
  const copy = searching
    ? "Nothing matches that search."
    : view === "trash"
      ? "Trash is empty."
      : view === "starred"
        ? "Star a file to keep it here."
        : view === "recent"
          ? "Files you change show up here."
          : "This folder is empty. Drop files here or upload them.";
  return (
    <div className="grid place-items-center rounded-xl border border-dashed border-line px-6 py-16 text-center">
      <div>
        <p className="text-sm text-muted">{copy}</p>
        {view === "drive" && !searching ? (
          <Button className="mt-4" onClick={onUpload}>
            <Upload className="size-4" /> Upload files
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function ContextMenu({
  x,
  y,
  nodes,
  inTrash,
  onClose,
  onOpen,
  onDownload,
  onRename,
  onStar,
  onTrash,
  onRestore,
  onForever,
}: {
  x: number;
  y: number;
  nodes: VaultNode[];
  inTrash: boolean;
  onClose: () => void;
  onOpen: () => void;
  onDownload: () => void;
  onRename: () => void;
  onStar: () => void;
  onTrash: () => void;
  onRestore: () => void;
  onForever: () => void;
}) {
  useEffect(() => {
    const close = () => onClose();
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [onClose]);
  const starred = nodes.every((node) => node.starred);
  return (
    <div
      className="fixed z-50 w-52 rounded-2xl border border-line bg-deep p-2 shadow-2xl"
      style={{ left: x, top: y }}
      onClick={(event) => event.stopPropagation()}
    >
      <ContextButton onClick={onOpen}>Open</ContextButton>
      <ContextButton onClick={onDownload}>Download</ContextButton>
      {nodes.length === 1 ? <ContextButton onClick={onRename}>Rename</ContextButton> : null}
      <ContextButton onClick={onStar}>{starred ? "Unstar" : "Star"}</ContextButton>
      {inTrash ? <ContextButton onClick={onRestore}>Restore</ContextButton> : <ContextButton onClick={onTrash}>Move to trash</ContextButton>}
      {inTrash ? <ContextButton onClick={onForever}>Delete forever</ContextButton> : null}
    </div>
  );
}

function ContextButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex h-10 w-full items-center rounded-lg px-3 text-left text-sm hover:bg-fg/10">
      {children}
    </button>
  );
}

function LockScreen() {
  const unlock = useVault((state) => state.unlock);
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState("");
  return (
    <main className="grid min-h-dvh place-items-center bg-bg px-4">
      <form
        className="w-full max-w-md rounded-xl border border-line bg-deep p-6"
        onSubmit={(event) => {
          event.preventDefault();
          void unlock(passcode).then((ok) => {
            if (!ok) setError("That passcode does not match.");
          });
        }}
      >
        <img src={logoUrl} alt="" className="h-12 w-auto" />
        <h1 className="mt-4 font-display text-4xl text-fg">Unlock MAXVAULT</h1>
        <p className="mt-1 text-sm text-muted">This browser asks for your vault passcode before showing files.</p>
        <Field label="Passcode">
          <input
            className={fieldClass}
            type="password"
            value={passcode}
            autoFocus
            onChange={(event) => setPasscode(event.target.value)}
          />
        </Field>
        {error ? <p className="mb-3 text-sm text-danger">{error}</p> : null}
        <Button type="submit" className="w-full">
          <Lock className="size-4" /> Unlock
        </Button>
      </form>
    </main>
  );
}

function SettingsDialog({
  open,
  onOpenChange,
  onPull,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPull: () => void;
}) {
  const github = useVault((state) => state.github);
  const sync = useVault((state) => state.sync);
  const connectGithub = useVault((state) => state.connectGithub);
  const createRepo = useVault((state) => state.createRepo);
  const disconnectGithub = useVault((state) => state.disconnectGithub);
  const setAutoSync = useVault((state) => state.setAutoSync);
  const push = useVault((state) => state.push);
  const setPasscode = useVault((state) => state.setPasscode);
  const clearPasscode = useVault((state) => state.clearPasscode);
  const [token, setToken] = useState("");
  const [repoRef, setRepoRef] = useState("");
  const [repoName, setRepoName] = useState("maxvault-files");
  const [passcodeInput, setPasscodeInput] = useState("");
  const [showToken, setShowToken] = useState(false);

  useEffect(() => {
    if (!open) return;
    setToken(github.token);
    setRepoRef(github.owner && github.repo ? `${github.owner}/${github.repo}` : "");
    setPasscodeInput("");
  }, [open, github.token, github.owner, github.repo]);

  const repoBytes = (github.repoSizeKb ?? 0) * 1024;
  const resetLabel =
    github.rate && github.rate.reset
      ? formatDistanceToNow(github.rate.reset * 1000, { addSuffix: true })
      : null;

  return (
    <Modal
      wide
      open={open}
      onOpenChange={onOpenChange}
      title="Vault and GitHub"
      description="The token stays in this browser and is sent only to api.github.com."
    >
      <section className="mb-6">
        <h3 className="mb-2 text-sm font-semibold">Passcode</h3>
        <p className="mb-3 text-sm text-muted">Optional lock for this browser. It does not encrypt files.</p>
        <Field label="New passcode">
          <input className={fieldClass} type="password" value={passcodeInput} onChange={(event) => setPasscodeInput(event.target.value)} />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            onClick={() => {
              if (passcodeInput.trim().length < 4) {
                toast.error("Use at least 4 characters.");
                return;
              }
              void setPasscode(passcodeInput.trim()).then(() => {
                toast.success("Passcode saved for this browser");
                setPasscodeInput("");
              });
            }}
          >
            Save passcode
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              if (!passcodeInput) {
                toast.error("Enter the current passcode to remove it.");
                return;
              }
              void clearPasscode(passcodeInput).then((ok) => {
                if (!ok) toast.error("Passcode did not match.");
                else {
                  toast.success("Passcode removed");
                  setPasscodeInput("");
                }
              });
            }}
          >
            Remove passcode
          </Button>
        </div>
      </section>

      <section className="mb-6 border-t border-line pt-4">
        <h3 className="mb-2 text-sm font-semibold">Private repository</h3>
        <Field label="Personal access token">
          <div className="flex gap-2">
            <input
              className={fieldClass}
              type={showToken ? "text" : "password"}
              value={token}
              autoComplete="off"
              placeholder="github_pat_…"
              onChange={(event) => setToken(event.target.value)}
            />
            <Button type="button" variant="ghost" size="sm" onClick={() => setShowToken((value) => !value)}>
              {showToken ? "Hide" : "Show"}
            </Button>
          </div>
        </Field>
        <Field label="Repository">
          <input
            className={fieldClass}
            value={repoRef}
            placeholder="owner/maxvault-files"
            onChange={(event) => setRepoRef(event.target.value)}
          />
        </Field>
        <div className="mb-4 flex flex-wrap gap-2">
          <Button
            size="sm"
            onClick={() => {
              const parsed = parseRepoRef(repoRef);
              if (!token.trim() || !parsed) {
                toast.error("Add a token and a repository as owner/name.");
                return;
              }
              void connectGithub(token, parsed.owner, parsed.repo).then((error) => {
                if (error) toast.error(error);
                else toast.success("Private repository connected");
              });
            }}
          >
            Connect
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              if (!token.trim()) {
                toast.error("Add a token first.");
                return;
              }
              void createRepo(token, repoName).then((error) => {
                if (error) toast.error(error);
                else {
                  toast.success("Private repository created");
                  setRepoRef(`${useVault.getState().github.owner}/${useVault.getState().github.repo}`);
                }
              });
            }}
          >
            Create private repo
          </Button>
          {github.connected ? (
            <Button size="sm" variant="danger" onClick={() => disconnectGithub()}>
              Disconnect
            </Button>
          ) : null}
        </div>
        <Field label="Name for a new repository">
          <input className={fieldClass} value={repoName} onChange={(event) => setRepoName(event.target.value)} />
        </Field>
        <div className="mb-4 flex items-center justify-between gap-3">
          <span className="text-sm">Auto-sync after changes</span>
          <button
            type="button"
            role="switch"
            aria-checked={github.autoSync}
            disabled={!github.connected}
            onClick={() => setAutoSync(!github.autoSync)}
            className={cn("h-7 w-12 rounded-full p-1 disabled:opacity-40", github.autoSync ? "bg-teal" : "bg-fg/20")}
          >
            <span className={cn("block size-5 rounded-full bg-fg transition-transform duration-150", github.autoSync && "translate-x-5")} />
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={!github.connected || sync.running}
            onClick={() => {
              void push().then((message) => {
                if (!message) toast.success("Mirrored to GitHub");
                else if (message.startsWith("Synced")) toast.success(message);
                else toast.error(message);
              });
            }}
          >
            Push to GitHub
          </Button>
          <Button size="sm" variant="ghost" disabled={!github.connected || sync.running} onClick={onPull}>
            Pull from GitHub
          </Button>
        </div>
        {github.connected ? (
          <p className="mt-3 text-xs text-muted">
            Signed in as {github.login}. Branch {github.branch}.
            {github.rate && github.rate.remaining >= 0
              ? ` ${github.rate.remaining} of ${github.rate.limit} API requests left${resetLabel ? `, resets ${resetLabel}` : ""}.`
              : ""}
            {repoBytes > GITHUB_REPO_SOFT
              ? ` Repository is ${formatBytes(repoBytes)}, past the ${formatBytes(GITHUB_REPO_SOFT)} size GitHub recommends.`
              : github.repoSizeKb !== null
                ? ` Repository size ${formatBytes(repoBytes)}.`
                : ""}
          </p>
        ) : null}
      </section>

      <section className="border-t border-line pt-4">
        <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
          <AlertTriangle className="size-4 text-copper" /> GitHub limits
        </h3>
        <ul className="space-y-2 text-sm text-muted">
          <li>Only private repositories. A public repo is refused on every sync.</li>
          <li>GitHub rejects any one file at or above 100 MB.</li>
          <li>
            Files over {formatBytes(GITHUB_SYNC_MAX)} stay on this device. The browser must base64-encode each Git blob, and larger uploads stall.
          </li>
          <li>This device keeps up to {formatBytes(LOCAL_QUOTA)}, with a per-file cap of 80 MB.</li>
          <li>GitHub recommends repositories under about 1 GB. History is not garbage-collected from here.</li>
          <li>Authenticated calls are limited to 5,000 per hour. One sync uses one request per uploaded file, plus a few for the commit.</li>
          <li>Git LFS is not available from the browser.</li>
        </ul>
      </section>
    </Modal>
  );
}
