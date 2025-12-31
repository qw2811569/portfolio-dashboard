# PM2 release-switch integration

`pm2-release-switch.test.mjs` is the runtime-behavior defense for the deploy cwd contract. The unit
and contract suites catch ecosystem/config wiring drift; they cannot prove how an existing PM2
daemon merges `startOrReload` configuration. Only this real-daemon suite catches that behavior drift.

The VM production pin is stored in `PM2_PINNED_VERSION` (`6.0.14`). Run the suite with an exact-version
binary:

```sh
RUN_PM2_INTEGRATION=1 PM2_BIN=/absolute/path/to/pm2 npx vitest run tests/integration/pm2-release-switch.test.mjs
```

If the binary is missing or its version differs, the suite emits `SKIP` with both versions; a skip is
not evidence of a passing runtime contract. The suite creates an isolated temporary `PM2_HOME`, uses
separate dynamically allocated ports for the negative and fixed scenarios, and always deletes its
processes and kills its daemon in `finally`.

Linux CI can install `pm2@6.0.14` and run the command above in a dedicated job with a five-minute
timeout. Keep it opt-in and non-blocking until five consecutive runs are green; then make that job a
merge gate. Linux asserts `readlink -f /proc/<pid>/cwd`; macOS local runs assert the same OS-level cwd
through `lsof`.
