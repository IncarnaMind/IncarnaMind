/**
 * The Library's database found damaged while the app runs, as this window shows it: one notice in
 * place of one for every call that failed on it. `LibraryDamageNotice` draws it.
 */
import { create } from "zustand";
import type { LibraryDamage } from "../../core/api";
import { core } from "./core";
import { type ErrorNotice, useNotices } from "./notices";

interface LibraryDamageState {
  damage: LibraryDamage | null;
  /** The User dismissed it: what fails from then on says so itself. */
  dismissed: boolean;
}

export const useLibraryDamage = create<LibraryDamageState>()(() => ({
  damage: null,
  dismissed: false,
}));

const isAboutDamage = (notice: ErrorNotice) => notice.reason === "error.system.corrupt";

function show(damage: LibraryDamage | null): void {
  if (!damage || useLibraryDamage.getState().dismissed) return;
  useLibraryDamage.setState({ damage });
  const { errors, dismissError } = useNotices.getState();
  for (const notice of errors.filter(isAboutDamage)) dismissError(notice.id);
}

const report = (error: unknown) => useNotices.getState().showError(error);

core.on("library.damaged", show);
core.libraryDamage().then(show).catch(report);

let asked = false;
useNotices.subscribe(({ errors }) => {
  const { damage, dismissed } = useLibraryDamage.getState();
  if (dismissed || !errors.some(isAboutDamage)) return;
  if (damage) show(damage);
  else if (!asked) {
    asked = true;
    core.libraryDamageFound().then(show).catch(report);
  }
});

export const dismissDamage = () => useLibraryDamage.setState({ damage: null, dismissed: true });
