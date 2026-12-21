import type { ForgeLinks } from "../../forge/types.ts";
import type { ToolContext } from "../types.ts";

/**
 * Web links into the session's repository, for tool results a transcript can
 * open. A missing or failing lookup gives null: a link is never worth failing
 * the action it describes.
 */
export async function linksOf(ctx: Pick<ToolContext, "forge">): Promise<ForgeLinks | null> {
  try {
    return (await ctx.forge.links?.()) ?? null;
  } catch {
    return null;
  }
}
