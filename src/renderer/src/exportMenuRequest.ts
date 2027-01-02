/**
 * "Export…" in a Mind's menus opens the Export button's own menu, so the one short list of
 * formats is the only place they are chosen: the button of the tab showing the Mind opens
 * its menu when a request for that Mind arrives, if it comes soon enough to be the one asked.
 */
import { create } from "zustand";

/** A request older than this was for a Mind that never showed its Export button. */
const FRESH_MS = 3000;

interface Request {
  mindId: string;
  groupId?: string;
  at: number;
}

export const useExportMenuRequests = create<{ request: Request | null }>()(() => ({
  request: null,
}));

export const requestExportMenu = (mindId: string, groupId?: string) =>
  useExportMenuRequests.setState({
    request: { mindId, ...(groupId !== undefined && { groupId }), at: Date.now() },
  });

/** Takes the request for this Mind (and group, when named), once: true if there was a fresh one. */
export function takeExportMenuRequest(mindId: string, groupId?: string): boolean {
  const { request } = useExportMenuRequests.getState();
  if (!request || request.mindId !== mindId) return false;
  if (request.groupId !== undefined && request.groupId !== groupId) return false;
  useExportMenuRequests.setState({ request: null });
  return Date.now() - request.at < FRESH_MS;
}

interface CanvasRequest {
  canvasId: string;
  groupId?: string;
  at: number;
}

export const useCanvasExportMenuRequests = create<{ request: CanvasRequest | null }>()(() => ({
  request: null,
}));

export const requestCanvasExportMenu = (canvasId: string, groupId?: string) =>
  useCanvasExportMenuRequests.setState({
    request: { canvasId, ...(groupId !== undefined && { groupId }), at: Date.now() },
  });

export function takeCanvasExportMenuRequest(canvasId: string, groupId?: string): boolean {
  const { request } = useCanvasExportMenuRequests.getState();
  if (!request || request.canvasId !== canvasId) return false;
  if (request.groupId !== undefined && request.groupId !== groupId) return false;
  useCanvasExportMenuRequests.setState({ request: null });
  return Date.now() - request.at < FRESH_MS;
}
