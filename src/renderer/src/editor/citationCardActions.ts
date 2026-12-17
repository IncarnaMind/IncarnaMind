import type { CommandId } from "../../../shared/commands";

export function citationCardActions(options: {
  wording: boolean;
  update: boolean;
  checkAgain: boolean;
  keep: boolean;
  pageChecked: boolean;
  open: boolean;
  remove: boolean;
  signOff: boolean;
  signed: boolean;
}) {
  let slots = options.wording ? 1 : 2;
  const take = (available: boolean) => {
    if (!available || slots === 0) return false;
    slots -= 1;
    return true;
  };
  const update = take(options.update);
  const checkAgain = take(options.checkAgain);
  const keep = take(options.keep);
  const pageChecked = take(options.pageChecked);
  const open = take(options.open && !options.update && !options.keep);
  const remove = take(options.remove);
  const signOff = take(options.signOff);
  const without: CommandId[] = [];
  if (update) without.push("citation.update");
  if (keep) without.push("citation.keepOld");
  if (pageChecked) without.push("citation.pageChecked");
  if (open) without.push("citation.open");
  if (remove) without.push("citation.remove");
  if (signOff) without.push(options.signed ? "citation.signOffRemove" : "citation.signOff");
  return { update, checkAgain, keep, pageChecked, open, remove, signOff, without };
}
