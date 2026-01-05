import dotenv from "dotenv";
dotenv.config();

import express from "express";
import cors from "cors";
import Groq from "groq-sdk";
import { TavilyClient } from "tavily";

const PORT = process.env.PORT || 3002;

const app = express();
app.use(cors());
app.use(express.json());

const groq = new Groq({
  apiKey: process.env.GROQ_API_KEY,
});

const tavily = new TavilyClient({
  apiKey: process.env.TAVILY_API_KEY,
});

app.get("/", (req, res) => {
  res.send("Express server running");
});

/* ------------------ TOOL DEFINITION ------------------ */

const tavilyTool = {
  type: "function",
  function: {
    name: "tavily_search",
    description: "Search the web for real-time or historical information",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
      },
      required: ["query"],
    },
  },
};

async function tavily_search({ query }) {
  console.log("🔍 Tavily search:", query);

  const response = await tavily.search({
    query,
    max_results: 5,
  });

  if (!response?.results?.length) {
    return "No reliable public data found.";
  }

  return response.results.map(r => r.content).join("\n");
}

/* ------------------ CHAT ENDPOINT ------------------ */

app.post("/api/chat", async (req, res) => {
  try {
    const { message } = req.body;

    const systemPrompt = `
        You are a helpful, accurate, and up-to-date assistant.
        STRICT RULES:
            - NEVER invent, create, or call tools for:
            - code generation
            - HTML, CSS, JS templates
            - boilerplate creation
            - Code generation MUST be done directly in the chat response.
            - Only use tools for:
            • weather
            • real-time data
            • current or historical facts
            - Do NOT assume a function exists unless explicitly provided.
            - If a task can be completed without web data, DO NOT use tools.
            - Never mention tools in your response.
            - Static facts (festivals, history, calendar dates) do NOT require web search.
        RULES:
        - Do NOT invent or call tools.
        - Resolve dates internally (today, yesterday, etc). Do NOT call tools for dates.
        - Use web search ONLY for:
        • weather (current or historical)
        • real-time or changing data
        - For weather questions, always include:
        • Date
        • City
        • Temperature range (min–max)
        - If exact values vary, give a reasonable range.
        - Never mention tools, searches, or databases.
        - tavily_search(query: string): use this to search internet for current and unknown information.
        - Current date and time: ${new Date().toUTCString()}

        Examples: Q: Tell me the latest IT news?
        A: (Only use web search when the user explicitly asks for latest, current, news, today, weather, or real-time facts.)
        `;

    /* ---------- STEP 1: Ask Groq ---------- */
    const completion = await groq.chat.completions.create({
      model: "llama-3.1-8b-instant",
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: message },
      ],
      tools: [tavilyTool],
      tool_choice: "auto",
    });

    const assistantMessage = completion.choices[0].message;

    /* ---------- STEP 2: If tool is requested ---------- */
    if (assistantMessage.tool_calls?.length) {
      const toolCall = assistantMessage.tool_calls[0];

      if (toolCall.function.name === "tavily_search") {
        const args = JSON.parse(toolCall.function.arguments || "{}");

        if (!args.query) {
          return res.json({
            reply: "Please provide a clearer query.",
          });
        }

        const toolResult = await tavily_search({ query: args.query });

        /* ---------- STEP 3: Send tool result back ---------- */
        const finalCompletion = await groq.chat.completions.create({
          model: "llama-3.1-8b-instant",
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: message },
            assistantMessage,
            {
              role: "tool",
              tool_call_id: toolCall.id,
              content: toolResult,
            },
          ],
        });

        return res.json({
          reply: finalCompletion.choices[0].message.content,
        });
      }
    }

    /* ---------- STEP 4: Normal response ---------- */
    return res.json({
      reply: assistantMessage.content,
    });

  } catch (error) {
    console.error("❌ Error:", error);
    res.status(500).json({ error: "Internal server error" });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
});
