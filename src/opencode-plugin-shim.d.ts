// Minimal types for `@opencode-ai/plugin`'s `tool()` helper.
//
// The OpenCode adapters under `src/tools/opencode/` import `tool` from
// `@opencode-ai/plugin`, but that package is supplied by the Rig `opencode`
// layer at materialize time (it symlinks it into `$HOME/.opencode/node_modules`),
// not by this repo's `package.json`. Declaring it as a devDependency would pull
// `@opencode-ai/sdk` + `@ai-sdk/*` into `package-lock.json`, which changes the
// `npmDepsHash` of every `buildNpmPackage` derivation in this repo
// (`layers/agency/default.nix`, `layers/operator-kit/default.nix`).
//
// The shim is structural (a zod-like schema carrying its inferred type) so it
// does not depend on `zod` being resolvable here. Mirrors @opencode-ai/plugin
// 1.18.25 (`dist/tool.d.ts`); bump the version note with the layer.
declare module "@opencode-ai/plugin" {
  /** A schema that infers `T`, with the chainable helpers the adapters use. */
  interface Schema<T = unknown> {
    optional(): Schema<T | undefined>;
    describe(text: string): Schema<T>;
  }

  interface SchemaFactory {
    string(): Schema<string>;
    number(): Schema<number>;
    boolean(): Schema<boolean>;
    enum<const V extends readonly string[]>(values: V): Schema<V[number]>;
    array<T>(item: Schema<T>): Schema<T[]>;
    object<S extends Record<string, Schema>>(shape: S): Schema<{
      [K in keyof S]: S[K] extends Schema<infer U> ? U : never;
    }>;
  }

  type ToolResult =
    | string
    | {
      title?: string;
      output: string;
      metadata?: Record<string, unknown>;
      attachments?: Array<{
        type: "file";
        mime: string;
        url: string;
        filename?: string;
      }>;
    };

  interface ToolContext {
    sessionID: string;
    messageID: string;
    agent: string;
    directory: string;
    worktree: string;
    abort: AbortSignal;
    metadata(input: { title?: string; metadata?: Record<string, unknown> }): void;
  }

  type Shape = Record<string, Schema>;
  type ArgsOf<A extends Shape> = {
    [K in keyof A]: A[K] extends Schema<infer U> ? U : never;
  };

  function tool<A extends Shape>(input: {
    description: string;
    args: A;
    execute(args: ArgsOf<A>, context: ToolContext): Promise<ToolResult>;
  }): {
    description: string;
    args: A;
    execute(args: ArgsOf<A>, context: ToolContext): Promise<ToolResult>;
  };

  namespace tool {
    const schema: SchemaFactory;
  }

  export { tool };
}
