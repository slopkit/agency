// The overlay's pure rules. _boot.html.haml inlines this file as a classic
// script before kit-ui.js, so it cannot use module syntax: it publishes one
// namespaced global instead. src/overlay/shipped-rules.test.ts evaluates this
// file in a sandbox whose only global is `window` and asserts what it
// publishes, so nothing here may touch the DOM, the network, or page state.
(function kitLogic() {
  var STATUS = {
    draft: "status::draft",
    ready: "status::ready",
    inProgress: "status::in-progress",
    readyForReview: "status::ready-for-review",
    changesRequested: "status::changes-requested",
    approved: "status::approved",
    testing: "status::testing",
    testingDone: "status::testing-done",
    documenting: "status::documenting",
    documented: "status::documented",
    deployApproved: "status::deploy-approved",
    blocked: "status::blocked",
  };

  function parseStatus(labels) {
    for (var i = 0; i < labels.length; i++) {
      var label = labels[i];
      for (var key in STATUS) {
        if (STATUS[key] === label) return label;
      }
    }
    return null;
  }

  function parsePage(pathname, projectId) {
    var mr = pathname.match(/\/merge_requests\/(\d+)/);
    if (mr) {
      return { kind: "merge_request", projectId: projectId, iid: Number(mr[1]) };
    }
    // Matches both /issues/N and the scoped /-/issues/N GitLab serves: the
    // pattern is a substring match, so the scoped form needs no alternative.
    var issue = pathname.match(/\/issues\/(\d+)/);
    if (issue) {
      return { kind: "issue", projectId: projectId, iid: Number(issue[1]) };
    }
    return { kind: "other", projectId: projectId, iid: null };
  }

  function humanActions(status) {
    if (status === STATUS.draft) {
      return [
        {
          id: "approve-design",
          label: "Approve design",
          add: [STATUS.ready],
          remove: [STATUS.draft],
          needNote: false,
        },
        {
          id: "request-changes",
          label: "Request changes",
          add: [],
          remove: [],
          needNote: true,
        },
      ];
    }
    if (status === STATUS.readyForReview) {
      // No "Approve" here: an agent's status::approved is the reviewer's signal
      // to the tester, and GitLab's own Approve button is a person's record, not
      // a workflow gate. An overlay button would spend the reviewer's signal on
      // the human's vote.
      return [
        {
          id: "request-changes",
          label: "Request changes",
          add: [STATUS.changesRequested],
          remove: [STATUS.readyForReview],
          needNote: true,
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
        },
      ];
    }
    return [];
  }

  function isAgentJobName(name) {
    return name.indexOf("kit:agent:") === 0;
  }

  /** Reset GitLab's diffs chrome when switching to the kit Agents tab (mirrors tabvue). */
  function leaveDiffsLayout(mrTabs) {
    if (!mrTabs) return;
    mrTabs.currentTab = "kit-agents";
    mrTabs.currentAction = "kit-agents";
    if (mrTabs.resetViewContainer) mrTabs.resetViewContainer();
    if (mrTabs.rapidDiffsApp && mrTabs.rapidDiffsApp.hide) {
      mrTabs.rapidDiffsApp.hide();
    }
    if (mrTabs.rapidDiffsToggle) {
      mrTabs.rapidDiffsToggle.classList.add("!gl-hidden");
    }
    if (mrTabs.eventHub && mrTabs.eventHub.$emit) {
      mrTabs.eventHub.$emit("MergeRequestTabChange", "kit-agents");
    }
  }

  window.__kitLogic = {
    STATUS: STATUS,
    parseStatus: parseStatus,
    parsePage: parsePage,
    humanActions: humanActions,
    isAgentJobName: isAgentJobName,
    leaveDiffsLayout: leaveDiffsLayout,
  };
})();
