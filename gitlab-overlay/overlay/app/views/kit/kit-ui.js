(function kitUi() {
  if (window.__kitUiBooted) return;
  window.__kitUiBooted = true;

  var STATUS = {
    draft: "status::draft",
    ready: "status::ready",
    inProgress: "status::in-progress",
    readyForReview: "status::ready-for-review",
    changesRequested: "status::changes-requested",
    approved: "status::approved",
    testing: "status::testing",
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

  function csrfToken() {
    var el = document.querySelector('meta[name="csrf-token"]');
    return el ? el.getAttribute("content") : "";
  }

  function projectIdFromPage() {
    var body = document.body || {};
    var ds = body.dataset || {};
    if (ds.projectId) return ds.projectId;
    if (window.gon && window.gon.project_id) return String(window.gon.project_id);
    return "";
  }

  function api(path, opts) {
    opts = opts || {};
    var headers = {
      Accept: "application/json",
      "X-Requested-With": "XMLHttpRequest",
    };
    var token = csrfToken();
    if (token) headers["X-CSRF-Token"] = token;
    if (opts.body) headers["Content-Type"] = "application/json";
    return fetch(path, {
      method: opts.method || "GET",
      credentials: "same-origin",
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (text) {
          throw new Error(res.status + " " + text.slice(0, 240));
        });
      }
      var type = res.headers.get("content-type") || "";
      if (type.indexOf("json") !== -1) return res.json();
      return res.text();
    });
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function button(label, variant) {
    var btn = el(
      "button",
      "btn gl-button btn-md " + (variant || "btn-default"),
    );
    btn.type = "button";
    var span = el("span", "gl-button-text", label);
    btn.appendChild(span);
    return btn;
  }

  function statusPretty(status) {
    if (!status) return "no status::* label";
    return status.replace("status::", "");
  }

  function mountDesign(root, ctx) {
    root.textContent = "";
    if (ctx.kind !== "merge_request" || !ctx.iid) {
      root.appendChild(
        el(
          "p",
          "gl-text-sm gl-text-subtle gl-m-0",
          "Approve the plan on the merge request for this work.",
        ),
      );
      return;
    }

    var path = "/api/v4/projects/" +
      encodeURIComponent(ctx.projectId) +
      "/merge_requests/" +
      ctx.iid;

    api(path).then(function (mr) {
      var labels = mr.labels || [];
      var status = parseStatus(labels);
      var kit = labels.filter(function (l) {
        return l.indexOf("kit::") === 0;
      });

      root.textContent = "";
      root.appendChild(
        el("p", "gl-text-sm gl-m-0 gl-mb-2", statusPretty(status)),
      );
      if (kit.length) {
        root.appendChild(
          el("p", "gl-text-sm gl-text-subtle gl-m-0 gl-mb-3", kit.join(" · ")),
        );
      }

      var actions = humanActions(status);
      if (!actions.length) {
        root.appendChild(
          el(
            "p",
            "gl-text-sm gl-text-subtle gl-m-0",
            "No design action on this status.",
          ),
        );
        return;
      }

      var row = el("div", "gl-flex gl-flex-wrap gl-gap-2");
      actions.forEach(function (action) {
        var confirm = action.id.indexOf("approve") !== -1;
        var btn = button(
          action.label,
          confirm ? "btn-confirm" : "btn-default",
        );
        btn.addEventListener("click", function () {
          runAction(ctx, action, path).then(function () {
            mountDesign(root, ctx);
          }).catch(function (err) {
            window.alert(err.message || String(err));
          });
        });
        row.appendChild(btn);
      });
      root.appendChild(row);
    }).catch(function (err) {
      root.textContent = "";
      root.appendChild(
        el("p", "gl-text-sm gl-text-danger gl-m-0", err.message || String(err)),
      );
    });
  }

  function runAction(ctx, action, mrPath) {
    var work = Promise.resolve();
    if (action.needNote) {
      var note = window.prompt("What should change?");
      if (!note) return Promise.reject(new Error("Cancelled"));
      work = api(mrPath + "/notes", { method: "POST", body: { body: note } });
    }
    return work.then(function () {
      var body = {};
      if (action.add.length) body.add_labels = action.add.join(",");
      if (action.remove.length) body.remove_labels = action.remove.join(",");
      if (body.add_labels || body.remove_labels) {
        return api(mrPath, { method: "PUT", body: body });
      }
    }).then(function () {
      if (action.callApproveApi) {
        return api(mrPath + "/approve", { method: "POST", body: {} }).catch(
          function () {
            return null;
          },
        );
      }
    });
  }

  function isAgentJob(name) {
    return name.indexOf("kit:agent:") === 0;
  }

  function mountTranscript(root, ctx) {
    root.textContent = "";
    if (ctx.kind !== "merge_request" || !ctx.iid) {
      root.appendChild(el("p", "gl-text-sm gl-text-subtle", "Open a merge request."));
      return;
    }
    var base = "/api/v4/projects/" + encodeURIComponent(ctx.projectId);
    var mrBase = base + "/merge_requests/" + ctx.iid;

    Promise.all([
      api(mrBase + "/notes?sort=asc&order_by=created_at&per_page=100"),
      api(mrBase + "/pipelines?per_page=20"),
    ]).then(function (pair) {
      var notes = pair[0] || [];
      var pipelines = pair[1] || [];
      var jobFetches = pipelines.slice(0, 8).map(function (p) {
        return api(base + "/pipelines/" + p.id + "/jobs?per_page=100");
      });
      return Promise.all(jobFetches).then(function (jobLists) {
        var jobs = [];
        jobLists.forEach(function (list) {
          (list || []).forEach(function (job) {
            if (isAgentJob(job.name)) jobs.push(job);
          });
        });
        renderTranscript(root, notes, jobs, base);
      });
    }).catch(function (err) {
      root.textContent = "";
      root.appendChild(
        el("p", "gl-text-sm gl-text-danger", err.message || String(err)),
      );
    });
  }

  function renderTranscript(root, notes, jobs, base) {
    root.textContent = "";

    var chat = el("div", "gl-mb-5");
    chat.appendChild(el("h3", "gl-heading-3 gl-mt-0", "Conversation"));
    if (!notes.length) {
      chat.appendChild(
        el("p", "gl-text-sm gl-text-subtle", "No notes on this merge request yet."),
      );
    }
    notes.forEach(function (note) {
      if (note.system) return;
      var card = el(
        "article",
        "gl-border gl-rounded-base gl-p-3 gl-mb-3",
      );
      var who = (note.author && note.author.name) || "Unknown";
      var when = note.created_at ? new Date(note.created_at).toLocaleString() : "";
      card.appendChild(
        el("p", "gl-text-sm gl-font-bold gl-m-0 gl-mb-2", who + " · " + when),
      );
      var body = el("pre", "gl-m-0 gl-text-sm");
      body.style.whiteSpace = "pre-wrap";
      body.style.fontFamily = "inherit";
      body.textContent = note.body || "";
      card.appendChild(body);
      chat.appendChild(card);
    });
    root.appendChild(chat);

    var runs = el("div");
    runs.appendChild(el("h3", "gl-heading-3", "Agent transcripts"));
    if (!jobs.length) {
      runs.appendChild(
        el(
          "p",
          "gl-text-sm gl-text-subtle",
          "No agent job transcripts on recent pipelines.",
        ),
      );
      root.appendChild(runs);
      return;
    }
    jobs.forEach(function (job) {
      var details = document.createElement("details");
      details.className = "gl-border gl-rounded-base gl-p-3 gl-mb-3";
      var summary = document.createElement("summary");
      summary.className = "gl-font-bold gl-cursor-pointer";
      summary.textContent = job.name + " · " + (job.status || "") +
        (job.finished_at ? " · " + new Date(job.finished_at).toLocaleString() : "");
      details.appendChild(summary);
      var pre = el("pre", "gl-mt-3 gl-mb-0 gl-text-sm");
      pre.style.maxHeight = "32rem";
      pre.style.overflow = "auto";
      pre.style.whiteSpace = "pre-wrap";
      pre.textContent = "Open to load the full job trace.";
      details.appendChild(pre);
      details.addEventListener("toggle", function () {
        if (!details.open || details.dataset.loaded) return;
        api(base + "/jobs/" + job.id + "/trace").then(function (text) {
          details.dataset.loaded = "1";
          pre.textContent = text || "(empty trace)";
        }).catch(function (err) {
          pre.textContent = err.message || String(err);
        });
      });
      runs.appendChild(details);
    });
    root.appendChild(runs);
  }

  function leaveDiffsLayout() {
    var mrTabs = window.mrTabs;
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

  function showAgentsTab(event) {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    var panes = document.querySelectorAll("#diff-notes-app > .tab-pane");
    for (var i = 0; i < panes.length; i++) {
      panes[i].style.display = "none";
      panes[i].classList.remove("active");
    }
    var tabs = document.querySelectorAll(".merge-request-tabs li");
    for (var t = 0; t < tabs.length; t++) {
      tabs[t].classList.remove("active");
    }
    var pane = document.getElementById("kit-agents");
    if (pane) {
      pane.style.display = "block";
      pane.classList.add("active");
    }
    var tab = document.querySelector(".js-kit-agents-tab");
    if (tab) tab.classList.add("active");
    leaveDiffsLayout();
    window.scrollTo(0, 0);
  }

  function bindAgentsTab() {
    var link = document.querySelector(".js-kit-agents-tab-link");
    if (!link) return;
    link.addEventListener("click", showAgentsTab);
  }

  function start() {
    bindAgentsTab();
    var ctx = parsePage(location.pathname, projectIdFromPage());
    var design = document.getElementById("js-kit-design-approval");
    if (design) mountDesign(design, ctx);
    var transcript = document.getElementById("js-kit-agent-transcript");
    if (transcript) mountTranscript(transcript, ctx);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
