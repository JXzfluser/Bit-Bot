#!/usr/bin/env node
// Thin CLI entry for BitBot's Freefall macOS computer_use backend.
// The implementation lives in hosts/shared/cu_freefall (packaged with the app).

"use strict";

const path = require("node:path");
const { main } = require(path.join(__dirname, "..", "hosts", "shared", "cu_freefall", "cli.js"));

if (require.main === module) {
  main().then((code) => { process.exitCode = code; }).catch((e) => {
    process.stderr.write(`fatal: ${e && e.stack ? e.stack : e}\n`);
    process.exitCode = 1;
  });
}

module.exports = require(path.join(__dirname, "..", "hosts", "shared", "cu_freefall", "host_adapter.js"));