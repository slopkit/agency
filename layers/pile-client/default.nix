# The program `pile` for the shell of an agent in a Pile Thread: its commands,
# without server and runner. It takes the server, the Thread and the token from
# the same variables as rig's layer `pile`.
#
# Pile's repository is private, so the program comes finished from Pile's public
# package. `packaging/client.sh` in slopkit/pile publishes a newer one and
# prints the version and the hash.
{ lib, pkgs, ... }:
let
  version = "0.0.0";
  program = pkgs.fetchurl {
    url = "https://code.slopkit.dev/pkg/slopkit/files/pile-client/${version}/pile";
    hash = "sha256-6PgBw1tluRPcQaf1IehFtRr2p3Hl1Pw2/dkbiEvAg04=";
  };
  # One static file.
  client = pkgs.runCommand "pile-client-${version}" { } "install -Dm755 ${program} $out/bin/pile";
in
{
  description = "The commands of SlopKit Pile for the shell: files that a Check left behind, previews, Artifacts.";
  # There is none for other systems.
  packages = lib.optional (pkgs.stdenv.hostPlatform.system == "x86_64-linux") client;
}
