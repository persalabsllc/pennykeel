// Only fixed categories may reach the briefing log. Never pass through
// provider error text, response bodies, input data or credentials.
export class ResponseFailure extends Error {
  constructor(reason) { super('Model request failed.'); this.reason=reason; }
}

export async function structuredReply(env, {name, schema, instructions, input, maxOutputTokens, timeoutMs=12000}) {
  const model = env.OPENAI_MODEL || 'gpt-5.4-mini';
  const fetcher = env.FETCH || fetch;
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetcher('https://api.openai.com/v1/responses', {
      method: 'POST', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.OPENAI_API_KEY },
      body: JSON.stringify({ model, store: false, instructions, max_output_tokens: maxOutputTokens,
        input: JSON.stringify(input),
        text: { format: { type: 'json_schema', name, schema, strict: true } } })
    });
    if (!response.ok) {
      const reason = response.status===429 ? 'busy' : response.status>=500 ? 'upstream' :
        [401,403].includes(response.status) ? 'access' : 'request';
      throw new ResponseFailure(reason);
    }
    const body = await response.json();
    const messages = Array.isArray(body?.output) && body.output.filter(part => part?.type === 'message' && part.role === 'assistant');
    const content = messages?.[0]?.content;
    if (body?.status !== 'completed' || messages?.length !== 1 || content?.length !== 1 ||
      content[0]?.type !== 'output_text') throw new ResponseFailure('incomplete');
    return JSON.parse(content[0].text);
  } catch (error) {
    if (error instanceof ResponseFailure) throw error;
    if (signal.aborted || error?.name==='TimeoutError') throw new ResponseFailure('timeout');
    throw new ResponseFailure(error instanceof SyntaxError ? 'format' : 'network');
  }
}
