import {describe, expect, it} from "bun:test"
import * as pkg from "../source/index.ts"

describe("@raiton/payments public surface", () => {
  it("exposes the package barrel", () => {
    expect(pkg.PACKAGE_NAME).toBe("@raiton/payments")
  })

  it("declares its manifest name and entry point", async () => {
    const manifest = await Bun.file(new URL("../package.json", import.meta.url)).json()
    expect(manifest.name).toBe("@raiton/payments")
    expect(manifest.main).toBe("./source/index.ts")
  })
})
