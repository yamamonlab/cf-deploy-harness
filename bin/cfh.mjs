#!/usr/bin/env node
// cf-deploy-harness の CLI。依存パッケージを使わない（デプロイ前の必須ガードのため）。

import { runCli } from '../src/cli.mjs';

process.exitCode = await runCli(process.argv.slice(2), { stdout: process.stdout, stderr: process.stderr });
