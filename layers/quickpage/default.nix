# quickpage: publish a page, keep notes beside it, answer its comments.
#
# One skill, `quickpage`, from slopkit/skills teaches the whole flow: clone the
# site repo, write `pages/YYYY-MM-DD/<slug>.mdx`, push, read the remote build
# error, verify the page, and handle reader comments. The agent never builds
# MDX locally; the remote compiles it and rejects a bad push with the error.
#
# The push token is optional. Without it the skill still loads, and an agent
# that needs to publish says the token is missing instead of failing the
# session at start. The token is never written to a file: the skill passes it
# to git per command.
#
# The pin is a local copy (`./skills.nix`), not a shared sibling import: rig
# publishes the layer as a self-contained flake archive, so every import must
# stay inside this directory.
{ layers, pkgs, ... }:
let
  skills = import ./skills.nix { inherit pkgs; };
in
{
  description = "quickpage: publish MDX pages and notes, answer page comments.";

  secrets = {
    GAWK_PUSH_TOKEN = {
      description = "quickpage push token (git over HTTP to the quickpage /git endpoint)";
      required = false;
      secret = true;
    };
    QUICKPAGE_URL = {
      description = "quickpage site URL; the git remote is this URL plus /git";
      required = false;
      default = "https://quickpage.slopkit.dev";
    };
    QUICKPAGE_PUSH_URL = {
      description = "quickpage git remote, set by roast on a comment session";
      required = false;
    };
    ROAST_URL = {
      description = "roast base URL, set by roast on a comment session";
      required = false;
    };
    ROAST_SITE_ID = {
      description = "roast site id, set by roast on a comment session";
      required = false;
    };
    ROAST_THREAD_ID = {
      description = "roast thread id, set by roast on a comment session";
      required = false;
    };
    ROAST_AGENT_TOKEN = {
      description = "roast agent token for one thread, set by roast on a comment session";
      required = false;
      secret = true;
    };
  };

  # Two hosts: quickpage (git push, the page, /api/pages) and roast (the reply
  # and resolve calls of a comment session). Nothing else.
  sandbox = {
    network.allow = [
      { domain = "quickpage.slopkit.dev"; }
      { domain = "roast.slopkit.dev"; }
    ];
  };

  skills = [
    (skills.skill "quickpage")
  ];
}
