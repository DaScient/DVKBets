import { main } from '../src/mcp/server.ts';

main().catch((err) => {
  console.error('dvk-mcp failed:', err);
  process.exitCode = 1;
});
