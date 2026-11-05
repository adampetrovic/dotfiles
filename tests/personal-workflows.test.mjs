// Run: node tests/personal-workflows.test.mjs [installed pi-workflows package]
// Scripted graph tests use the installed loader and never call a model or edit a project.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, cp, mkdir, appendFile, readFile, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageDir = path.resolve(process.argv[2] ?? path.join(homedir(), ".pi/agent/npm/node_modules/@osolmaz/pi-workflows"));
const api = await import(pathToFileURL(path.join(packageDir, "dist/workflows/index.js")));
const source = path.join(root, "dot_pi/agent/workflows");
const helperNames = ["explore-loop", "delivery-plan", "plan-implement-loop"];
const names = [...helperNames, "review-ready"];
const workflows = Object.fromEntries(await Promise.all(names.map(async name => {
  const workflow = await api.loadWorkflowFile(path.join(source, `${name}.workflow.ts`));
  api.validateWorkflowDefinition(workflow);
  assert.equal(workflow.name, name);
  assert.ok(Number.isInteger(workflow.maxSteps) && workflow.maxSteps > 0);
  for (const node of Object.values(workflow.nodes)) {
    if (node.nodeType === "agent") {
      assert.ok(node.timeoutMs > 0, "Agent needs explicit timeout");
      assert.equal(typeof node.validate, "function", "Routed model output needs validation");
      await assert.rejects(async () => node.validate({}, {}));
    }
  }
  for (const input of [null, {}, { task: " " }, { task: 42 }, { task: "Test task", context: 1 }]) {
    assert.throws(() => workflow.input(input));
  }
  for (const maxRounds of [0, 9, 1.5, "3"]) {
    assert.throws(() => workflow.input({ task: "Test task", maxRounds }));
  }
  for (const maxRounds of [1, 3, 8]) {
    assert.equal(workflow.input({ task: "Test task", maxRounds }).maxRounds, maxRounds);
  }
  return [name, workflow];
})));

// Discovery is checked against a temporary deployed layout, without touching ~/.pi.
const home = await mkdtemp(path.join(tmpdir(), "personal-workflows-"));
try {
  const target = path.join(home, ".pi/agent/workflows");
  await mkdir(path.dirname(target), { recursive: true });
  await cp(source, target, { recursive: true });
  const discovered = await api.discoverWorkflows({ cwd: home, homeDir: home });
  for (const name of names) {
    assert.ok(discovered.some(item => item.name === name && item.source === "global"));
    await api.resolveWorkflowRef(name, { cwd: home, homeDir: home });
  }
  await appendFile(path.join(target, "lib/personal.ts"), "\n// Simulate a helper-only update\n");
  for (const name of helperNames) {
    await assert.rejects(() => api.loadWorkflowFile(path.join(target, `${name}.workflow.ts`)), /helper changed/);
  }
  assert.equal((await api.loadWorkflowFile(path.join(target, "review-ready.workflow.ts"))).name, "review-ready");
} finally {
  await rm(home, { recursive: true, force: true });
}

async function walk(name, scripts, input = {}) {
  const workflow = workflows[name];
  const outputs = {};
  const results = {};
  const steps = [];
  const counts = {};
  const prompts = [];
  const state = { steps, outputs, results };
  const context = {
    input: workflow.input({ task: "Test a personal project", ...input }),
    outputs, results, state, signal: new AbortController().signal,
  };
  let id = workflow.startAt;
  let last;
  while (id !== null) {
    assert.ok(steps.length < workflow.maxSteps, `${name} exhausted maxSteps`);
    const node = workflow.nodes[id];
    assert.ok(node, `Missing node ${id}`);
    counts[id] = (counts[id] ?? 0) + 1;
    let output;
    if (node.nodeType === "compute") {
      output = await node.run(context);
    } else {
      if (node.nodeType === "agent") {
        const prompt = await node.prompt(context);
        assert.ok(typeof prompt === "string" && prompt.length > 0);
        assert.ok(!prompt.includes("[object Object]"));
        prompts.push({ id, prompt });
      }
      const script = scripts[id];
      assert.ok(script, `No scripted answer for ${name}/${id}`);
      output = structuredClone(typeof script === "function" ? script(counts[id], context) : script);
      if (node.nodeType === "agent" && node.validate) output = await node.validate(output, context);
      if (node.humanDecision) {
        assert.equal(node.humanDecision.onTimeout, undefined);
        const request = api.createHumanDecisionRequest({
          runId: "test", workflowName: name, nodeId: id, attemptId: `attempt-${steps.length}`,
          contract: node.humanDecision, prompt: await node.humanDecision.request(context),
        });
        output = api.validateHumanDecisionResponse(request, output);
      }
    }
    last = output;
    outputs[id] = output;
    results[id] = { nodeId: id, nodeType: node.nodeType, outcome: "ok", output };
    steps.push({ nodeId: id, nodeType: node.nodeType, outcome: "ok", output });
    id = api.resolveNext(workflow.edges, id, output, results[id]);
  }
  return { last, outputs, counts, prompts, steps };
}

for (const work of [false, true]) {
  const ignored = execFileSync("chezmoi", ["execute-template", "--config", "/dev/null", "--config-format", "toml", "--source", root, "--override-data", JSON.stringify({ profile: work ? "work" : "personal", work, personal: !work }), "--file", path.join(root, ".chezmoiignore.tmpl")], { encoding: "utf8", timeout: 10000 });
  assert.ok(!ignored.split("\n").includes(".pi/agent/workflows"));
  assert.ok(ignored.includes("tests/personal-workflows.test.mjs"));
  assert.ok(!ignored.split("\n").includes(".pi/agent/agents/ReviewReadyReview.md"));
  const reviewer = execFileSync("chezmoi", ["execute-template", "--config", "/dev/null", "--config-format", "toml", "--override-data", JSON.stringify({ personal: !work }), "--file", path.join(root, "dot_pi/agent/agents/ReviewReadyReview.md.tmpl")], { encoding: "utf8", timeout: 10000 });
  assert.ok(reviewer.includes(work ? "anthropic/claude-opus-5-5" : "openai-codex/gpt-6-astra"));
  assert.ok(reviewer.includes("tools: read, bash, grep, find, ls"));

  // Apply only a synthetic source tree, with isolated state/cache and no hooks or secrets.
  // Runtime-installed files must survive both initial deployment and subsequent applies.
  const fixture = await mkdtemp(path.join(tmpdir(), "workflow-coexistence-"));
  try {
    const fixtureSource = path.join(fixture, "source");
    const destination = path.join(fixture, "home");
    await mkdir(path.join(fixtureSource, "dot_pi/agent/agents"), { recursive: true });
    await cp(source, path.join(fixtureSource, "dot_pi/agent/workflows"), { recursive: true });
    await cp(path.join(root, ".chezmoiignore.tmpl"), path.join(fixtureSource, ".chezmoiignore.tmpl"));
    await cp(path.join(root, "dot_pi/agent/agents/ReviewReadyReview.md.tmpl"), path.join(fixtureSource, "dot_pi/agent/agents/ReviewReadyReview.md.tmpl"));
    const installed = path.join(destination, ".pi/agent/workflows");
    const sentinels = {
      "work-only.workflow.ts": "// Installed by the work package\n",
      "lib/work-only.ts": "// Work-owned helper\n",
      ".runtime/state.json": '{"run":"preserve-me"}\n',
    };
    for (const [relative, content] of Object.entries(sentinels)) {
      const target = path.join(installed, relative);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content);
    }
    const args = ["apply", "--config", "/dev/null", "--config-format", "toml",
      "--source", fixtureSource, "--destination", destination,
      "--persistent-state", path.join(fixture, "state.boltdb"), "--cache", path.join(fixture, "cache"),
      "--override-data", JSON.stringify({ profile: work ? "work" : "personal", work, personal: !work }),
      "--no-tty", "--error-on-conflict"];
    for (let pass = 0; pass < 2; pass++) {
      execFileSync("chezmoi", args, { encoding: "utf8", timeout: 10000 });
      for (const name of names) {
        assert.equal(await readFile(path.join(installed, `${name}.workflow.ts`), "utf8"),
          await readFile(path.join(source, `${name}.workflow.ts`), "utf8"));
      }
      assert.equal(await readFile(path.join(installed, "lib/personal.ts"), "utf8"),
        await readFile(path.join(source, "lib/personal.ts"), "utf8"));
      assert.equal(await readFile(path.join(destination, ".pi/agent/agents/ReviewReadyReview.md"), "utf8"), reviewer);
      for (const [relative, content] of Object.entries(sentinels)) {
        assert.equal(await readFile(path.join(installed, relative), "utf8"), content);
      }
      // Simulate a package update between applies, without involving private work code.
      sentinels["work-only.workflow.ts"] = "// Updated by the work package\n";
      await writeFile(path.join(installed, "work-only.workflow.ts"), sentinels["work-only.workflow.ts"]);
    }
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}
const finding = (status = "enough", round = 1) => ({
  status, summary: `Investigation ${round}`, recommendation: "Reuse the existing helper",
  evidence: [`src/helper.ts:${round}`], uncertainty: [], nextAction: "Plan the change",
  questions: status === "enough" ? [] : ["Which behavior is wanted?"],
});
const plan = (round = 1) => ({ status: "ready", summary: `Plan ${round}`, plan: `Change helper ${round}; run tests`, evidence: ["src/helper.ts:1"], question: "" });
const review = (status = "pass", round = 1) => ({ status, summary: `Review ${round}`, findings: status === "fix" ? [`Fix edge case ${round}`] : [], evidence: [`tests/helper.test.ts:${round}`], question: status === "blocked" ? "Which behavior is wanted?" : "" });

assert.equal((await walk("explore-loop", { investigate: finding() })).last.status, "complete");
assert.equal((await walk("explore-loop", { investigate: finding("blocked") })).last.status, "blocked");
const explored = await walk("explore-loop", { investigate: n => finding(n === 1 ? "more" : "enough", n) });
assert.equal(explored.counts.investigate, 2);
assert.ok(explored.prompts[1].prompt.includes("Investigation 1"));
assert.equal((await walk("explore-loop", { investigate: finding("more") }, { maxRounds: 8 })).counts.investigate, 2);
for (const maxRounds of [1, 3, 8]) {
  const run = await walk("explore-loop", { investigate: n => finding("more", n) }, { maxRounds });
  assert.equal(run.last.status, "incomplete");
  assert.equal(run.counts.investigate, maxRounds);
}
assert.equal((await walk("delivery-plan", { draft: plan(), review: review() })).last.status, "complete");
assert.equal((await walk("delivery-plan", { draft: plan(), review: review("blocked") })).last.status, "blocked");
assert.equal((await walk("delivery-plan", { draft: { ...plan(), status: "blocked", question: "What scope?" }, review: review() })).last.status, "blocked");
const revised = await walk("delivery-plan", { draft: n => plan(n), review: n => review(n === 1 ? "fix" : "pass", n) });
assert.equal(revised.counts.draft, 2);
assert.ok(revised.prompts.find(p => p.id === "draft" && p.prompt.includes("Fix edge case 1")));
assert.equal((await walk("delivery-plan", { draft: n => plan(n), review: review("fix") }, { maxRounds: 8 })).counts.draft, 2);
for (const maxRounds of [1, 3, 8]) {
  const run = await walk("delivery-plan", { draft: n => plan(n), review: n => review("fix", n) }, { maxRounds });
  assert.equal(run.last.status, "incomplete");
  assert.equal(run.counts.draft, maxRounds);
}
const work = (outcome = "passed") => ({ status: "ready", summary: "Implemented helper", evidence: ["src/helper.ts:1"], question: "", checks: [{ command: "npm test", outcome, detail: outcome === "passed" ? "12 tests passed" : "Test evidence incomplete" }] });
const implementation = { plan: plan(), approval: { choice: "approve" }, implement: work(), review: review() };
const implemented = await walk("plan-implement-loop", implementation);
assert.equal(implemented.last.status, "complete");
assert.ok(implemented.steps.findIndex(s => s.nodeId === "approval") < implemented.steps.findIndex(s => s.nodeId === "implement"));
assert.equal((await walk("plan-implement-loop", { plan: plan(), approval: { choice: "stop" } })).last.status, "stopped");
assert.equal((await walk("plan-implement-loop", { plan: { ...plan(), status: "blocked", question: "What scope?" } })).last.status, "blocked");
const replanned = await walk("plan-implement-loop", { ...implementation, plan: n => plan(n), approval: n => n === 1 ? { choice: "revise", input: { feedback: "Use the existing helper" } } : { choice: "approve" } });
assert.equal(replanned.counts.plan, 2);
assert.ok(replanned.prompts.find(p => p.id === "plan" && p.prompt.includes("Use the existing helper")));
assert.equal((await walk("plan-implement-loop", { plan: plan(), approval: { choice: "revise", input: { feedback: "Change it" } } })).last.status, "incomplete");
await assert.rejects(() => walk("plan-implement-loop", { plan: plan(), approval: { choice: "revise", input: { feedback: "" } } }));
for (const maxRounds of [1, 3, 8]) {
  const exhaustedPlan = await walk("plan-implement-loop", { plan: n => plan(n), approval: { choice: "revise", input: { feedback: "Change it" } } }, { maxRounds });
  assert.equal(exhaustedPlan.last.status, "incomplete");
  assert.equal(exhaustedPlan.counts.plan, maxRounds);
  assert.equal(exhaustedPlan.counts.implement, undefined);
  const exhaustedWork = await walk("plan-implement-loop", { ...implementation, review: n => review("fix", n) }, { maxRounds });
  assert.equal(exhaustedWork.last.status, "incomplete");
  assert.equal(exhaustedWork.counts.implement, maxRounds);
}
assert.equal((await walk("plan-implement-loop", { ...implementation, review: review("fix") }, { maxRounds: 8 })).counts.implement, 2);
for (const outcome of ["failed", "skipped"]) {
  assert.equal((await walk("plan-implement-loop", { ...implementation, implement: work(outcome) }, { maxRounds: 1 })).last.status, "incomplete");
}
assert.equal((await walk("plan-implement-loop", { ...implementation, implement: { ...work(), status: "blocked", question: "May the scope change?" } })).last.status, "blocked");
assert.equal((await walk("plan-implement-loop", { ...implementation, review: review("blocked") })).last.status, "blocked");
const fixed = await walk("plan-implement-loop", { ...implementation, review: n => review(n === 1 ? "fix" : "pass", n) });
assert.equal(fixed.last.status, "complete");
assert.equal(fixed.counts.implement, 2);
assert.ok(fixed.prompts.find(p => p.id === "implement" && p.prompt.includes("Fix edge case 1")));

// review-ready's local evidence gates: all agents below are scripted, never live.
const rrScope = { root: "/synthetic/repo", base: "immutable-base", change: "original-change", paths: ["src/helper.ts"], preserved: ["unrelated.txt:sha256"], requiredChecks: ["node --test"], affectedFlows: ["helper input"] };
const fingerprint = n => n.toString(16).padStart(64, "0");
const rrReport = (n = 1) => ({ status: "ok", summary: `Content ${n}`, questions: [], evidence: ["Synthetic source evidence"], scope: rrScope, fingerprint: fingerprint(n) });
const rrVerify = (n = 1) => ({ ...rrReport(n), checks: [{ command: "node --test", outcome: "passed", evidence: "12 passed" }], flows: [{ name: "helper input", expected: "valid result", observed: "valid result", outcome: "passed", evidence: "synthetic input -> output" }] });
const rrDimensions = ["verification", "alignment", "impact", "rollbackCost", "errorDetection"];
const rrRisks = (score = 0) => Object.fromEntries(rrDimensions.map(d => [d, { score, rationale: "Local bounded change", evidence: ["Synthetic evidence"], mitigation: "No additional mitigation needed" }]));
const rrFinding = n => ({ id: `edge-${n}`, severity: "important", location: "src/helper.ts:1", impact: "Wrong edge result", suggestedFix: "Correct edge case", evidence: ["synthetic failure"], disposition: "fix" });
const rrReview = (n = 1, needsFix = false) => ({ ...rrReport(n), reviewer: `fresh-session-${n}`, isolated: true, findings: needsFix ? [rrFinding(n)] : [], risks: rrRisks(needsFix ? 2 : 0) });
const rrFix = n => ({ ...rrReport(n + 1), implementer: `implement-session-${n}`, addressed: [`edge-${n}`], changedPaths: ["src/helper.ts"] });
const rrScript = { inspect: rrReport(), verify: rrVerify(), review: rrReview() };
const rrWalk = (script = rrScript, input = {}) => walk("review-ready", script, input);
assert.equal((await rrWalk()).last.status, "ready");
const rrFixed = await rrWalk({ inspect: rrReport(), verify: n => rrVerify(n), review: n => rrReview(n, n === 1), fix: n => rrFix(n) });
assert.equal(rrFixed.last.status, "ready");
assert.equal(rrFixed.counts.fix, 1);
assert.equal(rrFixed.last.initialRisk.impact.score, 2);
assert.equal(rrFixed.last.finalRisk.impact.score, 0);
assert.deepEqual(rrFixed.last.evidence.assess.history[0].findings, [rrFinding(1)]);
assert.deepEqual(rrFixed.last.evidence.assess.verificationHistory.map(v => v.fingerprint), [fingerprint(1), fingerprint(2)]);
assert.ok(rrFixed.prompts.filter(p => p.id === "review").every(p => p.prompt.includes("NEW isolated ReviewReadyReview")));
assert.ok(rrFixed.prompts.find(p => p.id === "fix").prompt.includes("edge-1"));
for (const maxRounds of [1, 3, 8]) {
  const run = await rrWalk({ inspect: rrReport(), verify: n => rrVerify(n), review: n => rrReview(n, true), fix: n => rrFix(n) }, { maxRounds });
  assert.equal(run.last.status, "incomplete");
  assert.equal(run.counts.review, maxRounds);
  assert.equal(run.counts.fix ?? 0, maxRounds - 1);
}
const blockedReport = r => ({ ...r, status: "blocked", questions: ["May the scope change?"] });
for (const stage of ["inspect", "verify", "review", "fix"]) {
  const script = { ...rrScript, [stage]: blockedReport(stage === "inspect" ? rrReport() : stage === "verify" ? rrVerify() : stage === "review" ? rrReview() : rrFix(1)) };
  if (stage === "fix") script.review = rrReview(1, true);
  const run = await rrWalk(script);
  assert.equal(run.last.status, "blocked", stage);
  assert.ok(run.last.questions.length);
  if (stage === "inspect") assert.equal(run.counts.verify, undefined);
  if (stage === "verify") assert.equal(run.counts.review, undefined);
  if (stage === "review") assert.equal(run.counts.fix, undefined);
  if (stage === "fix") assert.equal(run.counts.verify, 1);
}
for (const outcome of ["failed", "skipped"]) {
  const v = rrVerify(); v.checks[0].outcome = outcome;
  assert.equal((await rrWalk({ ...rrScript, verify: v })).last.status, "incomplete");
  const flow = rrVerify(); flow.flows[0].outcome = outcome;
  assert.equal((await rrWalk({ ...rrScript, verify: flow })).last.status, "incomplete");
}
for (const field of ["checks", "flows"]) {
  assert.equal((await rrWalk({ ...rrScript, verify: { ...rrVerify(), [field]: [] } })).last.status, "incomplete");
}
for (const dimension of rrDimensions) {
  for (const score of [0, 1, 2, "unknown"]) {
    const risks = rrRisks(); risks[dimension].score = score;
    const run = await rrWalk({ ...rrScript, review: { ...rrReview(), risks } });
    assert.equal(run.last.status, score === 0 || score === 1 ? "ready" : "incomplete");
    assert.equal(run.counts.fix, undefined);
  }
}
for (const patch of [{ isolated: false }, { fingerprint: fingerprint(2) }, { scope: { ...rrScope, base: "drift" } }, { findings: [{ ...rrFinding(1), disposition: "human" }] }]) {
  assert.equal((await rrWalk({ ...rrScript, review: { ...rrReview(), ...patch } })).last.status, "blocked");
}
const outsideFinding = await rrWalk({ ...rrScript, review: { ...rrReview(1, true), findings: [{ ...rrFinding(1), location: "outside.ts:1" }] } });
assert.equal(outsideFinding.last.status, "blocked");
assert.equal(outsideFinding.counts.fix, undefined, "Out-of-scope finding must stop before edits");
for (const patch of [{ fingerprint: fingerprint(2) }, { scope: { ...rrScope, paths: ["unauthorized.ts"] } }]) {
  const run = await rrWalk({ ...rrScript, verify: { ...rrVerify(), ...patch } });
  assert.equal(run.last.status, "blocked");
  assert.equal(run.counts.review, undefined);
}
for (const patch of [{ fingerprint: fingerprint(1) }, { changedPaths: ["unauthorized.ts"] }, { changedPaths: [] }, { addressed: ["unknown-id"] }]) {
  const run = await rrWalk({ ...rrScript, review: rrReview(1, true), fix: { ...rrFix(1), ...patch } });
  assert.equal(run.last.status, "blocked");
  assert.equal(run.counts.verify, 1);
  assert.equal(run.last.finalRisk, null, "A stopped fix cannot label the older review as final risk for new content");
}
const repeatedFindings = await rrWalk({ inspect: rrReport(), verify: n => rrVerify(n), review: n => ({ ...rrReview(n, true), findings: [rrFinding(1)] }), fix: n => rrFix(n) }, { maxRounds: 8 });
assert.equal(repeatedFindings.counts.review, 2);
assert.equal(repeatedFindings.counts.fix, 1);
assert.match(repeatedFindings.last.summary, /no progress/);
const reusedReviewer = await rrWalk({ inspect: rrReport(), verify: n => rrVerify(n), review: n => ({ ...rrReview(n, n === 1), reviewer: "reused" }), fix: n => rrFix(n) });
assert.equal(reusedReviewer.last.status, "blocked");
const rrWorkflow = workflows["review-ready"];
for (const value of ["", 42, null]) assert.throws(() => rrWorkflow.input({ task: "intent", change: value }));
assert.equal(rrWorkflow.input({ task: "intent" }).change, "current existing change");
assert.equal(rrWorkflow.input({ task: "intent" }).maxRounds, 3);
for (const invalid of [{ ...rrReview(), risks: {} }, { ...rrReview(), risks: rrRisks(3) }, { ...rrReview(), findings: [rrFinding(1), rrFinding(1)] }, { ...rrReview(), fingerprint: "commit-id" }]) {
  assert.throws(() => rrWorkflow.nodes.review.validate(invalid));
}
assert.throws(() => rrWorkflow.nodes.inspect.validate({ ...rrReport(), scope: { ...rrScope, paths: ["../escape"] } }));
const unknownScope = await rrWalk({ inspect: { ...blockedReport(rrReport()), scope: null, fingerprint: null } });
assert.equal(unknownScope.last.status, "blocked");
assert.equal(unknownScope.counts.verify, undefined);

// Exercise persistence and runtime boundaries with a scripted executor, isolated from live Pi state.
const runtimeDir = await mkdtemp(path.join(tmpdir(), "personal-workflows-runtime-"));
try {
  let serial = 0;
  async function execute(workflow, script) {
    const visited = [];
    const engine = new api.WorkflowEngine({
      databasePath: path.join(runtimeDir, `${serial++}.sqlite`),
      executor: { async runAgentStep(request) {
        visited.push(request.contract.nodeId);
        const accepted = await request.accept(script[request.contract.nodeId]);
        assert.equal(accepted.ok, true, accepted.error);
        return { output: accepted.value };
      } },
    });
    const { state } = await engine.run(workflow, { task: "Scripted smoke test", maxRounds: 1 });
    return { state, visited, engine };
  }
  assert.equal((await execute(workflows["explore-loop"], { investigate: finding() })).state.status, "completed");
  assert.equal((await execute(workflows["delivery-plan"], { draft: plan(), review: review() })).state.status, "completed");
  const parked = await execute(workflows["plan-implement-loop"], { plan: plan() });
  assert.equal(parked.state.status, "waiting");
  assert.deepEqual(parked.visited, ["plan"], "Protected approval must park before implementation");
  await assert.rejects(() => parked.engine.resumeRun(workflows["plan-implement-loop"], parked.state.runId), /status waiting/);
  assert.deepEqual(parked.visited, ["plan"], "Resume must retain the accepted plan and cannot bypass approval");

  assert.equal((await execute(rrWorkflow, rrScript)).state.status, "completed");
  // A parked review resumes at review without replaying accepted inspection/checks.
  // Use an actual copied source file and hash to exercise source identity rejection.
  const rrSourcePath = path.join(runtimeDir, "review-ready.workflow.ts");
  await cp(path.join(source, "review-ready.workflow.ts"), rrSourcePath);
  const sourceIdentity = async () => ({ kind: "file", path: rrSourcePath, hash: createHash("sha256").update(await readFile(rrSourcePath)).digest("hex") });
  const rrSource = await sourceIdentity();
  const rrLoaded = await api.loadWorkflowFile(rrSourcePath);
  const rrVisited = [];
  let interruptReview = true;
  let rrEngine;
  rrEngine = new api.WorkflowEngine({
    databasePath: path.join(runtimeDir, `${serial++}.sqlite`),
    executor: { async runAgentStep(request, signal) {
      const id = request.contract.nodeId;
      rrVisited.push(id);
      if (id === "review" && interruptReview) {
        return new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          queueMicrotask(() => rrEngine.park());
        });
      }
      const accepted = await request.accept(rrScript[id]);
      assert.equal(accepted.ok, true, accepted.error);
      return { output: accepted.value };
    } },
  });
  const interrupted = await rrEngine.run(rrLoaded, { task: "Resume synthetic review" }, { workflowSource: rrSource });
  assert.equal(interrupted.state.status, "running");
  assert.deepEqual(rrVisited, ["inspect", "verify", "review"]);
  await appendFile(rrSourcePath, "\n// Changed workflow body\n");
  const changedWorkflow = await api.loadWorkflowFile(rrSourcePath);
  const changedSource = await sourceIdentity();
  await assert.rejects(() => rrEngine.resumeRun(changedWorkflow, interrupted.state.runId, { workflowSource: changedSource }), /source|changed|identity/i);
  assert.deepEqual(rrVisited, ["inspect", "verify", "review"], "Changed source must stop before more agent effects");
  await cp(path.join(source, "review-ready.workflow.ts"), rrSourcePath);
  assert.deepEqual(await sourceIdentity(), rrSource, "Restore the exact source before resuming");
  interruptReview = false;
  const resumed = await rrEngine.resumeRun(rrLoaded, interrupted.state.runId, { workflowSource: rrSource });
  assert.equal(resumed.state.status, "completed");
  assert.deepEqual(rrVisited, ["inspect", "verify", "review", "review"]);

  for (const original of [workflows["explore-loop"], rrWorkflow]) {
    const start = original.startAt;
    const timeoutWorkflow = { ...original, nodes: { ...original.nodes, [start]: { ...original.nodes[start], timeoutMs: 5 } } };
    for (const mode of ["failed", "timed_out", "cancelled"]) {
      let engine;
      engine = new api.WorkflowEngine({
        databasePath: path.join(runtimeDir, `${serial++}.sqlite`),
        executor: { async runAgentStep(_request, signal) {
          if (mode === "failed") throw new Error("Scripted executor failure");
          return new Promise((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            if (mode === "cancelled") queueMicrotask(() => engine.cancel());
          });
        } },
      });
      const { state } = await engine.run(mode === "timed_out" ? timeoutWorkflow : original, { task: "Test interruption" });
      assert.equal(state.status, mode);
    }
  }
} finally {
  await rm(runtimeDir, { recursive: true, force: true });
}
console.log("PASS: loading, inputs, discovery, profiles, approval, feedback, budgets, review-ready evidence/risk gates, persistence, source resume, failures, timeout and cancellation");
