import { GoogleGenerativeAI } from "@google/generative-ai";
import { createClient } from "@supabase/supabase-js";

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");

const embeddingModel = genAI.getGenerativeModel({
  model: "models/gemini-embedding-001",
});

const chatModel = genAI.getGenerativeModel({
  model: "gemini-flash-latest",
  generationConfig: { temperature: 0 },
  systemInstruction: `You are a helpful customer support assistant.
    Answer the user's question using ONLY the context provided.
    If the context does not contain enough information to answer,
    say: "I don't have information about that in my knowledge base."
    Keep answers concise — 2 to 3 sentences maximum.
    Never make up information.`,
});

const supabase = createClient(
  process.env.SUPABASE_URL || "",
  process.env.SUPABASE_ANON_KEY || "",
);

async function getEmbedding(text: string): Promise<number[]> {
  const result = await embeddingModel.embedContent(text);
  return result.embedding.values;
}

async function retrieve(query: string, topK = 3) {
  const queryEmbedding = await getEmbedding(query);
  const { data, error } = await supabase.rpc("match_documents", {
    query_embedding: JSON.stringify(queryEmbedding),
    match_count: topK,
  });
  if (error) return [];
  return data;
}

export async function POST(req: Request) {
  const { question } = await req.json();

  const chunks = await retrieve(question, 3);

  if (!chunks || chunks.length === 0) {
    return new Response("I don't have reliable information about that.", {
      headers: { "Content-Type": "text/plain" },
    });
  }

  const contextText = chunks
    .map((r: any, i: number) => `[${i + 1}] ${r.title}: ${r.content}`)
    .join("\n");

  const prompt = `
    CONTEXT:
    ${contextText}

    QUESTION:
    ${question}

    Answer using only the context above.
  `;

  const result = await chatModel.generateContentStream(prompt);

  // ✅ Use TransformStream — forces immediate flushing per chunk
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();

  // Write chunks asynchronously
  (async () => {
    for await (const chunk of result.stream) {
      const text = chunk.text();
      if (text) {
        await writer.write(encoder.encode(text));
      }
    }
    await writer.close();
  })();

  return new Response(readable, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform", // ✅ no-transform prevents buffering
      "X-Accel-Buffering": "no", // ✅ disables nginx buffering
      Connection: "keep-alive",
    },
  });
}
