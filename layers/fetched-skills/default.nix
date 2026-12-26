# Pinned GitHub skills. `rig build` / materializeAgent fetchFromGitHub
# (rev + SRI hash) and install under $out/skills/<name>/.
let
  superpowersRev = "b36e0829c6d0140e93cfef2ca599b1b07d4a7797";
  superpowersHash = "sha256-EsGNO0dULWf5Bx6bGrCv2kI2Z8aKH0kRvGiuN23wChQ=";
  osmaniRev = "6ca0cd7db39b41b1c37e26d335c507ee92382c6d";
  osmaniHash = "sha256-26aWgnw92KcA4b6bqpbWvs6aSCwBmIsANffUI445B8U=";
in
{
  superpowers = {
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

  osmani-browser = {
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

  osmani-security = {
    description = "addyosmani/agent-skills — security-and-hardening.";
    # The skill body points at `../../references/security-checklist.md`. rig
    # fetches only the skill directory, so vendor the checked-in reference at
    # the same relative path; without it the reviewer is told to ignore it.
    files."references/security-checklist.md" = {
      source = ./security-checklist.md;
      mergeable = true;
    };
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

  impeccable = {
    description = "pbakaus/impeccable — frontend design, critique, audit, polish.";
    sandbox = {
      network.allow = [
        { domain = "github.com"; }
        { domain = "*.githubusercontent.com"; }
        { domain = "impeccable.style"; }
      ];
      fs.writeAllow = [
        "/home/agent"
        "/workspace"
      ];
    };
    skills = [
      {
        name = "impeccable";
        repo = "pbakaus/impeccable";
        skill = ".agents/skills/impeccable";
        rev = "613fbf88e0ef08709eaf238653285f430250c0ea";
        hash = "sha256-wsVeE7XOXX/7PVgRkB8LMR4QE9G1BNhg3gbzcLMD8Bc=";
      }
    ];
  };

  mattpocock-research = {
    description = "mattpocock/skills — research against primary sources.";
    skills = [
      {
        name = "research";
        repo = "mattpocock/skills";
        skill = "engineering/research";
        rev = "4ae2317ddb22b046e26455e4f9c9b3aaaf62212d";
        hash = "sha256-3vhd77xfZjKUYJsIwPFevIZPUAzUgZXr0RYj5NQrBwk=";
      }
    ];
  };
}
