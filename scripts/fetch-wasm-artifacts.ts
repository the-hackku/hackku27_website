import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import AdmZip from "adm-zip";

const ROOT = resolve(import.meta.dir, "..");
const REPO = process.env.GITHUB_REPOSITORY ?? "the-hackku/hackku27_website";
const TOKEN = process.env.GITHUB_ARTIFACTS_TOKEN ?? process.env.GITHUB_TOKEN;
const TARGET_SHA = process.env.VERCEL_GIT_COMMIT_SHA;
const TARGET_BRANCH = process.env.VERCEL_GIT_COMMIT_REF ?? "main";
const FORCE_FETCH = process.argv.includes("--force");
const WORKFLOW_FILE = "native-wasm.yml";
const POLL_INTERVAL_MS = 5000;
const POLL_TIMEOUT_MS = Number.parseInt(
  process.env.WASM_FETCH_TIMEOUT_MS ?? String(5 * 60 * 1000),
  10,
);

const ACTIVE_RUN_STATUSES = new Set([
  "queued",
  "in_progress",
  "waiting",
  "pending",
  "requested",
]);

interface ArtifactTarget {
  artifactName: string;
  requiredFiles: Array<{
    entryName: string;
    destinations: string[];
  }>;
}

const TARGETS: ArtifactTarget[] = [
  {
    artifactName: "native-judging-wasm",
    requiredFiles: [
      {
        entryName: "judging.wasm",
        destinations: [
          resolve(ROOT, "native/judging/build/release/judging.wasm"),
        ],
      },
    ],
  },
  {
    artifactName: "native-qpdf-wasm",
    requiredFiles: [
      {
        entryName: "qpdf.mjs",
        destinations: [
          resolve(ROOT, "native/qpdf/build/release/qpdf.mjs"),
          resolve(ROOT, "public/wasm/qpdf.mjs"),
        ],
      },
      {
        entryName: "qpdf.wasm",
        destinations: [
          resolve(ROOT, "native/qpdf/build/release/qpdf.wasm"),
          resolve(ROOT, "public/wasm/qpdf.wasm"),
        ],
      },
    ],
  },
];

interface GitHubArtifact {
  id: number;
  name: string;
  expired: boolean;
  archive_download_url: string;
  created_at: string;
  workflow_run?: {
    head_branch?: string;
    head_sha?: string;
  };
}

function allDestinationsExist(target: ArtifactTarget): boolean {
  return target.requiredFiles.every((f) =>
    f.destinations.every((dest) => existsSync(dest)),
  );
}

function stageLocalQpdfIfPresent(): void {
  const releaseDir = resolve(ROOT, "native/qpdf/build/release");
  const devDir = resolve(ROOT, "native/qpdf/build/dev");
  const srcDir = existsSync(resolve(releaseDir, "qpdf.wasm"))
    ? releaseDir
    : existsSync(resolve(devDir, "qpdf.wasm"))
      ? devDir
      : null;

  if (!srcDir) {
    return;
  }

  for (const file of ["qpdf.mjs", "qpdf.wasm"]) {
    const src = resolve(srcDir, file);
    const dest = resolve(ROOT, "public/wasm", file);
    if (existsSync(src)) {
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(src, dest);
    }
  }
}

interface GitHubWorkflowRun {
  id: number;
  status: string;
  conclusion: string | null;
  html_url: string;
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

/**
 * If a `native-wasm.yml` workflow run is currently queued or in progress for
 * `VERCEL_GIT_COMMIT_SHA`, wait for it to finish before downloading artifacts
 * so Vercel picks up the freshly built WASM for this commit.
 */
async function waitForCommitWorkflowRun(token: string): Promise<void> {
  if (!TARGET_SHA) {
    return;
  }

  const url = `https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW_FILE}/runs?head_sha=${encodeURIComponent(TARGET_SHA)}&per_page=5`;
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  let waited = false;
  let lastActiveRun: GitHubWorkflowRun | undefined;

  while (Date.now() <= deadline) {
    const res = await fetch(url, { headers: githubHeaders(token) });

    if (res.status === 404) {
      return;
    }
    if (!res.ok) {
      throw new Error(
        `GitHub API error (${res.status}) checking ${WORKFLOW_FILE} runs: ${await res.text()}`,
      );
    }

    const data = (await res.json()) as {
      workflow_runs: GitHubWorkflowRun[];
    };
    const runs = data.workflow_runs;
    if (runs.length === 0) {
      return;
    }

    const activeRun = runs.find((r) => ACTIVE_RUN_STATUSES.has(r.status));
    if (!activeRun) {
      const [latest] = runs;
      if (
        latest.conclusion &&
        latest.conclusion !== "success" &&
        latest.conclusion !== "skipped"
      ) {
        throw new Error(
          `Native WASM build (${WORKFLOW_FILE}) for commit ${TARGET_SHA.slice(0, 7)} ended with "${latest.conclusion}": ${latest.html_url}`,
        );
      }
      if (waited) {
        console.log(
          `Native WASM build for ${TARGET_SHA.slice(0, 7)} completed (${latest.conclusion ?? "done"}).`,
        );
      }
      return;
    }

    lastActiveRun = activeRun;
    if (!waited) {
      console.log(
        `Waiting for ${WORKFLOW_FILE} run #${activeRun.id} (${activeRun.status}) for commit ${TARGET_SHA.slice(0, 7)}...`,
      );
      waited = true;
    }

    await Bun.sleep(POLL_INTERVAL_MS);
  }

  throw new Error(
    `Timed out waiting for ${WORKFLOW_FILE} run #${lastActiveRun?.id ?? "unknown"} (${lastActiveRun?.status ?? "in_progress"}): ${lastActiveRun?.html_url ?? url}`,
  );
}

async function fetchLatestArtifact(
  artifactName: string,
  token: string,
): Promise<GitHubArtifact> {
  const url = `https://api.github.com/repos/${REPO}/actions/artifacts?name=${encodeURIComponent(artifactName)}&per_page=20`;
  const res = await fetch(url, {
    headers: githubHeaders(token),
  });

  if (!res.ok) {
    throw new Error(
      `GitHub API error (${res.status}) listing artifact "${artifactName}": ${await res.text()}`,
    );
  }

  const data = (await res.json()) as { artifacts: GitHubArtifact[] };
  const valid = data.artifacts.filter((a) => !a.expired);
  if (valid.length === 0) {
    throw new Error(
      `No non-expired GitHub Actions artifact found with name "${artifactName}" in ${REPO}.`,
    );
  }

  // Prefer exact commit SHA, then matching branch, then latest on main, then most recent overall
  const chosen =
    (TARGET_SHA
      ? valid.find((a) => a.workflow_run?.head_sha === TARGET_SHA)
      : undefined) ??
    valid.find((a) => a.workflow_run?.head_branch === TARGET_BRANCH) ??
    valid.find((a) => a.workflow_run?.head_branch === "main") ??
    valid[0];

  return chosen;
}

async function downloadAndExtract(
  target: ArtifactTarget,
  token: string,
): Promise<void> {
  const artifact = await fetchLatestArtifact(target.artifactName, token);
  console.log(
    `Downloading ${target.artifactName} (id=${artifact.id}, branch=${artifact.workflow_run?.head_branch ?? "unknown"}, created=${artifact.created_at})...`,
  );

  const zipRes = await fetch(artifact.archive_download_url, {
    headers: githubHeaders(token),
    redirect: "follow",
  });

  if (!zipRes.ok) {
    throw new Error(
      `Failed to download artifact "${target.artifactName}" (${zipRes.status}): ${await zipRes.text()}`,
    );
  }

  const zipBuffer = Buffer.from(await zipRes.arrayBuffer());
  const zip = new AdmZip(zipBuffer);
  const entries = zip.getEntries();

  for (const fileSpec of target.requiredFiles) {
    const entry = entries.find(
      (e) =>
        !e.isDirectory &&
        (e.entryName === fileSpec.entryName ||
          e.entryName.endsWith(`/${fileSpec.entryName}`)),
    );
    if (!entry) {
      throw new Error(
        `Artifact "${target.artifactName}" is missing expected file "${fileSpec.entryName}".`,
      );
    }

    const content = new Uint8Array(entry.getData());
    for (const dest of fileSpec.destinations) {
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content);
    }
  }
}

async function main(): Promise<void> {
  stageLocalQpdfIfPresent();

  const missing = FORCE_FETCH
    ? TARGETS
    : TARGETS.filter((t) => !allDestinationsExist(t));

  if (missing.length === 0) {
    console.log("All native WASM artifacts are already present locally.");
    return;
  }

  if (!TOKEN) {
    const names = missing.map((m) => m.artifactName).join(", ");
    if (process.env.VERCEL === "1") {
      throw new Error(
        `Missing GITHUB_ARTIFACTS_TOKEN (or GITHUB_TOKEN) on Vercel; cannot fetch required WASM artifacts: ${names}.`,
      );
    }
    console.warn(
      `Skipping GitHub artifact fetch for [${names}] (no GITHUB_ARTIFACTS_TOKEN set). Build locally with \`bun run native:judging:release\` and \`bun run native:qpdf:release\`.`,
    );
    return;
  }

  await waitForCommitWorkflowRun(TOKEN);

  for (const target of missing) {
    await downloadAndExtract(target, TOKEN);
  }

  console.log("Successfully fetched and staged native WASM artifacts.");
}

await main();
