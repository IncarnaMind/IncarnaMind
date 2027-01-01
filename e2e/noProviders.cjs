// Loaded into the app's main process (`launchApp`), where Node's own fetch looks names up: the hosts
// of `INCARNAMIND_TEST_NOT_FOUND` are not found, and nothing asks the network for them.
const dns = require("node:dns");
const { syncBuiltinESMExports } = require("node:module");

const hosts = new Set((process.env.INCARNAMIND_TEST_NOT_FOUND ?? "").split(","));
const { lookup } = dns;

dns.lookup = (name, ...rest) => {
  if (!hosts.has(name)) return lookup(name, ...rest);
  const error = new Error(`getaddrinfo ENOTFOUND ${name}`);
  Object.assign(error, { code: "ENOTFOUND", syscall: "getaddrinfo", hostname: name });
  process.nextTick(rest.at(-1), error);
};
syncBuiltinESMExports();
