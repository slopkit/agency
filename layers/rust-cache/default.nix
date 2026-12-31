# The compiled Rust work that SlopKit's CI shares (mbx, https://mbx.en.dev).
# A project's own dev environment takes it from there when it finds the token,
# as slopkit/pile's scripts/mbx-env.sh does. Without the token nothing changes.
#
# The token only reads. The cache is on omega, so the runtime has to let the
# image reach it too: RIG_SESSION_NET_ALLOW in slopkit/rig's deploy.nix.
{ ... }:
{
  description = "Read access to SlopKit's shared cache of compiled Rust code.";

  secrets.MBX_CACHE_TOKEN = {
    description = "Token that may read the shared Rust cache (mbx-cache.techtailors.net), and nothing else";
    required = false;
    secret = true;
  };

  sandbox.network.allow = [
    { domain = "mbx-cache.techtailors.net"; }
    # Crates that SlopKit publishes itself.
    { domain = "code.slopkit.dev"; }
  ];
}
