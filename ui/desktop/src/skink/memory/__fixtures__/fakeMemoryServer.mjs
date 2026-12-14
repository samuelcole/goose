#!/usr/bin/env node
// A stdio MCP server that speaks just enough of distro/memory/CONTRACT.md to
// exercise memoryHost.ts in tests, without a real milamem backend. Behavior
// is controlled entirely by argv (never by env), so memoryHost's restricted
// env passthrough to the child never needs to carry test-only signaling.
//
// Usage:
//   node fakeMemoryServer.mjs --log <path> [--missing-tool retain[,recall,...]]
//     [--recall-delay-ms <n>] [--recall-result-file <path>] [--init-delay-ms <n>]
//     [--stderr-bytes <n>] [--exit-after-ms <n>] [--starts-file <path>]
//     [--sample-on-retain 1]: on each retain, ask the client's model (MCP sampling)
//     to judge the content, and log the answer or the error
import fs from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      out[arg.slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

const options = parseArgs(process.argv.slice(2));
const missingTools = new Set((options['missing-tool'] ?? '').split(',').filter(Boolean));
const recallDelayMs = options['recall-delay-ms'] ? Number(options['recall-delay-ms']) : 0;
const initDelayMs = options['init-delay-ms'] ? Number(options['init-delay-ms']) : 0;
const stderrBytes = options['stderr-bytes'] ? Number(options['stderr-bytes']) : 0;
const recallResult = options['recall-result-file']
  ? JSON.parse(fs.readFileSync(options['recall-result-file'], 'utf8'))
  : { memories: [] };
const logPath = options.log;
// Stays alive this long after stdin closes, like a server slow to shut down.
if (options['linger-ms']) {
  process.stdin.on('end', () => setTimeout(() => process.exit(0), Number(options['linger-ms'])));
}
if (options['pid-file']) {
  // Records a start that overlapped a still-running server on the same pid file.
  if (fs.existsSync(options['pid-file'])) {
    try {
      process.kill(Number(fs.readFileSync(options['pid-file'], 'utf8')), 0);
      fs.writeFileSync(`${options['pid-file']}.overlap`, '');
    } catch {
      // The previous server has exited.
    }
  }
  fs.writeFileSync(options['pid-file'], String(process.pid));
}
// One line per start, with its time, to measure a restart backoff.
if (options['starts-file']) fs.appendFileSync(options['starts-file'], `${Date.now()}\n`);
if (options['env-keys-file'])
  fs.writeFileSync(options['env-keys-file'], JSON.stringify(Object.keys(process.env)));

// A write(2) to a fd whose pipe nobody drains stalls once the OS pipe
// buffer fills (commonly 64KB), the same way uv/torch's own stderr output
// can on a real first run. fs.writeSync bypasses Node's own stream
// buffering, and Node's pipes are non-blocking, so a full pipe surfaces as
// EAGAIN here rather than a blocked syscall; retrying after a real
// (synchronous) sleep reproduces the same observable stall from the
// parent's side: this process makes no progress until something drains it.
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

if (stderrBytes > 0) {
  const chunk = Buffer.alloc(8192, 'x');
  let written = 0;
  while (written < stderrBytes) {
    try {
      fs.writeSync(2, chunk);
      written += chunk.length;
    } catch (error) {
      if (error && error.code === 'EAGAIN') {
        sleepSync(20);
        continue;
      }
      throw error;
    }
  }
}

function appendLog(record) {
  if (!logPath) return;
  fs.appendFileSync(logPath, `${JSON.stringify(record)}\n`);
}

const ALL_TOOLS = [
  {
    name: 'retain',
    description: 'Store a memory',
    inputSchema: {
      type: 'object',
      properties: { content: { type: 'string' } },
      required: ['content'],
      additionalProperties: false,
    },
  },
  {
    name: 'recall',
    description: 'Recall memories',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        top_k: { type: 'integer' },
        with_source: { type: 'boolean' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete',
    description: 'Delete memories',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'consolidate',
    description: 'Consolidate memories',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  ...[
    'map_get',
    'map_put',
    'map_delete',
    'map_list',
    'site_tool_get',
    'site_tool_put',
    'site_tool_delete',
  ].map((name) => ({
    name,
    description: name,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  })),
];

const maps = new Map();
const siteTools = new Map();
const toolKey = (args) => `${args.origin}#${args.name}`;

const server = new Server(
  { name: 'fake-skink-memory', version: '0.0.0' },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: ALL_TOOLS.filter((tool) => !missingTools.has(tool.name)),
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {}, _meta } = request.params;

  if (name === 'retain') {
    const provenance = _meta?.['skink/provenance'];
    const allowedSources = ['user_turn', 'observed', 'inferred', 'conversation'];
    if (!provenance || !allowedSources.includes(provenance.source)) {
      return { isError: true, content: [{ type: 'text', text: 'missing or invalid provenance' }] };
    }
    appendLog({ tool: 'retain', arguments: args, provenance });
    if (options['sample-on-retain']) {
      const sampling = Boolean(server.getClientCapabilities()?.sampling);
      try {
        const reply = await server.createMessage({
          systemPrompt: 'judge',
          messages: [{ role: 'user', content: { type: 'text', text: args.content } }],
          maxTokens: 100,
        });
        appendLog({ tool: 'sample', sampling, reply: reply.content.text, model: reply.model });
      } catch (error) {
        appendLog({ tool: 'sample', sampling, error: String(error?.message ?? error) });
      }
    }
    return { content: [{ type: 'text', text: 'stored' }], structuredContent: { stored: true } };
  }

  if (name === 'recall') {
    appendLog({ tool: 'recall', arguments: args });
    if (recallDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, recallDelayMs));
    }
    return { content: [{ type: 'text', text: 'ok' }], structuredContent: recallResult };
  }

  if (name === 'map_put') {
    const provenance = _meta?.['skink/provenance'];
    appendLog({ tool: 'map_put', arguments: args, provenance });
    maps.set(args.origin, { origin: args.origin, body: args.body, provenance });
    return { content: [{ type: 'text', text: 'ok' }], structuredContent: { stored: true } };
  }
  if (name === 'map_list') {
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { maps: [...maps.values()] },
    };
  }
  if (name === 'map_delete') {
    const deleted = maps.delete(args.origin);
    return { content: [{ type: 'text', text: 'ok' }], structuredContent: { deleted } };
  }

  if (name === 'site_tool_put') {
    const provenance = _meta?.['skink/provenance'];
    appendLog({ tool: 'site_tool_put', arguments: args, provenance });
    siteTools.set(toolKey(args), { origin: args.origin, name: args.name, body: args.body });
    return { content: [{ type: 'text', text: 'ok' }], structuredContent: { stored: true } };
  }
  if (name === 'site_tool_get') {
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { tool: siteTools.get(toolKey(args)) ?? null },
    };
  }
  if (name === 'site_tool_delete') {
    const deleted = siteTools.delete(toolKey(args));
    return { content: [{ type: 'text', text: 'ok' }], structuredContent: { deleted } };
  }

  if (name === 'delete' || name === 'consolidate') {
    return { content: [{ type: 'text', text: 'ok' }], structuredContent: { result: 'ok' } };
  }

  return { isError: true, content: [{ type: 'text', text: `unknown tool ${name}` }] };
});

if (initDelayMs > 0) {
  await new Promise((resolve) => setTimeout(resolve, initDelayMs));
}

const transport = new StdioServerTransport();
await server.connect(transport);

// Crashes this long after a client has connected, like a server that dies mid-session.
if (options['exit-after-ms']) {
  server.oninitialized = () => setTimeout(() => process.exit(1), Number(options['exit-after-ms']));
}
