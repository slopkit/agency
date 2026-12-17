/**
 * One home for the CLI's `--flag value` / `--flag=value` spelling.
 *
 * The job scripts each carried their own copy of this split, and a lookup
 * written twice is a rule decided twice. Both spellings are accepted wherever
 * a flag takes a value; keep the rule here so a new script does not restate it.
 */

/** One argument in a `--flag` / `--flag=value` argv walk. */
export type CliFlag = {
  /** The flag name as written, before any `=`. */
  flag: string;
  /** The whole argument, so an error can quote what was typed. */
  arg: string;
  /**
   * The value: after `=` when it was inline, otherwise the next argument (and
   * the walk moves past it). `undefined` when neither is there.
   */
  value: () => string | undefined;
};

/**
 * Walk argv, splitting each argument into its flag name and value reader.
 *
 * Call `value()` only for a flag that takes one: `--flag value` consumes the
 * next argument on that call, exactly as a hand-written loop would.
 */
export function* cliFlags(
  argv: readonly string[],
): Generator<CliFlag, void, void> {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    const inline = eq >= 0 ? arg.slice(eq + 1) : undefined;
    yield { flag, arg, value: () => inline ?? argv[++i] };
  }
}

/** The value of `--name value` or `--name=value` anywhere in an argument list. */
export function flagValue(
  args: readonly string[],
  name: string,
): string | undefined {
  const prefix = `--${name}`;
  const index = args.indexOf(prefix);
  if (index >= 0) return args[index + 1];
  return args.find((a) => a.startsWith(`${prefix}=`))?.slice(prefix.length + 1);
}
