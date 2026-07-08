export const runtime = "nodejs";

export async function POST(req) {
  try {
    const { repoData } = await req.json();
    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
      return new Response(JSON.stringify({ error: "Missing Gemini API key" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Try a list of supported Gemini models (falling back if one is overloaded).
    const modelsToTry = [
      "models/gemini-3.5-flash",
      "models/gemini-3.1-flash-lite",
      "models/gemini-2.5-flash-lite",
      "models/gemini-2.0-flash",
    ];

    const prompt = `
You are an expert technical writer helping developers create high-quality GitHub READMEs.

Below is the repository metadata. Use it to write a detailed and unique \`README.md\` in Markdown, tailored to the specific project.

Focus on:
- Clear, concise descriptions
- Showing off **unique features**, tools, or tech used
- Writing only relevant sections (e.g., skip Testing if not applicable)
- Good Markdown structure and visual clarity

Avoid generic repetition — this README should feel custom-made for this repo.

---
REPO INFO:
${JSON.stringify(repoData, null, 2)}
---

Write the complete \`README.md\` now.
`;

    // Payload shape expected by :generateContent
    const payload = {
      contents: [
        {
          role: "user",
          parts: [{ text: prompt }],
        },
      ],
    };

    // Use only the API key to call the Generative Language API (as requested).
    let geminiRes = null;
    let rawText = null;
    let data = null;
    let geminiParseError = null;
    let selectedModel = null;
    const attemptDetails = [];

    for (const modelName of modelsToTry) {
      const tryUrl = `https://generativelanguage.googleapis.com/v1/${modelName}:generateContent`;
      const attempt = { model: modelName, tries: [] };
      const maxRetries = 3;
      for (let attemptNum = 0; attemptNum < maxRetries; attemptNum++) {
        const res = await fetch(`${tryUrl}?key=${apiKey}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const text = await res.text();
        attempt.tries.push({ status: res.status, contentType: res.headers.get("content-type"), snippet: text ? text.slice(0, 1000) : "(empty)" });
        if (res.ok) {
          geminiRes = res;
          rawText = text;
          selectedModel = modelName;
          break;
        }
        // On server errors (5xx) retry with exponential backoff, otherwise stop trying this model.
        if (res.status >= 500 && res.status < 600) {
          const delay = Math.pow(2, attemptNum) * 1000;
          await new Promise((r) => setTimeout(r, delay));
          continue;
        } else {
          break;
        }
      }
      attemptDetails.push(attempt);
      if (selectedModel) break;
    }

    if (rawText) {
      try {
        data = JSON.parse(rawText);
      } catch (parseErr) {
        geminiParseError = parseErr;
        data = null;
      }
    }

    // If Generative Language API returned non-JSON or an error, fetch available models
    // using the API key so the user can see which Gemini models/methods are available to their key.
    const modelsUrl = `https://generativelanguage.googleapis.com/v1/models?key=${apiKey}`;
    let modelsInfo = null;
    try {
      const modelsRes = await fetch(modelsUrl);
      const modelsText = await modelsRes.text();
      try {
        modelsInfo = JSON.parse(modelsText);
      } catch (e) {
        modelsInfo = { raw: modelsText.slice(0, 2000), status: modelsRes.status };
      }
      // No bearer token usage — diagnostics are limited to the API-key response.
    } catch (modelsErr) {
      modelsInfo = { error: "Failed to call ListModels", details: modelsErr.message };
    }

    // No OpenAI fallback — we use only the Gemini API key as requested.

    if (!geminiRes || geminiParseError || !geminiRes.ok) {
      const status = geminiRes ? geminiRes.status : 502;
      return new Response(JSON.stringify({ error: "Generative Language API request failed", status }), {
        status: 502,
        headers: { "Content-Type": "application/json" },
      });
    }

    // response shape for generateContent: candidates[].content[].parts[].text
    const text =
      data.candidates?.[0]?.content?.[0]?.parts?.[0]?.text ||
      data.candidates?.[0]?.content?.parts?.[0]?.text ||
      data.candidates?.[0]?.output ||
      "No content generated.";
    return new Response(JSON.stringify({ readme: text }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}
