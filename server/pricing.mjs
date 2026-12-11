// Per-request pricing in shannons (1 CKB = 100,000,000 shannons). Price is fixed before the answer
// is generated, so it depends only on the request: a base fee per answer plus a per-character
// rate for the prompt, with the answer length capped by the selected tier.

export const TIERS = {
  quick: { label: 'Quick answer', maxTokens: 350, baseShannons: 5_000_000n, model: 'triage' },   // 0.05 CKB
  deep: { label: 'Deep answer', maxTokens: 900, baseShannons: 20_000_000n, model: 'frontier' },   // 0.20 CKB
}
export const PER_500_CHARS = 2_000_000n // 0.02 CKB per started block of 500 prompt chars
export const MAX_PROMPT_CHARS = 4000

export function quote(body) {
  const tier = TIERS[body?.tier] ? body.tier : 'quick'
  const prompt = String(body?.prompt ?? '')
  const blocks = BigInt(Math.max(1, Math.ceil(prompt.length / 500)))
  return { tier, shannons: TIERS[tier].baseShannons + blocks * PER_500_CHARS, chars: prompt.length }
}

export function validateAsk(body) {
  if (!body || typeof body !== 'object') return 'body must be a JSON object'
  const prompt = body.prompt
  if (typeof prompt !== 'string' || !prompt.trim()) return 'prompt is required'
  if (prompt.length > MAX_PROMPT_CHARS) return `prompt is longer than ${MAX_PROMPT_CHARS} characters`
  if (body.tier !== undefined && !TIERS[body.tier]) return 'tier must be "quick" or "deep"'
  const extra = Object.keys(body).filter((k) => !['prompt', 'tier'].includes(k))
  if (extra.length) return `unexpected field: ${extra[0]}`
  return null
}

// Card rails for comparison: typical online card pricing of $0.30 + 2.9% per charge.
export const CARD_FIXED_USD = 0.3
export const CARD_PCT = 0.029
export const cardFeeUsd = (amountUsd) => CARD_FIXED_USD + amountUsd * CARD_PCT
