import { GoogleGenAI, Type } from '@google/genai';
import { parseGeminiJson, runGeminiWithFallback } from './geminiRunner';

export interface CeneoCandidate {
  price: number;
  title?: string;
  ceneoUrl?: string;
  score?: number;
}

/**
 * Uses a fast Gemini model to disambiguate top Ceneo search candidates so mismatched
 * product variants, bundles, or accessories are rejected instead of picked blindly.
 */
export async function disambiguateCeneoCandidates(
  ai: GoogleGenAI,
  targetTitle: string,
  targetSku: string | null,
  candidates: CeneoCandidate[],
  parentSignal?: AbortSignal
): Promise<CeneoCandidate | null> {
  if (!candidates.length) return null;
  if (candidates.length === 1) return candidates[0];

  const candidateLines = candidates
    .slice(0, 5)
    .map(
      (c, i) =>
        `[${i}] Title: "${c.title || 'Unknown'}" | Price: ${c.price.toFixed(2)} zł | URL: ${c.ceneoUrl || ''}`
    )
    .join('\n');

  const prompt = `Select the single Ceneo listing that matches the exact same product model/variant as the target item.
Target product: "${targetTitle}"${targetSku ? `\nTarget SKU/Model: "${targetSku}"` : ''}

Candidates:
${candidateLines}

Rules:
- Reject accessories, cases, replacement parts, bundles, or clearly different generations/models.
- If NO candidate matches the exact product, return matchedIndex: -1.
- Respond strictly with JSON: { "matchedIndex": <integer 0..${Math.min(4, candidates.length - 1)} or -1>, "reason": "<short note>" }`;

  const schema = {
    type: Type.OBJECT,
    properties: {
      matchedIndex: { type: Type.INTEGER, description: '0-based index of matching candidate, or -1 if none match' },
      reason: { type: Type.STRING, description: 'Brief rationale for selection or rejection' },
    },
    required: ['matchedIndex'],
  };

  const run = await runGeminiWithFallback(ai, {
    purpose: 'disambiguate',
    contents: prompt,
    config: {
      responseMimeType: 'application/json',
      responseSchema: schema,
    },
    parentSignal,
  });

  if (!run) return null;

  const parsed = parseGeminiJson<{ matchedIndex?: number }>(run.text);
  if (!parsed || typeof parsed.matchedIndex !== 'number') return null;
  const idx = parsed.matchedIndex;
  if (idx >= 0 && idx < candidates.length) {
    return candidates[idx];
  }
  return null;
}
