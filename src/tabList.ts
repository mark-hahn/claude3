// The rules for the list of projects: their order, their default names, and what shows next.
import type { Tab } from "../shared/config.ts";

// Case doesn't count, so "tv" and "TV" are the same name and "Zed" sorts after "alpha".
export const sameName = (a: string, b: string): boolean => a.localeCompare(b, undefined, { sensitivity: "base" }) === 0;
export const byName = (a: Tab, b: Tab): number => a.label.localeCompare(b.label, undefined, { sensitivity: "base" });

// A path's last folder, as the path writes it, on either OS's paths.
export const folderName = (path: string): string => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";

// A folder's path ending in its separator, on either OS's paths.
export function withSeparator(folder: string): string {
  const separator = folder.includes("\\") ? "\\" : "/";
  return folder.endsWith(separator) ? folder : folder + separator;
}

// The folder above this one, on either OS's paths, or "" at the top (/ or a drive's C:\).
export function parentFolder(folder: string): string {
  const separator = folder.includes("\\") ? "\\" : "/";
  const trimmed = folder.replace(/[\\/]+$/, "");
  const cut = trimmed.lastIndexOf(separator);
  if (cut < 0) return "";
  const up = trimmed.slice(0, cut);
  return !up || /^[a-z]:$/i.test(up) ? up + separator : up;
}

// The folders from just under root down to folder, on either OS's paths, or null when folder isn't
// under root.
export function foldersBetween(root: string, folder: string): string[] | null {
  const base = withSeparator(root);
  const separator = base.at(-1)!;
  if (!folder.startsWith(base)) return null;
  const parts = folder.slice(base.length).split(separator);
  return parts.map((_, index) => base + parts.slice(0, index + 1).join(separator));
}

// The projects in the order dragged in the Tabs dialog (ids); one not in it yet, as a new project,
// goes after them by name.
export function inOrder(tabs: Tab[], order: string[]): Tab[] {
  const rank = (tab: Tab): number => (order.includes(tab.id) ? order.indexOf(tab.id) : Infinity);
  return [...tabs].sort((a, b) => rank(a) - rank(b) || byName(a, b));
}

// The id of the tab to show when the one on show (goneId) closed or was deleted: the next open one
// after it in the list before (old), or the last open one when none follows. The first open one
// with nothing to go by, "" with none open.
export function nextTab(list: Tab[], old: Tab[] = [], goneId = ""): string {
  const open = list.filter((tab) => tab.open);
  const at = old.findIndex((tab) => tab.id === goneId);
  if (at < 0) return open[0]?.id ?? "";
  return (old.slice(at + 1).find((tab) => open.some((entry) => entry.id === tab.id)) ?? open.at(-1))?.id ?? "";
}
