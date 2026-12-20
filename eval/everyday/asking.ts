/**
 * Documents and shared helpers for `eval/everyday`, `eval/harness`, and `tests/eval`.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { paragraph, wordFile } from "../../tests/helpers/word";
import { importWordBytes } from "../../tests/helpers/wordMinds";
import type { ChatSettings, readConfig } from "../lib/config";
import type { EvalDocument } from "../lib/evaluationSet";
import type { Library } from "../lib/library";
import type { Log } from "../lib/log";
import type { EverydayCase } from "./cases";

const ROOT = resolve(__dirname, "../..");

/** A request as the harness and everyday evals describe it: which Documents it is asked over is the caller's. */
export type AskedRequest = Omit<EverydayCase, "library">;

/** A public file the evaluation fetches once into the cache, checked against its SHA-256. */
interface FetchedFile {
  key: string;
  url: string;
  file: string;
  sha256: string;
}

/** The two arXiv papers of the owner's own conversation. */
export const PAPERS: readonly FetchedFile[] = [
  {
    key: "graphst",
    url: "https://arxiv.org/pdf/2306.10683v1",
    file: "2306.10683v1.pdf",
    sha256: "295ffa4d0840a1956ea4094473978b01d4e2fb00299eb7fde9e45a300d4958db",
  },
  {
    key: "tutorial",
    url: "https://arxiv.org/pdf/1609.04846v1",
    file: "A Tutorial about Random Neural Networks in Supervised Learning.pdf",
    sha256: "41799311b54eb75bee7011f6d6210cd14a8e3517bf79686dd9acd40569598cfa",
  },
];

/** The State Administration of Foreign Exchange's table of official reserve assets, in Chinese and English, whose cells give the figures of a difference (#1444). */
export const RESERVES: readonly FetchedFile[] = [
  {
    key: "reserves",
    url: "https://www.safe.gov.cn/safe/file/file/20261007/ce2e1161712644ecb5337cb5cf64dcc4.xlsx",
    file: "官方储备资产（2026年）.xlsx",
    sha256: "1d572c50679ca8e6f5bad9f21231986a2d9e61aaf6835117840e19bf9710208b",
  },
];

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function fetchChecked(
  cacheDir: string,
  files: readonly FetchedFile[],
  log: Log,
  pauseMs: number,
): Promise<EvalDocument[]> {
  const folder = join(cacheDir, "everyday");
  await mkdir(folder, { recursive: true });
  const documents: EvalDocument[] = [];
  for (const wanted of files) {
    const path = join(folder, wanted.file);
    if (!existsSync(path) || sha256(await readFile(path)) !== wanted.sha256) {
      log(`Fetching ${wanted.url}`);
      await new Promise((done) => setTimeout(done, pauseMs));
      const response = await fetch(wanted.url, {
        headers: { "User-Agent": "IncarnaMind document evaluation" },
      });
      if (!response.ok) throw new Error(`${wanted.url} answered HTTP ${response.status}.`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (sha256(bytes) !== wanted.sha256)
        throw new Error(`${wanted.url} isn't the file expected.`);
      await writeFile(`${path}.partial`, bytes);
      await rename(`${path}.partial`, path);
    }
    documents.push({ key: wanted.key, path });
  }
  return documents;
}

/** arXiv asks for one request every three seconds. */
export const fetchPapers = (cacheDir: string, log: Log) =>
  fetchChecked(cacheDir, PAPERS, log, 3_000);

export const fetchReserves = (cacheDir: string, log: Log) =>
  fetchChecked(cacheDir, RESERVES, log, 0);

export async function reports(): Promise<EvalDocument[]> {
  const folder = join(ROOT, "eval", "data");
  const realFolder = join(folder, "real");
  const pdfsIn = async (directory: string) =>
    (await readdir(directory))
      .filter((name) => name.endsWith(".pdf"))
      .map((name) => ({ key: name, path: join(directory, name) }));
  return [...(await pdfsIn(folder)), ...(await pdfsIn(realFolder))];
}

export async function importWord(
  library: Pick<Library, "core" | "dataDir">,
  word: NonNullable<EverydayCase["word"]>,
) {
  const [title = "", ...body] = word.paragraphs;
  const folder = join(library.dataDir, "word");
  await mkdir(folder, { recursive: true });
  return importWordBytes(
    library.core,
    folder,
    wordFile({
      body: [paragraph(title, { style: "Title" }), ...body.map((each) => paragraph(each))].join(""),
    }),
    { name: word.name, origin: "own", addOriginal: true },
  );
}

// Never the model under test, which would judge its own claims.
const JUDGE_MODEL = "claude-sonnet-5-5";
const JUDGE_OF_SONNET = "claude-opus-5-5";

/**
 * The model that judges claims: INCARNAMIND_EVAL_JUDGE_*, else, on an
 * Anthropic key, Claude Sonnet 5.5, or Opus 5.5 when Sonnet is under test.
 */
export function judgeOf(config: ReturnType<typeof readConfig>, chat: ChatSettings): ChatSettings {
  if (config.judge) return config.judge;
  if (chat.kind !== "anthropic") {
    throw new Error(
      "Set INCARNAMIND_EVAL_JUDGE_KIND, _MODEL and _KEY: the claims are judged by another model than the one asked.",
    );
  }
  return { ...chat, modelId: chat.modelId === JUDGE_MODEL ? JUDGE_OF_SONNET : JUDGE_MODEL };
}
