# CA DMV Plate Finder

A script that finds available custom license plates through the California DMV's online system. This is the codebase corresponding to this blog post on [finding available California license plates](https://blog.jonlu.ca/posts/ca-plate-checker).

## Prerequisites

- [Bun](https://bun.sh/)

## Installation

1. Clone the repository:

```bash
git clone https://github.com/jonluca/ca-dmv-plate-finder.git
cd ca-dmv-plate-finder
```

2. Install dependencies:

```bash
bun install
```

## Usage

### Web Application

```bash
bun run dev
```

Open http://localhost:3000. Manual checks work without AI credentials. For generation, use the project's Vercel AI Gateway identity (`vercel env pull .env.local` for development), an `AI_GATEWAY_API_KEY`, or a direct `OPENAI_API_KEY`. The gateway takes precedence when available. The default model is `gpt-5.4-nano`. Set `OPENAI_MODEL` to change it.

Quick requests up to 24 ideas. Explore generates a broader list. Both stream validated, unique ideas while one DMV session warms up. A second session can help with slow checks once six ideas are waiting. Sessions in each server process share a limit of two DMV request starts per second.

If the DMV refuses a request or rate limits checks, generation can still finish. Unchecked ideas stay in the manual list. Stop run cancels generation and open DMV requests. `vercel.json` enables cancellation propagation in production. If the stream disconnects after results arrive, completed results stay visible and generation does not restart automatically.

### Running the CLI

Run the command from the project root. It reads `plates.txt` if present and generates combinations otherwise. Successful runs replace `available-plates.txt` with the sorted list of available plates.

```bash
bun run find-plates
```

The CLI defaults to two DMV sessions. Set `NUM_PARALLEL` to a positive integer to change the number of sessions. All sessions share the same limit of two request starts per second. The 20-second network timeout starts after each request leaves the queue.

```bash
NUM_PARALLEL=1 bun run find-plates
```

### Customizing Plate Input

The application supports two methods for providing plates to check:

#### Method 1: Using a plates.txt File (Recommended)

Create a `plates.txt` file in the project root with one plate per line:

```
ABC123
TESLA1
GITHUB
CODING
```

The application will automatically detect and stream plates from this file.

#### Method 2: Generating Combinations

If no `plates.txt` file exists, the application will generate 3-character combinations. You can modify the `getNextPlate()` generator in `src/index.ts` to customize the generation pattern:

```typescript
import { combinationsWithReplacement } from "combinatorial-generators";

async function* getNextPlate(): AsyncGenerator<string> {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ123456789";

  for (const combo of combinationsWithReplacement(chars, 3)) {
    yield combo.join("");
  }
}
```
