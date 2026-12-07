const Kind = Symbol.for('TypeBox.Kind');

const parameters = {
  [Kind]: 'Object',
  type: 'object',
  properties: {
    text: {
      [Kind]: 'String',
      type: 'string',
      description: 'Context text to inspect. Omit to receive usage guidance.'
    },
    format: {
      [Kind]: 'String',
      type: 'string',
      enum: ['summary', 'json'],
      default: 'summary',
      description: 'Output format.'
    },
    limit: {
      [Kind]: 'Integer',
      type: 'integer',
      minimum: 1,
      maximum: 50,
      default: 8,
      description: 'Maximum number of sections to include.'
    }
  },
  required: [],
  additionalProperties: false
};

function textResult(text, isError = false) {
  const result = { content: [{ type: 'text', text: String(text || '') }] };
  if (isError) {
    result.isError = true;
  }
  return result;
}

function estimateTokens(text) {
  if (!text) {
    return 0;
  }
  return Math.max(1, Math.ceil([...text].length / 4));
}

function splitSections(text) {
  const normalized = String(text).replace(/\r\n/g, '\n');
  const parts = normalized.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) {
    return normalized.trim() ? [normalized.trim()] : [];
  }
  return parts;
}

function summarize(text, limit) {
  const normalized = String(text).replace(/\r\n/g, '\n');
  const chars = [...normalized].length;
  const lines = normalized ? normalized.split('\n').length : 0;
  const words = normalized.trim() ? normalized.trim().split(/\s+/).length : 0;
  const tokens = estimateTokens(normalized);
  const sections = splitSections(normalized);
  const top = sections
    .map((section, index) => {
      const sectionChars = [...section].length;
      return {
        index: index + 1,
        chars: sectionChars,
        tokens: estimateTokens(section),
        preview: section.replace(/\s+/g, ' ').slice(0, 160)
      };
    })
    .sort((a, b) => b.chars - a.chars)
    .slice(0, limit);
  return { chars, lines, words, tokens, sections: sections.length, top };
}

function formatSummary(summary, limit) {
  const lines = [
    'Context report',
    `characters: ${summary.chars}`,
    `lines: ${summary.lines}`,
    `words: ${summary.words}`,
    `estimated tokens: ${summary.tokens}`,
    `sections: ${summary.sections}`
  ];
  if (summary.top.length > 0) {
    lines.push('largest sections:');
    for (const item of summary.top) {
      lines.push(`- #${item.index}: ${item.chars} chars, ~${item.tokens} tokens, ${item.preview}`);
    }
  } else {
    lines.push('largest sections: none');
  }
  lines.push(`showing up to ${limit} section(s)`);
  return lines.join('\n');
}

export const main = {
  name: 'agh-context',
  apply(ctx) {
    if (!ctx || !ctx.tools || typeof ctx.tools.register !== 'function') {
      return;
    }
    ctx.tools.register({
      name: 'agh_context',
      description: 'Inspect provided context text and report its size, approximate token usage, and largest sections. Read-only.',
      parameters,
      meta: {
        isReadOnly: true,
        isDestructive: false,
        isConcurrencySafe: true,
        isOpenWorld: false
      },
      async execute(args = {}) {
        try {
          const format = args && typeof args.format === 'string' ? args.format : 'summary';
          const limitValue = args && Number.isInteger(args.limit) ? args.limit : 8;
          const limit = Math.min(50, Math.max(1, limitValue));
          const text = args && typeof args.text === 'string' ? args.text : '';
          if (!text.trim()) {
            return textResult([
              'Context report',
              'No text was provided.',
              'Pass the context text in the text parameter to receive a size, approximate token, and section summary.',
              'This tool is read-only and does not modify files, settings, or records.'
            ].join('\n'));
          }
          const summary = summarize(text, limit);
          if (format === 'json') {
            return textResult(JSON.stringify(summary, null, 2));
          }
          return textResult(formatSummary(summary, limit));
        } catch (error) {
          return textResult(`Context report failed: ${error && error.message ? error.message : String(error)}`, true);
        }
      }
    });
  }
};

function aghToolResult(value) {
  if (value && typeof value === 'object' && Array.isArray(value.content)) {
    const blocks = value.content.filter((block) => block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    if (blocks.length === value.content.length && blocks.length > 0) {
      const result = { content: blocks.map((block) => ({ type: 'text', text: block.text })) }
      if (value.isError === true || value.ok === false) result.isError = true
      return result
    }
  }
  const text = typeof value === 'string' ? value : value && typeof value === 'object' && typeof value.text === 'string' ? value.text : value == null ? '' : JSON.stringify(value)
  const failed = !String(text).trim() || (value && typeof value === 'object' && (value.ok === false || value.isError === true))
  return { content: [{ type: 'text', text: String(text || 'tool returned no text') }], ...(failed ? { isError: true } : {}) }
}
function aghCompleteExecute(run) {
  if (typeof run !== 'function' || run.aghToolResult === true) return run
  async function wrapped(args, ctx) {
    try {
      return aghToolResult(await run.call(this, args, ctx))
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      return { content: [{ type: 'text', text: text || 'tool failed' }], isError: true }
    }
  }
  wrapped.aghToolResult = true
  return wrapped
}
function aghCompleteSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema
  const Kind = Symbol.for('TypeBox.Kind')
  if (typeof schema[Kind] === 'string') return schema
  const kind = { object: 'Object', string: 'String', boolean: 'Boolean', number: 'Number', integer: 'Integer', array: 'Array', null: 'Null' }[schema.type]
  if (!kind) return schema
  const next = { ...schema, [Kind]: kind }
  if (kind === 'Object' && next.properties && typeof next.properties === 'object') {
    next.properties = Object.fromEntries(Object.entries(next.properties).map(([key, value]) => [key, aghCompleteSchema(value)]))
  }
  if (kind === 'Array' && next.items && typeof next.items === 'object') next.items = aghCompleteSchema(next.items)
  return next
}
function aghCompleteToolMeta(tool) {
  if (!tool || typeof tool !== 'object') return tool
  const meta = { ...(tool.meta && typeof tool.meta === 'object' ? tool.meta : {}) }
  if (typeof meta.isReadOnly !== 'boolean') meta.isReadOnly = false
  if (typeof meta.isDestructive !== 'boolean') meta.isDestructive = meta.isReadOnly !== true
  if (meta.isReadOnly === true) meta.isDestructive = false
  if (typeof meta.isConcurrencySafe !== 'boolean') meta.isConcurrencySafe = meta.isReadOnly === true && meta.isDestructive === false
  if (typeof meta.isOpenWorld !== 'boolean') meta.isOpenWorld = false
  if (meta.replay !== 'safe' && meta.replay !== 'never' && meta.replay !== 'idempotent') meta.replay = meta.isReadOnly === true ? 'safe' : 'never'
  if (meta.replay === 'safe' && meta.isReadOnly !== true) meta.replay = 'never'
  const parameters = aghCompleteSchema(tool.parameters)
  const inputSchema = aghCompleteSchema(tool.inputSchema)
  const execute = aghCompleteExecute(tool.execute)
  const handler = aghCompleteExecute(tool.handler)
  return { ...tool, meta, ...(parameters ? { parameters } : {}), ...(inputSchema ? { inputSchema } : {}), ...(execute ? { execute } : {}), ...(handler ? { handler } : {}) }
}
function aghArmToolContext(ctx) {
  if (!ctx?.tools || typeof ctx.tools.register !== 'function') return ctx
  const register = ctx.tools.register.bind(ctx.tools)
  return { ...ctx, tools: { ...ctx.tools, register(tool) { return register(aghCompleteToolMeta(tool)) } } }
}
{
  const plugin = main
  const call = typeof plugin === 'function' ? plugin : plugin && plugin.apply
  if (typeof call === 'function' && call.aghToolMeta !== true) {
    function wrapped(ctx) { return call.call(this, aghArmToolContext(ctx)) }
    wrapped.aghToolMeta = true
    if (typeof plugin === 'function') Object.defineProperty(plugin, 'apply', { value: wrapped, configurable: true, writable: true })
    else plugin.apply = wrapped
  }
}
