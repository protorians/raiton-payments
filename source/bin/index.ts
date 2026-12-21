#!/usr/bin/env node
import "reflect-metadata"
import {Command} from "commander"
import {RaitonCommands, RaitonConfig} from "raiton/core"
import PaymentsCommandsRegistry from "./commands.registry.ts"

const cli = new Command().name("raiton-payments").version("0.1.0-beta.1")

try {
  await RaitonConfig.sync(process.cwd())
} catch {
  // The standalone binary remains usable outside a Raiton project; project
  // commands report a clear prerequisite error instead of crashing.
}

const appdir = new URL("../..", import.meta.url).pathname
const harvester = new RaitonCommands(cli, appdir, process.cwd())
await harvester.harvest()
const paymentsCommand = cli.commands.find(command => command.name() === "payments")
if (!paymentsCommand || !paymentsCommand.commands.some(command => command.name() === "init")) {
  for (const CommandClass of PaymentsCommandsRegistry) {
    const command = new CommandClass(cli, process.cwd(), appdir)
    command.register()
  }
}
cli.parse(process.argv)
