// AI assistant referral sources, as GA4 reports them in sessionSource.
// Order matters: the first matching assistant wins.

export const AI_ASSISTANTS = [
  { key: 'chatgpt', label: 'ChatGPT', match: /chatgpt|chat\.openai|openai\.com/i },
  { key: 'perplexity', label: 'Perplexity', match: /perplexity/i },
  { key: 'gemini', label: 'Gemini', match: /gemini\.google|bard\.google/i },
  { key: 'copilot', label: 'Copilot', match: /copilot|edgeservices|bing\.com\/chat/i },
  { key: 'claude', label: 'Claude', match: /claude\.ai|anthropic/i },
  { key: 'other', label: 'Other AI', match: /deepseek|meta\.ai|you\.com|phind|poe\.com|grok|x\.ai|mistral|kagi|huggingface|character\.ai/i },
];

/** One regex for GA4's sessionSource filter (RE2: no lookarounds, no flags). */
export const AI_SOURCE_REGEX =
  'chatgpt|chat\\.openai|openai\\.com|perplexity|gemini\\.google|bard\\.google|copilot|edgeservices|bing\\.com/chat|claude\\.ai|anthropic|deepseek|meta\\.ai|you\\.com|phind|poe\\.com|grok|x\\.ai|mistral|kagi|huggingface|character\\.ai';

/** Assistant key for a GA4 sessionSource, or null if it is not an AI assistant. */
export function aiAssistantFor(source) {
  const s = String(source || '');
  for (const a of AI_ASSISTANTS) if (a.match.test(s)) return a.key;
  return null;
}
