import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import fs from "node:fs"
import path from "node:path"
import {resolveArtifacts} from "raiton/core"
import * as pkg from "../source/index.ts"
import * as artifacts from "../source/artifacts.ts"

const packageRoot = path.join(import.meta.dir, "..")

describe("@raiton/payments public surface", () => {
  it("exposes the package barrel and stable version", () => {
    expect(pkg.PACKAGE_NAME).toBe("@raiton/payments")
    expect(pkg.PACKAGE_VERSION).toBe("0.1.0-beta.2")
    expect(typeof pkg.createPaymentsKernel).toBe("function")
    expect(typeof pkg.PaymentsRuntime.require).toBe("function")
    expect(pkg.MemoryPaymentsAdapter).toBeDefined()
    expect(pkg.FakePaymentProvider).toBeDefined()
    expect(pkg.StripePaymentProvider).toBeDefined()
    expect(pkg.PaddlePaymentProvider).toBeDefined()
    expect(pkg.PaymentsPlugin).toBeDefined()
    expect(pkg.PaymentsError).toBeDefined()
    expect(pkg.PAYMENTS_ERRORS.CAPABILITY_DISABLED.code).toBe("PAYMENTS_CAPABILITY_DISABLED")
    expect(pkg.PaymentsCliService).toBeDefined()
    expect(pkg.PAYMENTS_STUDIO_RESOURCES.length).toBeGreaterThan(0)
    expect(pkg.PAYMENTS_AGENT_TOOLS.map(tool => tool.name)).toEqual([
      "payments.checkout", "payments.subscribe", "payments.entitlement", "payments.invoice",
    ])
  })

  it("declares its manifest name, entry point, bridge, CLI and optional peers", async () => {
    const manifest = await Bun.file(new URL("../package.json", import.meta.url)).json()
    expect(manifest.name).toBe("@raiton/payments")
    expect(manifest.version).toBe("0.1.0-beta.2")
    expect(manifest.main).toBe("./source/index.ts")
    expect(manifest.types).toBe("./source/index.ts")
    expect(manifest.bin["raiton-payments"]).toBe("source/bin/index.ts")
    expect(manifest.raiton?.artifacts).toBe("./source/artifacts.ts")
    expect(manifest.raiton?.cli).toBe("./main.console.ts")
    expect(manifest.dependencies.commander).toBe("^14.0.2")
    for (const peer of ["@raiton/auth", "@raiton/compliance", "@raiton/vault", "@raiton/notify", "@raiton/workflow", "@raiton/studio", "@raiton/agents", "@raiton/ai"]) {
      expect(manifest.peerDependencies[peer]).toBeTruthy()
      expect(manifest.peerDependenciesMeta[peer]?.optional).toBe(true)
    }
    expect(manifest.peerDependencies.raiton).toBeTruthy()
    expect(fs.existsSync(path.join(packageRoot, "source/artifacts.ts"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "main.console.ts"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "source/bin/index.ts"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "README.md"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "README.fr.md"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "README.en.md"))).toBe(false)
  })

  it("exposes mountable artifacts through the Artifact Bridge", () => {
    expect(artifacts.PaymentsPlugin).toBeDefined()
    expect(typeof artifacts.paymentsHealth).toBe("function")
    expect(artifacts.PaymentsController).toBeDefined()
    expect(artifacts.PaymentsMcpServer).toBeDefined()
    expect(artifacts.PaymentsGraphQLResolver).toBeDefined()
    expect(artifacts.PAYMENTS_EVENTS).toBeDefined()
    expect(artifacts.PaymentsRuntime).toBeDefined()
    expect(artifacts.PAYMENTS_JOBS.length).toBeGreaterThan(0)
    expect(artifacts.PAYMENTS_STUDIO_RESOURCES.length).toBeGreaterThan(0)
    expect(artifacts.PAYMENTS_HTTP_CONTRACTS).toBeDefined()
    expect(artifacts.PAYMENTS_AGENT_TOOLS.length).toBe(4)
  })

  it("is mountable by the Raiton bridge classifier", () => {
    const resolved = resolveArtifacts(artifacts)
    expect(resolved.find(artifact => artifact.name === "PaymentsPlugin")?.kind).toBe("plugin")
    expect(resolved.find(artifact => artifact.name === "PaymentsController")?.kind).toBe("controller")
    expect(resolved.find(artifact => artifact.name === "PaymentsMcpServer")?.kind).toBe("mcp")
  })

  it("publishes export subpaths and files that resolve to existing files", async () => {
    const manifest = await Bun.file(new URL("../package.json", import.meta.url)).json()
    for (const target of Object.values(manifest.exports) as string[]) {
      if (target.includes("*")) continue
      expect(fs.existsSync(path.join(packageRoot, target))).toBe(true)
    }
    for (const file of manifest.files as string[]) {
      expect(fs.existsSync(path.join(packageRoot, file))).toBe(true)
    }
  })

  it("ships bilingual documentation with aligned selectors", () => {
    const en = fs.readFileSync(path.join(packageRoot, "README.md"), "utf-8")
    const fr = fs.readFileSync(path.join(packageRoot, "README.fr.md"), "utf-8")
    expect(en).toContain("**English** | [Français](./README.fr.md)")
    expect(fr).toContain("[English](./README.md) | **Français**")
    for (const heading of ["## Role", "## Capabilities", "## Surfaces", "## Quick start", "## Documentation", "## Testing", "## Principles", "## License"]) {
      expect(en).toContain(heading)
    }
    expect(fs.existsSync(path.join(packageRoot, "docs/errors.md"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "docs/errors.fr.md"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "AGENTS.md"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "llms.txt"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, ".github/workflows/publish.yml"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, ".agents/skills/speckit-specify/SKILL.md"))).toBe(true)
  })
})
