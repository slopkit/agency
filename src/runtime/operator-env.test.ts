import { describe, expect, it } from "vitest";
import {
  OPERATOR_AGENT,
  OPERATOR_REPO_URL_DEFAULT,
  operatorCreateEnv,
  operatorEnvAudit,
} from "./operator-env.ts";

describe("operatorCreateEnv", () => {
  it("forwards no PAT when RIG_TOKEN_OPERATOR's bag holds it", () => {
    const out = operatorCreateEnv({
      KIT_TOKEN_OPERATOR: "pat",
      RIG_TOKEN_OPERATOR: "jwt",
    } as NodeJS.ProcessEnv);
    expect(out).toMatchObject({ GITLAB_HOST: "gitlab.techtailors.net" });
    expect(out).not.toHaveProperty("GITLAB_TOKEN");
    expect(
      operatorEnvAudit({ RIG_TOKEN_OPERATOR: "jwt" } as NodeJS.ProcessEnv)
        .find((row) => row.name === "GITLAB_TOKEN")?.present,
    ).toBe(true);
  });

  it("maps the operator PAT", () => {
    expect(
      operatorCreateEnv({ KIT_TOKEN_OPERATOR: "pat" } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("forwards an explicit GITLAB_HOST", () => {
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "pat",
        GITLAB_HOST: "gitlab.example",
      } as NodeJS.ProcessEnv),
    ).toEqual({ GITLAB_TOKEN: "pat", GITLAB_HOST: "gitlab.example" });
  });

  it("ignores blank values", () => {
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "  ",
        FLUE_DATABASE_URL: " ",
      } as NodeJS.ProcessEnv),
    ).toBeUndefined();
  });

  it("returns undefined when neither token nor DSN is present", () => {
    expect(operatorCreateEnv({} as NodeJS.ProcessEnv)).toBeUndefined();
    expect(
      operatorCreateEnv({
        GITLAB_HOST: "gitlab.example",
      } as NodeJS.ProcessEnv),
    ).toBeUndefined();
  });

  it("forwards the memory group from KIT_MEMORY_GROUP or CI_PROJECT_NAMESPACE", () => {
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "pat",
        KIT_MEMORY_GROUP: "slopkit",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      KIT_MEMORY_GROUP: "slopkit",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "pat",
        CI_PROJECT_NAMESPACE: "slopkit",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      KIT_MEMORY_GROUP: "slopkit",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("forwards the transcripts DSN even without a token", () => {
    expect(
      operatorCreateEnv({
        FLUE_DATABASE_URL: "postgres://kit@db/flue",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      FLUE_DATABASE_URL: "postgres://kit@db/flue",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("never forwards the relay's database on a hosted relay", () => {
    expect(
      operatorCreateEnv({
        KIT_HOSTED: "1",
        FLUE_DATABASE_URL: "postgres://kit@db/flue",
      } as NodeJS.ProcessEnv),
    ).toBeUndefined();
  });
  it("forwards the session name when the entry point supplies it", () => {
    expect(
      operatorCreateEnv(
        { KIT_TOKEN_OPERATOR: "pat" } as NodeJS.ProcessEnv,
        { ownerSession: "agency-operator-c1" },
      ),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      KIT_SESSION_NAME: "agency-operator-c1",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("forwards the runtime URL with the minted control token as a pair", () => {
    expect(
      operatorCreateEnv(
        {
          RIG_RUNTIME_URL: "https://rig-runtime.example",
          RIG_RUNTIME_TOKEN: "admin",
        } as NodeJS.ProcessEnv,
        { controlToken: "control" },
      ),
    ).toEqual({
      RIG_RUNTIME_URL: "https://rig-runtime.example",
      KIT_SESSION_CONTROL_TOKEN: "control",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("never forwards the administrative runtime token", () => {
    // The operator reads untrusted MR text: whatever its env holds a prompt
    // injection can print, and the runtime refuses a create env holding it.
    const env = {
      KIT_TOKEN_OPERATOR: "pat",
      RIG_RUNTIME_URL: "https://rig-runtime.example",
      RIG_RUNTIME_TOKEN: "admin",
    } as NodeJS.ProcessEnv;
    for (const forwarded of [
      operatorCreateEnv(env)!,
      operatorCreateEnv(env, { controlToken: "control" })!,
    ]) {
      expect(forwarded).not.toHaveProperty("RIG_RUNTIME_TOKEN");
      expect(Object.values(forwarded)).not.toContain("admin");
    }
  });

  it("does not forward only one half of the runtime pair", () => {
    // One alone would still leave session_stop with "runtime client not
    // configured".
    expect(
      operatorCreateEnv({
        RIG_RUNTIME_URL: "https://rig-runtime.example",
      } as NodeJS.ProcessEnv),
    ).toBeUndefined();
    expect(
      operatorCreateEnv({} as NodeJS.ProcessEnv, { controlToken: "control" }),
    ).toBeUndefined();
  });

  it("ignores blank runtime values", () => {
    expect(
      operatorCreateEnv({ RIG_RUNTIME_URL: "  " } as NodeJS.ProcessEnv, {
        controlToken: " ",
      }),
    ).toBeUndefined();
    expect(
      operatorCreateEnv(
        {
          KIT_TOKEN_OPERATOR: "pat",
          RIG_RUNTIME_URL: "https://rig.example",
        } as NodeJS.ProcessEnv,
        { controlToken: "  " },
      ),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("returns undefined when the session name is the only thing available", () => {
    expect(
      operatorCreateEnv({} as NodeJS.ProcessEnv, {
        ownerSession: "agency-operator-c1",
      }),
    ).toBeUndefined();
  });

  it("forwards the model, search and endpoint keys when present", () => {
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "pat",
        DEEPSEEK_API_KEY: "sk-deepseek",
        BRAVE_API_KEY: "brave-key",
        KIT_OPERATOR_REPO_URL: "https://gitlab.example/slopkit/chat-stack.git",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      DEEPSEEK_API_KEY: "sk-deepseek",
      BRAVE_API_KEY: "brave-key",
      KIT_OPERATOR_REPO_URL: "https://gitlab.example/slopkit/chat-stack.git",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("forwards the quickpage push token without auditing it", () => {
    const env = {
      KIT_TOKEN_OPERATOR: "pat",
      GAWK_PUSH_TOKEN: "push",
    } as NodeJS.ProcessEnv;
    expect(operatorCreateEnv(env)).toMatchObject({ GAWK_PUSH_TOKEN: "push" });
    expect(operatorEnvAudit(env).map((entry) => entry.name)).not.toContain(
      "GAWK_PUSH_TOKEN",
    );
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "pat",
        GAWK_PUSH_TOKEN: " ",
      } as NodeJS.ProcessEnv),
    ).not.toHaveProperty("GAWK_PUSH_TOKEN");
  });

  it("omits the new keys when absent or blank", () => {
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "pat",
        DEEPSEEK_API_KEY: "  ",
        BRAVE_API_KEY: "",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("never forwards the inbound webhook secret", () => {
    // With it a session could forge webhooks; the relay's CI reconciles the
    // project hooks instead.
    for (const name of ["KIT_WEBHOOK_TOKEN", "GITLAB_WEBHOOK_TOKEN"]) {
      const forwarded = operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "pat",
        [name]: "hook-token",
      } as NodeJS.ProcessEnv)!;
      expect(forwarded).not.toHaveProperty("KIT_WEBHOOK_TOKEN");
      expect(forwarded).not.toHaveProperty("GITLAB_WEBHOOK_TOKEN");
      expect(Object.values(forwarded)).not.toContain("hook-token");
    }
  });

  it("forwards either extra provider key on its own", () => {
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "pat",
        ANTHROPIC_API_KEY: "sk-ant",
      } as NodeJS.ProcessEnv),
    ).toMatchObject({ ANTHROPIC_API_KEY: "sk-ant" });
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "pat",
        OPENAI_API_KEY: "sk-oai",
      } as NodeJS.ProcessEnv),
    ).toMatchObject({ OPENAI_API_KEY: "sk-oai" });
  });

  it("counts a model key as substantive on its own", () => {
    expect(
      operatorCreateEnv({ DEEPSEEK_API_KEY: "sk-deepseek" } as NodeJS.ProcessEnv),
    ).toEqual({
      DEEPSEEK_API_KEY: "sk-deepseek",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("names the layer backend for a group on the flag, never as the only forward", () => {
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "pat",
        KIT_MEMORY_LAYER_GROUPS: "slopkit",
      } as NodeJS.ProcessEnv),
    ).toMatchObject({ GITLAB_TOKEN: "pat", KIT_MEMORY_BACKEND: "layer" });
    expect(
      operatorCreateEnv({ KIT_MEMORY_LAYER_GROUPS: "*" } as NodeJS.ProcessEnv),
    ).toBeUndefined();
  });

  it("forwards the ask token and runtime on the layer backend only", () => {
    const layered = operatorCreateEnv({
      KIT_TOKEN_OPERATOR: "pat",
      KIT_MEMORY_LAYER_GROUPS: "slopkit",
      MEM_ASK_TOKEN: "ask-jwt",
      RIG_RUNTIME_URL: "https://rig.example",
    } as NodeJS.ProcessEnv);
    expect(layered).toMatchObject({
      KIT_MEMORY_BACKEND: "layer",
      MEM_ASK_TOKEN: "ask-jwt",
      MEM_ASK_RUNTIME_URL: "https://rig.example",
    });
    const builtin = operatorCreateEnv({
      KIT_TOKEN_OPERATOR: "pat",
      MEM_ASK_TOKEN: "ask-jwt",
      RIG_RUNTIME_URL: "https://rig.example",
    } as NodeJS.ProcessEnv);
    expect(builtin).not.toHaveProperty("MEM_ASK_TOKEN");
  });

  it("never puts the operator on the tiered memory: it serves the flat wiki", () => {
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "pat",
        KIT_MEMORY_LAYER_GROUPS: "slopkit",
        KIT_MEMORY_TIERED_PROJECTS: "slopkit/agency",
        CI_PROJECT_PATH: "slopkit/agency",
      } as NodeJS.ProcessEnv),
    ).not.toHaveProperty("KIT_MEMORY_SYSTEM");
  });
});

describe("operatorEnvAudit", () => {
  const full = {
    KIT_TOKEN_OPERATOR: "pat",
    KIT_MEMORY_GROUP: "slopkit",
    FLUE_DATABASE_URL: "postgres://kit@db/flue",
    RIG_RUNTIME_URL: "https://rig.example",
    RIG_RUNTIME_TOKEN: "rt",
    DEEPSEEK_API_KEY: "sk-deepseek",
    BRAVE_API_KEY: "brave-key",
    KIT_WEBHOOK_TOKEN: "hook-token",
    KIT_OPERATOR_REPO_URL: "https://gitlab.example/slopkit/chat-stack.git",
    // Either extra provider key satisfies the composite row.
    ANTHROPIC_API_KEY: "sk-ant",
  } as NodeJS.ProcessEnv;

  it("lists exactly eight names, all present for a full env", () => {
    const rows = operatorEnvAudit(full);
    expect(rows).toHaveLength(8);
    // The composite pair names are satisfied by the forwards, not absences.
    expect(rows.filter((r) => !r.present).map((r) => r.name)).toEqual([]);
    expect(rows.map((r) => r.name)).toEqual([
      "GITLAB_TOKEN",
      "KIT_MEMORY_GROUP",
      "FLUE_DATABASE_URL",
      "RIG_RUNTIME_URL+RIG_RUNTIME_TOKEN",
      "DEEPSEEK_API_KEY",
      "BRAVE_API_KEY",
      "KIT_OPERATOR_REPO_URL",
      "ANTHROPIC_API_KEY+OPENAI_API_KEY",
    ]);
  });

  it("reports an empty env as all absent, without values", () => {
    const rows = operatorEnvAudit({} as NodeJS.ProcessEnv);
    expect(rows).toHaveLength(8);
    expect(rows.every((r) => !r.present)).toBe(true);
  });

  it("counts half a runtime pair as absent", () => {
    const rows = operatorEnvAudit({
      ...full,
      RIG_RUNTIME_TOKEN: "",
    } as NodeJS.ProcessEnv);
    expect(rows.find((r) => r.name.startsWith("RIG_RUNTIME_URL"))).toEqual({
      name: "RIG_RUNTIME_URL+RIG_RUNTIME_TOKEN",
      present: false,
    });
  });

  it("never returns a value, only names and booleans", () => {
    const planted = "sk-planted-secret-value";
    const rows = operatorEnvAudit({
      ...full,
      DEEPSEEK_API_KEY: planted,
    } as NodeJS.ProcessEnv);
    expect(JSON.stringify(rows)).not.toContain(planted);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(["name", "present"]);
      expect(typeof row.present).toBe("boolean");
    }
  });

  it("agrees with the forwards it reports on", () => {
    const forwarded = operatorCreateEnv(full, { controlToken: "control" }) ?? {};
    const present = new Set(
      operatorEnvAudit(full).filter((r) => r.present).map((r) => r.name),
    );
    for (const name of Object.keys(forwarded)) {
      if (name === "GITLAB_HOST" || name === "KIT_SESSION_NAME") continue;
      // The runtime pair is reported once, under the relay's inputs that mint
      // the forwarded control token.
      const reported = name === "RIG_RUNTIME_URL" || name === "KIT_SESSION_CONTROL_TOKEN"
        ? "RIG_RUNTIME_URL+RIG_RUNTIME_TOKEN"
        : name === "ANTHROPIC_API_KEY" || name === "OPENAI_API_KEY"
        ? "ANTHROPIC_API_KEY+OPENAI_API_KEY"
        : name;
      expect(present.has(reported)).toBe(true);
    }
    // The pair is reported once, under a composite name.
    expect(present.has("RIG_RUNTIME_URL+RIG_RUNTIME_TOKEN")).toBe(true);
    expect(present.has("RIG_RUNTIME_URL")).toBe(false);
  });
});

describe("OPERATOR_REPO_URL_DEFAULT", () => {
  it("names the chat-stack clone URL that is the operator workdir", () => {
    expect(OPERATOR_REPO_URL_DEFAULT).toBe(
      "https://gitlab.techtailors.net/slopkit/chat-stack.git",
    );
  });
});

describe("OPERATOR_AGENT", () => {
  it("names the published operator image", () => {
    expect(OPERATOR_AGENT).toBe("repo.slopkit.dev/agency-operator:latest");
  });
});
