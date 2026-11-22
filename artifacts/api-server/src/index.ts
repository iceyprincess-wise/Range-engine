import "dotenv/config";

import app from "./app";
import { logger } from "./lib/logger";
import { persist } from "./lib/warehouse";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || !Number.isInteger(port) || port <= 0 || port > 65535) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const server = app.listen(port);

// 'listening' fires on success only and 'error' on failure only —
// the standard Node events, independent of Express 5's callback
// wrapping (which invokes a listen callback with the error too, so
// logging "Server listening" from the callback would lie on a
// failed bind). A listen failure (e.g. EADDRINUSE) is logged
// cleanly and exits 1, as before.
server.on("listening", () => {
  logger.info({ port }, "Server listening");
});
server.on("error", (err) => {
  logger.error({ err }, "Error listening on port");
  process.exit(1);
});

// Flush the warehouse on shutdown: Render's free tier replaces
// instances with SIGTERM, and mutations that had not hit the 30s
// persist interval (e.g. a prematch killed mid-request) were lost.
let shuttingDown = false;
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try { persist(); } catch { /* best effort */ }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
