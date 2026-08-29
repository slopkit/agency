{
  description = "@slopkit/agency — kit-relay deploy via slopkit/push";

  inputs = {
    push.url = "git+https://gitlab.techtailors.net/slopkit/push?ref=latest";
    nixpkgs.follows = "push/nixpkgs";
  };

  outputs = { push, ... }: {
    lib.x86_64-linux = push.lib.x86_64-linux;
  };
}
