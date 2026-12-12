// Turns goose's stored messages (sessions.db, oldest first) into the model's
// tool calls, each paired with its result, and the text it said.
const textOf = (result) =>
  (result?.value?.content ?? result?.content ?? [])
    .map((c) => c.text ?? '')
    .join('\n');

export function callsFromMessages(rows) {
  const responses = new Map();
  for (const { content_json } of rows)
    for (const c of JSON.parse(content_json))
      if (c.type === 'toolResponse') responses.set(c.id, c.toolResult);
  const calls = [];
  const answer = [];
  for (const { role, content_json } of rows) {
    for (const c of JSON.parse(content_json)) {
      if (role === 'assistant' && c.type === 'text') answer.push(c.text);
      if (c.type !== 'toolRequest') continue;
      const value = c.toolCall?.value ?? {};
      const result = responses.get(c.id);
      const text = textOf(result);
      calls.push({
        name: value.name ?? '(malformed)',
        args: value.arguments ?? {},
        isError:
          c.toolCall?.status !== 'success' ||
          result?.status !== 'success' ||
          Boolean(result?.value?.isError) ||
          /^(Error|Tool '[^']*' was not available)/.test(text),
        result: text.slice(0, 2000),
      });
    }
  }
  return { calls, answer: answer.join('\n') };
}
