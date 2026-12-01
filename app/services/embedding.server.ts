/**
 * Open-Source Local Embedding Engine using @xenova/transformers.
 * Model: Xenova/all-MiniLM-L6-v2 (384-dimensional dense vectors).
 * Runs 100% locally on CPU via ONNX Runtime without external APIs or costs.
 */

// Global singleton pipeline reference to avoid reloading model on every request
let pipelinePromise: Promise<any> | null = null;

async function getEmbeddingPipeline() {
  if (!pipelinePromise) {
    pipelinePromise = (async () => {
      const { pipeline, env } = await import("@xenova/transformers");
      // Allow local model caching in standard cache directory
      env.allowLocalModels = true;
      return pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2");
    })();
  }
  return pipelinePromise;
}

/**
 * Generates a normalized 384-dimensional float vector for a given text.
 */
export async function generateEmbedding(text: string): Promise<number[]> {
  const clean = text.trim().replace(/\s+/g, " ");
  if (!clean) return new Array(384).fill(0);

  const extractor = await getEmbeddingPipeline();
  const output = await extractor(clean, { pooling: "mean", normalize: true });
  return Array.from(output.data);
}

/**
 * Batch generates embeddings for an array of texts.
 */
export async function generateBatchEmbeddings(texts: string[]): Promise<number[][]> {
  const results: number[][] = [];
  // Process in small batches of 8 for optimal CPU memory usage
  const batchSize = 8;
  for (let i = 0; i < texts.length; i += batchSize) {
    const chunk = texts.slice(i, i + batchSize);
    const promises = chunk.map((t) => generateEmbedding(t));
    const batchResults = await Promise.all(promises);
    results.push(...batchResults);
  }
  return results;
}

/**
 * Computes Cosine Similarity between two vectors.
 * Returns a score between -1 and 1 (typically 0.0 to 1.0 for normalized semantic vectors).
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  if (normA === 0 || normB === 0) return 0;
  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}
