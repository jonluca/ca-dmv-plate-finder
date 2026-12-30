# California Plate Finder

Generate ideas and check availability for personalized California 1960s Legacy plates. The [original write-up](https://blog.jonlu.ca/posts/ca-plate-checker) explains the DMV checker.

## Run locally

Use [Bun](https://bun.sh/) and the Node version in `.nvmrc`. From the project root, run

```sh
bun install --frozen-lockfile
bun run dev
```

Open [localhost:3000](http://localhost:3000). **Check plates** works without AI credentials. Separate entries with commas, semicolons, or new lines. A space represents a full space and `/` a half space. The checker normalizes and deduplicates entries before sending valid plates to the DMV.

**Generate ideas** uses Vercel AI Gateway with an `AI_GATEWAY_API_KEY` or the project's OIDC identity. For local development, use `vercel env pull .env.local` or set `OPENAI_API_KEY` for direct access. Gateway credentials take precedence. Set `OPENAI_MODEL` to override the default `gpt-5.4-nano`.

Quick requests up to 24 ideas. Explore generates a broader set. The first DMV session warms up during generation. A second can open when six plates are waiting. All sessions in one process share a limit of two DMV request starts per second, including setup. The 20-second network timeout starts after each request leaves the queue.

If the DMV refuses or rate limits checks, generation can finish. **Stop** cancels the active run. A disconnect ends the run without retrying it. Completed results stay visible and unchecked ideas remain in **Check plates** until you clear them or leave the page. CSV exports follow the current search, filter and sort order.

## Command line

Put one plate per line in `plates.txt`. Without that file the CLI tries all three-character combinations with replacement from A–Z and 1–9, which can take over an hour.

```sh
bun run find-plates
NUM_PARALLEL=1 bun run find-plates
```

The CLI opens up to two sessions by default. Set `NUM_PARALLEL` from 1 to 10 to change that limit. A completed run replaces `available-plates.txt` with sorted results. No valid input or a failed check leaves the previous file intact. The checked-in list is a historical snapshot.

## Verify changes

```sh
bun test
bun run typecheck
bun run lint
bun run format:check
bun run build
```

Tests use local fixtures. To check a real DMV session, run `bun run test:dmv-session ABC123`.
