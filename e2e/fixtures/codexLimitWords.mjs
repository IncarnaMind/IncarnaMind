/** When the stand-in's plan resets: 21:51 four days from now, in this computer's time. */
const RESETS = new Date();
RESETS.setDate(RESETS.getDate() + 4);
RESETS.setHours(21, 51, 0, 0);

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const nth = (day) =>
  day % 100 >= 11 && day % 100 <= 13
    ? `${day}th`
    : `${day}${{ 1: "st", 2: "nd", 3: "rd" }[day % 10] ?? "th"}`;

/** What Codex 0.170.0 says of a ChatGPT plan at its limit, as recorded on 22 December 2026 (#4995). */
export const LIMIT_WORDS = `You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at ${MONTHS[RESETS.getMonth()]} ${nth(RESETS.getDate())}, ${RESETS.getFullYear()} 9:51 PM.`;
