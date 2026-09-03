declare module "*.md" {
  const skill: import("@flue/runtime").SkillReference;
  export default skill;
}

declare module "@slopkit/agency/skills/*" {
  const skill: import("@flue/runtime").SkillReference;
  export default skill;
}
