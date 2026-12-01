import { PrismaClient } from '@prisma/client';
import { pipeline } from '@xenova/transformers';

const prisma = new PrismaClient();

function cosineSimilarity(vecA, vecB) {
  if (!vecA || !vecB || vecA.length !== vecB.length) return 0;
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dotProduct += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  const magnitude = Math.sqrt(normA) * Math.sqrt(normB);
  return magnitude === 0 ? 0 : dotProduct / magnitude;
}

async function main() {
  console.log('================================================================');
  console.log('STEP 1: INSPECTING STORE VECTOR EMBEDDINGS IN DATABASE (MYSQL)');
  console.log('================================================================');

  const shopDomain = 'customer-uikbnyv7.myshopify.com';
  const totalCount = await prisma.storeEmbedding.count({ where: { shop: shopDomain } });
  console.log(`\nStore: ${shopDomain}`);
  console.log(`Total vectors stored in StoreEmbedding table: ${totalCount}\n`);

  const allEmbeddings = await prisma.storeEmbedding.findMany({
    where: { shop: shopDomain },
    select: {
      id: true,
      shop: true,
      docType: true,
      externalId: true,
      title: true,
      content: true,
      embedding: true,
      metadata: true,
      createdAt: true,
      updatedAt: true
    }
  });

  const breakdown = {};
  for (const doc of allEmbeddings) {
    breakdown[doc.docType] = (breakdown[doc.docType] || 0) + 1;
  }
  console.log('Embeddings by document type:');
  console.table(breakdown);

  console.log('\n--- Details of All Stored Documents & Vector Properties ---');
  const parsedDocs = [];

  for (let i = 0; i < allEmbeddings.length; i++) {
    const doc = allEmbeddings[i];
    let vector = [];
    try {
      vector = JSON.parse(doc.embedding);
    } catch (e) {
      console.error(`Error parsing vector for doc ID ${doc.id}`);
    }

    parsedDocs.push({
      ...doc,
      vector
    });

    const sampleSlice = vector.slice(0, 4).map(v => Number(v.toFixed(4)));
    console.log(`[#${i + 1}] [${doc.docType.toUpperCase()}] "${doc.title}"`);
    console.log(`     ID / Handle: ${doc.externalId}`);
    console.log(`     Vector Dims: ${vector.length} | First 4 values: [${sampleSlice.join(', ')}, ...]`);
    console.log(`     Content Size: ${doc.content.length} chars`);
    console.log(`     Preview: "${doc.content.slice(0, 100).replace(/\n/g, ' ')}..."\n`);
  }

  console.log('================================================================');
  console.log('STEP 2: TESTING SEMANTIC VECTOR SEARCH & RETRIEVAL (RAG)');
  console.log('================================================================');
  console.log('Loading local open-source Xenova/all-MiniLM-L6-v2 pipeline...');
  const extractor = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2');

  async function getEmbedding(text) {
    const output = await extractor(text, { pooling: 'mean', normalize: true });
    return Array.from(output.data);
  }

  const testQueries = [
    'what is your return policy ?',
    'what do u have for winter and snow?',
    'do you sell ski wax or maintenance accessories?',
    'how long does shipping take and what are the rates?',
    'can I buy a gift card?'
  ];

  for (const query of testQueries) {
    console.log('\n----------------------------------------------------------------');
    console.log(`🔍 USER QUERY: "${query}"`);
    console.log('----------------------------------------------------------------');

    const queryEmbedding = await getEmbedding(query);

    // Compute similarities against all store documents
    const scoredDocs = parsedDocs.map(doc => ({
      docType: doc.docType,
      title: doc.title,
      externalId: doc.externalId,
      score: cosineSimilarity(queryEmbedding, doc.vector),
      content: doc.content
    }));

    // Sort descending by similarity
    scoredDocs.sort((a, b) => b.score - a.score);

    const topMatches = scoredDocs.slice(0, 3);
    console.log('Top Retrieved Documents:');
    topMatches.forEach((m, idx) => {
      console.log(`  Rank ${idx + 1}: [${m.docType.toUpperCase()}] "${m.title}"`);
      console.log(`    Cosine Similarity Score: ${m.score.toFixed(4)} (${(m.score * 100).toFixed(1)}% match)`);
      console.log(`    Retrieved Content Context:`);
      console.log(`    "${m.content.slice(0, 160).replace(/\n/g, ' ')}..."\n`);
    });
  }

  await prisma.$disconnect();
  console.log('================================================================');
  console.log('TEST COMPLETE: Vectors successfully verified and retrieved.');
  console.log('================================================================');
}

main().catch(err => {
  console.error('Fatal error running test:', err);
  process.exit(1);
});
