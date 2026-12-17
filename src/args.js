/* Command-line parsing for slopcheck-action.
 *
 * Inputs normally arrive as INPUT_* environment variables from action.yml.
 * Flags exist so the same entry point can run locally, and they are strict:
 * a mistyped flag or a flag without its value is an error, never silently
 * ignored, because the threshold decides whether the action fails.
 */

export function parseArgs(argv) {
  const flags = { json: false, dryRun: false, path: null, threshold: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") flags.json = true;
    else if (arg === "--dry-run") flags.dryRun = true;
    else if (arg === "--path" || arg === "--threshold") {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`${arg} requires a value`);
      }
      flags[arg.slice(2)] = value;
    } else if (arg.startsWith("--path=") || arg.startsWith("--threshold=")) {
      const index = arg.indexOf("=");
      const name = arg.slice(2, index);
      const value = arg.slice(index + 1);
      if (value === "") throw new Error(`--${name} requires a value`);
      flags[name] = value;
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  return flags;
}
