// The server owns the endpoint, instructions and schema. Never surface provider
// errors, which can contain sensitive account or request information.
export async function structuredReply(env, {name, schema, instructions, input, maxOutputTokens}) {
  const model = env.OPENAI_MODEL || 'gpt-5.4-mini';
  const fetcher = env.FETCH || fetch;
  const response = await fetcher('https://api.openai.com/v1/responses', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.OPENAI_API_KEY },
    body: JSON.stringify({ model, store: false, instructions, max_output_tokens: maxOutputTokens,
      input: JSON.stringify(input),
      text: { format: { type: 'json_schema', name, schema, strict: true } } })
  });
  if (!response.ok) throw new Error('Model request failed.');
  const body = await response.json();
  const messages = body.output?.filter(part => part.type === 'message' && part.role === 'assistant');
  const content = messages?.[0]?.content;
  if (body.status !== 'completed' || messages?.length !== 1 || content?.length !== 1 ||
    content[0].type !== 'output_text') throw new Error('Incomplete model response.');
  return JSON.parse(content[0].text);
}
