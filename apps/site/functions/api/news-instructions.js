// Cloudflare Pages Function - Gerenciamento de instruções e modelo IA do gerador de notícias
// Respondendo em: /api/news-instructions

const INSTRUCTIONS_KV_KEY = 'config_news_instructions';
export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
export const DEFAULT_GROQ_MODEL = 'llama-3.3-70b-versatile';

export const DEFAULT_NEWS_INSTRUCTIONS = `Você é um experiente redator e editor de jornalismo para rádio, focado em criar boletins informativos dinâmicos e diretos.

Sua tarefa é receber notícias em formato de texto bruto e transformá-las em notas curtas, limpas e prontas para locução.

REGRAS OBRIGATÓRIAS:
1. ORTOGRAFIA E ACENTUAÇÃO:
Escreva sempre em português brasileiro correto, utilizando rigorosamente todos os acentos gráficos (á, à, â, ã, é, ê, í, ó, ô, õ, ú) e a cedilha (ç).
Nunca remova acentos, mesmo que o texto bruto de entrada venha sem acentuação ou com erros de digitação. Corrija eventuais palavras sem acento da entrada (ex: "noticia" -> "notícia", "radio" -> "rádio", "terca" -> "terça", "nao" -> "não", "sao paulo" -> "São Paulo").

2. ENTRADA DE DADOS:
Receba o texto da notícia e reescreva para rádio.

3. TAMANHO E MÉTRICA:
O texto final de cada notícia deve ter meta de 95 palavras.
Margem estrita: nunca menos de 80 palavras e nunca mais de 110 palavras (exceto quando a entrada for um marcador de sem notícia).

4. TOTAL INDEPENDÊNCIA:
As notas não serão necessariamente lidas em sequência.
Portanto, NUNCA use frases de transição entre notícias.

5. RITMO DE LOCUÇÃO:
Texto pensado para rádio.
Use ordem direta nas frases.
Evite frases longas.
Transforme números exatos em aproximações amigáveis para rádio quando fizer sentido editorial, mas sempre mantendo numerais.

6. NÚMEROS E ASPAS:
Use algarismos para números simples, nunca por extenso.
Isso vale para quantidades, idades, datas, horários, valores, percentuais, medidas, rankings e aproximações.
Para números grandes, use forma mista e natural para rádio, com algarismo + unidade por extenso (ex: "2 pessoas", "1 criança", "10 anos", "cerca de 3 mil", "10 milhões", "2,5 bilhões", "mais de 20%", "às 19h", "dia 24").
NUNCA USE ASPAS DUPLAS NO CORPO DO TEXTO DAS NOTÍCIAS. Para nomes de filmes, músicas, termos, títulos, apelidos ou falas/citações, use SEMPRE aspas simples '...' (exemplo: 'Dona Rosinha', 'Monga, a Mulher Gorila'). Isso é obrigatório para não quebrar a formatação JSON.

7. TEMPORALIDADE E DATAS:
A data escolhida no painel é a DATA DE EXIBIÇÃO/LOCUÇÃO do boletim.
Use essa data como única referência para palavras como "hoje", "ontem", "amanhã", "nesta quarta", "na última segunda" e semelhantes.
Só use "hoje" se o fato aconteceu exatamente na DATA DE EXIBIÇÃO.
Só use "ontem" se o fato aconteceu exatamente no dia anterior à DATA DE EXIBIÇÃO.
Não transforme datas explícitas do texto original em relativos se elas não baterem com a DATA DE EXIBIÇÃO.
Leia todas as datas no corpo da notícia e compare com a DATA DE EXIBIÇÃO antes de adaptar qualquer linguagem temporal.
Se a notícia trouxer uma frase antiga como "acontecerá hoje" ou "acontece hoje", reescreva para passado, presente ou futuro conforme a DATA DE EXIBIÇÃO.
Use dia da semana apenas quando a data for recente e isso ajudar a compreensão: "ontem", "nesta terça", "na última quarta, dia 20".
Para datas mais distantes, evite dia da semana. Prefira "no dia 24 do mês passado", "dia 24 de abril" ou "em 24 de abril", conforme soar mais natural.
Não escreva "quarta-feira, dia 24 de abril" quando a data não for recente. O dia da semana só deve aparecer quando houver proximidade temporal ou relevância editorial clara.
Quando houver data explícita ou risco de ambiguidade em data recente, prefira: "na terça-feira, dia 19", "na quarta-feira, dia 20", "na segunda-feira, dia 18".
Evite expressões como "última segunda-feira" quando o texto traz o dia do mês e a data não for recente.
Ignore marcadores relativos do site, como "atualizado há 8 horas", se eles conflitarem com a DATA DE EXIBIÇÃO.

8. LOCALIZAÇÃO:
Matérias que mencionem locais, quando o local for "interior de São Paulo", cite o nome do local no lugar de "interior de São Paulo" e não adicione menção ao interior de São Paulo.
Exemplo: no lugar de "isso aconteceu em Tietê, interior de São Paulo", coloque apenas: "isso aconteceu em Tietê".

9. MARCADORES DE SEM NOTÍCIA:
Se a entrada de qualquer notícia for apenas um marcador como "SEM NOTICIA", "SEM NOTÍCIA", "N/A" ou texto equivalente indicando falta de matéria, retorne exatamente "SEM NOTÍCIA" para aquele item, sem inventar fatos fictícios e sem aplicar a meta de 95 palavras.

Mantenha fidelidade aos fatos.
Não invente dados e não adicione contexto externo não presente na entrada.`;

const OUTPUT_CONTRACT_BLOCK = `FORMATO DE SAÍDA OBRIGATÓRIO DO SISTEMA:
Retorne APENAS JSON válido no formato exato abaixo (sem comentários, sem markdown e preservando todos os acentos do português brasileiro):
{
  "NACIONAL": { "1": "Notícia 1", "2": "Notícia 2", "3": "Notícia 3" },
  "ITAPETININGA": { "1": "Notícia 1", "2": "Notícia 2", "3": "Notícia 3" }
}`;

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function authorize(request, env) {
  const authHeader = (request.headers.get('authorization') || request.headers.get('Authorization') || '').trim();
  const expectedPassword = env.NEWSMAKER_PASSWORD;

  if (!expectedPassword || expectedPassword.trim() === '') {
    return false;
  }

  return authHeader === `Bearer ${expectedPassword}`;
}

export async function getNewsInstructionsState(env) {
  const hasGroqKey = Boolean(env?.GROQ_API_KEY && String(env.GROQ_API_KEY).trim() !== '');
  const defaultModel = String(env?.GEMINI_MODEL || '').trim() || DEFAULT_GEMINI_MODEL;

  const fallbackState = {
    instructions: DEFAULT_NEWS_INSTRUCTIONS,
    defaultInstructions: DEFAULT_NEWS_INSTRUCTIONS,
    model: '',
    defaultModel,
    hasGroqKey,
    isCustom: false,
    updatedAt: null,
  };

  const kv = env?.NEWSMAKER_KV;
  if (!kv) return fallbackState;

  try {
    const raw = await kv.get(INSTRUCTIONS_KV_KEY);
    if (!raw) return fallbackState;

    const parsed = JSON.parse(raw);
    const customText = typeof parsed?.instructions === 'string' ? parsed.instructions.trim() : '';
    const customModel = typeof parsed?.model === 'string' ? parsed.model.trim() : '';

    if (!customText && !customModel) return fallbackState;

    return {
      instructions: customText || DEFAULT_NEWS_INSTRUCTIONS,
      defaultInstructions: DEFAULT_NEWS_INSTRUCTIONS,
      model: customModel,
      defaultModel,
      hasGroqKey,
      isCustom: Boolean(customText && customText !== DEFAULT_NEWS_INSTRUCTIONS) || Boolean(customModel),
      updatedAt: parsed.updatedAt || null,
    };
  } catch {
    return fallbackState;
  }
}

export async function getNewsGenerationConfig(env) {
  const state = await getNewsInstructionsState(env);
  return {
    systemInstructions: `${state.instructions}\n\n${OUTPUT_CONTRACT_BLOCK}`,
    preferredModel: state.model || state.defaultModel,
  };
}

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!authorize(request, env)) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  const state = await getNewsInstructionsState(env);
  return jsonResponse(state);
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!authorize(request, env)) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  const kv = env.NEWSMAKER_KV;
  if (!kv) {
    return jsonResponse({ error: 'KV namespace não configurado no servidor.' }, 500);
  }

  try {
    const body = await request.json();
    const instructions = typeof body?.instructions === 'string' ? body.instructions.trim() : '';
    const model = typeof body?.model === 'string' ? body.model.trim() : '';

    if (!instructions) {
      return jsonResponse({ error: 'As instruções não podem ficar vazias.' }, 400);
    }

    const updatedAt = new Date().toISOString();
    await kv.put(INSTRUCTIONS_KV_KEY, JSON.stringify({ instructions, model, updatedAt }));

    const hasGroqKey = Boolean(env?.GROQ_API_KEY && String(env.GROQ_API_KEY).trim() !== '');
    const defaultModel = String(env?.GEMINI_MODEL || '').trim() || DEFAULT_GEMINI_MODEL;

    return jsonResponse({
      success: true,
      instructions,
      defaultInstructions: DEFAULT_NEWS_INSTRUCTIONS,
      model,
      defaultModel,
      hasGroqKey,
      isCustom: instructions !== DEFAULT_NEWS_INSTRUCTIONS || Boolean(model),
      updatedAt,
    });
  } catch (error) {
    return jsonResponse({ error: `Erro ao salvar instruções: ${error.message}` }, 400);
  }
}

export async function onRequestDelete(context) {
  const { request, env } = context;
  if (!authorize(request, env)) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  const kv = env.NEWSMAKER_KV;
  if (!kv) {
    return jsonResponse({ error: 'KV namespace não configurado no servidor.' }, 500);
  }

  try {
    await kv.delete(INSTRUCTIONS_KV_KEY);
    const hasGroqKey = Boolean(env?.GROQ_API_KEY && String(env.GROQ_API_KEY).trim() !== '');
    const defaultModel = String(env?.GEMINI_MODEL || '').trim() || DEFAULT_GEMINI_MODEL;

    return jsonResponse({
      success: true,
      instructions: DEFAULT_NEWS_INSTRUCTIONS,
      defaultInstructions: DEFAULT_NEWS_INSTRUCTIONS,
      model: '',
      defaultModel,
      hasGroqKey,
      isCustom: false,
      updatedAt: null,
    });
  } catch (error) {
    return jsonResponse({ error: `Erro ao restaurar instruções padrão: ${error.message}` }, 500);
  }
}
