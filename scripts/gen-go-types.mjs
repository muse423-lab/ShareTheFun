#!/usr/bin/env node
// Regenerates Go models from packages/shared/openapi.yaml.
// Requires `oapi-codegen` on PATH (go install github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen@latest).
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const result = spawnSync(
  "oapi-codegen",
  [
    "-generate", "types",
    "-package", "api",
    "-o", resolve(root, "apps/server/internal/api/types.gen.go"),
    resolve(root, "packages/shared/openapi.yaml"),
  ],
  { stdio: "inherit", shell: process.platform === "win32" },
);
process.exit(result.status ?? 1);
