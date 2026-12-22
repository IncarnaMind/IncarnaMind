/** How far the system's window buttons reach into the top band from each side. */
export function windowButtonsReach(): { left: number; right: number } {
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;height:0;visibility:hidden";
  document.body.append(probe);
  const reach = (name: string) => {
    probe.style.width = `var(${name})`;
    return probe.offsetWidth;
  };
  const reaches = { left: reach("--window-buttons-left"), right: reach("--window-buttons-right") };
  probe.remove();
  return reaches;
}
