import { STATUS, type MrStatus } from "../gitlab/labels.ts";

export type PageContext = {
  kind: "merge_request" | "issue" | "other";
  projectId: string;
  iid: number | null;
};

export type HumanAction = {
  id: string;
  label: string;
  add: MrStatus[];
  remove: string[];
  needNote: boolean;
  callApproveApi: boolean;
};

const STATUS_PREFIX = "status::";

export function parseStatus(labels: string[]): MrStatus | null {
  for (const label of labels) {
    if (label.startsWith(STATUS_PREFIX)) {
      for (const value of Object.values(STATUS)) {
        if (label === value) return value;
      }
    }
  }
  return null;
}

export function parsePageContext(
  pathname: string,
  projectId: string,
): PageContext {
  const mr = pathname.match(/\/merge_requests\/(\d+)/);
  if (mr) {
    return { kind: "merge_request", projectId, iid: Number(mr[1]) };
  }
  const issue = pathname.match(/\/-\/issues\/(\d+)/) ||
    pathname.match(/\/issues\/(\d+)/);
  if (issue) {
    return { kind: "issue", projectId, iid: Number(issue[1]) };
  }
  return { kind: "other", projectId, iid: null };
}

export function isAgentJobName(name: string): boolean {
  return name.startsWith("kit:agent:");
}

export function humanActions(status: MrStatus | null): HumanAction[] {
  if (status === STATUS.draft) {
    return [
      {
        id: "approve-design",
        label: "Approve design",
        add: [STATUS.ready],
        remove: [STATUS.draft],
        needNote: false,
        callApproveApi: false,
      },
      {
        id: "request-changes",
        label: "Request changes",
        add: [],
        remove: [],
        needNote: true,
        callApproveApi: false,
      },
    ];
  }
  if (status === STATUS.readyForReview) {
    return [
      {
        id: "approve-review",
        label: "Approve",
        add: [STATUS.approved],
        remove: [STATUS.readyForReview],
        needNote: false,
        callApproveApi: true,
      },
      {
        id: "request-changes",
        label: "Request changes",
        add: [STATUS.changesRequested],
        remove: [STATUS.readyForReview],
        needNote: true,
        callApproveApi: false,
      },
    ];
  }
  if (status === STATUS.blocked) {
    return [
      {
        id: "unblock",
        label: "Unblock to draft",
        add: [STATUS.draft],
        remove: [STATUS.blocked],
        needNote: false,
        callApproveApi: false,
      },
    ];
  }
  return [];
}

/** GitLab's window.mrTabs after opening Changes. */
export type MrTabsFacade = {
  currentTab?: string;
  currentAction?: string;
  resetViewContainer?: () => void;
  rapidDiffsApp?: { hide?: () => void };
  rapidDiffsToggle?: { classList: { add: (name: string) => void } };
  eventHub?: { $emit?: (event: string, action: string) => void };
};

const KIT_AGENTS_TAB = "kit-agents";

/** Reset GitLab diffs chrome when switching to the kit Agents tab (mirrors tabvue). */
export function leaveDiffsLayout(
  mrTabs: MrTabsFacade | null | undefined,
): void {
  if (!mrTabs) return;
  mrTabs.currentTab = KIT_AGENTS_TAB;
  mrTabs.currentAction = KIT_AGENTS_TAB;
  mrTabs.resetViewContainer?.();
  mrTabs.rapidDiffsApp?.hide?.();
  mrTabs.rapidDiffsToggle?.classList.add("!gl-hidden");
  mrTabs.eventHub?.$emit?.("MergeRequestTabChange", KIT_AGENTS_TAB);
}
