import { DEFAULT_GEMINI_MODEL, DEFAULT_GROQ_MODEL, getNewsGenerationConfig } from './news-instructions.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  const authHeader = request.headers.get('authorization') || request.headers.get('Authorization');
  const expectedPassword = env.NEWSMAKER_PASSWORD;

  // Se a senha esperada não estiver configurada no Cloudflare, bloqueia por padrão
  if (!expectedPassword || expectedPassword.trim() === '') {
    return new Response(JSON.stringify({ error: 'System error: password not configured in Cloudflare' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }

  if (authHeader === `Bearer ${expectedPassword}`) {
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }

  // Senha incorreta ou ausente
  return new Response(JSON.stringify({ error: 'Unauthorized: senha incorreta' }), {
    status: 401,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  return handleGenerate(request, env);
}

async function handleGenerate(request, env) {
  const authHeader = request.headers.get('authorization') || request.headers.get('Authorization');
  const expectedPassword = env.NEWSMAKER_PASSWORD;

  if (!expectedPassword || expectedPassword.trim() === '' || authHeader !== `Bearer ${expectedPassword}`) {
    return new Response(JSON.stringify({ error: 'Unauthorized: senha incorreta' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }

  const geminiApiKey = String(env.GEMINI_API_KEY || '').trim();
  const groqApiKey = String(env.GROQ_API_KEY || '').trim();
  const hasGemini = Boolean(geminiApiKey && geminiApiKey !== 'SUA_CHAVE_AQUI');
  const hasGroq = Boolean(groqApiKey && groqApiKey !== 'SUA_CHAVE_AQUI');

  if (!hasGemini && !hasGroq) {
    return new Response(JSON.stringify({ error: 'Nenhuma API key de IA configurada no servidor (GEMINI_API_KEY ou GROQ_API_KEY).' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }

  try {
    const body = await request.json();
    const { nacional = [], itapetininga = [], date } = body;

    const expectedCount = 3;
    const sections = { nacional, itapetininga };

    for (const [key, items] of Object.entries(sections)) {
      const validItems = items.filter(item => item && item.trim());
      if (validItems.length !== expectedCount) {
        return new Response(JSON.stringify({ error: `Seção ${key} precisa de ${expectedCount} notícias.` }), {
          status: 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        });
      }
      sections[key] = validItems;
    }

    const { systemInstructions, preferredModel } = await getNewsGenerationConfig(env);
    const { notes: notesBySection, modelUsed } = await generateNotes(
      sections,
      {
        geminiApiKey: hasGemini ? geminiApiKey : '',
        groqApiKey: hasGroq ? groqApiKey : '',
        groqDefaultModel: String(env.GROQ_MODEL || '').trim() || DEFAULT_GROQ_MODEL,
      },
      systemInstructions,
      date,
      preferredModel
    );

    const result = {
      date,
      model: modelUsed,
      notes: notesBySection,
      success: true,
    };

    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });

  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }
}

// ===== Funções de Geração (Google Gemini + fallback opcional Groq) =====

const SECTION_LABELS = {
  nacional: 'NACIONAL',
  itapetininga: 'ITAPETININGA',
};

function countWords(text) {
  return text.trim().split(/\s+/).filter(w => w.length > 0).length;
}

async function generateNotes(sections, providerConfig, instructions, targetDate, preferredModel) {
  const maxAttempts = 2;
  const expectedCount = 3;

  let retryInstruction = '';
  let lastErrorMessage = '';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const { parsed, modelUsed } = await callProviderWithFallback(
        providerConfig,
        preferredModel,
        instructions,
        buildUserPrompt(sections, targetDate, retryInstruction)
      );
      return {
        notes: parseStructuredResponse(parsed, expectedCount),
        modelUsed,
      };
    } catch (exc) {
      lastErrorMessage = exc.message;
      retryInstruction = 'Sua resposta anterior não seguiu o JSON/schema exigido. Corrija para objeto JSON com chaves NACIONAL e ITAPETININGA, cada qual contendo chaves "1", "2", "3", preservando rigorosamente todos os acentos e a cedilha do português brasileiro.';
    }
  }

  throw new Error(`Não foi possível obter resposta válida da IA. Detalhe: ${lastErrorMessage}`);
}

function parseDateOnly(dateStr) {
  const match = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!year || !month || !day) return null;

  return new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
}

function formatDateBR(date) {
  const day = String(date.getUTCDate()).padStart(2, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const year = date.getUTCFullYear();
  return `${day}/${month}/${year}`;
}

function addDaysUTC(date, days) {
  const copy = new Date(date.getTime());
  copy.setUTCDate(copy.getUTCDate() + days);
  return copy;
}

function buildTemporalContext(targetDate) {
  const date = parseDateOnly(targetDate);
  if (!date) {
    return `DATA DE EXIBIÇÃO/LOCUÇÃO: não informada.
Evite usar "hoje", "ontem" ou "amanhã" quando a data do fato não estiver absolutamente clara.`;
  }

  const weekdays = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
  const weekday = weekdays[date.getUTCDay()];
  const yesterday = addDaysUTC(date, -1);
  const tomorrow = addDaysUTC(date, 1);

  return `DATA DE EXIBIÇÃO/LOCUÇÃO: ${weekday}, ${formatDateBR(date)}.
Nesta geração, "hoje" significa somente ${formatDateBR(date)}.
Nesta geração, "ontem" significa somente ${formatDateBR(yesterday)}.
Nesta geração, "amanhã" significa somente ${formatDateBR(tomorrow)}.
Se o texto original citar outra data, escreva a data absoluta com dia da semana quando possível.`;
}

function buildUserPrompt(parsedInputs, targetDate, retryInstruction = '') {
  const inputPayload = {};
  for (const [sectionKey, sectionName] of Object.entries(SECTION_LABELS)) {
    const sectionObj = {};
    parsedInputs[sectionKey].forEach((rawItem, index) => {
      sectionObj[String(index + 1)] = rawItem.trim();
    });
    inputPayload[sectionName] = sectionObj;
  }

  const retryBlock = retryInstruction ? `\nAJUSTE:\n${retryInstruction}\n` : '';
  const temporalContext = buildTemporalContext(targetDate);
  return `${retryBlock}\n${temporalContext}\n\nANTES DE RESPONDER: revise cada uso de "hoje", "ontem", "amanhã", "nesta", "última" e similares contra a DATA DE EXIBIÇÃO, e garanta que todo o texto esteja em português brasileiro correto com todos os acentos e cedilhas.\n\nENTRADAS JSON:\n${JSON.stringify(inputPayload, null, 2)}\n\nRETORNE APENAS JSON.`;
}

function isRecoverableProviderError(message) {
  const lower = String(message || '').toLowerCase();
  return (
    lower.includes('(404)') ||
    lower.includes('(400)') ||
    lower.includes('(429)') ||
    lower.includes('(500)') ||
    lower.includes('(503)') ||
    lower.includes('not found') ||
    lower.includes('unsupported') ||
    lower.includes('quota') ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit') ||
    lower.includes('overloaded')
  );
}

async function callProviderWithFallback(providerConfig, preferredModel, systemPrompt, userPrompt) {
  const { geminiApiKey, groqApiKey, groqDefaultModel } = providerConfig;
  const preferred = String(preferredModel || '').trim();
  const preferGroq = preferred.startsWith('groq:');

  const candidates = [];

  if (preferGroq) {
    const requestedGroqModel = preferred.slice('groq:'.length).trim() || groqDefaultModel;
    if (!groqApiKey) {
      throw new Error('Modelo Groq selecionado, mas GROQ_API_KEY não está configurada no Cloudflare.');
    }
    candidates.push({ provider: 'groq', model: requestedGroqModel });
  }

  if (geminiApiKey) {
    const geminiModels = [
      !preferGroq ? preferred : '',
      DEFAULT_GEMINI_MODEL,
      'gemini-3.6-flash',
      'gemini-3.5-flash-lite',
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
    ].filter((v, i, a) => v && a.indexOf(v) === i);

    for (const model of geminiModels) {
      candidates.push({ provider: 'gemini', model });
    }
  }

  if (groqApiKey && !preferGroq) {
    candidates.push({ provider: 'groq', model: groqDefaultModel });
  }

  let lastError = null;

  for (const candidate of candidates) {
    try {
      if (candidate.provider === 'groq') {
        const parsed = await callGroqSingle(groqApiKey, candidate.model, systemPrompt, userPrompt);
        return { parsed, modelUsed: `groq:${candidate.model}` };
      }

      const parsed = await callGeminiSingle(geminiApiKey, candidate.model, systemPrompt, userPrompt);
      return { parsed, modelUsed: candidate.model };
    } catch (err) {
      lastError = err;
      if (isRecoverableProviderError(err.message)) {
        continue;
      }
      throw err;
    }
  }

  throw lastError || new Error('Nenhum modelo de IA respondeu.');
}

async function callGroqSingle(apiKey, model, systemPrompt, userPrompt) {
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.4,
      max_tokens: 4096,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Groq API error [${model}] (${response.status}): ${errorText}`);
  }

  const data = await response.json();
  const text = String(data.choices?.[0]?.message?.content || '').trim();
  if (!text) {
    const reason = data.choices?.[0]?.finish_reason || 'desconhecido';
    throw new Error(`Resposta vazia da Groq. Motivo da parada: ${reason}`);
  }

  return parseRobustJSON(text);
}

async function callGeminiSingle(apiKey, model, systemPrompt, userPrompt) {
  const encodedModel = encodeURIComponent(model);
  const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodedModel + ':generateContent?key=' + apiKey, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ parts: [{ text: userPrompt }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'OBJECT',
          properties: {
            NACIONAL: {
              type: 'OBJECT',
              properties: {
                '1': { type: 'STRING' },
                '2': { type: 'STRING' },
                '3': { type: 'STRING' }
              },
              required: ['1', '2', '3']
            },
            ITAPETININGA: {
              type: 'OBJECT',
              properties: {
                '1': { type: 'STRING' },
                '2': { type: 'STRING' },
                '3': { type: 'STRING' }
              },
              required: ['1', '2', '3']
            }
          },
          required: ['NACIONAL', 'ITAPETININGA']
        },
        temperature: 0.4,
        topP: 0.95,
        maxOutputTokens: 8192
      }
    })
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Gemini API error [${model}] (${response.status}): ${errorText}`);
  }

  const data = await response.json();
  const candidate = data.candidates?.[0];
  const parts = candidate?.content?.parts || [];

  // Extrai as partes que contêm o texto da resposta (filtrando pensamentos/raciocínio interno em modelos com thinking)
  const nonThoughtParts = parts.filter(p => !p.thought && typeof p.text === 'string');
  let text = nonThoughtParts.map(p => p.text).join('').trim();

  if (!text) {
    text = parts.map(p => p.text || '').join('').trim();
  }

  const reason = candidate?.finishReason || candidate?.finish_reason;
  if (!text) throw new Error(`Resposta vazia do Gemini. Motivo da parada: ${reason || 'desconhecido'}`);

  return parseRobustJSON(text);
}

function fixInternalUnescapedQuotes(jsonStr) {
  // Corrige aspas internas não escapadas nos valores de cada notícia
  return jsonStr.replace(/(["']?(?:[123]|NACIONAL|ITAPETININGA)["']?\s*:\s*)"([\s\S]*?)"(?=\s*(?:,\s*["']?(?:[123]|NACIONAL|ITAPETININGA)["']?|[\}\]]))/gi, (match, prefix, content) => {
    const sanitizedContent = content.replace(/(?<!\\)"/g, "'");
    return `${prefix}"${sanitizedContent}"`;
  });
}

function extractNotesRegex(rawText) {
  const result = {};
  const sectionNames = ['NACIONAL', 'ITAPETININGA'];

  for (const section of sectionNames) {
    result[section] = {};
    const sectionRegex = new RegExp(`["']?${section}["']?\\s*:\\s*\\{([\\s\\S]*?)(?:\\}\\s*[,\\}]|$)`, 'i');
    const sectionMatch = rawText.match(sectionRegex);
    const sectionBody = sectionMatch ? sectionMatch[1] : '';

    for (let i = 1; i <= 3; i++) {
      const nextKeys = i === 1 ? '2|3' : (i === 2 ? '3' : '$');
      const itemRegex = new RegExp(`["']?${i}["']?\\s*:\\s*["']?([\\s\\S]*?)(?:["']?\\s*,\\s*["']?(?:${nextKeys})["']?|["']?\\s*$)`, 'i');
      const itemMatch = sectionBody.match(itemRegex);
      if (itemMatch && itemMatch[1]) {
        let val = itemMatch[1].trim();
        val = val.replace(/^["']|["']$/g, '').trim();
        result[section][String(i)] = val;
      }
    }
  }

  let count = 0;
  for (const sec of sectionNames) {
    for (let i = 1; i <= 3; i++) {
      if (result[sec] && result[sec][String(i)]) count++;
    }
  }

  if (count === 6) {
    return result;
  }
  return null;
}

function parseRobustJSON(str) {
  let cleaned = str.trim()
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\r/g, '');

  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');

  if (start !== -1 && end !== -1 && end > start) {
    cleaned = cleaned.substring(start, end + 1);
  }

  cleaned = cleaned.replace(/,(\s*[}\]])/g, '$1');

  // 1. Tentar parse padrão
  try {
    return JSON.parse(cleaned);
  } catch (e1) {
    // 2. Tentar reparar aspas duplas internas não escapadas
    try {
      const repaired = fixInternalUnescapedQuotes(cleaned);
      return JSON.parse(repaired);
    } catch (e2) {
      // 3. Tentar sanitizar quebras de linha e tentar novamente
      try {
        const escaped = cleaned.replace(/(?<!\\)\n/g, '\\n');
        return JSON.parse(escaped);
      } catch (e3) {
        // 4. Fallback: extração direta por Regex dos campos das notícias
        const regexExtracted = extractNotesRegex(cleaned);
        if (regexExtracted) {
          return regexExtracted;
        }
        throw new Error(`JSON malformado da IA. Detalhe: ${e1.message}. Texto retornado: ${cleaned.slice(0, 300)}`);
      }
    }
  }
}

function getCaseInsensitiveKey(obj, targetKey) {
  if (!obj || typeof obj !== 'object') return null;
  const target = targetKey.toUpperCase();
  for (const [key, value] of Object.entries(obj)) {
    if (key.toUpperCase() === target) return value;
  }
  return null;
}

function parseStructuredResponse(payload, expectedCount = 3) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Resposta da IA não veio como objeto JSON.');
  }

  const parsed = {};
  for (const [sectionKey, sectionName] of Object.entries(SECTION_LABELS)) {
    let sectionObj = getCaseInsensitiveKey(payload, sectionName);
    if (!sectionObj) {
      sectionObj = payload[sectionKey] || payload[sectionKey.toLowerCase()];
    }

    if (!sectionObj || typeof sectionObj !== 'object') {
      throw new Error(`Seção ${sectionName} ausente ou inválida no retorno da IA.`);
    }

    const notes = [];
    for (let index = 1; index <= expectedCount; index++) {
      let value;
      if (Array.isArray(sectionObj)) {
        value = sectionObj[index - 1];
      } else {
        value = sectionObj[String(index)] ?? sectionObj[index];
      }

      if (typeof value === 'object' && value !== null) {
        value = value.text || value.noticia || value.conteudo || value.nota || JSON.stringify(value);
      }

      if (typeof value !== 'string') {
        throw new Error(`Seção ${sectionName} item ${index} ausente ou inválido.`);
      }

      notes.push({
        title: `${sectionName} ${index}`,
        text: value.trim(),
        word_count: countWords(value)
      });
    }
    parsed[sectionKey] = notes;
  }
  return parsed;
}
