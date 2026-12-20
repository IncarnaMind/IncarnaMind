import type { VersionsApi } from "../versions/types";
import { type AgentsCoreApi, agentsCoreApiMethods } from "./coreApiAgents";
import { type ChecksCoreApi, checksCoreApiMethods } from "./coreApiChecks";
import { type DocumentsCoreApi, documentsCoreApiMethods } from "./coreApiDocuments";
import { type LibraryCoreApi, libraryCoreApiMethods } from "./coreApiLibrary";
import { type MeetingsCoreApi, meetingsCoreApiMethods } from "./coreApiMeetings";
import { type SettingsCoreApi, settingsCoreApiMethods } from "./coreApiSettings";
import type { CoreEventSource } from "./events";

export interface CoreApi
  extends VersionsApi,
    LibraryCoreApi,
    DocumentsCoreApi,
    ChecksCoreApi,
    SettingsCoreApi,
    MeetingsCoreApi,
    AgentsCoreApi {}

/** What the renderer gets on `window.incarnamind`: every method plus events. */
export type CoreBridge = CoreApi & CoreEventSource;

export type CoreApiMethod = keyof CoreApi;

// A Record over every method name: adding a method to CoreApi without listing it here fails the type-check.
const methods: Record<CoreApiMethod, true> = {
  ...libraryCoreApiMethods,
  ...documentsCoreApiMethods,
  ...checksCoreApiMethods,
  ...settingsCoreApiMethods,
  ...meetingsCoreApiMethods,
  ...agentsCoreApiMethods,
  listVersions: true,
  putBackVersion: true,
  readVersionContent: true,
  compareVersionWithCurrent: true,
  renameVersion: true,
};

/** Every method of CoreApi, used to wire the IPC bridge. */
export const coreApiMethods = Object.keys(methods) as CoreApiMethod[];
