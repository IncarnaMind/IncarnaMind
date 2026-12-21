import type { Plugin } from "vite";

export interface BundledPackageEntry {
  name: string;
  version: string;
  license: string;
  url: string | null;
  text: string;
}

export function cleanModuleId(id: string): string;
export function findPackageDir(filePath: string, rootDir: string): string | null;
export function readPackageNotice(packageDir: string): BundledPackageEntry;
export function formatBundledNotices(entries: readonly BundledPackageEntry[]): string;
export function bundledNoticeProblems(
  given: string,
  packages: readonly { name: string; version: string }[],
): string[];
export function createBundledNoticesCollector(rootDir: string): {
  plugin(targetName: string): Plugin;
};
