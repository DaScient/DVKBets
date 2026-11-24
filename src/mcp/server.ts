/**
 * `dvk-mcp` — the MCP server, an optional surface over the same kernel the desk
 * uses. The assistant lives outside this package: no model, no model key and no
 * model call enters here.
 *
 * Stdio only. A tool call describes itself, so there is no state to load and no
 * config file to fall out of date; that is what makes stdio sufficient.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { callTool, TOOLS } from './tools.ts';

export const SERVER_NAME = 'dvk-desk';
export const SERVER_VERSION = '0.1.0';

export function buildServer(): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.schema,
        annotations: { readOnlyHint: !tool.spends, openWorldHint: tool.spends },
      },
      async (args: Record<string, unknown>) => callTool(tool.name, args ?? {}),
    );
  }

  return server;
}

export async function main(): Promise<void> {
  const server = buildServer();
  await server.connect(new StdioServerTransport());
}
