# Pinned skills from gitlab.techtailors.net/slopkit/skills.
#
# This copy lives in the layer tree because `rig publish` archives a layer as a
# self-contained flake: an import of `../slopkit-skills` escapes the archive.
# The other write-tech layer carries a byte-identical copy; the
# `layer-flake-archives` test fails if the two pins drift.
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
