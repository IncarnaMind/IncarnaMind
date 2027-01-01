export const VERSION: string;
export function patchBuild(text: string): { status: "already" | "patched"; text: string };
