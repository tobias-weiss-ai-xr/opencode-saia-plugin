// Epic SAIA-MEMORY: model recommendation + metrics persistence behave correctly.
//
// User stories covered:
//   US9  As a user I want the recommended model to default sensibly to
//        deepseek-v4-flash-0731 when no preference is stored, so first-run
//        experience is predictable.
//   US11 As a maintainer I want recommendation to honour stored preferences
//        (favoriteModel beats context, context.preferredModel beats default)
//        without reading the real user's ~/.config files.

import assert from "node:assert/strict"
import test from "node:test"
import { getRecommendedModel } from "./saia-memory.ts"

const noStore = {
  getPreferences: async () => ({}),
  getContext: async () => ({}),
}

test("US9: recommends deepseek-v4-flash-0731 when available and no preference is set", async () => {
  assert.equal(
    await getRecommendedModel(["qwen3-coder-next", "deepseek-v4-flash-0731", "glm-5.3"], noStore),
    "deepseek-v4-flash-0731",
  )
})

test("US9: falls back to the first available model when deepseek-v4-flash-0731 is absent", async () => {
  assert.equal(
    await getRecommendedModel(["qwen3-coder-next", "glm-5.3-flash"], noStore),
    "qwen3-coder-next",
  )
})

test("US9: returns 'unknown' when no models are available", async () => {
  assert.equal(await getRecommendedModel([], noStore), "unknown")
})

test("US9: regression — the shipped default must beat glm-4.7 when both are listed", async () => {
  // Regression: the fallback once preferred glm-4.7 (retired upstream, HTTP 500s)
  // even when the live default was available. Retired ids in the input are the
  // catalog's responsibility (US-H1); this function must simply prefer the
  // shipped default over them.
  const recommended = await getRecommendedModel(["glm-4.7", "deepseek-v4-flash-0731"], noStore)
  assert.equal(recommended, "deepseek-v4-flash-0731")
})

test("US11: favoriteModel wins over the default", async () => {
  const recommended = await getRecommendedModel(["deepseek-v4-flash-0731", "glm-5.3"], {
    ...noStore,
    getPreferences: async () => ({ favoriteModel: "glm-5.3" }),
  })
  assert.equal(recommended, "glm-5.3")
})

test("US11: context.preferredModel wins over the default but loses to favoriteModel", async () => {
  const withContext = {
    ...noStore,
    getContext: async () => ({ preferredModel: "qwen3-coder-next" }),
  }
  assert.equal(
    await getRecommendedModel(["deepseek-v4-flash-0731", "qwen3-coder-next"], withContext),
    "qwen3-coder-next",
  )
  assert.equal(
    await getRecommendedModel(["deepseek-v4-flash-0731", "qwen3-coder-next"], {
      ...withContext,
      getPreferences: async () => ({ favoriteModel: "glm-5.3" }),
    }),
    "glm-5.3",
  )
})

test("US11: an unknown stored preference is still honoured verbatim", async () => {
  const recommended = await getRecommendedModel(["deepseek-v4-flash-0731"], {
    ...noStore,
    getPreferences: async () => ({ favoriteModel: "my-custom-finetune" }),
  })
  assert.equal(recommended, "my-custom-finetune")
})
