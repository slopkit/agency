# Pinned GitHub skills. `rig build` / materializeAgent fetchFromGitHub
# (rev + SRI hash) and install under $out/skills/<name>/.
{ lib, ... }:
let
  superpowersRev = "b36e0829c6d0140e93cfef2ca599b1b07d4a7797";
  superpowersHash = "sha256-EsGNO0dULWf5Bx6bGrCv2kI2Z8aKH0kRvGiuN23wChQ=";
  osmaniRev = "6ca0cd7db39b41b1c37e26d335c507ee92382c6d";
  osmaniHash = "sha256-26aWgnw92KcA4b6bqpbWvs6aSCwBmIsANffUI445B8U=";
in
{
  agent.layers.superpowers = {
    enable = lib.mkDefault false;
    description = "obra/superpowers — executing-plans + requesting-code-review.";
    skills = [
      {
        name = "executing-plans";
        repo = "obra/superpowers";
        skill = "executing-plans";
        rev = superpowersRev;
        hash = superpowersHash;
      }
      {
        name = "requesting-code-review";
        repo = "obra/superpowers";
        skill = "requesting-code-review";
        rev = superpowersRev;
        hash = superpowersHash;
      }
    ];
  };

  agent.layers.osmani-browser = {
    enable = lib.mkDefault false;
    description = "addyosmani/agent-skills — browser-testing-with-devtools.";
    skills = [
      {
        name = "browser-testing-with-devtools";
        repo = "addyosmani/agent-skills";
        skill = "browser-testing-with-devtools";
        rev = osmaniRev;
        hash = osmaniHash;
      }
    ];
  };

  agent.layers.osmani-security = {
    enable = lib.mkDefault false;
    description = "addyosmani/agent-skills — security-and-hardening.";
    skills = [
      {
        name = "security-and-hardening";
        repo = "addyosmani/agent-skills";
        skill = "security-and-hardening";
        rev = osmaniRev;
        hash = osmaniHash;
      }
    ];
  };
}
