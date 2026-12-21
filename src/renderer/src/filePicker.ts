/**
 * Opens the system file chooser through an out-of-layout `<input type="file">`, cleaning it up
 * whether the User picks files or cancels (#4853).
 */
export function pickFiles({
  accept,
  multiple = false,
  onPick,
  onCancel,
}: {
  accept?: string;
  multiple?: boolean;
  onPick(files: File[]): void;
  onCancel?(): void;
}): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "file";
  if (accept) input.accept = accept;
  input.multiple = multiple;
  input.hidden = true;
  input.tabIndex = -1;
  input.setAttribute("aria-hidden", "true");
  input.style.display = "none";
  input.addEventListener(
    "change",
    () => {
      const files = Array.from(input.files ?? []);
      input.remove();
      if (files.length > 0) onPick(files);
    },
    { once: true },
  );
  input.addEventListener(
    "cancel",
    () => {
      input.remove();
      onCancel?.();
    },
    { once: true },
  );
  document.body.append(input);
  input.click();
  return input;
}
