#!/usr/bin/env node
import { Command } from "commander";
import { registerSetupCommand } from "./setup/command.js";

const program = new Command();
program
  .name("4sa-analytics")
  .description("4th Street Agency analytics dashboard tooling.")
  .version("0.1.0");

registerSetupCommand(program);

await program.parseAsync(process.argv);
