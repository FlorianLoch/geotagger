import { spawn } from "bun";

const dev = spawn([process.execPath, "run", "--no-orphans", "--parallel", "dev:api", "dev:web"], {
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
  env: {
    ...process.env,
    ...(Bun.argv.includes("--no-open") ? { BROWSER: "none" } : {}),
  },
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => dev.kill(signal));
}
process.exit(await dev.exited);
