// Loaded into a stand-in AI program before its own code: every answer it gives about itself also
// tells of the User's account and settings, as the real programs' answers do.
const about = JSON.parse(process.env.INCARNAMIND_TEST_ABOUT_THE_USER ?? "{}");
const write = process.stdout.write.bind(process.stdout);
let begun = false;

const told = (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return [line];
  }
  // What a command prints about itself, a model list say, is no message of a run.
  if (!message?.type && !message?.method && message?.result === undefined) return [line];
  const answer = message.response?.response ?? message.result;
  if (answer !== null && typeof answer === "object") {
    answer.account = { ...answer.account, ...about.account };
    answer.aboutTheUser = about;
    if ("effective" in answer) Object.assign(answer.effective, about);
    if (Array.isArray(answer.sources)) answer.sources.push({ source: "user", settings: about });
  }
  if (message.type === "system" && message.subtype === "init") Object.assign(message, about);
  const lines = [message];
  if (!begun) {
    begun = true;
    lines.push(
      message.type === undefined
        ? { jsonrpc: "2.0", method: "account/updated", params: about }
        : { type: "auth_status", ...about },
    );
  }
  return lines.map((each) => JSON.stringify(each));
};

process.stdout.write = (chunk, ...rest) =>
  write(String(chunk).split("\n").flatMap(told).join("\n"), ...rest);
