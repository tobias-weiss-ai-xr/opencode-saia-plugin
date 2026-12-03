// Contract tests for saia-settings.mjs — the settings persistence layer used
// by the plugin runtime (saia.ts) and the set-saia-transport CLI.
//
// User stories covered:
//   US-S1  As an OpenCode user I want a missing or unreadable saia.json to
//          degrade to empty settings with a warning, so the plugin still
//          works on a fresh machine.
//   US-S2  As an OpenCode user I want settings updates to be atomic and to
//          refuse to clobber a file that is not valid JSON, so a broken
//          config never silently gets overwritten.
//   US-S3  As an OpenCode user I want managedModels parsing to drop junk
//          entries, so model management works off a clean map.
import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { managedModelsFromSettings, readSaiaSettings, saiaConfigPath, updateSaiaSettings } from "./saia-settings.mjs"

function tempConfigDir() {
  return mkdtempSync(path.join(tmpdir(), "saia-settings-test-"))
}

test("US-S1: missing saia.json reads as empty settings without noise", async () => {
  const configDir = tempConfigDir()
  const warnings = []
  const settings = await readSaiaSettings({ configDir, onWarning: (w) => warnings.push(w) })
  assert.deepEqual(settings, {})
  assert.deepEqual(warnings, [])
  rmSync(configDir, { recursive: true, force: true })
})

test("US-S1: non-object saia.json warns and degrades to empty settings", async () => {
  const configDir = tempConfigDir()
  writeFileSync(saiaConfigPath(configDir), JSON.stringify(["not", "an", "object"]))
  const warnings = []
  const settings = await readSaiaSettings({ configDir, onWarning: (w) => warnings.push(w) })
  assert.deepEqual(settings, {})
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /expected a JSON object/)
  rmSync(configDir, { recursive: true, force: true })
})

test("US-S1: corrupt JSON warns and degrades to empty settings", async () => {
  const configDir = tempConfigDir()
  writeFileSync(saiaConfigPath(configDir), "{ definitely not json")
  const warnings = []
  const settings = await readSaiaSettings({ configDir, onWarning: (w) => warnings.push(w) })
  assert.deepEqual(settings, {})
  assert.equal(warnings.length, 1)
  rmSync(configDir, { recursive: true, force: true })
})

test("US-S2: update creates the config dir, persists settings atomically", async () => {
  const configDir = path.join(tempConfigDir(), "nested", "opencode")
  const { configPath, settings } = await updateSaiaSettings((c) => ({ ...c, transport: "http" }), configDir)
  assert.equal(configPath, saiaConfigPath(configDir))
  assert.equal(settings.transport, "http")
  const onDisk = JSON.parse(readFileSync(configPath, "utf8"))
  assert.deepEqual(onDisk, { transport: "http" })
  // written pretty-printed with a trailing newline
  assert.match(readFileSync(configPath, "utf8"), /\n$/)
  rmSync(configDir, { recursive: true, force: true })
})

test("US-S2: update merges over existing settings and preserves unknown keys", async () => {
  const configDir = tempConfigDir()
  writeFileSync(saiaConfigPath(configDir), JSON.stringify({ favoriteModel: "glm-5.3", transport: "fetch" }))
  await updateSaiaSettings((c) => ({ ...c, transport: "http" }), configDir)
  const onDisk = JSON.parse(readFileSync(saiaConfigPath(configDir), "utf8"))
  assert.deepEqual(onDisk, { favoriteModel: "glm-5.3", transport: "http" })
  rmSync(configDir, { recursive: true, force: true })
})

test("US-S2: update refuses to build on invalid JSON", async () => {
  const configDir = tempConfigDir()
  writeFileSync(saiaConfigPath(configDir), "{ corrupt")
  await assert.rejects(
    () => updateSaiaSettings((c) => ({ ...c }), configDir),
    /Cannot update invalid JSON/,
  )
  // the corrupt file must NOT have been overwritten
  assert.match(readFileSync(saiaConfigPath(configDir), "utf8"), /corrupt/)
  rmSync(configDir, { recursive: true, force: true })
})

test("US-S2: update rejects a non-object base and a non-object result", async () => {
  const configDir = tempConfigDir()
  writeFileSync(saiaConfigPath(configDir), JSON.stringify([1, 2]))
  await assert.rejects(() => updateSaiaSettings((c) => ({ ...c }), configDir), /expected a JSON object/)
  await assert.rejects(() => updateSaiaSettings(() => "nope", configDir), /expected a JSON object/)
  rmSync(configDir, { recursive: true, force: true })
})

test("US-S3: managedModelsFromSettings keeps only record entries", () => {
  assert.deepEqual(managedModelsFromSettings({ managedModels: { a: { removed: true }, b: "junk", c: 42 } }), {
    a: { removed: true },
  })
  assert.deepEqual(managedModelsFromSettings({}), {})
  assert.deepEqual(managedModelsFromSettings({ managedModels: "junk" }), {})
  assert.deepEqual(managedModelsFromSettings(undefined), {})
})
