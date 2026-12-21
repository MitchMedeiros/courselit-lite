# courselit-lite

A fork of [CourseLit](https://github.com/codelitdev/courselit) that runs the
whole self-hosted stack in about 400-450 MB on one small server, or about 300
MB with MongoDB on its own instance. Stock CourseLit with self-hosted MediaLit
needs seven containers and 500-800 MB.

| Change                                                                       | Where                                                                      |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| MediaLit replaced by an in-process, S3-backed stand-in                       | `packages/medialit-lite`, `apps/web/app/api/medialit-lite/`                |
| Queue runs inside the web app's Node process                                 | `services/lite/` (launcher and Dockerfile), `apps/web/app/api/lite-queue/` |
| Queue loads jsdom, OpenTelemetry and its MongoDB log thread only when needed | three queue files, below                                                   |
| Low-memory Docker Compose setup and benchmark                                | `deployment/lite/`                                                         |

How to run it, the measurements and what each saving cost are in
[deployment/lite/README.md](deployment/lite/README.md).

## Keeping up with upstream

The fork is built to take every upstream release, not only security fixes.
Almost everything it adds lives in new files, so merges rarely conflict.

### Remotes and branches

```sh
git remote add upstream https://github.com/codelitdev/courselit.git
git fetch upstream --tags
```

- `main` is the fork: upstream plus the lite changes.
- Feature work goes on `lite/*` branches with pull requests into `main`.
- Upstream is merged by release tag (`v0.74.9` and so on), not by upstream
  `main`, so the fork always sits on a released CourseLit.

### Merging a release

```sh
git checkout -b lite/upstream-v0.75.0 main
git merge v0.75.0
# resolve conflicts (see below), then:
pnpm install
pnpm --filter "@courselit/web..." --filter "@courselit/queue..." build
pnpm test
NODE_ENV=test pnpm --filter medialit-lite test     # needs S3 and MongoDB, see its README
deployment/lite/bench/bench.sh                     # memory and errors under load
```

Open a pull request with the release notes' breaking changes and any
change to the benchmark figures. Merge security releases first, on their own,
before any other fork work.

### Upstream files the fork changes

Everything else the fork adds is a new file. These are the only CourseLit
files it edits; each change is marked `courselit-lite` in a comment where the
file format allows.

| File                                                                          | Change                                                                | If it conflicts                                                                                                                                  |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/web/package.json`                                                       | `"medialit": "workspace:medialit-lite@*"` in place of the SDK version | Upstream changed the `medialit` SDK. Compare the new SDK's calls with `packages/medialit-lite/src/index.ts`, update the stand-in, keep the alias |
| `pnpm-lock.yaml`                                                              | Follows from the alias and the new package                            | Take upstream's file, then `pnpm install` to regenerate it                                                                                       |
| `services/app/Dockerfile`                                                     | `COPY packages/medialit-lite`                                         | Keep the line. The file uses CRLF line endings                                                                                                   |
| `apps/web/services/queue.ts`                                                  | `QUEUE_SERVER_INTERNAL` read before `QUEUE_SERVER`                    | Keep both variables in the expression                                                                                                            |
| `packages/components-library/src/hooks/use-medialit.ts`                       | tus uploads default to 48 MiB chunks instead of one request per file  | Keep `DEFAULT_CHUNK_SIZE` as the fallback for `chunkSize`                                                                                        |
| `apps/queue/src/logger.ts`                                                    | `QUEUE_LOGS=stdout` skips the pino-mongodb transport                  | Reapply around upstream's logger                                                                                                                 |
| `apps/queue/src/observability/logs.ts`                                        | OpenTelemetry SDK imported inside `initPosthogLogs`                   | Reapply as a dynamic import                                                                                                                      |
| `apps/queue/src/domain/process-ongoing-sequences/process-ongoing-sequence.ts` | jsdom imported on first use; the link-tracking function became async  | Reapply as a dynamic import                                                                                                                      |
| `AGENTS.md`                                                                   | A pointer to this file at the top                                     | Keep the pointer                                                                                                                                 |

The last three queue changes are small and would suit upstream pull
requests; once upstream takes them, the fork carries nothing there.

### Watch for

- **New media calls.** If CourseLit starts calling a MediaLit endpoint the
  stand-in lacks, `grep -rn "medialit" apps packages` after a merge shows it.
  The stand-in implements `get`, `list`, `getCount`, `getStats`, `delete`,
  `seal`, `getSignature`, `getSettings`, `updateSettings`, `upload` and the
  browser's tus upload.
- **New queue workers or routes.** The launcher imports the queue's own
  entry point, so new workers start by themselves. A new route the browser
  calls directly, like `/sse`, needs a pass-through like
  `apps/web/app/api/lite-queue/sse/`.
- **New environment variables** shared by the web app and the queue. Both
  read the same environment in one process; check that a name means the same
  thing to both. `PORT` is the known exception, handled by the launcher.
- **Dockerfile changes** in `services/app` or `services/queue`, which
  `services/lite/Dockerfile` copies by hand (sharp's target binaries, Node
  version, the packages each app needs).

## License

CourseLit is AGPL-3.0, and so is this fork. Serving a modified version over a
network obliges you to offer its source to the people using it; this public
repository does that.
