/**
 * The step seam: durable replay is a Flue property, so the tool bodies take a
 * `StepRunner` instead of importing Flue's `step`.
 *
 * Flue wrappers (`src/tools/*.ts`) pass the real `step`; the OpenCode adapters
 * (`src/tools/opencode/`) pass `noStep`. Nothing under `src/tools/core/` may
 * import `@flue/runtime` — the guard test in `src/tools/core/no-flue.test.ts`
 * is what keeps that true.
 */
export type StepRunner = {
  do: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
};

/** Pass-through runner for harnesses without durable steps (OpenCode). */
export const noStep: StepRunner = {
  do: <T>(_name: string, fn: () => Promise<T>) => fn(),
};
