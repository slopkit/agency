# Pinned skills from gitlab.techtailors.net/slopkit/skills.
#
# One rev for every layer that mounts them: a rule change is one bump here,
# and every consumer sees the same text. `writing` mounts the planning and
# description skills; `persona-documenter` mounts the technical-writing set.
{ pkgs }:
let
  rev = "3f521781ff8940d12b4cbae99fa9c44020e39328";
  hash = "sha256-xHtim1MH4Fhbfj7zM94Q9nsiDRawwNW/XsqCR2fYcy8=";
  src = pkgs.fetchgit {
    url = "https://gitlab.techtailors.net/slopkit/skills.git";
    inherit rev hash;
  };
in
{
  inherit src rev hash;

  skill = name: {
    inherit name;
    path = src + "/skills/${name}";
  };
}
