import { shell } from "electron";
import { mailAddressOf } from "../shared/linkAddress";
import { systemBrowser } from "./platform";

/** Opens a link the User pressed: a website in their browser, an e-mail address in their mail app. */
export async function openLink(url: string): Promise<void> {
  if (new URL(url).protocol !== "mailto:") return systemBrowser.open(url);
  const address = mailAddressOf(url);
  if (address === null) throw new Error("Refusing to open an e-mail link without an address.");
  const named = address.split(",").map((each) => encodeURIComponent(each).replace("%40", "@"));
  await shell.openExternal(`mailto:${named.join(",")}`);
}
