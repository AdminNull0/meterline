// AI provider: any OpenAI-compatible endpoint. Default is the Null AI Gateway.
const BASE = (process.env.AI_BASE_URL || 'https://null-ai-gateway.admin-null0.workers.dev/v1').replace(/\/$/, '')

const SYSTEM = 'You are Meterline, a concise assistant. The user pays per answer, so be direct and useful. ' +
  'Use short paragraphs or bullet points. Answer in the language of the question.'

export async function answer(prompt, { route, maxTokens }) {
  const token = process.env.GATEWAY_TOKEN || process.env.AI_API_KEY
  if (!token) throw new Error('AI provider token not configured')
  const t0 = Date.now()
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 90_000)
  try {
    const res = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: route,
        max_tokens: maxTokens,
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }],
      }),
      signal: ctrl.signal,
    })
    if (!res.ok) throw new Error(`AI provider HTTP ${res.status}`)
    const j = await res.json()
    const text = j.choices?.[0]?.message?.content?.trim()
    if (!text) throw new Error('AI provider returned an empty answer')
    const meta = j._null_gateway || {}
    return { text, model: meta.model ? `${meta.provider}:${meta.model}` : (j.model || route), ms: Date.now() - t0 }
  } finally {
    clearTimeout(timer)
  }
}
