import { createWriteStream } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { xlsxOf } from "../../tests/helpers/office";
import { buildPdf } from "../../tests/helpers/pdf";

const SCANS = join(__dirname, "../../tests/fixtures/scans");

export const PDF_NAME = "Harbour survey (60 pages).pdf";
export const PDF_NEEDLE = "The north quay holds fourteen berths for cargo vessels.";
export const LATE_PDF_NAME = "Dredging log (scans).pdf";
export const WORKBOOK_NAME = "Fleet model (40 columns).xlsx";
export const BIG_TEXT_NAME = "Harbour log (30 MB).txt";
export const BIG_TEXT_NEEDLE =
  "Midway entry: the pilot boat Kestrel logged its ten-thousandth tow.";

const hms = (seconds: number) => {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}.000`;
};

const SPEAKERS = ["Harbour Master", "Pilot", "Dispatcher", "Engineer", "Inspector"];

/** Ten meeting Transcripts of an hour each, a cue every 8 seconds. */
export async function writeHourTranscripts(dir: string): Promise<string[]> {
  const paths: string[] = [];
  for (let n = 1; n <= 10; n += 1) {
    const lines = ["WEBVTT", ""];
    for (let cue = 0; cue < 450; cue += 1) {
      const speaker = SPEAKERS[(cue + n) % SPEAKERS.length];
      const text =
        cue === 3
          ? `Meeting ${n} decision: berth ${n} moves its first sailing to ${6 + (n % 4)}:15 from next week.`
          : `In meeting ${n}, minute ${Math.floor((cue * 8) / 60)}, the ${speaker} went over tide windows, crane rosters and the freight queue at ramp ${(cue % 7) + 1}.`;
      lines.push(`${hms(cue * 8)} --> ${hms(cue * 8 + 7)}`, `<v ${speaker}>${text}`, "");
    }
    const path = join(dir, `Operations meeting ${String(n).padStart(2, "0")}.vtt`);
    await writeFile(path, lines.join("\n"));
    paths.push(path);
  }
  return paths;
}

/**
 * A PDF of `pages` pages whose pages from `scanFrom` to `scanTo` are scans, and the stand-in's
 * script that reads them, keyed by page number.
 */
async function scannedPdf(pages: number, scanFrom: number, scanTo: number, first: string) {
  const picture = await readFile(join(SCANS, "en-clean.jpg"));
  const pdf = buildPdf(
    Array.from({ length: pages }, (_, index) => {
      const page = index + 1;
      if (page >= scanFrom && page <= scanTo) return { scan: picture };
      return {
        lines: [
          page === 1 ? first : `Survey page ${page}: soundings along the outer breakwater.`,
          `Page ${page} lists the depth at mean low water and the date it was taken.`,
        ],
      };
    }),
  );
  const script: Record<string, { lines: { text: string }[] }> = {};
  for (let page = scanFrom; page <= scanTo; page += 1) {
    script[String(page)] = {
      lines: [{ text: `Scanned page ${page}: the dredger cleared ${page * 10} cubic metres.` }],
    };
  }
  return { pdf, script };
}

export async function writeDayFiles(dir: string): Promise<{
  transcripts: string[];
  pdf: string;
  latePdf: string;
  workbook: string;
  bigText: string;
  scans: string;
}> {
  const transcripts = await writeHourTranscripts(dir);
  const survey = await scannedPdf(60, 21, 40, PDF_NEEDLE);
  const pdf = join(dir, PDF_NAME);
  await writeFile(pdf, survey.pdf);
  const log = await scannedPdf(30, 1, 30, "");
  const latePdf = join(dir, LATE_PDF_NAME);
  await writeFile(latePdf, log.pdf);
  const scans = join(dir, "scans.json");
  await writeFile(scans, JSON.stringify({ pages: { ...log.script, ...survey.script } }));

  const header = Array.from({ length: 40 }, (_, c) => `Column ${c + 1}`);
  const rows = Array.from({ length: 300 }, (_, r) =>
    Array.from({ length: 40 }, (_, c) => (c === 0 ? `Vessel ${r + 1}` : (r + 1) * (c + 1))),
  );
  const workbook = join(dir, WORKBOOK_NAME);
  await writeFile(
    workbook,
    xlsxOf([
      { name: "Fleet", rows: [header, ...rows] },
      { name: "Rates", rows: [["Rate"], [12]], state: "hidden" },
      { name: "Payroll", rows: [["Salary"], [99]], state: "veryHidden" },
    ]),
  );

  const bigText = join(dir, BIG_TEXT_NAME);
  await new Promise<void>((resolve, reject) => {
    const out = createWriteStream(bigText);
    out.on("error", reject);
    out.on("finish", () => resolve());
    const line = (n: number) =>
      n === 150_000
        ? `${BIG_TEXT_NEEDLE}\n`
        : `Entry ${n}: the tug Osprey moved a bulk carrier from anchorage ${n % 40} to berth ${n % 14}.\n`;
    let n = 0;
    let written = 0;
    const write = () => {
      let ok = true;
      while (ok && written < 30 * 1024 * 1024) {
        const text = line(n);
        n += 1;
        written += Buffer.byteLength(text);
        ok = out.write(text);
      }
      if (written >= 30 * 1024 * 1024) out.end();
      else out.once("drain", write);
    };
    write();
  });
  return { transcripts, pdf, latePdf, workbook, bigText, scans };
}
