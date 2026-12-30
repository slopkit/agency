# One layer for each kind of Stage in a Pile Thread, with the skill that the
# Stage's prompt names. An image composes only the Stages its role owns.
let
  stage = name: about: _: {
    description = "The Stage ${about} of a Pile Thread.";
    skills = [
      {
        name = "stage-${name}";
        path = ./skills + "/stage-${name}";
      }
    ];
  };
in
{
  pile-stage-plan = stage "plan" "Plan";
  pile-stage-build = stage "build" "Build";
  pile-stage-review = stage "review" "Review";
  pile-stage-test = stage "test" "Test";
  pile-stage-docs = stage "docs" "Docs";
  pile-stage-land = stage "land" "Land";
}
