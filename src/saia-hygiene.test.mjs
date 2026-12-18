// Epic SAIA-HYGIENE — retired models and hand-curated metadata tables stay
// dead.
//
// User stories covered:
//   US-H1  As a user I want no shipped surface (runtime code, skills, docs)
//          to recommend a model that 500s because SAIA retired it.
//   US-H2  As a maintainer I want the sync scripts to contain no literal
//          context windows or force-include tables — facts come from the
//          collector, taste stays in the taste tables.
//   US-H3  As a maintainer I want every shell entry point to at least parse.

import assert from "node:assert/strict"
import test from "node:test"
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"

const RETIRED_IDS = ["glm-4.7", "qwen3.8-2.4t-a95b", "qwen3.5-122b-a10b", "qwen3.6-27b", "medgemma-27b-it"]

// Everything a user or pi session can read: runtime code, shipped skills,
// user-facing docs. (CHANGELOG is history and exempt.)
const SHIPPED_SURFACES = [
  "opencode.json",
  "src/opencode-saia.json",
  "src/generate-saia-config.sh",
  "README.md",
]

// Runtime sources are scanned too (the epic covers "runtime code"), but
// comments legitimately mention retired ids as historical context.
// Tests stay out — they reference retired ids on purpose.
// Shell scripts are included (ab-test.sh once shipped a model id that does
// not exist in the live catalogue); their comments are # lines.
const RUNTIME_SOURCES = readdirSync(new URL("../src", import.meta.url))
  .filter((name) => /\.(ts|mjs|js|tsx)$/.test(name) && !/\.test\./.test(name))
  .sort()
  .map((name) => `src/${name}`)
const RUNTIME_SHELL = readdirSync(new URL("../src", import.meta.url))
  .filter((name) => name.endsWith(".sh"))
  .sort()
  .map((name) => `src/${name}`)

test("US-H1: no shipped surface mentions a retired model", () => {
  for (const path of SHIPPED_SURFACES) {
    const content = readFileSync(new URL(`../${path}`, import.meta.url), "utf8")
    for (const id of RETIRED_IDS) {
      assert.ok(!content.includes(id), `${path} still references retired model ${id}`)
    }
  }
  for (const path of [...RUNTIME_SOURCES, ...RUNTIME_SHELL]) {
    const content = readFileSync(new URL(`../${path}`, import.meta.url), "utf8")
    // Strip comments before scanning — a comment about a retired model is history, not a recommendation
    const code = content.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)#.*$/gm, "$1")
    for (const id of RETIRED_IDS) {
      assert.ok(!code.includes(id), `${path} still references retired model ${id} in code`)
    }
  }
})

test("US-H2: sync script carries taste, not facts-as-literals", () => {
  const sync = readFileSync(new URL("../scripts/sync-saia-models.sh", import.meta.url), "utf8")
  assert.ok(!sync.includes("131072"), "sync script hardcodes a context window")
  assert.ok(!sync.includes("FORCE_INCLUDE"), "force-include table resurrected")
  assert.ok(!sync.includes("MODEL_METADATA"), "hand-curated metadata table resurrected")
  assert.ok(sync.includes("fact_for"), "sync script must read facts from the data file")
  // Issue #5 regression: the alias loop once wrote "context": null because the
  // DEFAULT_CONTEXT fallback only existed in the base-model loop. Both loops
  // must route through the shared context_of() helper.
  assert.ok(sync.includes("context_of"), "sync script lacks the shared context fallback")
  const contextAssignments = sync.match(/context=\$\(context_of/g) ?? []
  assert.equal(
    contextAssignments.length,
    2,
    `expected the base and alias loops to share context_of, found ${contextAssignments.length}`,
  )
})

test("US-H6: installer ships curated reasoning facts next to the runtime", () => {
  // Issue #6: V2 model registration advertises effort variants from
  // scripts/reasoning-models.json — installed runtimes must receive the file.
  const installer = readFileSync(new URL("../src/install-runtime.mjs", import.meta.url), "utf8")
  assert.ok(
    installer.includes("reasoning-models.json"),
    "install-runtime.mjs must copy scripts/reasoning-models.json into the installed runtime",
  )
  assert.ok(
    existsSync(new URL("../scripts/reasoning-models.json", import.meta.url)),
    "scripts/reasoning-models.json must exist for the installer to ship",
  )
})

test("US-H3: shell entry points parse", () => {
  // Glob everything — sync-config.sh shipped unparseable for months precisely
  // because an explicit list forgot it.
  const scripts = ["scripts", "src"]
    .flatMap((dir) =>
      readdirSync(new URL(`../${dir}`, import.meta.url))
        .filter((name) => name.endsWith(".sh"))
        .map((name) => `${dir}/${name}`),
    )
    .concat(["install.sh", "prepare-release.sh"])
    .filter((path) => existsSync(new URL(`../${path}`, import.meta.url)))
  assert.ok(scripts.length >= 10, `expected a healthy set of shell scripts, found ${scripts.length}`)
  for (const script of scripts) {
    execFileSync("bash", ["-n", new URL(`../${script}`, import.meta.url).pathname], { stdio: "pipe" })
  }
})

// US-H4: the hand-curated metadata functions in generate-saia-config.sh must
// route model ids by their size markers. Regression: unanchored *8b*/*7b* globs
// also matched "...-128b" ids, putting 120B+ models in the 8B cost/latency
// buckets (0.003 vs 0.075, fast vs moderate).
test("US-H4: metadata buckets anchor size globs and rank 128B ids correctly", () => {
  const script = new URL("../src/generate-saia-config.sh", import.meta.url).pathname
  // Source only the metadata functions — the script's main body must not run.
  const functions = ["get_cost_per_1k_tokens", "get_estimated_latency_ms", "get_recommended_for"]
    .map((fn) => execFileSync("sed", [`-n`, `/^${fn}()/,/^}/p`, script], { encoding: "utf8" }))
    .join("\n")
  assert.ok(functions.includes("get_recommended_for()"), "failed to extract metadata functions")

  const bucket = (fn, id) =>
    execFileSync("bash", ["-c", `${functions}\n${fn} "${id}"`], { encoding: "utf8" }).trim()

  assert.equal(bucket("get_cost_per_1k_tokens", "meta-llama-3.1-8b-instruct"), "0.003", "8B ids keep the small bucket")
  assert.equal(bucket("get_cost_per_1k_tokens", "acme-128b-instruct"), "0.075", "128B ids must not fall into the 8B cost bucket")
  assert.equal(bucket("get_estimated_latency_ms", "acme-128b-instruct"), "moderate", "128B ids must not get 8B latency")
  assert.equal(bucket("get_estimated_latency_ms", "meta-llama-3.1-8b-instruct"), "fast", "8B ids keep fast latency")
  assert.notEqual(bucket("get_recommended_for", "acme-128b-instruct"), "quick-edits,summarization,cost-optimization", "128B ids must not get the 8B use-case recommendation")
  assert.equal(bucket("get_cost_per_1k_tokens", "qwen3.5-397b-a17b"), "0.125", "flagship 397B bucket")
})

test("US-H5: runtime manifest lists only files that exist", async () => {
  // The installers copy exactly this list — a renamed or deleted file would
  // make every install fail (same drift class as the dangling bin entries).
  const { SAIA_RUNTIME_FILES, SAIA_PLUGIN_ROOT_FILES } = await import("./runtime-manifest.mjs")
  assert.ok(SAIA_RUNTIME_FILES.length >= 10, "manifest suspiciously small")
  for (const file of [...SAIA_RUNTIME_FILES, ...SAIA_PLUGIN_ROOT_FILES]) {
    assert.ok(existsSync(new URL(`../src/${file}`, import.meta.url)), `manifest lists missing src/${file}`)
  }
  // reverse check: every *loadable* runtime module in src/ must be in the
  // manifest, or installs would silently skip it. The src/*.sh utilities are
  // repo-side tools (they resolve $SCRIPT_DIR-relative master configs) and
  // are deliberately not installed.
  for (const name of readdirSync(new URL("../src", import.meta.url))) {
    if (!/\.(mjs|js|ts|tsx)$/.test(name) || /\.test\./.test(name)) continue
    if (name === "saia-plugin.ts" || name === "saia-limits-tui.tsx") continue
    assert.ok(
      SAIA_RUNTIME_FILES.includes(name),
      `src/${name} is not in SAIA_RUNTIME_FILES — installs would skip it`,
    )
  }
})
